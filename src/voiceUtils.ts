export const AUTO_BEST_VOICE_URI = "__auto_best__";

export type VoiceTier = "personal" | "premium" | "enhanced" | "siri" | "standard" | "novelty";

export interface VoiceLike {
	name: string;
	lang: string;
	voiceURI: string;
	localService?: boolean;
	default?: boolean;
}

export interface ClassifiedVoice<T extends VoiceLike = VoiceLike> {
	voice: T;
	tier: VoiceTier;
	tierRank: number;
	cleanName: string;
	displayLabel: string;
}

const TIER_RANK: Record<VoiceTier, number> = {
	personal: 0,
	premium: 1,
	enhanced: 2,
	siri: 3,
	standard: 4,
	novelty: 5
};

const NOVELTY_NAMES = new Set([
	"albert",
	"bad news",
	"bahh",
	"bells",
	"boing",
	"bubbles",
	"cellos",
	"eddy",
	"flo",
	"good news",
	"grandma",
	"grandpa",
	"jester",
	"organ",
	"reed",
	"rocko",
	"sandy",
	"shelley",
	"superstar",
	"trinoids",
	"whisper",
	"wobble",
	"zarvox"
]);

export function classifyVoice<T extends VoiceLike>(voice: T): ClassifiedVoice<T> {
	const uri = (voice.voiceURI || "").toLowerCase();
	const rawName = (voice.name || "").trim();
	const nameLower = rawName.toLowerCase();

	let tier: VoiceTier = "standard";

	if (uri.includes("personal") || nameLower.includes("personal voice")) {
		tier = "personal";
	} else if (uri.includes(".premium") || /\bpremium\b/i.test(rawName)) {
		tier = "premium";
	} else if (uri.includes(".enhanced") || /\benhanced\b/i.test(rawName)) {
		tier = "enhanced";
	} else if (uri.includes("siri") || /\bsiri\b/i.test(rawName)) {
		tier = "siri";
	} else if (
		uri.includes("eloquence") ||
		uri.includes("speech.synthesis.voice.") ||
		NOVELTY_NAMES.has(nameLower)
	) {
		tier = "novelty";
	}

	// Remove duplicate tier suffix from Apple's voice name before formatting cleanly
	const cleanName = rawName
		.replace(/\s*\((?:premium|enhanced|compact|siri)\)\s*$/i, "")
		.trim() || rawName;

	const lang = voice.lang || "";
	let displayLabel: string;
	switch (tier) {
		case "personal":
			displayLabel = `♥ ${cleanName} (Personal · ${lang})`;
			break;
		case "premium":
			displayLabel = `★ ${cleanName} (Premium · ${lang})`;
			break;
		case "enhanced":
			displayLabel = `◆ ${cleanName} (Enhanced · ${lang})`;
			break;
		case "siri":
			displayLabel = `✦ ${cleanName} (Siri · ${lang})`;
			break;
		case "novelty":
			displayLabel = `${cleanName} (Classic · ${lang})`;
			break;
		default:
			displayLabel = `${cleanName} (${lang})`;
			break;
	}

	return {
		voice,
		tier,
		tierRank: TIER_RANK[tier],
		cleanName,
		displayLabel
	};
}

export function sortVoicesForPicker<T extends VoiceLike>(
	voices: T[],
	preferredLang = "en"
): ClassifiedVoice<T>[] {
	const langPrefix = (preferredLang || "en").split("-")[0].toLowerCase();
	const classified = voices.map((v) => classifyVoice(v));

	return classified.sort((a, b) => {
		const aLangMatch = a.voice.lang.toLowerCase().startsWith(langPrefix) ? 0 : 1;
		const bLangMatch = b.voice.lang.toLowerCase().startsWith(langPrefix) ? 0 : 1;

		// Always keep Personal / Premium / Enhanced voices in user's language at the very top,
		// and keep Novelty voices at the bottom regardless of language.
		const aIsNovelty = a.tier === "novelty" ? 1 : 0;
		const bIsNovelty = b.tier === "novelty" ? 1 : 0;
		if (aIsNovelty !== bIsNovelty) return aIsNovelty - bIsNovelty;

		if (aLangMatch !== bLangMatch) return aLangMatch - bLangMatch;
		if (a.tierRank !== b.tierRank) return a.tierRank - b.tierRank;

		return a.cleanName.localeCompare(b.cleanName) || a.voice.lang.localeCompare(b.voice.lang);
	});
}

export function pickBestAvailableVoice<T extends VoiceLike>(
	voices: T[],
	preferredLang = "en-US"
): T | null {
	if (voices.length === 0) return null;
	const exactLang = preferredLang.toLowerCase();
	const langPrefix = exactLang.split("-")[0];

	const classified = voices
		.map((v) => classifyVoice(v))
		.filter((c) => c.tier !== "novelty");

	const pool = classified.length > 0 ? classified : voices.map((v) => classifyVoice(v));

	const ranked = [...pool].sort((a, b) => {
		const aExact = a.voice.lang.toLowerCase() === exactLang ? 0 : 1;
		const bExact = b.voice.lang.toLowerCase() === exactLang ? 0 : 1;
		const aPrefix = a.voice.lang.toLowerCase().startsWith(langPrefix) ? 0 : 1;
		const bPrefix = b.voice.lang.toLowerCase().startsWith(langPrefix) ? 0 : 1;

		if (aPrefix !== bPrefix) return aPrefix - bPrefix;
		if (a.tierRank !== b.tierRank) return a.tierRank - b.tierRank;
		if (aExact !== bExact) return aExact - bExact;
		const aDef = a.voice.default ? 0 : 1;
		const bDef = b.voice.default ? 0 : 1;
		return aDef - bDef;
	});

	return ranked[0]?.voice ?? null;
}

export function resolveVoiceSelection<T extends VoiceLike>(
	voices: T[],
	selectedURI: string,
	preferredLang = "en-US"
): T | null {
	if (!selectedURI) {
		// Empty string = let OS / iOS Spoken Content system default handle it
		return null;
	}

	if (selectedURI === AUTO_BEST_VOICE_URI) {
		return pickBestAvailableVoice(voices, preferredLang);
	}

	// 1. Exact voiceURI match
	const exact = voices.find((v) => v.voiceURI === selectedURI);
	if (exact) return exact;

	// 2. Fallback: match by clean name and prefer the highest-quality tier available
	const targetName = selectedURI.includes(".")
		? selectedURI.split(".").pop()?.toLowerCase() ?? selectedURI.toLowerCase()
		: selectedURI.toLowerCase();

	const nameMatches = voices
		.map((v) => classifyVoice(v))
		.filter(
			(c) =>
				c.voice.name.toLowerCase() === targetName ||
				c.cleanName.toLowerCase() === targetName
		)
		.sort((a, b) => a.tierRank - b.tierRank);

	return nameMatches[0]?.voice ?? null;
}
