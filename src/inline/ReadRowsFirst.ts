import { forceParsing, language, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { Line, Text } from "@codemirror/state";
import { BlockType, type BlockInfo, type EditorView } from "@codemirror/view";
import type { InkStroke } from "../ink/Stroke";
import { AttachFollow } from "./AttachFollow";
import { anchorTop } from "./DocumentTop";
import { heldLineTop } from "./HeldLineTop";
import { tableRows } from "./InkAttachments";
import { isRide, pinsOf, ties } from "../images/NoteImageFollow";
import { inlineInk, instances, type InkOverlayPlugin } from "./InkOverlay";
import { followRead, placedBlockPlaces, rowsWereRead } from "./InkOverlayLineAnchors";
import { lineUnder, shiftedStroke } from "./LineAnchor";
import { canGrow } from "./PageUnderPen";
import { bare } from "./RowsAboveRead";
import { linesUntold, rowTold, tellLines } from "./ToldLines";
import { weScroll } from "./WhoScrolls";

const MOST_MS = 1000;
const ABOVE = 1000;
const SAME_TOP = 0.05;
export const OFF_LIST = 0.5;
const OTHER_LAYOUT = "ink of another width or text size", NO_WORDS = "the words were not read";
const PICTURE = /!\[\[[^\]|#]+\.(?:png|jpe?g|gif|bmp|webp|avif)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\([^)\s]+\.(?:png|jpe?g|gif|bmp|webp|avif)\)/gi;
const NAMED = /(?:`{3}|~{3})[`~]*\s*\S.*/;
const LATE: readonly RegExp[] = [
	/!\[/,
	/>\s*\[!/,
	/<[a-z!/]/i,
	/\$\$|\$[^\s$](?:[^$]*[^\s$])?\$(?!\d)/,
	/`\$?=/,
	NAMED,
];
const WORD_TAGS = /<\/?(?:div|p|center|span|b|i|u|s|em|strong|small|sub|sup|mark|br|hr|h[1-6])(?:\s+(?:align|title|lang|dir)="[^"<>]*")*\s*\/?>/gi;
const PLAIN = new Set("js javascript jsx ts typescript tsx json jsonc yaml yml toml ini css scss less c h cpp c++ cs csharp java kotlin swift go rust rs php py python rb ruby perl lua sh bash shell zsh powershell ps1 bat cmd sql diff txt text plaintext makefile dockerfile haskell scala dart matlab".split(" "));

const reading = new WeakMap<InkOverlayPlugin, Text>(), IN_QUOTE = /^\s*>/;
export const rowsBeingRead = (o: InkOverlayPlugin): boolean => { const doc = reading.get(o); return doc !== undefined && doc === o.view.state.doc; };
const ownHeights = new WeakMap<HTMLElement, readonly [height: string, display: string]>();
const NOT_READ = "Handwriting: the rows above the ink were not read for the export";
export const MARKED = /[*_`~[\]\\#]|==|%%/;
const UNSEEN = 10;
const LIST = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/;
const SPANS = /`[^`]*`|\[\[[^\]]*\]\]/g;
const APART = /^(?:\s*$|#{1,6}\s)/;
const failed = (e: unknown): void => console.error(NOT_READ, e);

export function readRowsFirst(o: InkOverlayPlugin, path: string, today: readonly InkStroke[]): readonly InkStroke[] {
	let kept = today;
	const left = (why: string): readonly InkStroke[] => { console.debug(`${NOT_READ}: ${why}`); return kept; };
	try {
		if (!atRest(o)) return left("the pane is not at rest");
		const { view } = o, { doc } = view.state, { follow } = o.lineAnchors, members = follow.memberMap, list = inlineInk.strokes(path), sig = o.readLineSignature(view);
		const elsewhere = (width: number, font: number): boolean => Math.abs(width - sig.width) > 1 || Math.abs(font - sig.fontPx) > SAME_TOP;
		const pins = pinsOf(follow.attachments), rides = new Map(ties(follow.attachments).filter(isRide).map((t) => [t.id, pins.get(t.target.image)?.id ?? ""]));
		const wordsOf = (group: string): string => rides.get(group) ?? group, records = new Map([...follow.groups()].map((r) => [r.id, r]));
		const lost = new Map<string, number>(), cannot = (why: string): void => { lost.set(why, (lost.get(why) ?? 0) + 1); };
		let last = 0, highest = Infinity;
		const top = (line: number): number => { const l = o.lineLayout()!; return l.lineTop(line) / l.pxPerWorld; };
		const free = new Map<number, { i: number; dy: number }[]>(), guessed = new Map<number, number>();
		const tied = new Set<number>();
		for (const [i, s] of list.entries()) {
			const a = s.lineAnchor, group = members.get(s.id);
			if (group !== undefined) {
				const id = wordsOf(group), r = records.get(id);
				if (!r || !follow.followsText(id)) { cannot(id ? "attached ink whose words are gone" : "ink on a picture that hangs on no words"); continue; }
				if (elsewhere(r.layout.width, r.layout.font)) return left(OTHER_LAYOUT);
				if (foldedAway(view, Math.min(r.target.from, doc.length))) cannot("attached ink in a closed fold");
				last = Math.max(last, doc.lineAt(Math.min(r.target.to, doc.length)).number);
				const { number } = doc.lineAt(Math.min(r.target.from, doc.length)), row = top(number);
				tied.add(number);
				highest = Math.min(highest, row, row - (r.ref.y - s.bbox.y));
				continue;
			}
			if (a && elsewhere(a.width, a.fontPx)) return left(OTHER_LAYOUT);
			const dy = today[i]!.bbox.y - s.bbox.y, at = a && a.line >= 1 && a.line <= doc.lines ? guessed.get(a.line) ?? top(a.line) : NaN;
			if (!a || !(Math.abs(at - a.top - dy) <= SAME_TOP)) { cannot("ink without a line of its own"); continue; }
			guessed.set(a.line, at);
			free.set(a.line, [...(free.get(a.line) ?? []), { i, dy }]);
			last = Math.max(last, a.line);
			highest = Math.min(highest, at, today[i]!.bbox.y);
		}
		if (last === 0 || (view.viewport.from === 0 && view.viewport.to >= doc.line(last).to)) return today;
		if (lost.size > 0) return left([...lost].map(([why, n]) => `${why} (${n})`).join(", "));
		const layout = o.lineLayout()!, code = codeRows(doc), inCode = (n: number): boolean => code.has(doc.line(n).from), quoted = (n: number): boolean => IN_QUOTE.test(doc.line(n).text), barred = (n: number): boolean => doc.line(n).text.includes("|");
		let first = doc.lineAt(view.lineBlockAt(doc.line(lineUnder(highest * layout.pxPerWorld + SAME_TOP, doc.lines, (n) => layout.lineTop(n))).from).from).number;
		while (first > 1 && ((inCode(first) && inCode(first - 1)) || (quoted(first) && quoted(first - 1)) || (barred(first) && barred(first - 1)))) first--;
		const drawn = heightsDrawn(o, first, last, code);
		if (typeof drawn === "string") return left(drawn);
		const plain = plainInPane(view, code) || bare(view, inPane(view), code);
		if (plain) return left(plain);
		kept = today.map((s, i) => (s === list[i] ? s : { ...s, points: s.points.map((p) => ({ ...p })), bbox: { ...s.bbox } }));
		const out = kept.slice(), words = new AttachFollow();
		words.paneText = follow.paneText;
		words.setList(follow.attachments, new Map([...follow.groups()].filter(({ id }) => !follow.followsText(id)).map(({ id }) => [id, "needs-reattachment" as const])));
		const lacks = (): string => {
			const rows = Array.from(view.contentDOM.children), { from } = doc.line(first), { to } = doc.line(last);
			return undressed(view, rows, from, to, code) || bare(view, rows.filter((el) => el.classList.contains("cm-line") && view.posAtDOM(el) >= from), code, from, to);
		};
		const start = performance.now(), why = walk(o, path, last, drawn, lacks, (from, to) => {
			const plain = lacks();
			if (plain) return plain;
			for (let n = Math.max(from, first); n <= Math.min(to, last); n++) { const { late } = growing(view, doc.line(n), code, true); if (late) return `line ${n}, ${late}`; }
			const { held, lagged } = followRead(o, Infinity, words);
			if (held || lagged) return NO_WORDS;
			const rows = new Map(Array.from(view.contentDOM.children).filter((el) => !el.classList.contains("cm-gap")).reverse().map((el) => [view.posAtDOM(el), el] as const));
			for (const line of new Set([...free.keys(), ...tied])) if (line >= from && line <= to) {
				const { from: pos, top: told } = view.lineBlockAt(doc.line(line).from), stands = heldLineTop(o, { pos, el: rows.get(pos) });
				if (!stands.painted || Math.abs(stands.top - told / (view.scaleY || 1)) > OFF_LIST) return `line ${line}, painted off its place in the editor's list`;
				const by = top(line) - (guessed.get(line) ?? NaN);
				for (const { i, dy } of free.get(line) ?? []) if (by !== 0) out[i] = shiftedStroke(list[i]!, dy + by);
				free.delete(line);
				tied.delete(line);
			}
			return "";
		});
		if (why) return left(why);
		if (free.size > 0 || list.some(({ id }) => members.has(id) && !words.groupOffset(wordsOf(members.get(id)!)))) return left(NO_WORDS);
		console.debug(`Handwriting: the rows down to line ${last} were read for the export, ${Math.round(performance.now() - start)} ms`);
		return list.map((s, i) => (members.has(s.id) ? words.exported(s) : out[i]!));
	} catch (e) {
		failed(e);
		return kept;
	}
}

function foldedAway(view: EditorView, pos: number): boolean {
	const { from } = view.state.doc.lineAt(pos), block = view.lineBlockAt(pos);
	return (typeof block.type === "number" ? [block] : block.type).some((b) => b.type === BlockType.Text && b.from < from && b.to >= from);
}

export function atRest(o: InkOverlayPlugin): boolean {
	const { view, router } = o, { contentDOM } = view, active = contentDOM.ownerDocument.activeElement;
	return !!o.container && !o.retiring && !o.inUpdate && o.pinchScaleNow === 1 && !o.pinchHeld() && !o.pinchPreview && !o.panAnchorHold && !o.measureHold && !canGrow(o) && !o.lineAnchors.justHome && !o.lineAnchors.windowOpen
		&& !o.frame.locked && o.builder === null && !router?.isStroking && !router?.hasActiveNavigation && !view.composing
		&& view.scrollDOM.clientHeight > 0 && (active === contentDOM || !contentDOM.contains(active)) && !!o.lineLayout();
}

export function codeRows(doc: Text): ReadonlySet<number> {
	const rows = new Set<number>();
	let fence = "", quoted = false, from = 0;
	for (const text of doc.iterLines()) {
		if (quoted && !IN_QUOTE.test(text)) fence = "";
		const [, mark = "", rest = ""] = (fence ? /^[\s>]*(`{3,}|~{3,})([^`]*)$/ : /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})([^`]*)$/).exec(text) ?? [];
		if (fence || mark) rows.add(from);
		if (!fence) [fence, quoted] = [mark, IN_QUOTE.test(text)];
		else if (mark.startsWith(fence) && !rest.trim()) fence = "";
		from += text.length + 1;
	}
	return rows;
}

interface Run { first: Line; last: Line; alone: boolean }
const runs = new WeakMap<Text, Partial<Record<"quoted" | "filled", Run>>>();
function wordsAlone(doc: Text, from: number, text: string): Run | null {
	if (!text.trim()) return null;
	const quoted = text.startsWith(">"), kind = quoted ? "quoted" : "filled", known = runs.get(doc) ?? {};
	let run = known[kind];
	if (!run || from < run.first.from || from > run.last.to) {
		let first = doc.lineAt(from), last = first;
		const goesOn = quoted ? /^>/ : /\S/;
		while (first.number > 1 && goesOn.test(doc.line(first.number - 1).text)) first = doc.line(first.number - 1);
		while (last.number < doc.lines && goesOn.test(doc.line(last.number + 1).text)) last = doc.line(last.number + 1);
		const mark = /^>\s?\[![\w-]+\](?![+-])|^<\w/.exec(first.text)?.[0] ?? "", rows = mark ? doc.sliceString(first.from, last.to) : "", rest = quoted ? rows.slice(mark.length) : rows.replace(WORD_TAGS, "");
		run = { first, last, alone: !!mark && !/`|~{3}/.test(rest) && !LATE.some((late) => late.test(rest)) };
		runs.set(doc, { ...known, [kind]: run });
	}
	return run.alone ? run : null;
}

function lateMark(text: string, inCode: boolean): string {
	for (const kind of inCode ? [NAMED] : LATE) {
		const found = kind.exec(text)?.[0];
		if (found && !PLAIN.has(found.replace(/^[`~]+\s*/, "").trimEnd().toLowerCase())) return found;
	}
	return "";
}

export const DIVIDER = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const divides = ({ from, text }: { from: number; text: string }, block: BlockInfo): boolean => typeof block.type === "number" && block.type !== BlockType.Text && block.height >= 1 && block.from === from && block.to === from + text.length && DIVIDER.test(text);

export function growing(view: EditorView, { from, text }: { from: number; text: string }, code: ReadonlySet<number>, drawn = false): { late: string; picture: boolean; block: BlockInfo; other: boolean } {
	const { doc } = view.state, block = view.lineBlockAt(from), rest = text.includes("![") ? text.replace(PICTURE, "") : text, picture = !code.has(from) && rest !== text && /^[\s>*+\-\d.)]*$/.test(rest), other = block.type !== BlockType.Text && block.from === from;
	if (picture || outOfSight(doc, block) || divides({ from, text }, block)) return { late: "", picture, block, other };
	const mark = lateMark(text, code.has(from)), words = mark || other ? wordsAlone(doc, from, text) : null;
	if (words && (!drawn || (block.type !== BlockType.Text && block.from === words.first.from && block.to >= words.last.from && block.to <= words.last.to))) return { late: "", picture, block, other };
	if (mark) return { late: mark.slice(0, 3), picture, block, other };
	if (!other || tableRows(doc.sliceString(from, block.to), from)) return { late: "", picture, block, other };
	return { late: `a block (${(typeof block.type === "number" ? [block] : block.type).map((b) => b.widget?.constructor.name).filter(Boolean).join(", ")})`, picture, block, other };
}

export function propertiesEnd(doc: Text): number {
	if (doc.line(1).text === "---") for (let n = 2; n <= Math.min(doc.lines, 500); n++) if (doc.line(n).text.trimEnd() === "---") return doc.line(n).to;
	return 0;
}
const outOfSight = (doc: Text, block: BlockInfo): boolean => block.type !== BlockType.Text && block.from === 0 && block.height < 1 && doc.line(1).text === "---";

const lettersAcross = (view: EditorView): number => view.contentDOM.clientWidth / view.defaultCharacterWidth;
const standsHigh = (view: EditorView, block: BlockInfo, length: number, across: number): boolean => block.height > (2 + length / across) * view.defaultLineHeight;

export function looseRows(doc: Text, code: ReadonlySet<number>, marked = Infinity): ReadonlySet<number> {
	const rows = new Set<number>();
	let from = 0, before = 0, loose = true, open = "", begun = 0, drawn = false;
	for (const text of doc.iterLines()) {
		const bare = text.replace(SPANS, ""), inCode = code.has(from), apart = inCode || APART.test(text);
		if (open === "\n" && !text.trim()) open = "";
		drawn = inCode && (drawn || lateMark(text, true) !== "");
		if (inCode) {
			loose = true;
			if (!drawn && !open && !IN_QUOTE.test(text)) rows.add(from);
		} else {
			let inside = open !== "";
			if (!inside && (/^\s*</.test(text) || bare.includes("|"))) rows.delete(before);
			if (from < marked) for (const [mark] of bare.matchAll(/\$\$|<!--|-->/g)) {
				if (!open) begun = from;
				open = !open ? (mark === "-->" ? "" : mark) : mark === (open === "<!--" ? "-->" : open) ? "" : open;
			}
			if (!open && !inside && /^\s*<(?!!--)[a-z/!?]/i.test(text)) open = /^\s*<(?:pre|script|style|textarea)\b/i.test(text) ? "<" : "\n";
			inside ||= open !== "";
			if (open === "<" && /<\/(?:pre|script|style|textarea)>/i.test(text)) open = "";
			if (inside) loose = !open;
			else {
				loose = apart || (loose && !bare.includes("|") && !IN_QUOTE.test(text.replace(LIST, "")));
				if (loose) rows.add(from);
			}
		}
		before = apart ? -1 : from;
		from += text.length + 1;
	}
	return marked === Infinity && (open === "$$" || open === "<!--") ? looseRows(doc, code, begun) : rows;
}
function guessedRight(view: EditorView, line: Line, loose: () => ReadonlySet<number>): boolean {
	const { doc } = view.state, { from, to } = line, block = view.lineBlockAt(from);
	return outOfSight(doc, block) || divides(line, block) || (block.type === BlockType.Text && block.from === from && block.to === to && (to <= propertiesEnd(doc) || loose().has(from)));
}

export const noteZoomed = (path: string): boolean => [...instances].some((o) => !!o.container && o.pinchScaleNow !== 1 && o.filePath() === path);

export function stillGrows(path: string, doc: Text, lines: readonly number[]): boolean {
	if (!path) return [...doc.iterLines()].some((row) => lateMark(row, false) !== "" || row.replace(SPANS, "").includes("|"));
	const panes = [...instances].filter((o) => !!o.container && !!o.view?.state && o.filePath() === path && o.view.state.doc.eq(doc));
	let ofCode: ReadonlySet<number> | undefined, ofWords: ReadonlySet<number> | undefined;
	const code = (): ReadonlySet<number> => (ofCode ??= codeRows(doc)), loose = (): ReadonlySet<number> => (ofWords ??= looseRows(doc, code()));
	const unsure = ({ lineAnchors, view }: InkOverlayPlugin): boolean => lineAnchors.guesses(lines) && lines.some((n) => lineAnchors.guesses([n]) && !guessedRight(view, doc.line(n), loose));
	if (panes.length === 0 ? lines.length > UNSEEN && !lines.every((n) => loose().has(doc.line(n).from)) : panes.every(unsure)) return true;
	const any = (code: ReadonlySet<number>): boolean => lines.some((n) => {
		const line = doc.line(n), two = n < doc.lines ? doc.sliceString(line.from, doc.line(n + 1).to) : "", table = two.includes("|") && tableRows(two, line.from) !== null;
		if (panes.length === 0) return table || lateMark(line.text, code.has(line.from)) !== "";
		return panes.some(({ view }) => {
			const { late, picture, block } = growing(view, line, code, true), caret = view.state.selection.ranges.some((r) => r.from <= line.to && r.to >= line.from);
			if (picture) return caret || line.text.split("![").length > 2 || block.from < line.from || block.to > line.to || !standsHigh(view, block, line.length, lettersAcross(view));
			return late !== "" || (table && block.type === BlockType.Text) || (caret && block.height > 1.5 * view.defaultLineHeight && MARKED.test(line.text) && view.viewport.from === 0 && view.viewport.to >= doc.length);
		});
	});
	return any(new Set()) && any(code());
}

export function heightsDrawn({ view, lineAnchors }: InkOverlayPlugin, first: number, last: number, code: ReadonlySet<number>, passes?: (line: number, near: boolean, why: string) => boolean): Map<number, number> | string {
	const { doc } = view.state, drawn = new Map<number, number>(), placed = placedBlockPlaces(view.state), across = lettersAcross(view);
	const shown = new Set(inPane(view).map((el) => view.posAtDOM(el))), edge = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
	const read = ({ to }: BlockInfo): boolean => !lineAnchors.guesses([doc.lineAt(to).number]);
	let n = 0, from = 0;
	for (const text of doc.iterLines()) {
		if (passes && n === last) break;
		const at = from, { late, picture, block, other } = growing(view, { from, text }, code);
		from += text.length + 1;
		n++;
		const own = placed.some((p) => p >= at && p < from), before = (!!late || picture || other || own) && standsHigh(view, block, text.length, across) && read(block), between = n >= first && n <= last;
		const near = shown.has(at) || (before && block.top < edge && block.bottom > edge - ABOVE);
		const why = own && (n <= last || shown.has(at)) ? "a handwriting block" : late && (between || near) ? late : picture && near ? "a picture in the pane or close above it" : picture && !before && between ? "a picture not drawn yet" : passes && picture && between && text.split("![").length > 2 ? "more than one picture in a row" : "";
		if (why && !passes?.(n, near, why)) return `line ${n}, ${why}`;
		if (before) drawn.set(block.from, block.height);
	}
	return drawn;
}

export function walk(o: InkOverlayPlugin, path: string, last: number, drawn: ReadonlyMap<number, number>, lacks: () => string, seen: (from: number, to: number) => string, first = 1, told: (why: string) => void = () => rowsWereRead(o, path)): string {
	const { view } = o, { doc } = view.state, end = doc.line(last).to, at = view.scrollDOM, until = performance.now() + MOST_MS;
	const measure = (): boolean => {
		let ran = false;
		view.requestMeasure({ read: () => { ran = true; } });
		view.elementAtHeight(0);
		return ran;
	};
	const short = (): boolean => !!view.state.facet(language) && (syntaxTree(view.state).length < view.viewport.to || !syntaxTreeAvailable(view.state, view.viewport.to)), UNPARSED = "the text is not parsed that far";
	const look = (lacks?: () => string, again = false): boolean => {
		for (let round = 0; measure(); round++) {
			const parse = short();
			if (round === 3 || (!parse && !again && !linesUntold(view) && !lacks?.())) return true;
			again &&= parse;
			if (parse) forceParsing(view, view.viewport.to, Math.max(50, until - performance.now()));
			if (!tellLines(view)) return true;
			view.dispatch({});
		}
		return false;
	};
	const held = heldInPane(o, path), left = at.scrollLeft + (o.scrollResidual?.x ?? 0), scrolled = (): number => at.scrollTop + (o.scrollResidual?.y ?? 0);
	const changed = (): boolean => view.state.doc !== doc, CHANGED = "the text was changed meanwhile";
	const now = (pos: number): number => { const { doc: other } = view.state; return !changed() || other.sliceString(0, pos) === doc.sliceString(0, pos) ? pos : Math.max(0, pos + other.length - doc.length); };
	const stands = (): number => (held.row !== undefined ? heldLineTop(o, { pos: now(held.row) }).top : held.stroke !== undefined ? o.noteStrokes(path).find(({ id }) => id === held.stroke)!.bbox.y * o.fontZoom : 0) - scrolled();
	const place = stands(), behavior = at.style.scrollBehavior, UNMEASURED = "the editor measured nothing";
	if (!measure()) return UNMEASURED;
	const text = view.contentDOM.getBoundingClientRect(), pane = at.getBoundingClientRect(), aside = text.right <= pane.left || text.left >= pane.right ? (text.left - pane.left) / o.cssScale : 0;
	const NO_FURTHER = "the pane goes no further", boxes = new Set<HTMLElement>(), keep = (): boolean => changed() || heightsKept(view, end, drawn, boxes, measure);
	const under = (top: number): number => Math.floor((anchorTop(view, o.contentStyle?.paddingTop, o.cssScale) + top - at.getBoundingClientRect().top) / o.cssScale) - 1;
	let begun = false;
	const down = (): string => {
		if (view.state.facet(language) && !forceParsing(view, Math.max(end, view.viewport.to), MOST_MS / 2)) return UNPARSED;
		begun = true;
		at.setCssStyles({ scrollBehavior: "auto" });
		weScroll(at);
		if (aside) at.scrollLeft = left + aside;
		at.scrollTop = first > 1 ? at.scrollTop + under(view.lineBlockAt(doc.line(first).from).top) : 0;
		for (let to = first > 1 ? doc.line(first - 1).to : -1, joint = NaN; ;) {
			if (!look(lacks, Number.isNaN(joint))) return UNMEASURED;
			if (!keep()) return "a picture or block stands lower than before";
			if (changed()) return CHANGED;
			if (short()) return UNPARSED;
			const shown = view.viewport, was = at.scrollTop;
			if (shown.from > to + 1 || (to >= 0 && Math.abs(view.lineBlockAt(to).bottom - joint) > SAME_TOP)) return "two steps do not meet";
			const why = seen(doc.lineAt(shown.from).number, doc.lineAt(shown.to).number);
			if (changed()) return CHANGED;
			if (why) return why;
			if (shown.to >= end) return "";
			if (performance.now() > until) return "it takes too long";
			if (shown.to <= to) return NO_FURTHER;
			to = shown.to;
			joint = view.lineBlockAt(to).bottom;
			at.scrollTop = was + under(joint);
			if (!(at.scrollTop > was)) return NO_FURTHER;
		}
	};
	const back = (): void => {
		for (let round = 0; begun && round < 5; round++) {
			look();
			keep();
			const was = at.scrollTop;
			o.setViewportScroll(left + aside, Math.max(0, scrolled() + stands() - place));
			if (at.scrollTop === was) return;
		}
	};
	const tried = (step: () => string | void): string => { try { return step() ?? ""; } catch (e) { failed(e); return "an error"; } };
	let ended = "an error";
	reading.set(o, doc);
	return [
		(): string => (ended = down()),
		(): void => { if (boxes.size) { look(); keep(); } },
		(): void => { if (begun) o.setViewportScroll(left + aside, Math.max(0, scrolled() + stands() - place)); },
		back,
		(): void => { reading.delete(o); told(ended); },
		back,
		(): void => { if (aside) o.setViewportScroll(left, scrolled()); },
		(): void => { at.style.scrollBehavior = behavior; },
		(): void => { if (boxes.size) o.winRef.setTimeout(() => boxes.forEach((box) => { [box.style.minHeight, box.style.display] = ownHeights.get(box)!; ownHeights.delete(box); }), MOST_MS); },
	].map((step) => tried(step)).find(Boolean) ?? "";
}

export function inPane(view: EditorView): Element[] {
	const pane = view.scrollDOM.getBoundingClientRect();
	return Array.from(view.contentDOM.children).filter((el) => { const r = el.getBoundingClientRect(); return !el.classList.contains("cm-gap") && r.bottom > pane.top && r.top < pane.bottom; });
}

export function plainInPane(view: EditorView, code: ReadonlySet<number>): string {
	const { state } = view, rows = inPane(view), last = rows.at(-1), plain = undressed(view, rows, 0, Infinity, code);
	if (plain) return `${plain}, and it shows in the pane`;
	const untold = linesUntold(view) && rows.find((el) => el.classList.contains("cm-line") && !rowTold(view, view.posAtDOM(el)));
	if (untold) return `line ${state.doc.lineAt(view.posAtDOM(untold)).number} shows in the pane, and the app was not told of it`;
	return last && state.facet(language) && !syntaxTreeAvailable(state, view.lineBlockAt(view.posAtDOM(last)).to) ? "the text is not parsed to the end of the pane" : "";
}

function heldInPane(o: InkOverlayPlugin, path: string): { row?: number; stroke?: string } {
	const { view } = o, pane = view.scrollDOM.getBoundingClientRect(), top = anchorTop(view, o.contentStyle?.paddingTop, o.cssScale), down = (pane.top - top) / o.cssScale, scale = view.scaleY || 1;
	const [el] = inPane(view);
	if (el) return { row: view.posAtDOM(el) };
	if (view.lineBlockAt(view.state.doc.length).bottom / scale > down) return { row: view.lineBlockAtHeight(Math.max(0, down) * scale).from };
	const stroke = o.noteStrokes(path).find(({ bbox }) => (bbox.y + bbox.height) * o.fontZoom > down && bbox.y * o.fontZoom < down + pane.height / o.cssScale);
	return stroke ? { stroke: stroke.id } : {};
}

function heightsKept(view: EditorView, end: number, drawn: ReadonlyMap<number, number>, boxes: Set<HTMLElement>, measure: () => boolean): boolean {
	if (drawn.size === 0) return true;
	const boxOf = (el: Element) => (el.classList.contains("cm-line") ? el.querySelector("img:not(.cm-widgetBuffer), .internal-embed, [contenteditable=false]") : el) as HTMLElement | null;
	const off = () => Array.from(view.contentDOM.children).filter((el) => !el.classList.contains("cm-gap")).flatMap((el) => {
		const pos = view.posAtDOM(el), { from, height } = view.lineBlockAt(pos), by = (drawn.get(from) ?? height) - height, box = boxOf(el);
		return by > 1 || (by < -1 && box && ownHeights.has(box)) ? [{ pos, by, box }] : [];
	});
	let short = off();
	for (let round = 0; short.length > 0 && round < 3; round++) {
		for (const { by, box } of short) if (box) {
			if (!ownHeights.has(box)) { ownHeights.set(box, [box.style.minHeight, box.style.display]); boxes.add(box); }
			if (box.ownerDocument.defaultView!.getComputedStyle(box).display === "inline") box.setCssStyles({ display: "inline-block" });
			box.style.minHeight = `${box.getBoundingClientRect().height + by}px`;
		}
		measure();
		short = off();
	}
	return short.every(({ pos }) => pos > end);
}

export function undressed(view: EditorView, rows: readonly Element[], start: number, end: number, code: ReadonlySet<number>): string {
	for (const el of rows) {
		if (!el.classList.contains("cm-line") || /HyperMD-codeblock/.test(el.className)) continue;
		const { from, text, number } = view.state.doc.lineAt(view.posAtDOM(el));
		if (from > end) break;
		if (from >= start && text.trim() && code.has(from)) return `line ${number}, a block of code has no look yet`;
		if (/^#{1,6}\s/.test(text) && !/HyperMD-header/.test(el.className)) return `line ${number}, a heading has no look yet`;
	}
	return "";
}
