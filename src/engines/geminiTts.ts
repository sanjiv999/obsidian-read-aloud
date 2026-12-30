import { requestUrl } from "obsidian";
import {
	createSilentLoopWavBlobUrl,
	ensurePlaybackAudioSession,
	geminiInlineAudioToBlob
} from "../lockScreenAudio";
import { ReadAloudSettings, SpeechChunk, TTSEngine, TTSEngineCallbacks } from "../types";

const MAX_CACHE_ENTRIES = 12;
const PREFETCH_AHEAD = 2;

interface CacheEntry {
	key: string;
	blobUrl: string;
}

interface GeminiResponsePayload {
	candidates?: Array<{
		content?: {
			parts?: Array<{
				inlineData?: {
					mimeType?: string;
					data?: string;
				};
				text?: string;
			}>;
		};
		finishReason?: string;
	}>;
	error?: {
		code?: number;
		message?: string;
		status?: string;
	};
}

/**
 * Gemini AI Text-to-Speech engine built for Obsidian desktop & iOS mobile:
 * - Uses Obsidian's `requestUrl` (bypasses CORS on iOS WKWebView)
 * - Uses ONE persistent, user-gesture-blessed <audio> element reused across chunks
 *   so iOS keeps playing reliably when the screen locks
 * - Prefetches the next 2 chunks in the background for seamless transitions
 * - Instant real-time playback speed via `audio.playbackRate` with pitch preservation
 */
export class GeminiTTSEngine implements TTSEngine {
	readonly id = "gemini" as const;

	private getSettings: () => ReadAloudSettings;
	private audio: HTMLAudioElement | null = null;
	private primeUrl: string | null = null;
	private audioBlessed = false;

	private generation = 0;
	private currentSpeed = 1.0;
	private currentCallbacks: TTSEngineCallbacks | null = null;
	private isPaused = false;

	private cache = new Map<string, CacheEntry>();
	private inFlight = new Map<string, Promise<string>>();

	constructor(getSettings: () => ReadAloudSettings) {
		this.getSettings = getSettings;
	}

	/**
	 * Must be called synchronously inside a user tap/click handler so iOS WKWebView
	 * unlocks this persistent <audio> element for future background/lock-screen src swaps.
	 */
	prepareOnUserGesture(): void {
		ensurePlaybackAudioSession();
		const audio = this.ensureAudioElement();

		if (!this.audioBlessed) {
			this.audioBlessed = true;
			if (!this.primeUrl) {
				this.primeUrl = createSilentLoopWavBlobUrl(1);
			}
			// Only prime if nothing is currently loaded/playing
			if (!audio.src || audio.paused) {
				audio.src = this.primeUrl;
				audio.volume = 0.01;
				audio
					.play()
					.then(() => {
						// Restore full volume once real speech loads
						if (audio.src === this.primeUrl) {
							audio.pause();
							audio.volume = 1.0;
						}
					})
					.catch(() => {
						audio.volume = 1.0;
					});
			}
		}
	}

	async speak(
		chunks: SpeechChunk[],
		index: number,
		speed: number,
		callbacks: TTSEngineCallbacks
	): Promise<void> {
		const settings = this.getSettings();
		if (!settings.geminiApiKey.trim()) {
			callbacks.onStatusChange(
				"error",
				"Add your Gemini API key in Settings → Read Aloud (or switch to Native voice)."
			);
			return;
		}

		const chunk = chunks[index];
		if (!chunk) {
			callbacks.onStatusChange("idle");
			return;
		}

		const gen = ++this.generation;
		this.currentSpeed = clampRate(speed);
		this.currentCallbacks = callbacks;
		this.isPaused = false;

		const audio = this.ensureAudioElement();

		// Kick off lookahead prefetch for upcoming chunks immediately
		this.prefetchUpcoming(chunks, index + 1);

		// Fast path (CRITICAL for iOS lock-screen continuity):
		// If this chunk is already prefetched in memory, swap src & play synchronously
		// without calling pause() or awaiting — keeps iOS's background audio session unbroken.
		const cachedUrl = this.getCachedBlobUrl(chunk.text);
		if (cachedUrl) {
			this.playBlobUrl(audio, cachedUrl, gen, callbacks);
			return;
		}

		audio.pause();
		callbacks.onStatusChange("loading");

		try {
			const blobUrl = await this.getOrSynthesize(chunk.text);
			if (gen !== this.generation) return;

			this.playBlobUrl(audio, blobUrl, gen, callbacks);
		} catch (err) {
			if (gen !== this.generation) return;
			const message = err instanceof Error ? err.message : String(err);
			callbacks.onStatusChange("error", message);
		}
	}

	pause(): void {
		if (!this.audio) return;
		this.isPaused = true;
		this.audio.pause();
		this.currentCallbacks?.onStatusChange("paused");
	}

	async resume(speed: number): Promise<void> {
		if (!this.audio || !this.currentCallbacks) return;
		this.currentSpeed = clampRate(speed);
		this.isPaused = false;
		applyPlaybackRate(this.audio, this.currentSpeed);
		try {
			await this.audio.play();
			this.currentCallbacks.onStatusChange("playing");
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Could not resume audio playback.";
			this.currentCallbacks.onStatusChange("error", msg);
		}
	}

	setSpeed(speed: number): void {
		this.currentSpeed = clampRate(speed);
		if (this.audio) {
			applyPlaybackRate(this.audio, this.currentSpeed);
		}
	}

	seekRelative(deltaSeconds: number): void {
		if (!this.audio || !Number.isFinite(this.audio.duration)) return;
		const next = Math.max(0, Math.min(this.audio.duration - 0.1, this.audio.currentTime + deltaSeconds));
		this.audio.currentTime = next;
	}

	stop(): void {
		this.generation++;
		this.isPaused = false;
		this.currentCallbacks = null;
		if (this.audio) {
			this.audio.onended = null;
			this.audio.onerror = null;
			this.audio.ontimeupdate = null;
			this.audio.pause();
			this.audio.currentTime = 0;
		}
	}

	destroy(): void {
		this.stop();
		this.clearCache();
		if (this.audio) {
			this.audio.removeAttribute("src");
			this.audio.remove();
			this.audio = null;
		}
		if (this.primeUrl) {
			URL.revokeObjectURL(this.primeUrl);
			this.primeUrl = null;
		}
	}

	clearCache(): void {
		for (const entry of this.cache.values()) {
			URL.revokeObjectURL(entry.blobUrl);
		}
		this.cache.clear();
		this.inFlight.clear();
	}

	async testVoice(sampleText: string, speed: number): Promise<void> {
		this.prepareOnUserGesture();
		const blobUrl = await this.synthesizeFromGemini(sampleText);
		const audio = this.ensureAudioElement();
		audio.pause();
		audio.volume = 1.0;
		audio.src = blobUrl;
		applyPlaybackRate(audio, clampRate(speed));
		audio.onended = () => {
			URL.revokeObjectURL(blobUrl);
		};
		await audio.play();
	}

	private playBlobUrl(
		audio: HTMLAudioElement,
		blobUrl: string,
		gen: number,
		callbacks: TTSEngineCallbacks
	): void {
		audio.volume = 1.0;
		audio.src = blobUrl;
		applyPlaybackRate(audio, this.currentSpeed);

		audio.onloadedmetadata = () => {
			if (gen !== this.generation) return;
			applyPlaybackRate(audio, this.currentSpeed);
			callbacks.onProgress?.(audio.currentTime, audio.duration, audio.playbackRate);
		};

		audio.ontimeupdate = () => {
			if (gen !== this.generation) return;
			if (Number.isFinite(audio.duration) && audio.duration > 0) {
				callbacks.onProgress?.(audio.currentTime, audio.duration, audio.playbackRate);
			}
		};

		audio.onended = () => {
			if (gen !== this.generation) return;
			callbacks.onChunkEnd();
		};

		audio.onerror = () => {
			if (gen !== this.generation) return;
			callbacks.onStatusChange("error", "Audio element failed to decode Gemini TTS output.");
		};

		audio
			.play()
			.then(() => {
				if (gen !== this.generation) return;
				applyPlaybackRate(audio, this.currentSpeed);
				callbacks.onStatusChange("playing");
			})
			.catch((err) => {
				if (gen !== this.generation) return;
				const msg = err instanceof Error ? err.message : String(err);
				callbacks.onStatusChange("error", `Playback blocked: ${msg}`);
			});
	}

	private prefetchUpcoming(chunks: SpeechChunk[], startIndex: number): void {
		const end = Math.min(chunks.length, startIndex + PREFETCH_AHEAD);
		for (let i = startIndex; i < end; i++) {
			const text = chunks[i]?.text;
			if (!text) continue;
			// Fire-and-forget; errors are surfaced only if/when this chunk actually plays
			this.getOrSynthesize(text).catch(() => {});
		}
	}

	private getCachedBlobUrl(text: string): string | null {
		const key = this.makeCacheKey(text);
		const cached = this.cache.get(key);
		if (!cached) return null;
		// Refresh LRU order
		this.cache.delete(key);
		this.cache.set(key, cached);
		return cached.blobUrl;
	}

	private async getOrSynthesize(text: string): Promise<string> {
		const cachedUrl = this.getCachedBlobUrl(text);
		if (cachedUrl) return cachedUrl;

		const key = this.makeCacheKey(text);
		const existingPromise = this.inFlight.get(key);
		if (existingPromise) {
			return existingPromise;
		}

		const promise = this.synthesizeFromGemini(text)
			.then((blobUrl) => {
				this.putCache(key, blobUrl);
				return blobUrl;
			})
			.finally(() => {
				this.inFlight.delete(key);
			});

		this.inFlight.set(key, promise);
		return promise;
	}

	private async synthesizeFromGemini(text: string): Promise<string> {
		const settings = this.getSettings();
		const apiKey = settings.geminiApiKey.trim();
		if (!apiKey) {
			throw new Error("Missing Gemini API key. Add it in Settings → Read Aloud.");
		}

		const model = this.resolveModelName(settings);
		const voiceName = settings.geminiVoice || "Kore";
		const stylePrompt = settings.geminiStylePrompt.trim();
		const promptText = stylePrompt ? `${stylePrompt}:\n\n${text}` : text;

		const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
			model
		)}:generateContent`;

		const response = await requestUrl({
			url,
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-goog-api-key": apiKey
			},
			body: JSON.stringify({
				contents: [
					{
						parts: [{ text: promptText }]
					}
				],
				generationConfig: {
					responseModalities: ["AUDIO"],
					speechConfig: {
						voiceConfig: {
							prebuiltVoiceConfig: {
								voiceName
							}
						}
					}
				}
			}),
			throw: false
		});

		if (response.status < 200 || response.status >= 300) {
			let detail = `HTTP ${response.status}`;
			try {
				const errJson = response.json as GeminiResponsePayload;
				if (errJson?.error?.message) {
					detail = errJson.error.message;
				}
			} catch {
				// Use status fallback
			}

			if (response.status === 401 || response.status === 403) {
				throw new Error(`Gemini API key rejected (${detail}). Check your key in Settings.`);
			}
			if (response.status === 404) {
				throw new Error(
					`Gemini model "${model}" not found. Try selecting another model in Settings.`
				);
			}
			if (response.status === 429) {
				throw new Error(`Gemini API rate limit reached (${detail}). Pause briefly or switch to Native voice.`);
			}
			throw new Error(`Gemini TTS error: ${detail}`);
		}

		const payload = response.json as GeminiResponsePayload;
		const parts = payload?.candidates?.[0]?.content?.parts ?? [];
		const audioPart = parts.find((p) => p.inlineData?.data);

		if (!audioPart?.inlineData?.data) {
			const finishReason = payload?.candidates?.[0]?.finishReason;
			throw new Error(
				finishReason
					? `Gemini returned no audio (finishReason: ${finishReason}).`
					: "Gemini response did not include audio data."
			);
		}

		const blob = geminiInlineAudioToBlob(
			audioPart.inlineData.data,
			audioPart.inlineData.mimeType
		);
		return URL.createObjectURL(blob);
	}

	private resolveModelName(settings: ReadAloudSettings): string {
		if (settings.geminiModel === "custom" && settings.geminiCustomModel.trim()) {
			return settings.geminiCustomModel.trim();
		}
		return settings.geminiModel === "custom"
			? "gemini-3.8-flash-lite-tts"
			: settings.geminiModel || "gemini-3.8-flash-lite-tts";
	}

	private makeCacheKey(text: string): string {
		const s = this.getSettings();
		return `${this.resolveModelName(s)}|${s.geminiVoice}|${s.geminiStylePrompt}|${text}`;
	}

	private putCache(key: string, blobUrl: string): void {
		this.cache.set(key, { key, blobUrl });
		while (this.cache.size > MAX_CACHE_ENTRIES) {
			const oldestKey = this.cache.keys().next().value as string | undefined;
			if (!oldestKey) break;
			const entry = this.cache.get(oldestKey);
			if (entry) {
				// Avoid revoking the URL currently loaded in the active <audio> element
				if (this.audio && this.audio.src === entry.blobUrl) {
					this.cache.delete(oldestKey);
					this.cache.set(oldestKey, entry);
					break;
				}
				URL.revokeObjectURL(entry.blobUrl);
			}
			this.cache.delete(oldestKey);
		}
	}

	private ensureAudioElement(): HTMLAudioElement {
		if (!this.audio) {
			const el = document.createElement("audio");
			el.preload = "auto";
			el.setAttribute("playsinline", "true");
			el.setAttribute("webkit-playsinline", "true");
			el.className = "read-aloud-hidden-audio";
			document.body.appendChild(el);
			this.audio = el;
		}
		return this.audio;
	}
}

function clampRate(rate: number): number {
	return Math.max(0.5, Math.min(3.0, Number.isFinite(rate) ? rate : 1.0));
}

function applyPlaybackRate(audio: HTMLAudioElement, rate: number): void {
	const extended = audio as HTMLAudioElement & {
		preservesPitch?: boolean;
		webkitPreservesPitch?: boolean;
		mozPreservesPitch?: boolean;
	};
	extended.preservesPitch = true;
	extended.webkitPreservesPitch = true;
	extended.mozPreservesPitch = true;
	audio.defaultPlaybackRate = rate;
	audio.playbackRate = rate;
}
