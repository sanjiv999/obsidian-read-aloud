import { Editor, MarkdownView, Menu, Notice, Plugin } from "obsidian";
import { GeminiTTSEngine } from "./engines/geminiTts";
import { WebSpeechEngine } from "./engines/webSpeech";
import { LockScreenAudioManager } from "./lockScreenAudio";
import { buildSpeechChunks, findChunkIndexForCursor } from "./markdownCleaner";
import { FloatingPlayerBar, formatSpeed, roundSpeed } from "./playerBar";
import { ReadAloudSettingTab } from "./settings";
import {
	DEFAULT_SETTINGS,
	PlaybackSnapshot,
	PlaybackStatus,
	ReadAloudSettings,
	SpeechChunk,
	TTSEngine,
	TTSEngineType
} from "./types";

const MAX_SAVED_POSITIONS = 50;

export default class ReadAloudPlugin extends Plugin {
	settings: ReadAloudSettings = { ...DEFAULT_SETTINGS };
	lockScreen!: LockScreenAudioManager;

	private nativeEngine!: WebSpeechEngine;
	private geminiEngine!: GeminiTTSEngine;
	private playerBar!: FloatingPlayerBar;

	private state: PlaybackSnapshot = {
		status: "idle",
		engine: "native",
		noteTitle: "",
		notePath: null,
		chunks: [],
		currentIndex: 0,
		speed: 1.0,
		errorMessage: null
	};

	/** Raw markdown source currently being read (enables seamless engine switching mid-note) */
	private activeSourceMarkdown = "";
	private activeBaseOffset = 0;
	private activeBaseLine = 0;
	private lastCursorAnchorLine: number | null = null;
	private savePosTimer: number | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.state.engine = this.settings.engine;
		this.state.speed = this.settings.speed;

		this.lockScreen = new LockScreenAudioManager();
		this.lockScreen.setKeepAliveEnabled(this.settings.keepAliveOnLockScreen);

		this.nativeEngine = new WebSpeechEngine(() => this.settings);
		this.geminiEngine = new GeminiTTSEngine(() => this.settings);

		this.playerBar = new FloatingPlayerBar({
			onTogglePlayPause: () => this.togglePlayPauseFromPlayer(),
			onStop: () => this.stopPlayback(),
			onPrev: () => this.skipChunk(-1),
			onNext: () => this.skipChunk(1),
			onSeekChunk: (index) => this.jumpToChunk(index),
			onSpeedChange: (speed) => {
				void this.setSpeed(speed);
			},
			onSwitchEngine: (engine) => {
				void this.switchEngine(engine);
			},
			onJumpToCurrentLine: () => this.scrollToCurrentChunkInEditor(),
			onOpenSettings: () => this.openPluginSettings()
		});

		this.lockScreen.registerHandlers({
			onPlay: () => {
				void this.resumeOrStart();
			},
			onPause: () => this.pausePlayback(),
			onStop: () => this.stopPlayback(),
			onPrev: () => this.skipChunk(-1),
			onNext: () => this.skipChunk(1),
			onSeekRelative: (deltaSec) => {
				if (this.state.engine === "gemini") {
					this.geminiEngine.seekRelative(deltaSec);
				} else {
					this.skipChunk(deltaSec >= 0 ? 1 : -1);
				}
			}
		});

		// Ribbon button (works on both desktop sidebar and mobile drawer/toolbar)
		this.addRibbonIcon("headphones", "Read Aloud: Play / Pause", () => {
			void this.handleSmartPlayPause();
		});

		// Command Palette & Mobile Quick Action commands
		this.addCommand({
			id: "play-pause-smart",
			name: "Play / Pause (from cursor or selection)",
			icon: "headphones",
			callback: () => {
				void this.handleSmartPlayPause();
			}
		});

		this.addCommand({
			id: "read-from-cursor",
			name: "Read from cursor",
			icon: "play",
			editorCallback: (editor: Editor, view: MarkdownView) => {
				void this.startFromMarkdownView(view, "cursor", editor);
			}
		});

		this.addCommand({
			id: "read-from-top",
			name: "Read entire note from top",
			icon: "list-start",
			callback: () => {
				const view = this.getActiveMarkdownView();
				if (!view) {
					new Notice("Open a Markdown note to read aloud.");
					return;
				}
				void this.startFromMarkdownView(view, "top");
			}
		});

		this.addCommand({
			id: "read-selection",
			name: "Read selected text",
			icon: "text-select",
			editorCallback: (editor: Editor, view: MarkdownView) => {
				const selection = editor.getSelection();
				if (!selection.trim()) {
					new Notice("Select some text first, or use 'Read from cursor'.");
					return;
				}
				void this.startFromMarkdownView(view, "selection", editor);
			}
		});

		this.addCommand({
			id: "stop-reading",
			name: "Stop reading",
			icon: "square",
			callback: () => this.stopPlayback()
		});

		this.addCommand({
			id: "next-chunk",
			name: "Next sentence / paragraph",
			icon: "skip-forward",
			callback: () => this.skipChunk(1)
		});

		this.addCommand({
			id: "prev-chunk",
			name: "Previous sentence / paragraph",
			icon: "skip-back",
			callback: () => this.skipChunk(-1)
		});

		this.addCommand({
			id: "speed-up",
			name: "Increase speed (+0.25×)",
			icon: "fast-forward",
			callback: () => {
				void this.adjustSpeed(0.25);
			}
		});

		this.addCommand({
			id: "slow-down",
			name: "Decrease speed (−0.25×)",
			icon: "rewind",
			callback: () => {
				void this.adjustSpeed(-0.25);
			}
		});

		this.addCommand({
			id: "toggle-engine",
			name: "Switch engine (Native / Gemini AI)",
			icon: "sparkles",
			callback: () => {
				const next: TTSEngineType = this.settings.engine === "gemini" ? "native" : "gemini";
				void this.switchEngine(next);
			}
		});

		// Editor right-click / long-press context menu
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu: Menu, editor: Editor, view: MarkdownView) => {
				const hasSelection = editor.getSelection().trim().length > 0;
				menu.addItem((item) => {
					item.setTitle(hasSelection ? "Read selection aloud" : "Read aloud from here")
						.setIcon("headphones")
						.onClick(() => {
							void this.startFromMarkdownView(
								view,
								hasSelection ? "selection" : "cursor",
								editor
							);
						});
				});
			})
		);

		// Persist reading position immediately when screen locks or app backgrounds.
		// For Native Web Speech, cleanly pause on lock so iOS doesn't silently kill speech
		// and leave the player frozen in "playing" state upon unlock.
		this.registerDomEvent(document, "visibilitychange", () => {
			if (document.visibilityState === "hidden") {
				void this.flushSavedPositionNow();
				if (this.settings.engine === "native" && this.state.status === "playing") {
					this.pausePlayback();
				}
			}
		});

		this.addSettingTab(new ReadAloudSettingTab(this.app, this));
	}

	onunload(): void {
		if (this.savePosTimer !== null) {
			window.clearTimeout(this.savePosTimer);
			this.savePosTimer = null;
		}
		this.nativeEngine?.destroy();
		this.geminiEngine?.destroy();
		this.lockScreen?.destroy();
		this.playerBar?.destroy();
	}

	async loadSettings(): Promise<void> {
		const loaded = (await this.loadData()) as Partial<ReadAloudSettings> | null;
		this.settings = {
			...DEFAULT_SETTINGS,
			...(loaded || {}),
			savedPositions: { ...(loaded?.savedPositions || {}) }
		};
		// Migrate legacy single nativeVoiceURI to desktop/mobile fields if unset
		if (loaded?.nativeVoiceURI) {
			if (loaded.nativeVoiceURIDesktop === undefined) {
				this.settings.nativeVoiceURIDesktop = loaded.nativeVoiceURI;
			}
			if (loaded.nativeVoiceURIMobile === undefined) {
				this.settings.nativeVoiceURIMobile = loaded.nativeVoiceURI;
			}
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	async setSpeed(nextSpeed: number): Promise<void> {
		const rounded = roundSpeed(nextSpeed);
		this.settings.speed = rounded;
		this.state.speed = rounded;
		this.getActiveEngine().setSpeed(rounded);
		this.updateMediaSession();
		this.renderPlayer();
		await this.saveSettings();
	}

	async adjustSpeed(delta: number): Promise<void> {
		const next = roundSpeed(this.settings.speed + delta);
		await this.setSpeed(next);
		new Notice(`Read Aloud speed: ${formatSpeed(next)}`, 1500);
	}

	async switchEngine(target: TTSEngineType): Promise<void> {
		const wasActive =
			this.state.chunks.length > 0 &&
			(this.state.status === "playing" ||
				this.state.status === "paused" ||
				this.state.status === "loading" ||
				this.state.status === "error");
		const shouldContinuePlaying =
			this.state.status === "playing" ||
			this.state.status === "loading" ||
			this.state.status === "error";

		const currentChunk = this.state.chunks[this.state.currentIndex];
		const anchorOffset = currentChunk?.sourceStartOffset ?? 0;
		const anchorLine = currentChunk?.sourceLine ?? 0;

		this.getActiveEngine().stop();
		this.settings.engine = target;
		this.state.engine = target;
		this.state.errorMessage = null;
		await this.saveSettings();

		if (!wasActive || !this.activeSourceMarkdown) {
			new Notice(
				`Read Aloud engine: ${target === "gemini" ? "Gemini AI TTS" : "Native (iOS / System)"}`,
				2000
			);
			return;
		}

		// Re-chunk for the new engine's ideal chunk size and keep the exact reading position
		const rebuilt = this.buildChunksForEngine(
			this.activeSourceMarkdown,
			target,
			this.activeBaseOffset,
			this.activeBaseLine
		);
		if (rebuilt.length === 0) {
			this.stopPlayback();
			return;
		}

		this.state.chunks = rebuilt;
		this.state.currentIndex = findChunkIndexForCursor(rebuilt, anchorOffset, anchorLine);

		if (shouldContinuePlaying) {
			this.primeAudioOnGesture();
			await this.playCurrentChunk();
		} else {
			this.state.status = "paused";
			this.updateMediaSession();
			this.renderPlayer();
		}
	}

	async testNativeVoice(): Promise<void> {
		this.lockScreen.pauseKeepAlive();
		await this.nativeEngine.testVoice(
			"Hello! This is your device's native voice reading from Obsidian.",
			this.settings.speed
		);
	}

	async testGeminiVoice(): Promise<void> {
		this.lockScreen.startKeepAliveOnUserGesture();
		try {
			await this.geminiEngine.testVoice(
				"Hello! This is Gemini text to speech reading smoothly from Obsidian.",
				this.settings.speed
			);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(msg, 6000);
		}
	}

	private async handleSmartPlayPause(): Promise<void> {
		if (this.state.status === "playing" || this.state.status === "loading") {
			this.pausePlayback();
			return;
		}

		const view = this.getActiveMarkdownView();

		// If paused on the exact same note, resume ONLY if user hasn't selected new text
		// and hasn't intentionally moved their cursor to a different line.
		if (
			this.state.status === "paused" &&
			this.state.chunks.length > 0 &&
			(!view || view.file?.path === this.state.notePath)
		) {
			const hasNewSelection = (view?.editor?.getSelection().trim().length ?? 0) > 0;
			const currentLine = view?.editor?.getCursor()?.line ?? null;
			const cursorMoved =
				this.settings.startFromCursorByDefault &&
				currentLine !== null &&
				this.lastCursorAnchorLine !== null &&
				currentLine !== this.lastCursorAnchorLine;

			if (!hasNewSelection && !cursorMoved) {
				await this.resumePlayback();
				return;
			}
		}

		if (!view) {
			if (this.state.status === "paused" && this.state.chunks.length > 0) {
				await this.resumePlayback();
				return;
			}
			new Notice("Open a Markdown note to read aloud.");
			return;
		}

		const mode = this.settings.startFromCursorByDefault ? "smart" : "top";
		await this.startFromMarkdownView(view, mode);
	}

	private togglePlayPauseFromPlayer(): void {
		if (this.state.status === "playing" || this.state.status === "loading") {
			this.pausePlayback();
		} else if (this.state.status === "paused") {
			void this.handleSmartPlayPause();
		} else if (this.state.chunks.length > 0) {
			this.primeAudioOnGesture();
			void this.playCurrentChunk();
		}
	}

	private async resumeOrStart(): Promise<void> {
		if (this.state.status === "paused" && this.state.chunks.length > 0) {
			await this.resumePlayback();
		} else {
			await this.handleSmartPlayPause();
		}
	}

	private async startFromMarkdownView(
		view: MarkdownView,
		mode: "smart" | "cursor" | "top" | "selection",
		explicitEditor?: Editor
	): Promise<void> {
		// Must prime audio synchronously before any await for iOS WKWebView lock-screen blessing
		this.primeAudioOnGesture();

		const editor = explicitEditor ?? view.editor;
		const file = view.file;
		const noteTitle = file?.basename ?? "Untitled Note";
		const notePath = file?.path ?? null;

		const selectedText = editor?.getSelection() ?? "";
		const useSelection = mode === "selection" || (mode === "smart" && selectedText.trim().length > 0);

		let sourceText = "";
		let baseOffset = 0;
		let baseLine = 0;

		if (useSelection && editor) {
			sourceText = selectedText;
			const from = editor.getCursor("from");
			baseOffset = editor.posToOffset(from);
			baseLine = from.line;
		} else {
			sourceText = editor ? editor.getValue() : file ? await this.app.vault.cachedRead(file) : "";
		}

		const chunks = this.buildChunksForEngine(
			sourceText,
			this.settings.engine,
			baseOffset,
			baseLine
		);

		if (chunks.length === 0) {
			new Notice("No readable text found in this note.");
			return;
		}

		// Determine start chunk index
		let startIndex = 0;
		if (!useSelection) {
			if (mode === "cursor" && editor) {
				const cursor = editor.getCursor();
				const cursorOffset = editor.posToOffset(cursor);
				startIndex = findChunkIndexForCursor(chunks, cursorOffset, cursor.line);
			} else if (mode === "smart") {
				const cursor = editor?.getCursor();
				const cursorOffset = cursor && editor ? editor.posToOffset(cursor) : 0;
				const cursorLine = cursor?.line ?? 0;

				// If cursor is actively placed past line 0, honor cursor position
				if (cursor && (cursorLine > 0 || cursor.ch > 0)) {
					startIndex = findChunkIndexForCursor(chunks, cursorOffset, cursorLine);
				} else if (
					this.settings.rememberPositionPerNote &&
					notePath &&
					this.settings.savedPositions[notePath] !== undefined
				) {
					const savedLine = this.settings.savedPositions[notePath];
					const restoredIndex = findChunkIndexForCursor(chunks, -1, savedLine);
					if (restoredIndex > 0 && restoredIndex < chunks.length) {
						startIndex = restoredIndex;
						new Notice(`Resuming from part ${restoredIndex + 1} of ${chunks.length}`, 2000);
					}
				}
			}
		}

		this.getActiveEngine().stop();

		this.activeSourceMarkdown = sourceText;
		this.activeBaseOffset = baseOffset;
		this.activeBaseLine = baseLine;
		this.lastCursorAnchorLine = editor?.getCursor()?.line ?? null;

		this.state = {
			status: "loading",
			engine: this.settings.engine,
			noteTitle,
			notePath,
			chunks,
			currentIndex: startIndex,
			speed: this.settings.speed,
			errorMessage: null
		};

		await this.playCurrentChunk();
	}

	private async playCurrentChunk(): Promise<void> {
		const chunk = this.state.chunks[this.state.currentIndex];
		if (!chunk) {
			this.finishNote();
			return;
		}

		this.state.errorMessage = null;
		this.recordCurrentPosition(chunk.sourceLine);
		this.updateMediaSession();
		this.renderPlayer();

		const engine = this.getActiveEngine();
		await engine.speak(this.state.chunks, this.state.currentIndex, this.state.speed, {
			onStatusChange: (status: PlaybackStatus, errorMessage?: string) => {
				this.state.status = status;
				this.state.errorMessage = errorMessage ?? null;

				if (status === "playing") {
					// Stop silent keep-alive once real speech audio is playing so two
					// <audio> elements never compete on iOS WKWebView.
					this.lockScreen.pauseKeepAlive();
					this.lockScreen.updatePlaybackState("playing");
				} else if (status === "loading" && this.settings.engine === "gemini") {
					// Bridge brief network fetch gaps on iOS lock screen
					this.lockScreen.startKeepAliveOnUserGesture();
				} else if (status === "paused") {
					this.lockScreen.pauseKeepAlive();
					this.lockScreen.updatePlaybackState("paused");
				} else if (status === "error") {
					this.lockScreen.pauseKeepAlive();
					this.lockScreen.updatePlaybackState("paused");
				}

				this.renderPlayer();
			},
			onChunkEnd: () => {
				if (this.state.currentIndex + 1 < this.state.chunks.length) {
					this.state.currentIndex++;
					void this.playCurrentChunk();
				} else {
					this.finishNote();
				}
			},
			onProgress: (currentTime: number, duration: number, rate: number) => {
				this.lockScreen.updatePositionState(duration, currentTime, rate);
			}
		});
	}

	private pausePlayback(): void {
		if (this.state.status !== "playing" && this.state.status !== "loading") return;
		this.getActiveEngine().pause();
		this.lockScreen.pauseKeepAlive();
		this.lockScreen.updatePlaybackState("paused");
		this.state.status = "paused";
		void this.flushSavedPositionNow();
		this.renderPlayer();
	}

	private async resumePlayback(): Promise<void> {
		if (this.state.chunks.length === 0) return;
		this.primeAudioOnGesture();
		this.state.errorMessage = null;
		await this.getActiveEngine().resume(this.state.speed);
		this.updateMediaSession();
		this.renderPlayer();
	}

	private skipChunk(delta: number): void {
		if (this.state.chunks.length === 0) return;
		const nextIndex = Math.max(
			0,
			Math.min(this.state.chunks.length - 1, this.state.currentIndex + delta)
		);
		this.jumpToChunk(nextIndex);
	}

	private jumpToChunk(index: number): void {
		if (index < 0 || index >= this.state.chunks.length) return;
		this.primeAudioOnGesture();
		this.state.currentIndex = index;
		void this.playCurrentChunk();
	}

	private stopPlayback(): void {
		this.getActiveEngine().stop();
		this.lockScreen.clearMediaSession();
		void this.flushSavedPositionNow();

		this.state = {
			status: "idle",
			engine: this.settings.engine,
			noteTitle: "",
			notePath: null,
			chunks: [],
			currentIndex: 0,
			speed: this.settings.speed,
			errorMessage: null
		};
		this.playerBar.hide();
	}

	private finishNote(): void {
		// Clear saved position for this note since the user finished reading it
		if (this.state.notePath && this.settings.savedPositions[this.state.notePath] !== undefined) {
			delete this.settings.savedPositions[this.state.notePath];
			void this.saveSettings();
		}
		this.getActiveEngine().stop();
		this.lockScreen.clearMediaSession();
		this.state.status = "idle";
		this.state.chunks = [];
		this.state.currentIndex = 0;
		this.playerBar.hide();
		new Notice("Finished reading note.", 2000);
	}

	private scrollToCurrentChunkInEditor(): void {
		const chunk = this.state.chunks[this.state.currentIndex];
		if (!chunk) return;
		const view = this.getActiveMarkdownView();
		if (!view || (this.state.notePath && view.file?.path !== this.state.notePath)) {
			return;
		}
		const editor = view.editor;
		if (!editor) return;

		const line = Math.max(0, Math.min(editor.lineCount() - 1, chunk.sourceLine));
		// Scroll cleanly into center without forcing mobile keyboard focus
		editor.scrollIntoView(
			{
				from: { line, ch: 0 },
				to: { line, ch: 0 }
			},
			true
		);
	}

	private openPluginSettings(): void {
		const settingManager = (
			this.app as unknown as {
				setting?: { open: () => void; openTabById: (id: string) => void };
			}
		).setting;
		if (settingManager) {
			settingManager.open();
			settingManager.openTabById(this.manifest.id);
		}
	}

	private buildChunksForEngine(
		markdown: string,
		engine: TTSEngineType,
		baseOffset: number,
		baseLine: number
	): SpeechChunk[] {
		return buildSpeechChunks(markdown, {
			skipCodeBlocks: this.settings.skipCodeBlocks,
			skipUrls: this.settings.skipUrls,
			// Short sentence chunks for Native (fast speed change & iOS GC safety);
			// rich paragraph chunks for Gemini (natural prosody & fewer lock-screen transitions)
			maxChunkChars: engine === "gemini" ? 1100 : 240,
			baseOffset,
			baseLine
		});
	}

	private primeAudioOnGesture(): void {
		// Only run silent <audio> bridge for Gemini TTS; never run a competing <audio>
		// element during Native speechSynthesis on iOS (causes speech stalls).
		if (this.settings.engine === "gemini") {
			this.lockScreen.startKeepAliveOnUserGesture();
		} else {
			this.lockScreen.pauseKeepAlive();
		}
		this.getActiveEngine().prepareOnUserGesture();
	}

	private getActiveEngine(): TTSEngine {
		return this.settings.engine === "gemini" ? this.geminiEngine : this.nativeEngine;
	}

	private getActiveMarkdownView(): MarkdownView | null {
		return this.app.workspace.getActiveViewOfType(MarkdownView);
	}

	private updateMediaSession(): void {
		this.lockScreen.updateMetadata(
			this.state.noteTitle,
			this.state.engine,
			this.state.currentIndex,
			this.state.chunks.length,
			this.state.speed
		);
	}

	private renderPlayer(): void {
		this.playerBar.render({ ...this.state });
	}

	private recordCurrentPosition(sourceLine: number): void {
		if (!this.settings.rememberPositionPerNote || !this.state.notePath) return;
		this.settings.savedPositions[this.state.notePath] = sourceLine;

		// Keep savedPositions bounded to the 50 most recent notes
		const keys = Object.keys(this.settings.savedPositions);
		if (keys.length > MAX_SAVED_POSITIONS) {
			delete this.settings.savedPositions[keys[0]];
		}

		// Debounce disk writes during rapid chunking
		if (this.savePosTimer !== null) {
			window.clearTimeout(this.savePosTimer);
		}
		this.savePosTimer = window.setTimeout(() => {
			this.savePosTimer = null;
			void this.saveSettings();
		}, 2000);
	}

	private async flushSavedPositionNow(): Promise<void> {
		if (this.savePosTimer !== null) {
			window.clearTimeout(this.savePosTimer);
			this.savePosTimer = null;
			await this.saveSettings();
		}
	}
}
