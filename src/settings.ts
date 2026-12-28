import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { loadSystemVoices } from "./engines/webSpeech";
import type ReadAloudPlugin from "./main";
import { formatSpeed, roundSpeed } from "./playerBar";
import { GEMINI_MODELS, GEMINI_VOICES, TTSEngineType } from "./types";

export class ReadAloudSettingTab extends PluginSettingTab {
	plugin: ReadAloudPlugin;

	constructor(app: App, plugin: ReadAloudPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("h2", { text: "Read Aloud" });

		// ── Engine & Speed ───────────────────────────────────────────────────────
		new Setting(containerEl)
			.setName("Text-to-speech engine")
			.setDesc(
				"Native uses your device's built-in iOS/macOS/system voice (free & offline). Gemini AI uses Google's expressive neural voices and offers the most reliable iOS lock-screen playback."
			)
			.addDropdown((dd) =>
				dd
					.addOption("native", "Native (iOS / System — Free & Offline)")
					.addOption("gemini", "Gemini AI TTS (Natural Voice & Best Lock-Screen)")
					.setValue(this.plugin.settings.engine)
					.onChange(async (value) => {
						this.plugin.settings.engine = value as TTSEngineType;
						await this.plugin.saveSettings();
						this.display();
					})
			);

		let speedValueEl: HTMLElement;
		const speedSetting = new Setting(containerEl)
			.setName("Default playback speed")
			.setDesc("Remembered automatically whenever you adjust speed in the mini-player.")
			.addSlider((slider) =>
				slider
					.setLimits(0.5, 3.0, 0.05)
					.setValue(this.plugin.settings.speed)
					.setDynamicTooltip()
					.onChange(async (value) => {
						const next = roundSpeed(value);
						speedValueEl.textContent = formatSpeed(next);
						await this.plugin.setSpeed(next);
					})
			);
		speedValueEl = speedSetting.controlEl.createSpan({
			cls: "read-aloud-setting-speed-value",
			text: formatSpeed(this.plugin.settings.speed)
		});

		// ── Reading Behavior & Lock Screen ──────────────────────────────────────
		containerEl.createEl("h3", { text: "Reading & lock-screen behavior" });

		new Setting(containerEl)
			.setName("Start from cursor by default")
			.setDesc(
				"When tapping Play, begin reading from your cursor's current sentence (or selected text). You can always run 'Read entire note from top' from the Command Palette."
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.startFromCursorByDefault)
					.onChange(async (value) => {
						this.plugin.settings.startFromCursorByDefault = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Remember last reading position per note")
			.setDesc(
				"Automatically remembers where you stopped in each note so you can pick back up even after locking your phone or reopening Obsidian."
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.rememberPositionPerNote)
					.onChange(async (value) => {
						this.plugin.settings.rememberPositionPerNote = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Keep audio alive on lock screen (iOS / mobile)")
			.setDesc(
				"Maintains a silent playback audio session and MediaSession controls so audio keeps playing when your screen locks and ignores the iPhone silent switch."
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.keepAliveOnLockScreen)
					.onChange(async (value) => {
						this.plugin.settings.keepAliveOnLockScreen = value;
						this.plugin.lockScreen.setKeepAliveEnabled(value);
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Skip code blocks")
			.setDesc("Skip fenced code blocks (```) instead of reading them aloud.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.skipCodeBlocks).onChange(async (value) => {
					this.plugin.settings.skipCodeBlocks = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Skip bare URLs")
			.setDesc("Omit raw https:// links while still reading the text of Markdown links.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.skipUrls).onChange(async (value) => {
					this.plugin.settings.skipUrls = value;
					await this.plugin.saveSettings();
				})
			);

		// ── Native (iOS / System) Voice Settings ────────────────────────────────
		containerEl.createEl("h3", { text: "Native voice (iOS / System)" });

		const nativeVoiceSetting = new Setting(containerEl)
			.setName("System voice")
			.setDesc(
				"Choose a voice installed on this device. On iOS, download Enhanced/Premium voices in Settings → Accessibility → Spoken Content → Voices."
			);

		let voiceDropdownEl: HTMLSelectElement | null = null;
		nativeVoiceSetting.addDropdown((dd) => {
			voiceDropdownEl = dd.selectEl;
			dd.addOption("", "System Default");
			dd.setValue(this.plugin.settings.nativeVoiceURI);
			dd.onChange(async (value) => {
				this.plugin.settings.nativeVoiceURI = value;
				await this.plugin.saveSettings();
			});
		});

		nativeVoiceSetting.addButton((btn) =>
			btn.setButtonText("Test").onClick(async () => {
				await this.plugin.testNativeVoice();
			})
		);

		// Populate system voices asynchronously (iOS loads them after initial render)
		loadSystemVoices(800).then((voices) => {
			if (!voiceDropdownEl || !voiceDropdownEl.isConnected) return;
			const current = this.plugin.settings.nativeVoiceURI;
			voiceDropdownEl.empty();

			const defOpt = document.createElement("option");
			defOpt.value = "";
			defOpt.textContent = "System Default";
			voiceDropdownEl.appendChild(defOpt);

			// Sort English voices first, then alphabetically
			const sorted = [...voices].sort((a, b) => {
				const aEn = a.lang.toLowerCase().startsWith("en") ? 0 : 1;
				const bEn = b.lang.toLowerCase().startsWith("en") ? 0 : 1;
				if (aEn !== bEn) return aEn - bEn;
				return a.name.localeCompare(b.name);
			});

			for (const voice of sorted) {
				const opt = document.createElement("option");
				opt.value = voice.voiceURI;
				opt.textContent = `${voice.name} (${voice.lang})`;
				voiceDropdownEl.appendChild(opt);
			}

			voiceDropdownEl.value = current;
		});

		// ── Gemini AI TTS Settings ──────────────────────────────────────────────
		containerEl.createEl("h3", { text: "Gemini AI TTS" });

		const apiKeyDesc = document.createDocumentFragment();
		apiKeyDesc.appendText("Your Google AI Studio API key. Create one free at ");
		apiKeyDesc.createEl("a", {
			text: "aistudio.google.com/apikey",
			href: "https://aistudio.google.com/apikey"
		});
		apiKeyDesc.appendText(". Stored locally in your vault's plugin data.");

		new Setting(containerEl)
			.setName("Gemini API key")
			.setDesc(apiKeyDesc)
			.addText((text) => {
				text.inputEl.type = "password";
				text.inputEl.autocomplete = "off";
				text.setPlaceholder("AIza...")
					.setValue(this.plugin.settings.geminiApiKey)
					.onChange(async (value) => {
						this.plugin.settings.geminiApiKey = value.trim();
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName("Gemini TTS model")
			.setDesc("Flash-Lite is fastest and cheapest for long notes; Flash has studio-grade expressiveness.")
			.addDropdown((dd) => {
				for (const m of GEMINI_MODELS) {
					dd.addOption(m.id, m.label);
				}
				dd.setValue(this.plugin.settings.geminiModel);
				dd.onChange(async (value) => {
					this.plugin.settings.geminiModel = value;
					await this.plugin.saveSettings();
					this.display();
				});
			});

		if (this.plugin.settings.geminiModel === "custom") {
			new Setting(containerEl)
				.setName("Custom Gemini model ID")
				.setDesc("Enter any Gemini TTS model ID supported by the v1beta generateContent API.")
				.addText((text) =>
					text
						.setPlaceholder("gemini-3.8-flash-lite-tts")
						.setValue(this.plugin.settings.geminiCustomModel)
						.onChange(async (value) => {
							this.plugin.settings.geminiCustomModel = value.trim();
							await this.plugin.saveSettings();
						})
				);
		}

		new Setting(containerEl)
			.setName("Gemini voice")
			.setDesc("Prebuilt Gemini voice personality.")
			.addDropdown((dd) => {
				for (const v of GEMINI_VOICES) {
					dd.addOption(v.name, `${v.name} — ${v.vibe}`);
				}
				dd.setValue(this.plugin.settings.geminiVoice);
				dd.onChange(async (value) => {
					this.plugin.settings.geminiVoice = value;
					await this.plugin.saveSettings();
				});
			})
			.addButton((btn) =>
				btn.setButtonText("Test").onClick(async () => {
					if (!this.plugin.settings.geminiApiKey.trim()) {
						new Notice("Please enter your Gemini API key first.");
						return;
					}
					btn.setDisabled(true);
					btn.setButtonText("Testing…");
					try {
						await this.plugin.testGeminiVoice();
					} finally {
						btn.setDisabled(false);
						btn.setButtonText("Test");
					}
				})
			);

		new Setting(containerEl)
			.setName("Optional delivery style prompt")
			.setDesc(
				"Optional instruction prepended to Gemini TTS requests (e.g., 'Read warmly and clearly like a podcast host'). Leave blank for default narration."
			)
			.addText((text) =>
				text
					.setPlaceholder("Leave blank for default narration")
					.setValue(this.plugin.settings.geminiStylePrompt)
					.onChange(async (value) => {
						this.plugin.settings.geminiStylePrompt = value;
						await this.plugin.saveSettings();
					})
			);
	}
}
