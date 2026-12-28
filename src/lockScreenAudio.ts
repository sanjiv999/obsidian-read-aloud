import type { TTSEngineType } from "./types";

export interface MediaSessionHandlers {
	onPlay: () => void;
	onPause: () => void;
	onStop: () => void;
	onPrev: () => void;
	onNext: () => void;
	onSeekRelative?: (deltaSeconds: number) => void;
}

/**
 * Configures the iOS/WebKit Audio Session API (iOS 16.4+) to "playback" so audio
 * continues even when the hardware silent/mute switch is engaged.
 */
export function ensurePlaybackAudioSession(): void {
	try {
		const nav = navigator as Navigator & {
			audioSession?: { type: string };
		};
		if (nav.audioSession && nav.audioSession.type !== "playback") {
			nav.audioSession.type = "playback";
		}
	} catch {
		// Silently ignore on browsers/platforms without navigator.audioSession
	}
}

/**
 * Generates a valid, tiny, 2-second silent mono 8 kHz 16-bit PCM WAV Blob URL in memory.
 * Playing this silently in a loop on a persistent <audio> element prevents iOS WKWebView
 * from dropping the background audio session during brief gaps between TTS chunks.
 */
export function createSilentLoopWavBlobUrl(durationSeconds = 2): string {
	const sampleRate = 8000;
	const numSamples = sampleRate * durationSeconds;
	const dataSize = numSamples * 2; // 16-bit mono
	const buffer = new ArrayBuffer(44 + dataSize);
	const view = new DataView(buffer);

	writeAscii(view, 0, "RIFF");
	view.setUint32(4, 36 + dataSize, true);
	writeAscii(view, 8, "WAVE");
	writeAscii(view, 12, "fmt ");
	view.setUint32(16, 16, true); // PCM chunk size
	view.setUint16(20, 1, true); // PCM format
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true); // byte rate
	view.setUint16(32, 2, true); // block align
	view.setUint16(34, 16, true); // bits per sample
	writeAscii(view, 36, "data");
	view.setUint32(40, dataSize, true);
	// Data bytes remain 0 (pure digital silence)

	const blob = new Blob([buffer], { type: "audio/wav" });
	return URL.createObjectURL(blob);
}

/**
 * Decodes base64 audio returned by Gemini TTS and guarantees a playable Blob (audio/wav or audio/mpeg).
 * If Gemini returns raw headerless PCM (audio/L16 or audio/pcm), wraps it in a standard 44-byte WAV header.
 */
export function geminiInlineAudioToBlob(base64Data: string, mimeType: string | undefined): Blob {
	const bytes = base64ToUint8Array(base64Data);
	const normalizedMime = (mimeType || "audio/wav").toLowerCase();

	// Already a container format (WAV, MP3, OGG, AAC, MP4/M4A)
	if (
		normalizedMime.includes("wav") ||
		normalizedMime.includes("mpeg") ||
		normalizedMime.includes("mp3") ||
		normalizedMime.includes("ogg") ||
		normalizedMime.includes("aac") ||
		normalizedMime.includes("mp4")
	) {
		return new Blob([bytes.buffer as ArrayBuffer], { type: normalizedMime.split(";")[0] });
	}

	// Raw Linear PCM (e.g. "audio/L16;codec=pcm;rate=24000" or "audio/pcm;rate=24000")
	const rateMatch = normalizedMime.match(/rate=(\d+)/);
	const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
	const channelsMatch = normalizedMime.match(/channels=(\d+)/);
	const numChannels = channelsMatch ? parseInt(channelsMatch[1], 10) : 1;

	// If RIFF header is already present despite mimeType, don't double-wrap
	if (
		bytes.length >= 4 &&
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46
	) {
		return new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
	}

	const wavBytes = wrapPcm16AsWav(bytes, sampleRate, numChannels);
	return new Blob([wavBytes.buffer as ArrayBuffer], { type: "audio/wav" });
}

export function wrapPcm16AsWav(
	pcmBytes: Uint8Array,
	sampleRate = 24000,
	numChannels = 1
): Uint8Array {
	const bitsPerSample = 16;
	const blockAlign = (numChannels * bitsPerSample) / 8;
	const byteRate = sampleRate * blockAlign;
	const dataSize = pcmBytes.byteLength;

	const out = new Uint8Array(44 + dataSize);
	const view = new DataView(out.buffer);

	writeAscii(view, 0, "RIFF");
	view.setUint32(4, 36 + dataSize, true);
	writeAscii(view, 8, "WAVE");
	writeAscii(view, 12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, numChannels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, byteRate, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, bitsPerSample, true);
	writeAscii(view, 36, "data");
	view.setUint32(40, dataSize, true);

	out.set(pcmBytes, 44);
	return out;
}

export function base64ToUint8Array(base64: string): Uint8Array {
	const cleaned = base64.replace(/\s+/g, "");
	const binary = atob(cleaned);
	const len = binary.length;
	const bytes = new Uint8Array(len);
	for (let i = 0; i < len; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function writeAscii(view: DataView, offset: number, text: string): void {
	for (let i = 0; i < text.length; i++) {
		view.setUint8(offset + i, text.charCodeAt(i));
	}
}

/**
 * Manages the silent keep-alive audio track and OS Lock Screen / Control Center
 * Media Session metadata and remote transport buttons.
 */
export class LockScreenAudioManager {
	private keepAliveAudio: HTMLAudioElement | null = null;
	private keepAliveUrl: string | null = null;
	private artworkDataUrl: string | null = null;
	private enabled = true;

	constructor() {
		this.artworkDataUrl = this.generateArtworkDataUrl();
	}

	setKeepAliveEnabled(enabled: boolean): void {
		this.enabled = enabled;
		if (!enabled) {
			this.pauseKeepAlive();
		}
	}

	/**
	 * Call synchronously inside a user tap/click handler so iOS WKWebView blesses
	 * the persistent keep-alive <audio> element for background playback.
	 */
	startKeepAliveOnUserGesture(): void {
		ensurePlaybackAudioSession();
		if (!this.enabled) return;

		const audio = this.ensureKeepAliveElement();
		if (audio.paused) {
			audio.play().catch(() => {
				// Best-effort; some desktop sandboxes ignore until media starts
			});
		}
	}

	pauseKeepAlive(): void {
		if (this.keepAliveAudio && !this.keepAliveAudio.paused) {
			this.keepAliveAudio.pause();
		}
	}

	registerHandlers(handlers: MediaSessionHandlers): void {
		if (!("mediaSession" in navigator)) return;
		const ms = navigator.mediaSession;

		const safeSet = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
			try {
				ms.setActionHandler(action, fn);
			} catch {
				// Not every platform supports every MediaSessionAction
			}
		};

		safeSet("play", () => handlers.onPlay());
		safeSet("pause", () => handlers.onPause());
		safeSet("stop", () => handlers.onStop());
		safeSet("previoustrack", () => handlers.onPrev());
		safeSet("nexttrack", () => handlers.onNext());
		safeSet("seekbackward", (details) => {
			if (handlers.onSeekRelative) {
				handlers.onSeekRelative(-(details.seekOffset || 10));
			} else {
				handlers.onPrev();
			}
		});
		safeSet("seekforward", (details) => {
			if (handlers.onSeekRelative) {
				handlers.onSeekRelative(details.seekOffset || 10);
			} else {
				handlers.onNext();
			}
		});
	}

	updateMetadata(
		noteTitle: string,
		engine: TTSEngineType,
		chunkIndex: number,
		totalChunks: number,
		speed: number
	): void {
		if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;

		const engineLabel = engine === "gemini" ? "Gemini TTS" : "System Voice";
		const progressLabel = totalChunks > 0 ? `Part ${chunkIndex + 1} of ${totalChunks}` : "Reading";

		try {
			navigator.mediaSession.metadata = new MediaMetadata({
				title: noteTitle || "Obsidian Note",
				artist: `${engineLabel} · ${speed.toFixed(2).replace(/\.00$/, "")}x`,
				album: `Obsidian Read Aloud · ${progressLabel}`,
				artwork: this.artworkDataUrl
					? [{ src: this.artworkDataUrl, sizes: "256x256", type: "image/png" }]
					: []
			});
		} catch {
			// Ignore metadata failures on restricted hosts
		}
	}

	updatePlaybackState(state: MediaSessionPlaybackState): void {
		if (!("mediaSession" in navigator)) return;
		try {
			navigator.mediaSession.playbackState = state;
		} catch {
			// Ignore
		}
	}

	updatePositionState(duration: number, position: number, playbackRate: number): void {
		if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
		if (!Number.isFinite(duration) || duration <= 0) return;

		try {
			navigator.mediaSession.setPositionState({
				duration,
				position: Math.max(0, Math.min(duration, position)),
				playbackRate: Math.max(0.25, playbackRate)
			});
		} catch {
			// Ignore invalid position state errors
		}
	}

	clearMediaSession(): void {
		this.pauseKeepAlive();
		if (!("mediaSession" in navigator)) return;
		try {
			navigator.mediaSession.playbackState = "none";
			navigator.mediaSession.metadata = null;
		} catch {
			// Ignore
		}
	}

	destroy(): void {
		this.clearMediaSession();
		if (this.keepAliveAudio) {
			this.keepAliveAudio.pause();
			this.keepAliveAudio.removeAttribute("src");
			this.keepAliveAudio.remove();
			this.keepAliveAudio = null;
		}
		if (this.keepAliveUrl) {
			URL.revokeObjectURL(this.keepAliveUrl);
			this.keepAliveUrl = null;
		}
	}

	private ensureKeepAliveElement(): HTMLAudioElement {
		if (!this.keepAliveAudio) {
			this.keepAliveUrl = createSilentLoopWavBlobUrl(2);
			const audio = document.createElement("audio");
			audio.src = this.keepAliveUrl;
			audio.loop = true;
			audio.preload = "auto";
			audio.volume = 0.01; // Pure digital zero samples, low volume as extra safety
			audio.setAttribute("playsinline", "true");
			audio.setAttribute("webkit-playsinline", "true");
			audio.className = "read-aloud-hidden-audio";
			document.body.appendChild(audio);
			this.keepAliveAudio = audio;
		}
		return this.keepAliveAudio;
	}

	private generateArtworkDataUrl(): string | null {
		try {
			if (typeof document === "undefined") return null;
			const canvas = document.createElement("canvas");
			canvas.width = 256;
			canvas.height = 256;
			const ctx = canvas.getContext("2d");
			if (!ctx) return null;

			// Obsidian-inspired rich purple gradient card
			const grad = ctx.createLinearGradient(0, 0, 256, 256);
			grad.addColorStop(0, "#7c3aed");
			grad.addColorStop(1, "#4c1d95");
			ctx.fillStyle = grad;
			ctx.fillRect(0, 0, 256, 256);

			// Minimalist speaker + sound waves glyph
			ctx.fillStyle = "#ffffff";
			ctx.beginPath();
			ctx.moveTo(64, 102);
			ctx.lineTo(96, 102);
			ctx.lineTo(138, 66);
			ctx.lineTo(138, 190);
			ctx.lineTo(96, 154);
			ctx.lineTo(64, 154);
			ctx.closePath();
			ctx.fill();

			ctx.strokeStyle = "#ffffff";
			ctx.lineWidth = 12;
			ctx.lineCap = "round";

			ctx.beginPath();
			ctx.arc(146, 128, 28, -Math.PI / 3, Math.PI / 3);
			ctx.stroke();

			ctx.beginPath();
			ctx.arc(146, 128, 54, -Math.PI / 3, Math.PI / 3);
			ctx.stroke();

			return canvas.toDataURL("image/png");
		} catch {
			return null;
		}
	}
}
