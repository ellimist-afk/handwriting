import type { InkStroke } from "../ink/Stroke";
import { parseMarkdownPage } from "../model/MarkdownPage";

export const SLIDES_SIDECAR_SUFFIX = ".slides";

export function slidesSidecarId(pageId: string): string {
	return `${pageId}${SLIDES_SIDECAR_SUFFIX}`;
}

export function pageOfSlide(index: number): number {
	return index + 1;
}

export function slideOfPage(page: number | undefined): number {
	return typeof page === "number" && Number.isInteger(page) && page >= 1 ? page - 1 : 0;
}

const THEMATIC_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

const SETEXT_UNDERLINE = /^-+$/;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

const OPENS_OTHER_BLOCK = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|[-*+][ \t]|\d{1,9}[.)][ \t]|<)/;
const LIST_START = /^ {0,3}(?:[-*+][ \t]|\d{1,9}[.)][ \t])/;
const INLINE_HTML_LINE = /^ {0,3}<img\b/i;

function stripInlineComments(line: string): string {
	let out = "";
	let i = 0;
	while (i < line.length) {
		if (line[i] === "\\") {
			out += line.slice(i, i + 2);
			i += 2;
			continue;
		}
		if (line[i] === "`") {
			const ticks = /^`+/.exec(line.slice(i))![0];
			let end = line.indexOf(ticks, i + ticks.length);
			while (end >= 0 && (line[end - 1] === "`" || line[end + ticks.length] === "`")) {
				end = line.indexOf(ticks, end + ticks.length);
			}
			if (end >= 0) {
				out += line.slice(i, end + ticks.length);
				i = end + ticks.length;
				continue;
			}
			out += ticks;
			i += ticks.length;
			continue;
		}
		const open = line.startsWith("%%", i) ? "%%" : line.startsWith("<!--", i) ? "<!--" : null;
		if (open) {
			const close = open === "%%" ? "%%" : "-->";
			const end = line.indexOf(close, i + open.length);
			const newline = line.indexOf("\n", i);
			if (end >= 0 && (open !== "%%" || newline < 0 || end < newline)) {
				out += line.slice(i, end + close.length).replace(/[^\n]/g, "");
				i = end + close.length;
				continue;
			}
		}
		out += line[i++]!;
	}
	return out;
}

export function splitSlideSections(source: string): string[] {
	const parsed = parseMarkdownPage(source);
	const lines = parsed.rawBody.split(/\r\n|\n|\r/);
	const groups: Array<{ lines: string[]; hasNode: boolean }> = [];
	let current: string[] = [];
	let inlineRun: string[] = [];
	const flushInline = (): void => {
		if (inlineRun.length === 0) return;
		current.push(...stripInlineComments(inlineRun.join("\n")).split("\n"));
		inlineRun = [];
	};
	let hasNode = false;
	let fence: { char: string; len: number } | null = null;
	let blockClose: "%%" | "-->" | null = null;
	let paragraphRun = 0;
	let listContinuation = false;
	for (let index = 0; index < lines.length; index++) {
		let raw = lines[index]!;
		if (LIST_START.test(raw)) listContinuation = true;
		else if (raw.trim() === "" || !/^[ \t]/.test(raw)) listContinuation = false;
		if (fence) {
			current.push(raw);
			const close = FENCE_CLOSE.exec(raw)?.[1];
			if (close && close[0] === fence.char && close.length >= fence.len) fence = null;
			continue;
		}
		if (blockClose) {
			const end = raw.indexOf(blockClose);
			if (end < 0) {
				current.push("");
				continue;
			}
			raw = raw.slice(end + blockClose.length);
			blockClose = null;
		}
		if (paragraphRun === 0 && /^(?: {4}|\t)/.test(raw)) {
			flushInline();
			hasNode = true;
			current.push(raw);
			continue;
		}
		if (/^ {0,3}%%[^%]*$/.test(raw)) {
			flushInline();
			hasNode = true;
			blockClose = "%%";
			paragraphRun = 0;
			current.push("");
			continue;
		}
		const htmlSetext = paragraphRun === 0 && /^ {0,3}<!--/.test(raw) && SETEXT_UNDERLINE.test(lines[index + 1] ?? "");
		if (/^ {0,3}<!--/.test(raw) && !htmlSetext) {
			flushInline();
			hasNode = true;
			paragraphRun = 0;
			const end = raw.indexOf("-->", raw.indexOf("<!--") + 4);
			if (end < 0) {
				blockClose = "-->";
				current.push("");
				continue;
			}
			raw = raw.slice(end + 3);
		}
		const open = FENCE.exec(raw)?.[1];
		if (open) {
			flushInline();
			fence = { char: open[0]!, len: open.length };
			hasNode = true;
			paragraphRun = 0;
			current.push(raw);
			continue;
		}
		if (THEMATIC_BREAK.test(raw)) {
			flushInline();
			if (paragraphRun === 1 && SETEXT_UNDERLINE.test(raw)) {
				current.push(raw);
				paragraphRun = 0;
				continue;
			}
			groups.push({ lines: current, hasNode });
			current = [];
			hasNode = false;
			paragraphRun = 0;
			continue;
		}
		if (raw.trim() !== "") hasNode = true;
		paragraphRun = raw.trim() !== "" && !listContinuation &&
			(htmlSetext || INLINE_HTML_LINE.test(raw) || !OPENS_OTHER_BLOCK.test(raw)) ? paragraphRun + 1 : 0;
		if (paragraphRun > 0) inlineRun.push(raw);
		else {
			flushInline();
			current.push(stripInlineComments(raw));
		}
	}
	flushInline();
	groups.push({ lines: current, hasNode });
	const hasFrontmatter = parsed.frontmatter.length > 0;
	return groups.filter((group, i) => (hasFrontmatter && i === 0) || group.hasNode)
		.map((group) => group.lines.join("\n"));
}

export function sectionHash(text: string): string {
	let h = 0x811c9dc5;
	const s = text.trim();
	for (let i = 0; i < s.length; i++) {
		h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
	}
	return (h >>> 0).toString(16).padStart(8, "0");
}

export function sectionHashes(source: string): string[] {
	return splitSlideSections(source).map(sectionHash);
}

export const NOTE_CHECK_CHARS = 240;

const UNCUT = Number.POSITIVE_INFINITY;

const FRONTMATTER_CLASSES = ["frontmatter", "metadata-container"];

export interface DeckSectionEl {
	readonly textContent: string | null;
	readonly children: ArrayLike<DeckSectionEl>;
	readonly classList: { contains(token: string): boolean };
}

function frontmatterTexts(el: DeckSectionEl, out: string[]): string[] {
	const kids = el.children;
	for (let i = 0; i < kids.length; i++) {
		const child = kids[i];
		if (!child) continue;
		if (FRONTMATTER_CLASSES.some((c) => child.classList.contains(c))) {
			out.push(child.textContent ?? "");
			continue;
		}
		frontmatterTexts(child, out);
	}
	return out;
}

export function deckSectionText(section: DeckSectionEl): string {
	let text = section.textContent ?? "";
	for (const skip of frontmatterTexts(section, [])) {
		if (skip === "") continue;
		const at = text.indexOf(skip);
		if (at >= 0) text = text.slice(0, at) + text.slice(at + skip.length);
	}
	return text;
}

export const NOTE_CHECK_NEEDLE_CHARS = 20;

export const NOTE_CHECK_COVERAGE_NUMERATOR = 3;
export const NOTE_CHECK_COVERAGE_DENOMINATOR = 4;

export function normaliseSectionText(text: string, limit: number = NOTE_CHECK_CHARS): string {
	return text
		.replace(/[^\p{L}\p{N}]+/gu, "")
		.toLowerCase()
		.slice(0, limit);
}

const LINK_DEFINITION = /^[ \t]{0,3}\[(?!\^)([^\]\n]+)\]:[ \t]*(?:<[^<>\n]*>|[^\s<]\S*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t\r]*$/gm;

const referenceLabel = (label: string): string => label.trim().replace(/\s+/g, " ").toLowerCase();

const NAMED_REFERENCES =
	"AElig:c6 Aacute:c1 Acirc:c2 Agrave:c0 Alpha:391 ApplyFunction:2061 Aring:c5 Atilde:c3 Auml:c4 Beta:392 Ccedil:c7 Chi:3a7 Dagger:2021 Delta:394 ETH:d0 " +
	"Eacute:c9 Ecirc:ca Egrave:c8 Epsilon:395 Eta:397 Euml:cb Gamma:393 Iacute:cd Icirc:ce Igrave:cc InvisibleComma:2063 InvisibleTimes:2062 Iota:399 " +
	"Iuml:cf Kappa:39a Lambda:39b MediumSpace:205f Mu:39c NegativeMediumSpace:200b NegativeThickSpace:200b NegativeThinSpace:200b " +
	"NegativeVeryThinSpace:200b NewLine:a NoBreak:2060 NonBreakingSpace:a0 Ntilde:d1 Nu:39d OElig:152 Oacute:d3 Ocirc:d4 Ograve:d2 Omega:3a9 Omicron:39f " +
	"Oslash:d8 Otilde:d5 Ouml:d6 Phi:3a6 Pi:3a0 Prime:2033 Psi:3a8 Rho:3a1 Scaron:160 Sigma:3a3 THORN:de Tab:9 Tau:3a4 Theta:398 ThickSpace:205f_200a " +
	"ThinSpace:2009 Uacute:da Ucirc:db Ugrave:d9 Upsilon:3a5 Uuml:dc VeryThinSpace:200a Xi:39e Yacute:dd Yuml:178 ZeroWidthSpace:200b Zeta:396 aacute:e1 " +
	"acirc:e2 acute:b4 aelig:e6 af:2061 agrave:e0 alefsym:2135 alpha:3b1 amp:26 and:2227 ang:2220 apos:27 aring:e5 asymp:2248 atilde:e3 auml:e4 bdquo:201e " +
	"beta:3b2 brvbar:a6 bull:2022 cap:2229 ccedil:e7 cedil:b8 cent:a2 chi:3c7 circ:2c6 clubs:2663 cong:2245 copy:a9 crarr:21b5 cup:222a curren:a4 dArr:21d3 " +
	"dagger:2020 darr:2193 deg:b0 delta:3b4 diams:2666 divide:f7 eacute:e9 ecirc:ea egrave:e8 empty:2205 emsp:2003 emsp13:2004 emsp14:2005 ensp:2002 " +
	"epsilon:3b5 equiv:2261 eta:3b7 eth:f0 euml:eb euro:20ac exist:2203 fnof:192 forall:2200 frac12:bd frac14:bc frac34:be frasl:2044 gamma:3b3 ge:2265 " +
	"gt:3e hArr:21d4 hairsp:200a harr:2194 hearts:2665 hellip:2026 iacute:ed ic:2063 icirc:ee iexcl:a1 igrave:ec image:2111 infin:221e int:222b iota:3b9 " +
	"iquest:bf isin:2208 it:2062 iuml:ef kappa:3ba lArr:21d0 lambda:3bb lang:27e8 laquo:ab larr:2190 lceil:2308 ldquo:201c le:2264 lfloor:230a lowast:2217 " +
	"loz:25ca lrm:200e lsaquo:2039 lsquo:2018 lt:3c macr:af mdash:2014 micro:b5 middot:b7 minus:2212 mu:3bc nabla:2207 nbsp:a0 ndash:2013 ne:2260 ni:220b " +
	"not:ac notin:2209 nsub:2284 ntilde:f1 nu:3bd numsp:2007 oacute:f3 ocirc:f4 oelig:153 ograve:f2 oline:203e omega:3c9 omicron:3bf oplus:2295 or:2228 " +
	"ordf:aa ordm:ba oslash:f8 otilde:f5 otimes:2297 ouml:f6 para:b6 part:2202 permil:2030 perp:22a5 phi:3c6 pi:3c0 piv:3d6 plusmn:b1 pound:a3 prime:2032 " +
	"prod:220f prop:221d psi:3c8 puncsp:2008 quot:22 rArr:21d2 radic:221a rang:27e9 raquo:bb rarr:2192 rceil:2309 rdquo:201d real:211c reg:ae rfloor:230b " +
	"rho:3c1 rlm:200f rsaquo:203a rsquo:2019 sbquo:201a scaron:161 sdot:22c5 sect:a7 shy:ad sigma:3c3 sigmaf:3c2 sim:223c spades:2660 sub:2282 sube:2286 " +
	"sum:2211 sup:2283 sup1:b9 sup2:b2 sup3:b3 supe:2287 szlig:df tau:3c4 there4:2234 theta:3b8 thetasym:3d1 thinsp:2009 thorn:fe tilde:2dc times:d7 " +
	"trade:2122 uArr:21d1 uacute:fa uarr:2191 ucirc:fb ugrave:f9 uml:a8 upsih:3d2 upsilon:3c5 uuml:fc weierp:2118 xi:3be yacute:fd yen:a5 yuml:ff zeta:3b6 " +
	"zwj:200d zwnj:200c";

let namedReferences: Map<string, string> | null = null;

function shownCodePoint(code: number): string {
	if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(0xfffd);
	return code < 0x20 || (code >= 0x7f && code <= 0x9f) ? " " : String.fromCodePoint(code);
}

function shownReference(body: string): string | null {
	if (body.startsWith("#")) {
		const hex = body[1] === "x" || body[1] === "X";
		return shownCodePoint(Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10));
	}
	namedReferences ??= new Map(NAMED_REFERENCES.split(" ").map((entry): [string, string] => {
		const [name = "", codes = ""] = entry.split(":");
		return [name, codes.split("_").map((code) => shownCodePoint(Number.parseInt(code, 16))).join("")];
	}));
	return namedReferences.get(body) ?? null;
}

export function renderedNoteText(text: string): string {
	const code: string[] = [];
	const setAside = (kept: string): string => `\u0001${code.push(kept) - 1}\u0001`;
	const kept = text
		.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm, (_m, _fence, body: string) => setAside(body))
		.replace(/`{1,3}([^`]*)`{1,3}/g, (_m, body: string) => setAside(body));
	const defined = new Set(Array.from(kept.matchAll(LINK_DEFINITION), (m) => referenceLabel(m[1] ?? "")));
	return kept
		.replace(LINK_DEFINITION, "")
		.replace(/<\/?[A-Za-z][^<>]*>/g, " ")
		.replace(/\$\$[\s\S]*?\$\$/g, " ")
		.replace(/\$(?=\S)[^$\n]*?\S\$/g, " ")
		.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*$/gm, " ")
		.replace(/^([ \t]*>[ \t]*)\[![^\]]+\][+-]?/gm, "$1")
		.replace(/!\[\[[^\]]*\]\]/g, " ")
		.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, "$1")
		.replace(/\[\[([^\]]*)\]\]/g, "$1")
		.replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, " ")
		.replace(/!\[([^\]]*)\](?:\[([^\]]*)\])?/g, (m: string, alt: string, ref: string | undefined) => (defined.has(referenceLabel(ref !== undefined && ref.trim() !== "" ? ref : alt)) ? " " : m))
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[[ xX]\]\s/gm, "$1")
		.replace(/^([ \t]*(?:>[ \t]*)*)\d{1,9}[.)][ \t]+/gm, "$1")
		.replace(/(?:^|[ \t])\^[A-Za-z0-9-]+[ \t\r]*$/gm, "")
		.replace(/&(#\d{1,7}|#[xX][0-9A-Fa-f]{1,6}|[A-Za-z][A-Za-z0-9]*);/g, (whole: string, body: string) => shownReference(body) ?? whole)
		// eslint-disable-next-line no-control-regex -- intended
		.replace(/\u0001(\d+)\u0001/g, (_m, i: string) => code[Number(i)] ?? "");
}

export function noteMatchesDeck(
	sectionTexts: readonly string[],
	deckTexts: readonly string[]
): boolean {
	return noteMatchKind(sectionTexts, deckTexts) !== null;
}

export function noteMatchKind(
	sectionTexts: readonly string[],
	deckTexts: readonly string[]
): "letters" | "count" | null {
	if (sectionTexts.length !== deckTexts.length) return null;
	let counted = 0;
	let covered = 0;
	let unshown = false;
	for (let i = 0; i < sectionTexts.length; i++) {
		const note = normaliseSectionText(renderedNoteText(sectionTexts[i] ?? ""));
		const deck = normaliseSectionText(deckTexts[i] ?? "", UNCUT);
		if (note === "" || deck === "") {
			if (note !== "") unshown = true;
			continue;
		}
		counted += note.length;
		covered += coveredLetters(note, deck);
	}
	if (counted === 0) return unshown ? null : "count";
	return covered * NOTE_CHECK_COVERAGE_DENOMINATOR >= counted * NOTE_CHECK_COVERAGE_NUMERATOR ? "letters" : null;
}

function coveredLetters(note: string, deck: string): number {
	const width = NOTE_CHECK_NEEDLE_CHARS;
	if (note.length <= width) return deck.includes(note) ? note.length : 0;
	let covered = 0;
	let end = 0;
	for (let at = 0; at + width <= note.length; at++) {
		if (!deck.includes(note.slice(at, at + width))) continue;
		covered += at + width - Math.max(at, end);
		end = at + width;
	}
	return covered;
}

export interface StoredSlide {
	index: number;
	hash: string;
}

export function remapSlides(
	stored: readonly StoredSlide[],
	current: readonly string[]
): Map<number, number> {
	const moved = new Map<number, number>();
	const byHash = new Map<string, number[]>();
	for (let i = 0; i < current.length; i++) {
		const list = byHash.get(current[i]!);
		if (list) list.push(i);
		else byHash.set(current[i]!, [i]);
	}
	const settled = new Set<number>();
	for (const slide of stored) {
		if (current[slide.index] === slide.hash) settled.add(slide.index);
	}
	const claims = new Map<number, number[]>();
	for (const slide of stored) {
		if (current[slide.index] === slide.hash) continue;
		const matches = byHash.get(slide.hash);
		if (!matches || matches.length !== 1) continue;
		const target = matches[0]!;
		if (target === slide.index || settled.has(target)) continue;
		const list = claims.get(target);
		if (list) list.push(slide.index);
		else claims.set(target, [slide.index]);
	}
	for (const [target, claimants] of claims) {
		let best = claimants[0]!;
		for (const c of claimants) {
			const d = Math.abs(c - target);
			const bd = Math.abs(best - target);
			if (d < bd || (d === bd && c < best)) best = c;
		}
		moved.set(best, target);
	}
	const reserved = new Set(stored.filter(slide => !moved.has(slide.index)).map(slide => slide.index));
	let blocked = true;
	while (blocked) {
		blocked = false;
		for (const [source, target] of moved) {
			if (!reserved.has(target)) continue;
			moved.delete(source);
			reserved.add(source);
			blocked = true;
		}
	}
	return moved;
}

export function keptSlides(
	stored: readonly StoredSlide[],
	current: readonly string[],
	moved: ReadonlyMap<number, number>
): { kept: number; visible: number } {
	let kept = 0;
	let visible = 0;
	for (const slide of stored) {
		if (current[slide.index] === slide.hash) continue;
		if (moved.has(slide.index)) continue;
		kept++;
		if (slide.index < current.length) visible++;
	}
	return { kept, visible };
}

export function remapStrokes(strokes: InkStroke[], moved: Map<number, number>): number {
	if (moved.size === 0) return 0;
	let n = 0;
	for (const s of strokes) {
		const from = slideOfPage(s.page);
		const to = moved.get(from);
		if (to === undefined) continue;
		s.page = pageOfSlide(to);
		n++;
	}
	return n;
}
