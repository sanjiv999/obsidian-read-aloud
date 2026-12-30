import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import {
	getDeviceNativeVoiceURI,
	loadSystemVoices,
	setDeviceNativeVoiceURI
} from "./engines/webSpeech";
import type ReadAloudPlugin from "./main";
import { formatSpeed, roundSpeed } from "./playerBar";
import { GEMINI_MODELS, GEMINI_VOICES, TTSEngineType } from "./types";
import { AUTO_BEST_VOICE_URI, sortVoicesForPicker } from "./voiceUtils";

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
		const deviceTag = Platform.isMobile ? "Mobile / iOS" : "Desktop";
		containerEl.createEl("h3", { text: `Native voice (${deviceTag})` });

		const nativeVoiceSetting = new Setting(containerEl)
			.setName(`System voice for ${deviceTag}`)
			.setDesc(
				"Saved separately for Desktop and Mobile so syncing your vault won't overwrite your iPhone voice. Premium (★), Enhanced (◆), and Siri (✦) voices appear at the top when iOS exposes them."
			);

		let voiceDropdownEl: HTMLSelectElement | null = null;
		nativeVoiceSetting.addDropdown((dd) => {
			voiceDropdownEl = dd.selectEl;
			dd.addOption("", "System Default");
			dd.addOption(AUTO_BEST_VOICE_URI, "Auto — Best Downloaded (Premium / Enhanced / Siri)");
			dd.setValue(getDeviceNativeVoiceURI(this.plugin.settings));
			dd.onChange(async (value) => {
				setDeviceNativeVoiceURI(this.plugin.settings, value);
				await this.plugin.saveSettings();
			});
		});

		const inspectorDetails = containerEl.createEl("details", {
			cls: "read-aloud-voice-inspector"
		});
		const inspectorSummary = inspectorDetails.createEl("summary", {
			text: "Inspect voices exposed by this device"
		});
		const inspectorNote = inspectorDetails.createEl("p", {
			cls: "read-aloud-voice-note",
			text: "Apple's iOS WebView blocks Personal Voice from all web/Obsidian plugins for privacy, and sometimes hides newly downloaded Premium voices from JavaScript until you force-quit and reopen Obsidian (or use System Default with your preferred voice selected in iOS Settings → Accessibility → Read & Speak → Voices). Note: iOS Siri voices appear under internal names like Aaron, Nicky, Martha, Gordon, or Quinn."
		});
		const inspectorList = inspectorDetails.createEl("div", {
			cls: "read-aloud-voice-list"
		});

		const populateVoices = async (showNotice = false) => {
			const voices = await loadSystemVoices(1000);
			if (!voiceDropdownEl || !voiceDropdownEl.isConnected) return;

			const current = getDeviceNativeVoiceURI(this.plugin.settings);
			const preferredLang =
				(typeof navigator !== "undefined" && navigator.language) || "en-US";
			const sorted = sortVoicesForPicker(voices, preferredLang);

			voiceDropdownEl.empty();

			const defOpt = document.createElement("option");
			defOpt.value = "";
			defOpt.textContent = "System Default";
			voiceDropdownEl.appendChild(defOpt);

			const autoOpt = document.createElement("option");
			autoOpt.value = AUTO_BEST_VOICE_URI;
			autoOpt.textContent = "Auto — Best Downloaded (Premium / Enhanced / Siri)";
			voiceDropdownEl.appendChild(autoOpt);

			for (const item of sorted) {
				const opt = document.createElement("option");
				opt.value = item.voice.voiceURI;
				opt.textContent = item.displayLabel;
				voiceDropdownEl.appendChild(opt);
			}

			// Preserve selection if present; otherwise keep value so user can see/change it
			const hasCurrent =
				current === "" ||
				current === AUTO_BEST_VOICE_URI ||
				sorted.some((item) => item.voice.voiceURI === current);
			if (!hasCurrent && current) {
				const missingOpt = document.createElement("option");
				missingOpt.value = current;
				missingOpt.textContent = `${current} (not exposed on this device)`;
				voiceDropdownEl.appendChild(missingOpt);
			}
			voiceDropdownEl.value = current;

			// Update diagnostics summary & list
			const counts = { personal: 0, premium: 0, enhanced: 0, siri: 0 };
			for (const item of sorted) {
				if (item.tier === "personal") counts.personal++;
				else if (item.tier === "premium") counts.premium++;
				else if (item.tier === "enhanced") counts.enhanced++;
				else if (item.tier === "siri") counts.siri++;
			}
			const summaryParts: string[] = [];
			if (counts.personal > 0) summaryParts.push(`${counts.personal} Personal`);
			if (counts.premium > 0) summaryParts.push(`${counts.premium} Premium`);
			if (counts.enhanced > 0) summaryParts.push(`${counts.enhanced} Enhanced`);
			if (counts.siri > 0) summaryParts.push(`${counts.siri} Siri`);
			const tierSummary =
				summaryParts.length > 0 ? `${summaryParts.join(" · ")} · ` : "";
			inspectorSummary.textContent = `Inspect voices exposed by this device (${tierSummary}${sorted.length} total)`;

			inspectorList.empty();
			if (sorted.length === 0) {
				inspectorList.createEl("div", {
					cls: "read-aloud-voice-row",
					text: "No voices reported yet. Tap Refresh or tap Test once to wake up iOS speech."
				});
			} else {
				for (const item of sorted) {
					const row = inspectorList.createEl("div", { cls: "read-aloud-voice-row" });
					row.createEl("span", {
						cls: "read-aloud-voice-row-label",
						text: item.displayLabel
					});
					row.createEl("code", {
						cls: "read-aloud-voice-row-uri",
						text: item.voice.voiceURI
					});
				}
			}

			if (showNotice) {
				new Notice(`Loaded ${sorted.length} system voices (${counts.premium} Premium, ${counts.enhanced} Enhanced, ${counts.siri} Siri).`, 3000);
			}
		};

		nativeVoiceSetting.addButton((btn) =>
			btn
				.setIcon("refresh-cw")
				.setTooltip("Refresh system voices")
				.onClick(async () => {
					await populateVoices(true);
				})
		);

		nativeVoiceSetting.addButton((btn) =>
			btn.setButtonText("Test").onClick(async () => {
				await this.plugin.testNativeVoice();
			})
		);

		// Keep inspectorNote referenced cleanly
		void inspectorNote;
		void populateVoices(false);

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
