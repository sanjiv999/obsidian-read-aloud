import assert from "node:assert/strict";
import test from "node:test";
import { buildSpeechChunks, cleanInlineMarkdown, findChunkIndexForCursor } from "../src/markdownCleaner.ts";
import { base64ToUint8Array, geminiInlineAudioToBlob, wrapPcm16AsWav } from "../src/lockScreenAudio.ts";
import {
	AUTO_BEST_VOICE_URI,
	classifyVoice,
	pickBestAvailableVoice,
	resolveVoiceSelection,
	sortVoicesForPicker
} from "../src/voiceUtils.ts";

test("strips YAML frontmatter, code blocks, wikilinks, and markdown formatting", () => {
	const md = [
		"---",
		"title: Test Note",
		"tags: [reading]",
		"---",
		"",
		"# Morning Plan",
		"",
		"Check [[Project Alpha|the alpha project]] and [Obsidian](https://obsidian.md) today.",
		"",
		"```ts",
		"const secret = 42;",
		"```",
		"",
		"- [ ] Buy **coffee** and *oat milk*.",
		"![[diagram.png]]",
		"%% hidden note %%",
		"Visit https://example.com/very/long/url for details."
	].join("\n");

	const chunks = buildSpeechChunks(md, {
		skipCodeBlocks: true,
		skipUrls: true,
		maxChunkChars: 300
	});

	assert.equal(chunks.length, 4);
	assert.equal(chunks[0].text, "Morning Plan.");
	assert.equal(chunks[0].sourceLine, 5);

	assert.equal(chunks[1].text, "Check the alpha project and Obsidian today.");
	assert.equal(chunks[1].sourceLine, 7);

	assert.equal(chunks[2].text, "Buy coffee and oat milk.");
	assert.equal(chunks[2].sourceLine, 13);

	assert.equal(chunks[3].text, "Visit for details.");
	assert.equal(chunks[3].sourceLine, 16);
});

test("maps cursor offset and line accurately to the right speech chunk", () => {
	const md = [
		"---",
		"created: 2026-12-27",
		"---",
		"",
		"First paragraph starts here.",
		"",
		"Second paragraph is in the middle.",
		"",
		"Third paragraph is at the end."
	].join("\n");

	const chunks = buildSpeechChunks(md, {
		skipCodeBlocks: true,
		skipUrls: true,
		maxChunkChars: 300
	});

	assert.equal(chunks.length, 3);

	// Cursor in frontmatter -> starts at chunk 0
	assert.equal(findChunkIndexForCursor(chunks, 5, 1), 0);

	// Cursor inside second paragraph -> starts at chunk 1
	const secondOffset = md.indexOf("middle");
	assert.equal(findChunkIndexForCursor(chunks, secondOffset, 6), 1);

	// Cursor inside third paragraph -> starts at chunk 2
	const thirdOffset = md.indexOf("Third");
	assert.equal(findChunkIndexForCursor(chunks, thirdOffset, 8), 2);
});

test("cleans inline markdown without mangling snake_case identifiers or abbreviations", () => {
	const cleaned = cleanInlineMarkdown(
		"Dr. Smith reviewed `my_var_name` and ==highlighted== [[Notes#Summary]]!",
		{ skipUrls: true }
	);
	assert.equal(cleaned, "Dr. Smith reviewed my_var_name and highlighted Notes, Summary!");
});

test("wraps raw PCM16 bytes in a valid 44-byte RIFF WAV header", () => {
	const pcm = new Uint8Array([0, 0, 1, 0, 2, 0, 3, 0]);
	const wav = wrapPcm16AsWav(pcm, 24000, 1);

	assert.equal(wav.byteLength, 44 + pcm.byteLength);
	const view = new DataView(wav.buffer);
	assert.equal(String.fromCharCode(...wav.slice(0, 4)), "RIFF");
	assert.equal(String.fromCharCode(...wav.slice(8, 12)), "WAVE");
	assert.equal(view.getUint32(24, true), 24000);
	assert.equal(view.getUint16(34, true), 16);
	assert.equal(view.getUint32(40, true), pcm.byteLength);
});

test("geminiInlineAudioToBlob handles both raw PCM and WAV responses", async () => {
	// 1. Raw PCM base64 -> should get wrapped to WAV
	const rawBytes = new Uint8Array(16);
	const rawBase64 = Buffer.from(rawBytes).toString("base64");
	assert.equal(base64ToUint8Array(rawBase64).byteLength, 16);

	const pcmBlob = geminiInlineAudioToBlob(rawBase64, "audio/L16;codec=pcm;rate=24000");
	assert.equal(pcmBlob.type, "audio/wav");
	assert.equal(pcmBlob.size, 44 + 16);

	// 2. Already WAV -> should NOT double-wrap
	const wavBytes = wrapPcm16AsWav(rawBytes, 24000, 1);
	const wavBase64 = Buffer.from(wavBytes).toString("base64");
	const wavBlob = geminiInlineAudioToBlob(wavBase64, "audio/wav");
	assert.equal(wavBlob.type, "audio/wav");
	assert.equal(wavBlob.size, wavBytes.byteLength);
});

test("classifies and sorts Apple Premium, Enhanced, Siri, and Eloquence/Novelty voices", () => {
	const sampleVoices = [
		{ name: "Albert", lang: "en-US", voiceURI: "com.apple.speech.synthesis.voice.Albert" },
		{ name: "Eddy", lang: "en-US", voiceURI: "com.apple.eloquence.en-US.Eddy" },
		{ name: "Samantha", lang: "en-US", voiceURI: "com.apple.voice.compact.en-US.Samantha" },
		{ name: "Nicky", lang: "en-US", voiceURI: "com.apple.ttsbundle.siri_Nicky_en-US_compact" },
		{ name: "Zoe (Premium)", lang: "en-US", voiceURI: "com.apple.voice.premium.en-US.Zoe" },
		{ name: "Ava", lang: "en-US", voiceURI: "com.apple.voice.enhanced.en-US.Ava" }
	];

	assert.equal(classifyVoice(sampleVoices[4]).displayLabel, "★ Zoe (Premium · en-US)");
	assert.equal(classifyVoice(sampleVoices[5]).displayLabel, "◆ Ava (Enhanced · en-US)");
	assert.equal(classifyVoice(sampleVoices[3]).displayLabel, "✦ Nicky (Siri · en-US)");

	const sorted = sortVoicesForPicker(sampleVoices, "en-US");
	assert.deepEqual(
		sorted.map((v) => v.cleanName),
		["Zoe", "Ava", "Nicky", "Samantha", "Albert", "Eddy"]
	);

	// Auto-best picks Premium Zoe
	assert.equal(pickBestAvailableVoice(sampleVoices, "en-US")?.voiceURI, "com.apple.voice.premium.en-US.Zoe");
	assert.equal(
		resolveVoiceSelection(sampleVoices, AUTO_BEST_VOICE_URI, "en-US")?.voiceURI,
		"com.apple.voice.premium.en-US.Zoe"
	);
	// Empty URI returns null so iOS System Default is used
	assert.equal(resolveVoiceSelection(sampleVoices, "", "en-US"), null);
});
