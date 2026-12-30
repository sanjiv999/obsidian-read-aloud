import { Platform } from "obsidian";
import { ensurePlaybackAudioSession } from "../lockScreenAudio";
import type { ReadAloudSettings, SpeechChunk, TTSEngine, TTSEngineCallbacks } from "../types";
import { resolveVoiceSelection } from "../voiceUtils";

declare global {
	interface Window {
		__readAloudUtterance?: SpeechSynthesisUtterance | null;
	}
}

export function getDeviceNativeVoiceURI(settings: ReadAloudSettings): string {
	const value = Platform.isMobile
		? settings.nativeVoiceURIMobile
		: settings.nativeVoiceURIDesktop;
	return value !== undefined ? value : settings.nativeVoiceURI || "";
}

export function setDeviceNativeVoiceURI(settings: ReadAloudSettings, uri: string): void {
	if (Platform.isMobile) {
		settings.nativeVoiceURIMobile = uri;
	} else {
		settings.nativeVoiceURIDesktop = uri;
	}
}

/**
 * Loads available system/iOS voices reliably, handling the asynchronous
 * `voiceschanged` race condition on iOS Safari / WKWebView with polling retries.
 */
export function loadSystemVoices(timeoutMs = 1200): Promise<SpeechSynthesisVoice[]> {
	return new Promise((resolve) => {
		if (typeof window === "undefined" || !("speechSynthesis" in window)) {
			resolve([]);
			return;
		}

		const synth = window.speechSynthesis;
		const existing = synth.getVoices();
		if (existing && existing.length > 0) {
			resolve(existing);
			return;
		}

		let settled = false;
		let pollTimer: number | null = null;
		let timeoutTimer: number | null = null;

		const finish = () => {
			if (settled) return;
			settled = true;
			if (pollTimer !== null) window.clearInterval(pollTimer);
			if (timeoutTimer !== null) window.clearTimeout(timeoutTimer);
			synth.removeEventListener?.("voiceschanged", onChanged);
			resolve(synth.getVoices() || []);
		};

		const onChanged = () => {
			const voices = synth.getVoices();
			if (voices && voices.length > 0) {
				finish();
			}
		};

		synth.addEventListener?.("voiceschanged", onChanged);
		pollTimer = window.setInterval(() => {
			const voices = synth.getVoices();
			if (voices && voices.length > 0) {
				finish();
			}
		}, 120);
		timeoutTimer = window.setTimeout(finish, timeoutMs);
	});
}

export class WebSpeechEngine implements TTSEngine {
	readonly id = "native" as const;

	private getSettings: () => ReadAloudSettings;
	private activeUtterance: SpeechSynthesisUtterance | null = null;
	private generation = 0;
	private currentChunks: SpeechChunk[] = [];
	private currentIndex = 0;
	private currentSpeed = 1.0;
	private currentCallbacks: TTSEngineCallbacks | null = null;
	private isPaused = false;
	private isPlaying = false;
	private cachedVoices: SpeechSynthesisVoice[] = [];
	private speakDelayTimer: number | null = null;

	constructor(getSettings: () => ReadAloudSettings) {
		this.getSettings = getSettings;
	}

	prepareOnUserGesture(): void {
		// Note: Do NOT speak a dummy blank utterance here and do NOT run a competing
		// <audio> loop alongside speechSynthesis — both cause iOS WKWebView speech freezes.
		ensurePlaybackAudioSession();
	}

	async refreshVoices(): Promise<SpeechSynthesisVoice[]> {
		this.cachedVoices = await loadSystemVoices(1000);
		return this.cachedVoices;
	}

	async speak(
		chunks: SpeechChunk[],
		index: number,
		speed: number,
		callbacks: TTSEngineCallbacks
	): Promise<void> {
		if (typeof window === "undefined" || !("speechSynthesis" in window)) {
			callbacks.onStatusChange("error", "Native speech synthesis is unavailable on this device.");
			return;
		}

		this.currentChunks = chunks;
		this.currentIndex = index;
		this.currentSpeed = clampRate(speed);
		this.currentCallbacks = callbacks;
		this.isPaused = false;

		const chunk = chunks[index];
		if (!chunk) {
			callbacks.onStatusChange("idle");
			return;
		}

		const gen = ++this.generation;
		const hadActiveSpeech = this.cancelSynth();

		if (this.cachedVoices.length === 0) {
			this.cachedVoices = await loadSystemVoices(700);
		}
		if (gen !== this.generation) return;

		// Crucial iOS WKWebView fix: calling speechSynthesis.speak() synchronously in the
		// same tick after cancel() deadlocks Apple's speech engine. Yield briefly if cancelled.
		this.scheduleSpeakCurrentChunk(gen, hadActiveSpeech ? 110 : 0);
	}

	pause(): void {
		if (!this.isPlaying && !this.isPaused) return;
		this.generation++;
		this.clearPendingSpeakTimer();
		this.isPlaying = false;
		this.isPaused = true;
		this.cancelSynth();
		this.currentCallbacks?.onStatusChange("paused");
	}

	async resume(speed: number): Promise<void> {
		if (!this.isPaused || !this.currentCallbacks) return;
		this.currentSpeed = clampRate(speed);
		this.isPaused = false;
		const gen = ++this.generation;
		const hadActiveSpeech = this.cancelSynth();
		this.scheduleSpeakCurrentChunk(gen, hadActiveSpeech ? 110 : 30);
	}

	setSpeed(speed: number): void {
		const nextSpeed = clampRate(speed);
		if (Math.abs(nextSpeed - this.currentSpeed) < 0.001) return;
		this.currentSpeed = nextSpeed;

		// Web Speech cannot change rate mid-utterance; cleanly restart the short sentence after a tiny yield
		if (this.isPlaying && !this.isPaused && this.currentCallbacks) {
			const gen = ++this.generation;
			this.cancelSynth();
			this.scheduleSpeakCurrentChunk(gen, 110);
		}
	}

	stop(): void {
		this.generation++;
		this.clearPendingSpeakTimer();
		this.isPlaying = false;
		this.isPaused = false;
		this.currentCallbacks = null;
		this.cancelSynth();
	}

	destroy(): void {
		this.stop();
	}

	async testVoice(sampleText: string, speed: number): Promise<void> {
		this.prepareOnUserGesture();
		this.cachedVoices = await loadSystemVoices(800);
		const hadActive = this.cancelSynth();

		const run = () => {
			const synth = window.speechSynthesis;
			if (synth.paused) {
				try {
					synth.resume();
				} catch {
					// Ignore
				}
			}
			const utterance = new SpeechSynthesisUtterance(sampleText);
			utterance.rate = clampRate(speed);
			const voice = this.resolveSelectedVoice();
			if (voice) {
				utterance.voice = voice;
				utterance.lang = voice.lang;
			}

			this.activeUtterance = utterance;
			window.__readAloudUtterance = utterance;
			utterance.onend = () => {
				if (this.activeUtterance === utterance) {
					this.activeUtterance = null;
					window.__readAloudUtterance = null;
				}
			};
			synth.speak(utterance);
		};

		if (hadActive) {
			window.setTimeout(run, 110);
		} else {
			run();
		}
	}

	private scheduleSpeakCurrentChunk(gen: number, delayMs: number): void {
		this.clearPendingSpeakTimer();
		if (delayMs <= 0) {
			this.speakCurrentChunk(gen);
			return;
		}
		this.speakDelayTimer = window.setTimeout(() => {
			this.speakDelayTimer = null;
			if (gen !== this.generation) return;
			this.speakCurrentChunk(gen);
		}, delayMs);
	}

	private speakCurrentChunk(gen: number): void {
		const chunk = this.currentChunks[this.currentIndex];
		const callbacks = this.currentCallbacks;
		if (!chunk || !callbacks) return;

		const synth = window.speechSynthesis;
		// Unstick iOS WebKit if synth got wedged in paused state
		if (synth.paused) {
			try {
				synth.resume();
			} catch {
				// Ignore
			}
		}

		const utterance = new SpeechSynthesisUtterance(chunk.text);
		utterance.rate = this.currentSpeed;
		utterance.pitch = 1.0;

		const voice = this.resolveSelectedVoice();
		if (voice) {
			utterance.voice = voice;
			utterance.lang = voice.lang;
		}

		// Pin utterance strongly to prevent iOS WebKit mid-sentence GC bug
		this.activeUtterance = utterance;
		window.__readAloudUtterance = utterance;

		utterance.onstart = () => {
			if (gen !== this.generation) return;
			this.isPlaying = true;
			callbacks.onStatusChange("playing");
		};

		utterance.onend = () => {
			if (gen !== this.generation) return;
			this.isPlaying = false;
			if (this.activeUtterance === utterance) {
				this.activeUtterance = null;
				window.__readAloudUtterance = null;
			}
			callbacks.onChunkEnd();
		};

		utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
			if (gen !== this.generation) return;
			if (event.error === "canceled" || event.error === "interrupted") {
				return;
			}
			this.isPlaying = false;
			this.activeUtterance = null;
			window.__readAloudUtterance = null;
			callbacks.onStatusChange(
				"error",
				`Native TTS error (${event.error || "unknown"}). Try tapping Play again or using Gemini TTS.`
			);
		};

		this.isPlaying = true;
		callbacks.onStatusChange("playing");
		synth.speak(utterance);
	}

	private resolveSelectedVoice(): SpeechSynthesisVoice | null {
		const uri = getDeviceNativeVoiceURI(this.getSettings());
		const voices =
			this.cachedVoices.length > 0 ? this.cachedVoices : window.speechSynthesis.getVoices();
		const preferredLang =
			(typeof navigator !== "undefined" && navigator.language) || "en-US";
		return resolveVoiceSelection(voices, uri, preferredLang);
	}

	private clearPendingSpeakTimer(): void {
		if (this.speakDelayTimer !== null) {
			window.clearTimeout(this.speakDelayTimer);
			this.speakDelayTimer = null;
		}
	}

	/**
	 * Cancels active/queued utterances and returns true if speechSynthesis was busy
	 * (indicating iOS needs a short delay before the next speak() call).
	 */
	private cancelSynth(): boolean {
		let wasBusy = false;
		try {
			if (typeof window !== "undefined" && "speechSynthesis" in window) {
				const synth = window.speechSynthesis;
				wasBusy = Boolean(synth.speaking || synth.pending || synth.paused || this.activeUtterance);
				if (wasBusy) {
					synth.cancel();
				}
			}
		} catch {
			// Ignore cancel errors
		}
		this.activeUtterance = null;
		if (typeof window !== "undefined") {
			window.__readAloudUtterance = null;
		}
		return wasBusy;
	}
}

function clampRate(rate: number): number {
	return Math.max(0.5, Math.min(3.0, Number.isFinite(rate) ? rate : 1.0));
}
