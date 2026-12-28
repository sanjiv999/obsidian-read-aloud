import type { SpeechChunk } from "./types";

export interface CleanOptions {
	skipCodeBlocks: boolean;
	skipUrls: boolean;
	/** Max characters per chunk (smaller for Native TTS, larger for Gemini TTS) */
	maxChunkChars: number;
	/** Optional offset to add to all source offsets (used when reading a selection) */
	baseOffset?: number;
	/** Optional line number to add to all source lines (used when reading a selection) */
	baseLine?: number;
}

interface RawBlock {
	text: string;
	startOffset: number;
	endOffset: number;
	startLine: number;
}

/**
 * Cleans Markdown text into natural, speakable chunks while preserving accurate
 * original character offsets and line numbers for "start from cursor" and jump-to-line.
 */
export function buildSpeechChunks(markdown: string, options: CleanOptions): SpeechChunk[] {
	const baseOffset = options.baseOffset ?? 0;
	const baseLine = options.baseLine ?? 0;

	const blocks = extractBlocks(markdown, options);
	const chunks: SpeechChunk[] = [];

	for (const block of blocks) {
		const cleaned = cleanInlineMarkdown(block.text, options);
		if (!cleaned) continue;

		const pieces = splitBlockIntoChunks(cleaned, options.maxChunkChars);
		const totalLen = cleaned.length || 1;
		const span = Math.max(0, block.endOffset - block.startOffset);
		let consumed = 0;

		for (const piece of pieces) {
			const trimmed = piece.trim();
			if (!trimmed) continue;

			const ratioStart = consumed / totalLen;
			consumed += piece.length;
			const ratioEnd = Math.min(1, consumed / totalLen);

			const pieceStart = block.startOffset + Math.floor(span * ratioStart);
			const pieceEnd = block.startOffset + Math.ceil(span * ratioEnd);

			// Estimate exact line within multi-line block
			const lineDelta = countNewlines(
				markdown.slice(block.startOffset, Math.min(markdown.length, pieceStart))
			);

			chunks.push({
				index: chunks.length,
				text: trimmed,
				sourceStartOffset: baseOffset + pieceStart,
				sourceEndOffset: baseOffset + Math.max(pieceStart, pieceEnd),
				sourceLine: baseLine + block.startLine + lineDelta
			});
		}
	}

	return chunks;
}

/**
 * Finds the best chunk index for a given cursor offset or line number.
 * If the cursor is inside a chunk, returns that chunk.
 * If the cursor is on a blank line/frontmatter/skipped block, returns the next spoken chunk.
 */
export function findChunkIndexForCursor(
	chunks: SpeechChunk[],
	cursorOffset: number,
	cursorLine: number
): number {
	if (chunks.length === 0) return 0;

	// 1. Exact offset match or first chunk starting at/after cursorOffset
	for (let i = 0; i < chunks.length; i++) {
		const c = chunks[i];
		if (cursorOffset >= c.sourceStartOffset && cursorOffset <= c.sourceEndOffset) {
			return i;
		}
		if (c.sourceStartOffset > cursorOffset) {
			return i;
		}
	}

	// 2. Fallback by line number
	for (let i = 0; i < chunks.length; i++) {
		if (chunks[i].sourceLine >= cursorLine) {
			return i;
		}
	}

	// 3. Cursor is after all speakable text -> start from the last chunk
	return chunks.length - 1;
}

function countNewlines(str: string): number {
	let count = 0;
	for (let i = 0; i < str.length; i++) {
		if (str.charCodeAt(i) === 10) count++;
	}
	return count;
}

function extractBlocks(markdown: string, options: CleanOptions): RawBlock[] {
	const lines = markdown.split("\n");
	const lineOffsets: number[] = [];
	let offset = 0;
	for (let i = 0; i < lines.length; i++) {
		lineOffsets.push(offset);
		offset += lines[i].length + 1;
	}

	const blocks: RawBlock[] = [];
	let i = 0;

	// Skip YAML frontmatter if present at line 0
	if (lines.length > 0 && lines[0].trim() === "---") {
		let endFrontmatter = -1;
		for (let j = 1; j < lines.length; j++) {
			const t = lines[j].trim();
			if (t === "---" || t === "...") {
				endFrontmatter = j;
				break;
			}
		}
		if (endFrontmatter !== -1) {
			i = endFrontmatter + 1;
		}
	}

	let inFence = false;
	let fenceChar = "";
	let fenceLen = 0;
	let inObsidianComment = false;
	let inHtmlComment = false;

	let currentLines: string[] = [];
	let currentStartLine = -1;
	let currentIsListItem = false;

	const flushBlock = (endLineExclusive: number) => {
		if (currentLines.length === 0 || currentStartLine === -1) return;
		const joined = currentLines.join(" ").trim();
		if (joined) {
			const lastLineIdx = Math.max(currentStartLine, endLineExclusive - 1);
			blocks.push({
				text: joined,
				startOffset: lineOffsets[currentStartLine],
				endOffset: lineOffsets[lastLineIdx] + lines[lastLineIdx].length,
				startLine: currentStartLine
			});
		}
		currentLines = [];
		currentStartLine = -1;
		currentIsListItem = false;
	};

	while (i < lines.length) {
		const rawLine = lines[i];
		const trimmed = rawLine.trim();

		// Handle fenced code blocks (``` or ~~~)
		const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
		if (!inObsidianComment && !inHtmlComment && fenceMatch) {
			const marker = fenceMatch[1];
			if (!inFence) {
				flushBlock(i);
				inFence = true;
				fenceChar = marker[0];
				fenceLen = marker.length;
				if (!options.skipCodeBlocks) {
					blocks.push({
						text: "Code block.",
						startOffset: lineOffsets[i],
						endOffset: lineOffsets[i] + rawLine.length,
						startLine: i
					});
				}
				i++;
				continue;
			} else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.replace(/[`~]/g, "").trim() === "") {
				inFence = false;
				i++;
				continue;
			}
		}
		if (inFence) {
			i++;
			continue;
		}

		// Handle multi-line Obsidian comments %% ... %%
		if (inObsidianComment) {
			const endIdx = rawLine.indexOf("%%");
			if (endIdx !== -1) {
				inObsidianComment = false;
			}
			i++;
			continue;
		}
		if (trimmed.startsWith("%%") && !trimmed.slice(2).includes("%%")) {
			flushBlock(i);
			inObsidianComment = true;
			i++;
			continue;
		}

		// Handle multi-line HTML comments <!-- ... -->
		if (inHtmlComment) {
			if (rawLine.includes("-->")) {
				inHtmlComment = false;
			}
			i++;
			continue;
		}
		if (trimmed.startsWith("<!--") && !trimmed.includes("-->")) {
			flushBlock(i);
			inHtmlComment = true;
			i++;
			continue;
		}

		// Blank line splits paragraphs
		if (trimmed === "") {
			flushBlock(i);
			i++;
			continue;
		}

		// Horizontal rules (---, ***, ___)
		if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) {
			flushBlock(i);
			i++;
			continue;
		}

		// Markdown table alignment/divider row (| --- | :---: |)
		if (/^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed)) {
			i++;
			continue;
		}

		// Reference-style link definitions: [id]: https://...
		if (/^\[[^\]]+\]:\s+\S+/.test(trimmed)) {
			flushBlock(i);
			i++;
			continue;
		}

		// Headings stand alone as their own block so TTS pauses naturally after them
		const headingMatch = trimmed.match(/^#{1,6}\s+(.*)$/);
		if (headingMatch) {
			flushBlock(i);
			const headingText = headingMatch[1].replace(/\s+#+\s*$/, "").trim();
			if (headingText) {
				blocks.push({
					text: ensureTerminalPause(headingText),
					startOffset: lineOffsets[i],
					endOffset: lineOffsets[i] + rawLine.length,
					startLine: i
				});
			}
			i++;
			continue;
		}

		// Callout header: > [!note] Title
		const calloutMatch = trimmed.match(/^>+\s*\[!([a-zA-Z0-9_-]+)\][+-]?\s*(.*)$/);
		if (calloutMatch) {
			flushBlock(i);
			const calloutTitle = (calloutMatch[2] || calloutMatch[1]).trim();
			if (calloutTitle) {
				blocks.push({
					text: ensureTerminalPause(calloutTitle),
					startOffset: lineOffsets[i],
					endOffset: lineOffsets[i] + rawLine.length,
					startLine: i
				});
			}
			i++;
			continue;
		}

		// Table row: | A | B | -> separate block "A, B."
		if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.split("|").length >= 3) {
			flushBlock(i);
			const cells = trimmed
				.slice(1, -1)
				.split("|")
				.map((c) => c.trim())
				.filter(Boolean);
			if (cells.length > 0) {
				blocks.push({
					text: ensureTerminalPause(cells.join(", ")),
					startOffset: lineOffsets[i],
					endOffset: lineOffsets[i] + rawLine.length,
					startLine: i
				});
			}
			i++;
			continue;
		}

		// Single-line Obsidian comment %% ... %% or HTML comment <!-- ... -->
		if (/^%%.*%%$/.test(trimmed) || /^<!--.*-->$/.test(trimmed)) {
			flushBlock(i);
			i++;
			continue;
		}

		// Standalone media embed line ![[image.png]]
		if (/^!\[\[[^\]|]+\.(?:png|jpe?g|gif|webp|svg|bmp|pdf|mp3|wav|m4a|mp4|mov|webm)(?:\|[^\]]*)?\]\]$/i.test(trimmed)) {
			flushBlock(i);
			i++;
			continue;
		}

		// List items & task checkboxes each get their own block for crisp cadence
		const listMatch = trimmed.match(/^(?:>+\s*)?(?:[-*+]|\d+[.)])\s+(?:\[[ xX/-]\]\s+)?(.*)$/);
		if (listMatch) {
			flushBlock(i);
			const itemText = listMatch[1].trim();
			if (itemText) {
				currentStartLine = i;
				currentIsListItem = true;
				currentLines.push(itemText);
			}
			i++;
			continue;
		}

		// Non-indented line after a list item begins a fresh paragraph block
		if (currentIsListItem && !/^\s+/.test(rawLine)) {
			flushBlock(i);
		}

		// Strip leading blockquote markers
		const unquoted = trimmed.replace(/^(?:>\s*)+/, "");
		if (!unquoted) {
			flushBlock(i);
			i++;
			continue;
		}

		if (currentStartLine === -1) {
			currentStartLine = i;
		}
		currentLines.push(unquoted);
		i++;
	}

	flushBlock(lines.length);
	return blocks;
}

function ensureTerminalPause(text: string): string {
	const t = text.trim();
	if (!t) return t;
	if (/[.!?:;]$/.test(t)) return t;
	return `${t}.`;
}

export function cleanInlineMarkdown(text: string, options: Pick<CleanOptions, "skipUrls">): string {
	let s = text;

	// Strip inline Obsidian comments %% ... %% and HTML comments <!-- ... -->
	s = s.replace(/%%[\s\S]*?%%/g, " ");
	s = s.replace(/<!--[\s\S]*?-->/g, " ");

	// Strip Obsidian image/media embeds ![[file.png]] or ![[file.png|300]]
	s = s.replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_m, target: string) => {
		if (/\.(png|jpe?g|gif|webp|svg|bmp|pdf|mp3|wav|m4a|mp4|mov|webm)$/i.test(target.trim())) {
			return " ";
		}
		return target.trim();
	});

	// Strip Markdown images ![alt](url)
	s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_m, alt: string) => {
		const cleanAlt = alt.trim();
		if (!cleanAlt || /\.(png|jpe?g|gif|webp|svg)$/i.test(cleanAlt)) return " ";
		return cleanAlt;
	});

	// Wiki-links: [[Target#Section|Alias]] -> Alias, [[Target|Alias]] -> Alias, [[Target#Section]] -> Target, Section
	s = s.replace(/\[\[([^\]]+)\]\]/g, (_m, inner: string) => {
		const pipeIdx = inner.indexOf("|");
		if (pipeIdx !== -1) {
			return inner.slice(pipeIdx + 1).trim();
		}
		const hashIdx = inner.indexOf("#");
		if (hashIdx !== -1) {
			const note = inner.slice(0, hashIdx).trim();
			const heading = inner.slice(hashIdx + 1).replace(/^\^/, "").trim();
			if (note && heading) return `${note}, ${heading}`;
			return heading || note;
		}
		return inner.trim();
	});

	// Standard Markdown links: [Label](url) -> Label
	s = s.replace(/\[([^\]]+)\]\((?:[^()]+|\([^()]*\))*\)/g, "$1");

	// Reference links: [Label][ref] -> Label
	s = s.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");

	// Footnote references [^1] and definitions [^1]:
	s = s.replace(/\[\^[^\]]+\]:?/g, "");

	// Strip inline HTML tags while keeping text inside
	s = s.replace(/<\/?[a-zA-Z][^>]*>/g, " ");

	// Bare URLs
	if (options.skipUrls) {
		s = s.replace(/<https?:\/\/[^>]+>/gi, " ");
		s = s.replace(/\bhttps?:\/\/[^\s)]+/gi, " ");
		s = s.replace(/\bwww\.[^\s)]+/gi, " ");
	} else {
		s = s.replace(/<https?:\/\/([^/>]+)[^>]*>/gi, "$1");
		s = s.replace(/\bhttps?:\/\/([^/\s)]+)[^\s)]*/gi, "$1");
	}

	// Inline code: keep content, drop backticks
	s = s.replace(/`([^`]+)`/g, "$1");

	// Inline LaTeX $...$ -> strip dollar signs cleanly
	s = s.replace(/\$\$([\s\S]*?)\$\$/g, " $1 ");
	s = s.replace(/\$([^$\n]+)\$/g, "$1");

	// Emphasis, highlight, strikethrough
	s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "$1");
	s = s.replace(/\*\*([^*]+)\*\*/g, "$1");
	s = s.replace(/\*([^*\n]+)\*/g, "$1");
	s = s.replace(/(^|\s)___([^_]+)___(?=\s|[.,!?;:]|$)/g, "$1$2");
	s = s.replace(/(^|\s)__([^_]+)__(?=\s|[.,!?;:]|$)/g, "$1$2");
	s = s.replace(/(^|\s)_([^_\n]+)_(?=\s|[.,!?;:]|$)/g, "$1$2");
	s = s.replace(/~~([^~]+)~~/g, "$1");
	s = s.replace(/==([^=]+)==/g, "$1");

	// Obsidian tags like #project/ideas -> "project ideas"
	s = s.replace(/(^|\s)#([a-zA-Z][a-zA-Z0-9_/-]*)/g, (_m, lead: string, tag: string) => {
		return `${lead}${tag.replace(/[/_-]+/g, " ")}`;
	});

	// Escaped markdown punctuation (\* \[ etc.)
	s = s.replace(/\\([\\`*_{}[\]()#+\-.!])/g, "$1");

	// Normalize whitespace & stray punctuation
	s = s.replace(/\s+/g, " ").trim();
	s = s.replace(/\s+([.,!?;:])/g, "$1");

	// Ignore chunks that are purely punctuation/symbols
	if (!/[a-zA-Z0-9\u00C0-\u024F\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(s)) {
		return "";
	}

	return s;
}

const ABBREVIATIONS = new Set([
	"mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.",
	"vs.", "etc.", "e.g.", "i.e.", "fig.", "no.", "vol.", "pp.",
	"jan.", "feb.", "mar.", "apr.", "jun.", "jul.", "aug.", "sep.", "sept.", "oct.", "nov.", "dec."
]);

function splitIntoSentences(text: string): string[] {
	const sentences: string[] = [];
	let start = 0;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch !== "." && ch !== "!" && ch !== "?") continue;

		// Consume consecutive punctuation (e.g., "...", "?!") and closing quotes/parens
		let end = i + 1;
		while (end < text.length && /[.!?'"”’)\]]/.test(text[end])) {
			end++;
		}

		// Must be end-of-string or followed by whitespace
		if (end < text.length && !/\s/.test(text[end])) {
			continue;
		}

		// Avoid splitting on common abbreviations or single-letter initials (e.g., "U.S.")
		if (ch === ".") {
			const beforeDot = text.slice(start, i + 1).trim();
			const lastWord = beforeDot.split(/\s+/).pop()?.toLowerCase() ?? "";
			if (ABBREVIATIONS.has(lastWord)) {
				continue;
			}
			if (/^[a-z]\.$/i.test(lastWord)) {
				continue;
			}
		}

		const candidate = text.slice(start, end).trim();
		if (candidate) {
			sentences.push(candidate);
		}
		start = end;
		i = end - 1;
	}

	const tail = text.slice(start).trim();
	if (tail) {
		sentences.push(tail);
	}

	return sentences.length > 0 ? sentences : [text];
}

function splitLongSentence(sentence: string, maxChars: number): string[] {
	if (sentence.length <= maxChars) return [sentence];

	const parts: string[] = [];
	let remaining = sentence;

	while (remaining.length > maxChars) {
		const window = remaining.slice(0, maxChars);
		// Prefer splitting at semicolon, colon, em-dash, or comma near the end of window
		let splitAt = Math.max(
			window.lastIndexOf("; "),
			window.lastIndexOf(": "),
			window.lastIndexOf(" — "),
			window.lastIndexOf(", ")
		);

		if (splitAt > maxChars * 0.4) {
			splitAt += 1; // keep punctuation with first part
		} else {
			splitAt = window.lastIndexOf(" ");
			if (splitAt <= 0) splitAt = maxChars;
		}

		parts.push(remaining.slice(0, splitAt).trim());
		remaining = remaining.slice(splitAt).trim();
	}

	if (remaining) parts.push(remaining);
	return parts;
}

function splitBlockIntoChunks(blockText: string, maxChunkChars: number): string[] {
	if (blockText.length <= maxChunkChars) {
		return [blockText];
	}

	const sentences = splitIntoSentences(blockText).flatMap((s) =>
		splitLongSentence(s, maxChunkChars)
	);

	const packed: string[] = [];
	let buffer = "";

	for (const sentence of sentences) {
		if (!buffer) {
			buffer = sentence;
		} else if (buffer.length + 1 + sentence.length <= maxChunkChars) {
			buffer = `${buffer} ${sentence}`;
		} else {
			packed.push(buffer);
			buffer = sentence;
		}
	}

	if (buffer) packed.push(buffer);
	return packed;
}
