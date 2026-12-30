# Read Aloud — Obsidian Plugin (Desktop & iOS)

Read the currently open Markdown note aloud with **variable speed**, **cursor pickup**, **saved reading position**, **iOS lock-screen background playback**, and **two built-in TTS engines**:

1. **Native Voice (iOS / macOS / System)** — Free, instant, completely offline.
2. **Gemini AI TTS** — Natural neural voices (`gemini-3.8-flash-lite-tts` & `gemini-3.8-flash-tts`) with seamless lookahead prefetching and true real-time speed adjustment (`0.5×`–`3.0×`) without pitch distortion.

---

## Features

- **Pick up from cursor (or selection):** Tap the headphones icon (or right-click / long-press → *Read aloud from here*) to start right at your cursor. If text is selected, it reads just the selection.
- **Remember speed & reading position:** Your speed (`0.5×`–`3.0×`) is saved automatically and applied immediately. If you stop mid-note and return later, Read Aloud remembers which line you reached.
- **One-tap engine switching:** Tap the `Native` / `✦ Gemini` badge right on the floating mini-player to switch voices mid-note without losing your place.
- **Lock-screen & silent-switch playback:**
  - Sets `navigator.audioSession.type = "playback"` so audio plays even when the iPhone hardware mute switch is on.
  - Maintains a persistent user-blessed `<audio>` element plus an in-memory looping silent keep-alive track so iOS keeps background audio running across chunk transitions when you lock the screen.
  - Populates iOS Lock Screen / Control Center media controls (`Play`, `Pause`, `Next`, `Previous`, `±10s`).
  - *Note on iOS:* **Gemini AI TTS** gives the most reliable lock-screen playback because it streams real `<audio>` media. Apple's `WKWebView` sometimes suspends `window.speechSynthesis` (Native TTS) on lock screen depending on the iOS version.
- **Clean Markdown reading:** Strips YAML frontmatter, code blocks (configurable), bare URLs (configurable), image embeds, comments, and Markdown syntax (`[[Note|Alias]]` → `Alias`, `[Label](url)` → `Label`) while keeping exact line mapping.
- **Tap snippet to jump:** Tap the live spoken line in the mini-player to scroll your note straight to that line (without popping up the mobile keyboard).

---

## Complete Setup Instructions

### Step 1: Build the Plugin (already compiled if `main.js` exists)

If you want to rebuild after making any edits:

```bash
cd obsidian-read-aloud
npm install
npm run build
```

This outputs the 3 files Obsidian needs:
- `main.js`
- `manifest.json`
- `styles.css`

---

### Step 2: Install into Your Obsidian Vault (Desktop + iOS)

#### Option A: iCloud Drive / Obsidian Sync (Easiest for Mac + iPhone/iPad)

1. Open your Obsidian vault folder on your Mac (for iCloud vaults, this is usually `~/Library/Mobile Documents/iCloud~md~obsidian/Documents/<YourVaultName>`).
2. Reveal hidden files in Finder (`Cmd + Shift + .`) and navigate to:
   ```text
   <YourVault>/.obsidian/plugins/
   ```
3. Create a new folder named:
   ```text
   sanjiv-read-aloud
   ```
4. Copy these 3 files into `<YourVault>/.obsidian/plugins/sanjiv-read-aloud/`:
   - `main.js`
   - `manifest.json`
   - `styles.css`
5. Wait a moment for iCloud / Obsidian Sync to sync the `.obsidian/plugins/sanjiv-read-aloud/` folder to your iPhone/iPad.
   *(If using **Obsidian Sync**, make sure **Settings → Sync → Installed community plugins** is turned on.)*
6. In Obsidian (on **both** Mac and iOS):
   - Go to **Settings → Community plugins** (enable Community plugins if not already on).
   - Tap the refresh icon if needed, then toggle **Read Aloud** **ON**.

#### Option B: Install on iOS via GitHub + BRAT

1. Push this folder to a GitHub repository and create a GitHub Release (`1.0.0`) attaching `main.js`, `manifest.json`, and `styles.css`.
2. Install the **BRAT** community plugin in Obsidian.
3. Run the command `BRAT: Add a beta plugin for testing` and paste your GitHub repo URL.

---

### Step 3: Configure Your Voices

Open **Settings → Read Aloud**:

#### A. Setting up Gemini AI TTS (Recommended for Natural Voice & iOS Lock Screen)
1. Get an API key from [Google AI Studio](https://aistudio.google.com/apikey).
2. Paste it into **Gemini API key**.
3. Choose **Gemini AI TTS** as your **Text-to-speech engine**.
4. Pick a model (`Gemini 3.8 Flash-Lite TTS` is fast and economical; `Gemini 3.8 Flash TTS` is studio-grade) and voice (`Kore`, `Puck`, `Aoede`, `Zephyr`, etc.).
5. Click **Test** to verify audio immediately.

#### B. Getting Better Native iOS Voices (Free & Offline)
Default iOS voices can sound robotic, but Apple includes much better on-device **Enhanced** and **Premium** voices for free:
1. On iPhone/iPad, open iOS **Settings → Accessibility → Spoken Content → Voices → English** (or your language).
2. Download an **Enhanced** or **Premium** voice (e.g., *Siri*, *Ava (Premium)*, *Zoe (Premium)*, or *Samantha (Enhanced)*).
3. Reopen Obsidian → **Settings → Read Aloud → System voice** and select the downloaded voice.

---

### Step 4: Quick Tips for Daily Use on iPhone

- **Pin to Mobile Toolbar (Huge UX upgrade):** Go to **Settings → Mobile → Manage toolbar options** and add **Read Aloud: Play / Pause (from cursor or selection)** so you have a 1-tap play button right above your keyboard/bottom bar.
- **Lock-screen listening:** Tap Play with **Gemini AI TTS**, then lock your screen. Use the iOS Lock Screen / AirPods controls to Pause, Resume, or Skip forward/back between paragraphs.
- **Change speed anytime:** Tap the speed pill (`1×`) on the floating player bar to pick a preset (`0.75×`–`2.5×`) or fine-tune with the slider (`0.5×`–`3.0×`). Speed is remembered automatically.
- **Switch voices on the fly:** Tap `Native` or `✦ Gemini` in the top-left of the mini-player to switch engines mid-note without losing your spot.

---

## Available Commands

| Command | Action |
| :--- | :--- |
| `Read Aloud: Play / Pause (from cursor or selection)` | Smart play/pause from selection, cursor, or last saved line |
| `Read Aloud: Read from cursor` | Always start reading at the current cursor position |
| `Read Aloud: Read entire note from top` | Start from the beginning of the active note |
| `Read Aloud: Read selected text` | Read only the highlighted text |
| `Read Aloud: Stop reading` | Stop audio and dismiss the mini-player |
| `Read Aloud: Next sentence / paragraph` | Jump forward one chunk |
| `Read Aloud: Previous sentence / paragraph` | Jump back one chunk |
| `Read Aloud: Increase speed (+0.25×)` | Speed up immediately |
| `Read Aloud: Decrease speed (−0.25×)` | Slow down immediately |
| `Read Aloud: Switch engine (Native / Gemini AI)` | Toggle engine mid-note without losing your place |
