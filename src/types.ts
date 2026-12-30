export type TTSEngineType = "native" | "gemini";

export type PlaybackStatus = "idle" | "loading" | "playing" | "paused" | "error";

export interface SpeechChunk {
	/** Zero-based index in the active playback queue */
	index: number;
	/** Clean plain text sent to TTS */
	text: string;
	/** Starting character offset in the original Markdown source */
	sourceStartOffset: number;
	/** Ending character offset in the original Markdown source */
	sourceEndOffset: number;
	/** Zero-based starting line number in the original Markdown source */
	sourceLine: number;
}

export interface PlaybackSnapshot {
	status: PlaybackStatus;
	engine: TTSEngineType;
	noteTitle: string;
	notePath: string | null;
	chunks: SpeechChunk[];
	currentIndex: number;
	speed: number;
	errorMessage: string | null;
}

export interface ReadAloudSettings {
	/** Active TTS engine */
	engine: TTSEngineType;
	/** Remembered playback speed (0.5 - 3.0) */
	speed: number;
	/** Legacy shared voice URI (migrated to per-platform fields) */
	nativeVoiceURI: string;
	/** Native Web Speech voice URI on Desktop ("" = System Default, "__auto_best__" = Auto Best) */
	nativeVoiceURIDesktop: string;
	/** Native Web Speech voice URI on Mobile/iOS ("" = System Default, "__auto_best__" = Auto Best) */
	nativeVoiceURIMobile: string;
	/** Gemini API key (Google AI Studio) */
	geminiApiKey: string;
	/** Gemini TTS model name */
	geminiModel: string;
	/** Optional custom model override if user selects "custom" */
	geminiCustomModel: string;
	/** Gemini prebuilt voice name */
	geminiVoice: string;
	/** Optional style/tone hint for Gemini TTS (e.g., "Read naturally and clearly") */
	geminiStylePrompt: string;
	/** Skip fenced code blocks when reading */
	skipCodeBlocks: boolean;
	/** Skip bare URLs when reading */
	skipUrls: boolean;
	/** Keep silent audio stream alive to preserve iOS lock-screen background playback */
	keepAliveOnLockScreen: boolean;
	/** Automatically start from cursor when clicking Play on an open note */
	startFromCursorByDefault: boolean;
	/** Remember last reading position per note path across pauses/reopens */
	rememberPositionPerNote: boolean;
	/** Map of note path -> last read sourceLine (persisted, bounded to recent 50 notes) */
	savedPositions: Record<string, number>;
}

export const GEMINI_MODELS: Array<{ id: string; label: string }> = [
	{
		id: "gemini-3.8-flash-lite-tts",
		label: "Gemini 3.8 Flash-Lite TTS (Fast & economical — recommended)"
	},
	{
		id: "gemini-3.8-flash-tts",
		label: "Gemini 3.8 Flash TTS (Studio-grade expressiveness)"
	},
	{
		id: "custom",
		label: "Custom model ID..."
	}
];

export const GEMINI_VOICES: Array<{ name: string; vibe: string }> = [
	{ name: "Kore", vibe: "Firm & clear" },
	{ name: "Puck", vibe: "Upbeat & friendly" },
	{ name: "Aoede", vibe: "Breezy & warm" },
	{ name: "Zephyr", vibe: "Bright & crisp" },
	{ name: "Charon", vibe: "Informative & calm" },
	{ name: "Fenrir", vibe: "Excitable & resonant" },
	{ name: "Leda", vibe: "Youthful & light" },
	{ name: "Orus", vibe: "Deep & composed" },
	{ name: "Callirrhoe", vibe: "Easygoing & natural" },
	{ name: "Enceladus", vibe: "Breathy & relaxed" },
	{ name: "Iapetus", vibe: "Clear & steady" },
	{ name: "Sulafat", vibe: "Warm & expressive" }
];

export const SPEED_PRESETS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5];

export const DEFAULT_SETTINGS: ReadAloudSettings = {
	engine: "native",
	speed: 1.0,
	nativeVoiceURI: "",
	nativeVoiceURIDesktop: "",
	nativeVoiceURIMobile: "",
	geminiApiKey: "",
	geminiModel: "gemini-3.8-flash-lite-tts",
	geminiCustomModel: "",
	geminiVoice: "Kore",
	geminiStylePrompt: "",
	skipCodeBlocks: true,
	skipUrls: true,
	keepAliveOnLockScreen: true,
	startFromCursorByDefault: true,
	rememberPositionPerNote: true,
	savedPositions: {}
};

export interface TTSEngineCallbacks {
	onStatusChange: (status: PlaybackStatus, errorMessage?: string) => void;
	onChunkEnd: () => void;
	onProgress?: (currentTime: number, duration: number, rate: number) => void;
}

export interface TTSEngine {
	readonly id: TTSEngineType;
	/** Called synchronously on a user gesture before playback starts (important for iOS) */
	prepareOnUserGesture(): void;
	/** Speak chunk at index from the queue */
	speak(chunks: SpeechChunk[], index: number, speed: number, callbacks: TTSEngineCallbacks): Promise<void>;
	/** Pause current playback */
	pause(): void;
	/** Resume paused playback */
	resume(speed: number): Promise<void>;
	/** Update playback speed immediately */
	setSpeed(speed: number): void;
	/** Stop playback and release active audio (keeps persistent elements ready) */
	stop(): void;
	/** Full cleanup when plugin unloads */
	destroy(): void;
}
