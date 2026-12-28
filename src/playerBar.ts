import { setIcon } from "obsidian";
import { PlaybackSnapshot, SPEED_PRESETS, TTSEngineType } from "./types";

export interface PlayerBarCallbacks {
	onTogglePlayPause: () => void;
	onStop: () => void;
	onPrev: () => void;
	onNext: () => void;
	onSeekChunk: (index: number) => void;
	onSpeedChange: (speed: number) => void;
	onSwitchEngine: (engine: TTSEngineType) => void;
	onJumpToCurrentLine: () => void;
	onOpenSettings: () => void;
}

export class FloatingPlayerBar {
	private callbacks: PlayerBarCallbacks;
	private rootEl: HTMLElement | null = null;
	private progressFillEl: HTMLElement | null = null;
	private progressTrackEl: HTMLElement | null = null;
	private engineBtnEl: HTMLButtonElement | null = null;
	private snippetBtnEl: HTMLButtonElement | null = null;
	private counterEl: HTMLElement | null = null;
	private playBtnEl: HTMLButtonElement | null = null;
	private prevBtnEl: HTMLButtonElement | null = null;
	private nextBtnEl: HTMLButtonElement | null = null;
	private speedToggleBtnEl: HTMLButtonElement | null = null;
	private speedDrawerEl: HTMLElement | null = null;
	private speedSliderEl: HTMLInputElement | null = null;
	private speedReadoutEl: HTMLElement | null = null;
	private presetButtons: Map<number, HTMLButtonElement> = new Map();
	private errorRowEl: HTMLElement | null = null;
	private errorTextEl: HTMLElement | null = null;

	private speedDrawerOpen = false;
	private lastSnapshot: PlaybackSnapshot | null = null;

	constructor(callbacks: PlayerBarCallbacks) {
		this.callbacks = callbacks;
	}

	render(snapshot: PlaybackSnapshot): void {
		this.lastSnapshot = snapshot;

		if (snapshot.status === "idle" && snapshot.chunks.length === 0) {
			this.hide();
			return;
		}

		this.ensureMounted();
		if (!this.rootEl) return;

		this.rootEl.classList.remove("is-hidden");
		this.rootEl.dataset.status = snapshot.status;

		// Progress hairline
		const total = snapshot.chunks.length;
		const pct = total > 0 ? ((snapshot.currentIndex + 1) / total) * 100 : 0;
		if (this.progressFillEl) {
			this.progressFillEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
		}

		// Engine switcher badge
		if (this.engineBtnEl) {
			const isGemini = snapshot.engine === "gemini";
			this.engineBtnEl.textContent = isGemini ? "✦ Gemini" : "Native";
			this.engineBtnEl.classList.toggle("is-gemini", isGemini);
			this.engineBtnEl.setAttribute(
				"aria-label",
				`Engine: ${isGemini ? "Gemini AI" : "Native system voice"}. Tap to switch.`
			);
			this.engineBtnEl.title = isGemini
				? "Using Gemini AI voice — click to switch to Native voice"
				: "Using Native system voice — click to switch to Gemini AI";
		}

		// Current chunk snippet (tap to jump to line in editor)
		const currentChunk = snapshot.chunks[snapshot.currentIndex];
		if (this.snippetBtnEl) {
			if (snapshot.status === "loading") {
				this.snippetBtnEl.textContent = currentChunk?.text
					? `Synthesizing… ${currentChunk.text}`
					: "Synthesizing audio…";
			} else if (currentChunk?.text) {
				this.snippetBtnEl.textContent = currentChunk.text;
			} else {
				this.snippetBtnEl.textContent = snapshot.noteTitle || "Read Aloud";
			}
		}

		// Counter
		if (this.counterEl) {
			this.counterEl.textContent = total > 0 ? `${snapshot.currentIndex + 1}/${total}` : "";
		}

		// Play / Pause / Loading icon
		if (this.playBtnEl) {
			this.playBtnEl.empty();
			const isPlayingOrLoading = snapshot.status === "playing" || snapshot.status === "loading";
			if (snapshot.status === "loading") {
				setIcon(this.playBtnEl, "loader-2");
				this.playBtnEl.classList.add("is-loading");
				this.playBtnEl.setAttribute("aria-label", "Loading audio");
			} else {
				this.playBtnEl.classList.remove("is-loading");
				setIcon(this.playBtnEl, snapshot.status === "playing" ? "pause" : "play");
				this.playBtnEl.setAttribute(
					"aria-label",
					snapshot.status === "playing" ? "Pause reading" : "Resume reading"
				);
			}
			this.playBtnEl.setAttribute("aria-pressed", String(isPlayingOrLoading));
		}

		// Prev / Next disabled states
		if (this.prevBtnEl) {
			this.prevBtnEl.disabled = snapshot.currentIndex <= 0;
		}
		if (this.nextBtnEl) {
			this.nextBtnEl.disabled = total === 0 || snapshot.currentIndex >= total - 1;
		}

		// Speed display
		const formattedSpeed = formatSpeed(snapshot.speed);
		if (this.speedToggleBtnEl) {
			this.speedToggleBtnEl.textContent = formattedSpeed;
			this.speedToggleBtnEl.setAttribute("aria-expanded", String(this.speedDrawerOpen));
		}
		if (this.speedReadoutEl) {
			this.speedReadoutEl.textContent = formattedSpeed;
		}
		if (this.speedSliderEl) {
			this.speedSliderEl.value = snapshot.speed.toFixed(2);
		}
		for (const [preset, btn] of this.presetButtons.entries()) {
			const isActive = Math.abs(preset - snapshot.speed) < 0.03;
			btn.classList.toggle("is-active", isActive);
			btn.setAttribute("aria-pressed", String(isActive));
		}

		// Error row
		if (this.errorRowEl && this.errorTextEl) {
			if (snapshot.status === "error" && snapshot.errorMessage) {
				this.errorTextEl.textContent = snapshot.errorMessage;
				this.errorRowEl.classList.remove("is-hidden");
			} else {
				this.errorRowEl.classList.add("is-hidden");
			}
		}
	}

	hide(): void {
		this.speedDrawerOpen = false;
		if (this.speedDrawerEl) {
			this.speedDrawerEl.classList.add("is-hidden");
		}
		if (this.rootEl) {
			this.rootEl.classList.add("is-hidden");
		}
	}

	destroy(): void {
		if (this.rootEl) {
			this.rootEl.remove();
			this.rootEl = null;
		}
		this.presetButtons.clear();
	}

	private ensureMounted(): void {
		if (this.rootEl) return;

		const root = document.createElement("div");
		root.className = "read-aloud-player is-hidden";
		root.setAttribute("role", "region");
		root.setAttribute("aria-label", "Read Aloud Player");

		// 1. Speed drawer (expands smoothly above main bar when toggled)
		const speedDrawer = document.createElement("div");
		speedDrawer.className = "read-aloud-speed-drawer is-hidden";

		const presetsRow = document.createElement("div");
		presetsRow.className = "read-aloud-speed-presets";
		for (const preset of SPEED_PRESETS) {
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "read-aloud-speed-chip";
			btn.textContent = formatSpeed(preset);
			btn.addEventListener("click", () => {
				this.callbacks.onSpeedChange(preset);
			});
			this.presetButtons.set(preset, btn);
			presetsRow.appendChild(btn);
		}
		speedDrawer.appendChild(presetsRow);

		const fineRow = document.createElement("div");
		fineRow.className = "read-aloud-speed-fine";

		const minusBtn = document.createElement("button");
		minusBtn.type = "button";
		minusBtn.className = "read-aloud-icon-btn read-aloud-step-btn";
		minusBtn.setAttribute("aria-label", "Decrease speed");
		setIcon(minusBtn, "minus");
		minusBtn.addEventListener("click", () => {
			const current = this.lastSnapshot?.speed ?? 1.0;
			this.callbacks.onSpeedChange(roundSpeed(current - 0.1));
		});

		const slider = document.createElement("input");
		slider.type = "range";
		slider.className = "read-aloud-speed-slider";
		slider.min = "0.5";
		slider.max = "3.0";
		slider.step = "0.05";
		slider.value = "1.00";
		slider.setAttribute("aria-label", "Reading speed");
		slider.addEventListener("input", () => {
			const val = parseFloat(slider.value);
			if (Number.isFinite(val)) {
				this.callbacks.onSpeedChange(roundSpeed(val));
			}
		});

		const plusBtn = document.createElement("button");
		plusBtn.type = "button";
		plusBtn.className = "read-aloud-icon-btn read-aloud-step-btn";
		plusBtn.setAttribute("aria-label", "Increase speed");
		setIcon(plusBtn, "plus");
		plusBtn.addEventListener("click", () => {
			const current = this.lastSnapshot?.speed ?? 1.0;
			this.callbacks.onSpeedChange(roundSpeed(current + 0.1));
		});

		const readout = document.createElement("span");
		readout.className = "read-aloud-speed-readout";
		readout.textContent = "1x";

		fineRow.append(minusBtn, slider, plusBtn, readout);
		speedDrawer.appendChild(fineRow);
		root.appendChild(speedDrawer);

		// 2. Main floating card
		const card = document.createElement("div");
		card.className = "read-aloud-card";

		// Progress track (clickable scrubber across chunks)
		const progressTrack = document.createElement("div");
		progressTrack.className = "read-aloud-progress-track";
		progressTrack.title = "Tap to jump within note";
		const progressFill = document.createElement("div");
		progressFill.className = "read-aloud-progress-fill";
		progressTrack.appendChild(progressFill);
		progressTrack.addEventListener("click", (e: MouseEvent) => {
			const total = this.lastSnapshot?.chunks.length ?? 0;
			if (total <= 1) return;
			const rect = progressTrack.getBoundingClientRect();
			const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
			const targetIndex = Math.min(total - 1, Math.floor(ratio * total));
			this.callbacks.onSeekChunk(targetIndex);
		});
		card.appendChild(progressTrack);

		// Error inline banner (hidden unless error)
		const errorRow = document.createElement("div");
		errorRow.className = "read-aloud-error-row is-hidden";
		const errorText = document.createElement("span");
		errorText.className = "read-aloud-error-text";
		const errorActions = document.createElement("div");
		errorActions.className = "read-aloud-error-actions";

		const fallbackBtn = document.createElement("button");
		fallbackBtn.type = "button";
		fallbackBtn.className = "read-aloud-error-btn";
		fallbackBtn.textContent = "Use Native";
		fallbackBtn.addEventListener("click", () => {
			this.callbacks.onSwitchEngine("native");
		});

		const settingsBtn = document.createElement("button");
		settingsBtn.type = "button";
		settingsBtn.className = "read-aloud-error-btn";
		settingsBtn.textContent = "Settings";
		settingsBtn.addEventListener("click", () => {
			this.callbacks.onOpenSettings();
		});

		errorActions.append(fallbackBtn, settingsBtn);
		errorRow.append(errorText, errorActions);
		card.appendChild(errorRow);

		// Context top row: [Engine badge] [Current spoken line snippet] [3/18] [Close]
		const topRow = document.createElement("div");
		topRow.className = "read-aloud-top-row";

		const engineBtn = document.createElement("button");
		engineBtn.type = "button";
		engineBtn.className = "read-aloud-engine-badge";
		engineBtn.addEventListener("click", () => {
			const next: TTSEngineType = this.lastSnapshot?.engine === "gemini" ? "native" : "gemini";
			this.callbacks.onSwitchEngine(next);
		});

		const snippetBtn = document.createElement("button");
		snippetBtn.type = "button";
		snippetBtn.className = "read-aloud-snippet";
		snippetBtn.title = "Tap to scroll to this line in the note";
		snippetBtn.setAttribute("aria-live", "polite");
		snippetBtn.addEventListener("click", () => {
			this.callbacks.onJumpToCurrentLine();
		});

		const counter = document.createElement("span");
		counter.className = "read-aloud-counter";

		const closeBtn = document.createElement("button");
		closeBtn.type = "button";
		closeBtn.className = "read-aloud-icon-btn read-aloud-close-btn";
		closeBtn.setAttribute("aria-label", "Stop and close player");
		closeBtn.title = "Stop & close";
		setIcon(closeBtn, "x");
		closeBtn.addEventListener("click", () => {
			this.callbacks.onStop();
		});

		topRow.append(engineBtn, snippetBtn, counter, closeBtn);
		card.appendChild(topRow);

		// Controls row: [Prev] [Play/Pause] [Next]  ...  [Speed pill]
		const controlsRow = document.createElement("div");
		controlsRow.className = "read-aloud-controls-row";

		const transportGroup = document.createElement("div");
		transportGroup.className = "read-aloud-transport";

		const prevBtn = document.createElement("button");
		prevBtn.type = "button";
		prevBtn.className = "read-aloud-icon-btn";
		prevBtn.setAttribute("aria-label", "Previous sentence");
		prevBtn.title = "Previous";
		setIcon(prevBtn, "skip-back");
		prevBtn.addEventListener("click", () => this.callbacks.onPrev());

		const playBtn = document.createElement("button");
		playBtn.type = "button";
		playBtn.className = "read-aloud-play-btn";
		playBtn.setAttribute("aria-label", "Play or pause");
		setIcon(playBtn, "play");
		playBtn.addEventListener("click", () => this.callbacks.onTogglePlayPause());

		const nextBtn = document.createElement("button");
		nextBtn.type = "button";
		nextBtn.className = "read-aloud-icon-btn";
		nextBtn.setAttribute("aria-label", "Next sentence");
		nextBtn.title = "Next";
		setIcon(nextBtn, "skip-forward");
		nextBtn.addEventListener("click", () => this.callbacks.onNext());

		transportGroup.append(prevBtn, playBtn, nextBtn);

		const rightGroup = document.createElement("div");
		rightGroup.className = "read-aloud-right-controls";

		const speedToggleBtn = document.createElement("button");
		speedToggleBtn.type = "button";
		speedToggleBtn.className = "read-aloud-speed-pill";
		speedToggleBtn.title = "Adjust playback speed";
		speedToggleBtn.setAttribute("aria-label", "Adjust playback speed");
		speedToggleBtn.textContent = "1x";
		speedToggleBtn.addEventListener("click", () => {
			this.speedDrawerOpen = !this.speedDrawerOpen;
			speedDrawer.classList.toggle("is-hidden", !this.speedDrawerOpen);
			speedToggleBtn.classList.toggle("is-open", this.speedDrawerOpen);
			speedToggleBtn.setAttribute("aria-expanded", String(this.speedDrawerOpen));
		});

		rightGroup.appendChild(speedToggleBtn);
		controlsRow.append(transportGroup, rightGroup);
		card.appendChild(controlsRow);

		root.appendChild(card);
		document.body.appendChild(root);

		this.rootEl = root;
		this.progressTrackEl = progressTrack;
		this.progressFillEl = progressFill;
		this.engineBtnEl = engineBtn;
		this.snippetBtnEl = snippetBtn;
		this.counterEl = counter;
		this.playBtnEl = playBtn;
		this.prevBtnEl = prevBtn;
		this.nextBtnEl = nextBtn;
		this.speedToggleBtnEl = speedToggleBtn;
		this.speedDrawerEl = speedDrawer;
		this.speedSliderEl = slider;
		this.speedReadoutEl = readout;
		this.errorRowEl = errorRow;
		this.errorTextEl = errorText;
	}
}

export function formatSpeed(speed: number): string {
	const rounded = Math.round(speed * 100) / 100;
	const str = rounded.toFixed(2).replace(/\.?0+$/, "");
	return `${str}×`;
}

export function roundSpeed(speed: number): number {
	const clamped = Math.max(0.5, Math.min(3.0, speed));
	return Math.round(clamped * 20) / 20; // nearest 0.05
}
