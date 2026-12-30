import type { EditorState, Line, Text } from "@codemirror/state";
import { BlockType, type EditorView } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import { columnRefOf } from "../ink/ColumnRef";
import type { InkStroke } from "../ink/Stroke";
import { heldLineTop } from "./HeldLineTop";
import { tableRows } from "./InkAttachments";
import { onInkChanged } from "./InkEvents";
import { inlineInk, instances, type InkOverlayPlugin } from "./InkOverlay";
import { passOverOldInk, rowsWereRead, textOfNoteBefore } from "./InkOverlayLineAnchors";
import { markContentForMeasure } from "./InkOverlayViewportBox";
import { LANDED_MS, underSignature } from "./LineAnchor";
import { atRest, codeRows, DIVIDER, growing, heightsDrawn, inPane, looseRows, MARKED, OFF_LIST, plainInPane, propertiesEnd, undressed, walk } from "./ReadRowsFirst";
import { linesUntold } from "./ToldLines";

const QUIET_MS = 300, STILL_MS = 100;
const FIRST_MS = 2000, FIRST_MOST_MS = 5000;
const PIECE_MS = 90, BETWEEN_MS = 20;
const AT_ONCE = 200, SLOWER_MS = 1000;
const HELD = 10;
const SCANS = 20, A_PIECE = 5, GIVE_UP = 60;
const LATER = "later", STOPS = "a row to stop at", UNTOLD = "rows the app was not told of", FONTS = "a font on its way", HIDES = "rows are hidden behind it", BARE = "it gets no look", OFF = "painted off its place in the editor's list", CARET = "the caret is in it, and it is higher so", ANOTHER = "it is not as high any more as it was found", PASSED = "a hand has gone past it, and it was not asked for its look", TYPED = "it is not the row that stood there as the ink came";

interface Plan { code: ReadonlySet<number>; drawn: ReadonlyMap<number, number>; stop: number; why: string; end: number; from: number; next: number; high: number[]; done: boolean; size: string; pieces: number; ms: number }
interface Watch { path: string; timer: number; due: number; looks: number; scans: number; row: number; lost: number; far: number; at: number; state: EditorState | null; strokes: number; moving: boolean; held: number; plan: Plan | null; given: { doc: Text; line: number } | null; off(): void }
const watches = new WeakMap<InkOverlayPlugin, Watch>();
const ended = new WeakMap<InkOverlayPlugin, { doc: Text; asked: number; stop: number; size: string; high: number; hides: boolean; caret: boolean; turns: number; wide: boolean }>();

const sizes = new WeakMap<InkOverlayPlugin, string>();
const byHand = new WeakMap<InkOverlayPlugin, number>();

const unread = ({ view: { state: { doc }, viewport: { from, to } }, lineAnchors }: InkOverlayPlugin, path: string): boolean =>
	Math.min(lineAnchors.measuredFor(path), lineAnchors.asked) + 1 < doc.lineAt(from).number || (lineAnchors.halt > 0 && lineAnchors.halt <= doc.lineAt(to).number);

interface Came { path: string; ink: symbol | undefined; doc: Text | null; read: Map<string, { to: number; end: number }>; shown: { sig: ReturnType<InkOverlayPlugin["readLineSignature"]>; at: number } | null; waits: boolean; left: Text | null }
const came = new WeakMap<InkOverlayPlugin, Came>();
function widthOf(path: string): number | null {
	const rec = inlineInk.byPath?.get(path);
	return rec?.basePage?.columnRefPx ?? rec?.columnRefPx ?? columnRefOf(inlineInk.strokes(path), inlineInk.fontRefPx(path)) ?? null;
}
const widthless = (path: string): boolean => widthOf(path) === null;
function onRecord(o: InkOverlayPlugin, path: string): Came | undefined {
	const was = came.get(o);
	if (was?.ink) was.path = inlineInk.pathForHistoryIdentity(was.ink) ?? was.path;
	return was?.path === path ? was : undefined;
}
function cameAs(o: InkOverlayPlugin, path: string): Came | undefined {
	const was = onRecord(o, path);
	if (was) return was;
	if (inlineInk.strokes(path).length === 0 || textOfNoteBefore(o)) return undefined;
	const is: Came = { path, ink: inlineInk.byPath?.get(path)?.historyIdentity, doc: widthless(path) ? o.view.state.doc : null, read: new Map(), shown: null, waits: false, left: null };
	came.set(o, is);
	return is;
}
const asShown = ({ lineAnchors: { sig } }: InkOverlayPlugin, { shown }: Came): boolean => !!sig && !!shown && sig.fontPx === shown.sig.fontPx && underSignature(sig, shown.sig);
function owes(o: InkOverlayPlugin, path: string): boolean {
	const is = onRecord(o, path);
	return !!is && is.waits && is.left !== o.view.state.doc && o.lineAnchors.booked.length > 0 && !widthless(path) && asShown(o, is);
}
function waitsAnywhere(o: InkOverlayPlugin, path: string, src: readonly InkStroke[], stop = 0): boolean {
	const { lineAnchors } = o, { asked } = lineAnchors;
	lineAnchors.asked = 0;
	try { return lineAnchors.waitsBelow(path, src, stop); } finally { lineAnchors.asked = asked; }
}
let hearing: (() => void) | null = null;
function hears(): void {
	hearing ??= onInkChanged((path) => {
		const waiting = [...instances].filter((o) => !o.destroyed && came.get(o)?.waits);
		for (const o of waiting) if (o.container && o.filePath() === path && owes(o, path)) rowsAboveSoon(o, path);
		if (waiting.length > 0) return;
		hearing?.();
		hearing = null;
	});
}
function sameRows(was: Text, is: Text): number {
	if (was.eq(is)) return is.lines;
	const a = was.iterLines(), b = is.iterLines();
	let n = 0;
	while (!a.next().done && !b.next().done && a.value === b.value) n++;
	return n;
}
function standsAsRead(o: InkOverlayPlugin, { read }: Came, size: string): boolean {
	const first = read.get(size);
	return !first || (first.to <= o.view.state.doc.lines && Math.abs(o.lineLayout()!.lineTop(first.to + 1) - first.end) <= OFF_LIST);
}
function tiesTo(o: InkOverlayPlugin, path: string, to: number, size: string): number {
	const is = cameAs(o, path);
	if (is && !is.doc) return Infinity;
	const wide = widthOf(path), font = inlineInk.fontRefPx(path), { sig } = o.lineAnchors, { doc } = o.view.state;
	if (!is?.doc || wide === null || !sig || Math.abs(sig.width * (font ? font / sig.fontPx : 1) - wide) > 1 || !asShown(o, is) || !standsAsRead(o, is, size)) return 0;
	const same = sameRows(is.doc, doc);
	return same < to ? 0 : same < doc.lines ? same : Infinity;
}
function goesOn(o: InkOverlayPlugin, path: string, to: number, size: string, ties: number): void {
	const is = cameAs(o, path), { doc } = o.view.state;
	if (!is?.doc) return;
	if (to > (is.read.get(size)?.to ?? 0) && standsAsRead(o, is, size) && sameRows(is.doc, doc) >= to) is.read.set(size, { to, end: o.lineLayout()!.lineTop(to + 1) });
	is.waits = ties < Infinity;
	is.left = is.waits && !widthless(path) ? doc : null;
	if (is.waits) hears();
}

const landed = new WeakMap<InkOverlayPlugin, { path: string; turns: number }>();
const zoomedSince = (o: InkOverlayPlugin, path: string): boolean => { const was = landed.get(o); return was?.path === path && was.turns !== o.lineAnchors.turns; };
function backAtFull(o: InkOverlayPlugin, path: string, rests = false): void {
	const { lineAnchors } = o, { turns, asked } = lineAnchors;
	lineAnchors.watchZooms?.();
	if (landed.get(o)?.path !== path) landed.set(o, { path, turns: lineAnchors.forgotten });
	if (lineAnchors.guessed && !(lineAnchors.justHome && lineAnchors.settled)) standSoon(o, path);
	if (!zoomedSince(o, path) || o.pinchScaleNow !== 1) return;
	if (!seenToNow(o, rests)) return askAtFrame(o, path);
	const src = inlineInk.strokes(path);
	if (src.length === 0) return lineAnchors.trustZoomed();
	landed.set(o, { path, turns });
	try {
		lineAnchors.asked = 0;
		if (!lineAnchors.waitsBelow(path, src)) return lineAnchors.trustZoomed();
	} catch (e) {
		console.error("Handwriting: the ink was not asked for after a zoom", e);
		return;
	} finally { lineAnchors.asked = asked; }
	lineAnchors.forgetZoomed();
	o.winRef.clearTimeout(o.lineAnchorPassTimer);
	o.armLineAnchorPass(path, LANDED_MS);
	standSoon(o, path);
	restsSoon(o, path, lineAnchors.turns);
}
const seenToNow = (o: InkOverlayPlugin, rests: boolean): boolean => !o.pinchHeld() && !o.lineAnchors.windowOpen && (rests || o.lineAnchors.standsStill) && !o.lineLayout()?.old;
const askedAtFrame = new WeakMap<InkOverlayPlugin, number>();
function askAtFrame(o: InkOverlayPlugin, path: string): void {
	const { turns } = o.lineAnchors;
	if (askedAtFrame.get(o) === turns || typeof o.winRef?.requestAnimationFrame !== "function") return;
	askedAtFrame.set(o, turns);
	let until = performance.now() + LANDED_MS;
	const frame = (): void => {
		const shown = !o.destroyed && !!o.container;
		if (shown && o.pinchHeld()) until = performance.now() + LANDED_MS;
		else {
			const waits = shown && askedAtFrame.get(o) === turns && o.filePath() === path && o.pinchScaleNow === 1 && zoomedSince(o, path), now = waits && seenToNow(o, false);
			if (!waits || now || performance.now() > until) {
				if (now) backAtFull(o, path);
				return;
			}
		}
		o.winRef.requestAnimationFrame(frame);
	};
	o.winRef.requestAnimationFrame(frame);
}
const REST_FRAMES = 5, MOST_FRAMES = 10, MOST_MS = 500;
function restsSoon(o: InkOverlayPlugin, path: string, turns: number): void {
	const from = performance.now();
	if (typeof o.winRef?.requestAnimationFrame !== "function") return;
	let frames = 0, still = 0, drawn = o.lineDrawnAt;
	const frame = (): void => {
		const { lineAnchors } = o, now = performance.now();
		if (o.destroyed || !o.container || o.filePath() !== path || lineAnchors.turns !== turns || !lineAnchors.justHome || lineAnchors.settled) return;
		frames++;
		still = o.lineDrawnAt === drawn ? still + 1 : 0;
		drawn = o.lineDrawnAt;
		if ((still >= REST_FRAMES && now - Math.max(from, drawn) >= QUIET_MS) || (frames >= MOST_FRAMES && now - from >= MOST_MS)) {
			lineAnchors.settle();
			rowsStand(o);
		} else o.winRef.requestAnimationFrame(frame);
	};
	o.winRef.requestAnimationFrame(frame);
}
const standing = new WeakSet<InkOverlayPlugin>();
function standSoon(o: InkOverlayPlugin, path: string): void {
	if (standing.has(o) || typeof o.winRef?.requestAnimationFrame !== "function") return;
	standing.add(o);
	o.winRef.requestAnimationFrame(() => {
		standing.delete(o);
		if (!o.destroyed && o.container && o.filePath() === path) rowsStand(o);
	});
}
export function rowsStand(o: InkOverlayPlugin, pass = false): void {
	const { view, lineAnchors } = o;
	if (o.pinchScaleNow !== 1 || !lineAnchors.guessed) return;
	const soon = lineAnchors.justHome ? (lineAnchors.settled ? "rest" : "words") : "";
	if (soon && linesUntold(view)) return;
	const painted = new Map<number, number>();
	for (const el of Array.from(view.contentDOM?.children ?? [])) if (!el.classList.contains("cm-gap")) {
		const { from } = view.lineBlockAt(view.posAtDOM(el));
		painted.set(from, (painted.get(from) ?? 0) + el.getBoundingClientRect().height);
	}
	if (![...painted.values()].some((high) => high > 0)) {
		if (pass && !soon) lineAnchors.stand(1, Infinity, false);
		return;
	}
	const { doc } = view.state, lacks = soon === "rest" ? lookless(view) : null;
	for (const [from, high] of painted) {
		const { height, to } = view.lineBlockAt(from), first = doc.lineAt(from).number;
		if (Math.abs(high - height) <= OFF_LIST && !lacks?.(first)) lineAnchors.stand(first, doc.lineAt(to).number, true, soon);
	}
}
function lookless(view: EditorView): (line: number) => boolean {
	const { doc } = view.state, code = codeRows(doc), rows = Array.from(view.contentDOM.children), none = new Set<number>();
	let next = 1;
	for (let i = 0; i < SCANS; i++) {
		const n = next > doc.lines ? 0 : rowOf(bare(view, rows, code, next > 1 ? doc.line(next).from : 0));
		if (n === 0) return (line) => none.has(line);
		for (let k = n; k <= Math.max(n, next); k++) none.add(k);
		next = Math.max(n, next) + 1;
	}
	return (line) => none.has(line) || line >= next;
}

const passedFirst = new WeakMap<InkOverlayPlugin, number>();
export function landingRead(o: InkOverlayPlugin, path: string): boolean {
	const { view, lineAnchors } = o;
	if (o.pinchScaleNow !== 1 || !(lineAnchors.turns > 0) || lineAnchors.standsStill) return false;
	const free = !o.retiring && !o.inUpdate && !o.pinchHeld() && !o.panAnchorHold && !o.measureHold && !view.composing && view.scrollDOM.clientHeight > 0;
	if (free && lineAnchors.windowOpen && passedFirst.get(o) !== lineAnchors.turns) {
		passedFirst.set(o, lineAnchors.turns);
		passOverOldInk(o, path);
	}
	if (free && !lineAnchors.windowOpen && !lineAnchors.standsStill) {
		const { from, to } = view.viewport;
		markContentForMeasure(view);
		view.requestMeasure();
		view.elementAtHeight(0);
		if (view.viewport.from === from && view.viewport.to === to && !lineAnchors.standsStill) rowsWereRead(o, path);
	}
	if (!(o.lineAnchorPassTimer > 0)) o.armLineAnchorPass(path, QUIET_MS);
	return true;
}

const IN_TABLE = /[`<\\]|%%|!\[|\[\^|\^\[|&#?\w+;/, IN_CALLOUT = /[[\]*_#`<\\^]|==|~~|%%|:\/\/|&#?\w+;/, LISTED = /^[\s>]*(?:[-*+]|\d+[.)])\s+/gm;
const QUOTED = /^\s*>/, CALLOUT = /^\s*>\s*\[![^\]]+\]/;
const BOX = /^[\s>]*(?:[-*+]|\d+[.)])\s+\[[^\]]\]\s/, INNER_HEADING = /^(?=\s*(?:>|[-*+]\s|\d+[.)]\s))[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*#{1,6}\s/;
const DASHES = /^[\s|:-]*-[\s|:-]*$/;
const SIGNS = /^ {0,3}(?:=+|-{2,})\s*$/, NO_HEADING = /^\s*(?:>|[-*+]\s|\d+[.)]\s)|\|/;
const inProperties = (doc: Text, from: number): boolean => { const end = propertiesEnd(doc); return end > 0 && from <= end; };
function underlined(doc: Text, { number, from, text }: Line): boolean {
	if (number === doc.lines || !SIGNS.test(doc.line(number + 1).text) || !text.trim() || SIGNS.test(text) || DIVIDER.test(text) || /^#{1,6}\s/.test(text) || inProperties(doc, from)) return false;
	for (let n = number; n > 0 && doc.line(n).text.trim() && !/^#{1,6}\s/.test(doc.line(n).text); n--) if (NO_HEADING.test(doc.line(n).text)) return false;
	return true;
}
function divider(doc: Text, line: Line, code: ReadonlySet<number>): boolean {
	if (!DIVIDER.test(line.text) || code.has(line.from) || inProperties(doc, line.from)) return false;
	const over = line.number > 1 ? doc.line(line.number - 1) : null;
	return !over || code.has(over.from) || !underlined(doc, over);
}
function quoteAt(doc: Text, line: Line): { from: number; to: number; callout: boolean } {
	let first = line, last = line;
	while (first.number > 1 && QUOTED.test(doc.line(first.number - 1).text)) first = doc.line(first.number - 1);
	while (last.number < doc.lines && QUOTED.test(doc.line(last.number + 1).text)) last = doc.line(last.number + 1);
	return { from: first.from, to: last.to, callout: CALLOUT.test(first.text) };
}
function isTable(doc: Text, n: number): boolean {
	if (n < 1 || n >= doc.lines || !DASHES.test(doc.line(n + 1).text)) return false;
	const { from } = doc.line(n), rows = doc.sliceString(from, doc.line(n + 1).to);
	return rows.includes("|") && tableRows(rows, from) !== null;
}
const caretIn = ({ state }: EditorView, { from, to }: { from: number; to: number }): boolean => state.selection.ranges.some((r) => r.from <= to && r.to >= from);
function touched(view: EditorView, line: Line): boolean {
	const quote = QUOTED.test(line.text) ? quoteAt(view.state.doc, line) : null;
	return caretIn(view, quote?.callout ? quote : view.lineBlockAt(line.from));
}
function longer(view: EditorView, { from, to, text }: Line): boolean {
	if (!MARKED.test(text) && !QUOTED.test(text)) return false;
	const begins = view.coordsAtPos(from, 1), ends = view.coordsAtPos(to, -1);
	return !begins || !ends || (ends.top + ends.bottom) / 2 > begins.bottom;
}
function stopsAt(view: EditorView, views: readonly EditorView[], line: Line, code: ReadonlySet<number>): string {
	const { late, picture, block, other } = growing(view, line, code, true), { doc } = view.state, MORE = "a table or a callout with more in it than plain words";
	if (block.height >= 1 && touched(view, line) && (late || picture || other || longer(view, line) || divider(doc, line, code))) return CARET;
	if (late || !other || picture || block.height < 1) return late || (hidesRows(views, line) ? HIDES : "");
	const rows = doc.sliceString(block.from, block.to);
	return !rows.startsWith("<") && (QUOTED.test(rows) ? inCallout(rows) : IN_TABLE.test(rows.replace(/\\\|/g, ""))) ? MORE : "";
}
const LINK = /\[\[[^[\]]+\]\]|\]\([^)]+\)/g;
const KEPT = /%%.*?%%|\$[^\s$](?:[^$]*[^\s$])?\$/g, CODE = /`[^`]+`/g, NAMES = /\[\[[^[\]]+\]\]|\]\([^)]+\)|\b[a-z][a-z\d+.-]*:\/\/\S+/gi;
const DOUBLE = /(\*\*|__|==|~~)(?=[*_=~]{0,3}[^\s*_=~]).*?[^\s*_=~][*_=~]{0,3}?\1/g, SINGLE = /([*_])(?![\s*_])(?:(?!\1).)*?(?!\1)[^\s\\]\1/g, POINT = /[\p{P}\p{S}]/u, LOOSE = /[\s\p{P}\p{S}]/u;
function marks(text: string, index: number, all: string, sign: string): boolean {
	const before = text[index - 1] ?? " ", after = text[index + all.length] ?? " ", loose = LOOSE.test(before) && LOOSE.test(after);
	if (before === "\\" || before === sign[0] || (sign.length === 1 && after === sign)) return false;
	if (sign === "==" || sign === "~~") return ![all[2], all.at(-3), after].includes(sign[0]);
	return loose || sign === "**" && (!POINT.test(all[2]!) || LOOSE.test(before)) && (!POINT.test(all.at(-3)!) || LOOSE.test(after));
}
function rangeOf(view: EditorView, from: number, to: number): Range {
	const range = view.contentDOM.ownerDocument.createRange(), a = view.domAtPos(from), b = view.domAtPos(to);
	range.setStart(a.node, a.offset);
	range.setEnd(b.node, b.offset);
	return range;
}
function signsShow(view: EditorView, at: number, to: number): boolean {
	const range = rangeOf(view, at, to);
	return range.toString().includes(view.state.doc.sliceString(at, to)) && Array.from(range.getClientRects()).reduce((wide, { width }) => wide + width, 0) >= 1;
}
function signed(view: EditorView, line: Line): string {
	if (!/\[\[|\]\(|[*_`]|==|~~/.test(line.text) || inProperties(view.state.doc, line.from)) return "";
	const row = Array.from(rangeOf(view, line.from, line.to).getClientRects());
	if (!row.some(({ top, bottom }) => (top + bottom) / 2 > row[0]!.bottom) || caretIn(view, line)) return "";
	const blank = (typed: string): string => " ".repeat(typed.length), kept = line.text.replace(KEPT, blank), text = kept.replace(CODE, blank), words = text.replace(NAMES, blank);
	const shows = (index: number, long: number): boolean => signsShow(view, line.from + index, line.from + index + long);
	if ([...text.matchAll(LINK)].some(({ index }) => {
		const opens = text.lastIndexOf("[", index);
		return opens >= 0 && text[opens - 1] !== "!" && text[index - 1] !== "\\" && shows(index, 2);
	})) return "a link";
	if ([...kept.matchAll(CODE)].some(({ index, 0: all }) => !/[\\`]/.test(kept[index - 1] ?? "") && kept[index + all.length] !== "`" && shows(index, 1))) return "code in a row";
	return [DOUBLE, SINGLE].some((pair) => [...words.matchAll(pair)].some(({ index, 0: all, 1: sign }) => marks(words, index, all, sign!) && shows(index, sign!.length))) ? "a marked word" : "";
}
const inCallout = (rows: string): boolean => IN_CALLOUT.test(rows.replace(CALLOUT, "").replace(LISTED, ""));
export function bare(view: EditorView, rows: readonly Element[], code: ReadonlySet<number>, start = 0, end = Infinity): string {
	if (start > 0) rows = rows.filter((el) => el.classList.contains("cm-line") && view.posAtDOM(el) >= start);
	const { doc } = view.state, lacks = undressed(view, rows, start, end, code), to = lacks ? doc.line(rowOf(lacks)).from - 1 : end, live = !!view.dom.closest(".is-live-preview");
	let quoted = -1;
	for (const el of rows) if (el.classList.contains("cm-line")) {
		const line = doc.lineAt(view.posAtDOM(el)), { from, text, number } = line, has = (look: string): boolean => el.classList.contains(`HyperMD-${look}`);
		if (from > to) break;
		if (code.has(from)) continue;
		if (!has("header") && underlined(doc, line)) return `line ${number}, a heading has no look yet`;
		if (BOX.test(text) && !has("task-line")) return `line ${number}, a check box has no look yet`;
		if (INNER_HEADING.test(text) && !has("header") && !el.querySelector("[class*='cm-header-']")) return `line ${number}, a heading has no look yet`;
		if (!live) continue;
		if (!el.classList.contains("hr") && divider(doc, line, code) && !caretIn(view, line)) return `line ${number}, a divider has no look yet`;
		const signs = signed(view, line);
		if (signs) return `line ${number}, ${signs} has no look yet`;
		if (from > quoted && QUOTED.test(text)) {
			const quote = quoteAt(doc, line);
			quoted = quote.to;
			if (quote.callout && !caretIn(view, quote)) return `line ${number}, a callout has no look yet`;
		}
		const first = isTable(doc, number) ? number : isTable(doc, number - 1) ? number - 1 : 0;
		if (first) return `line ${first}, a table has no look yet`;
	}
	return lacks;
}
const rowOf = (why: string): number => Number(/^line (\d+), .*(?: no look yet|as it was found)/.exec(why)?.[1] ?? 0);
const fontsOnTheirWay = (view: EditorView): boolean => view.dom.ownerDocument.fonts?.status === "loading";

export const hidesRows = (views: readonly EditorView[], { from, to }: Line): boolean => views.some((view) => {
	const block = view.lineBlockAt(from);
	return (typeof block.type === "number" ? [block] : block.type).some((b) => b.type === BlockType.Text && b.from <= from && b.to > to);
});
interface First { path: string; at: number; since: number; doc: Text | null; high: number; over: boolean }
const firsts = new WeakMap<InkOverlayPlugin, First>();
function firstMoment(o: InkOverlayPlugin, path: string): First {
	const was = firsts.get(o);
	if (was?.path === path) return was;
	const is: First = { path, at: 0, since: 0, doc: null, high: 0, over: false };
	firsts.set(o, is);
	o.winRef?.requestAnimationFrame?.(() => { if (o.view.scrollDOM?.clientHeight > 0) is.at = performance.now(); });
	return is;
}
function onlyCome(o: InkOverlayPlugin, { path, due }: Watch): number {
	const is = firstMoment(o, path), now = performance.now(), { view } = o, { doc } = view.state, high = view.contentHeight;
	if (is.over) return 0;
	if (!o.lineOnScreen()) {
		is.at = 0;
		return SLOWER_MS;
	}
	is.at ||= now;
	const lost = Math.max(0, now - Math.max(is.at, due) - QUIET_MS);
	is.at += lost;
	is.since += lost;
	if (is.doc && (is.doc !== doc || is.high !== high)) is.since = now;
	[is.doc, is.high] = [doc, high];
	const left = Math.min(Math.max(is.at, is.since) + FIRST_MS, is.at + FIRST_MOST_MS) - now;
	is.over = left <= 1;
	return is.over ? 0 : Math.min(left, STILL_MS);
}
export function rowsAboveSoon(o: InkOverlayPlugin, path: string): void {
	const was = watches.get(o), { lineAnchors, view } = o;
	if (o.container) {
		firstMoment(o, path);
		const is = cameAs(o, path), now = performance.now(), at = is?.shown?.at ?? now;
		if (is?.doc && now - at <= FIRST_MS && o.pinchScaleNow === 1 && widthless(path) && view.contentDOM?.clientWidth > 0) is.shown = { sig: o.readLineSignature(view), at };
	}
	if (lineAnchors.booked.length > 0 && !view.dom.closest(".is-live-preview")) for (const { from, to } of lineAnchors.booked) lineAnchors.dropHeights(from, to);
	if (o.container) backAtFull(o, path);
	if (was?.path === path || !o.container || !(unread(o, path) || zoomedSince(o, path) || owes(o, path))) return;
	was?.off();
	const at = view.scrollDOM, w: Watch = { path, timer: 0, due: 0, looks: 0, scans: 0, row: 0, lost: 0, far: 0, at: NaN, state: null, strokes: NaN, moving: false, held: 0, plan: null, given: null, off: () => {
		o.winRef.clearTimeout(w.timer);
		at.removeEventListener("scroll", scrolls);
		at.removeEventListener("scrollend", rests);
		watches.delete(o);
	} };
	const scrolls = (): void => { w.moving ||= "onscrollend" in o.winRef && at.scrollTop !== w.at; }, rests = (): void => { w.moving = false; };
	at.addEventListener("scroll", scrolls, { passive: true });
	at.addEventListener("scrollend", rests, { passive: true });
	watches.set(o, w);
	again(o, w, QUIET_MS);
}

export const caretHeld = (o: InkOverlayPlugin): boolean => !!ended.get(o)?.caret;

function again(o: InkOverlayPlugin, w: Watch, ms: number): void {
	w.due = performance.now() + ms;
	w.timer = o.winRef.setTimeout(() => {
		let next: number | null = null;
		try { next = look(o, w); } catch (e) { console.error("Handwriting: the rows above the pane were not read", e); }
		if (next === null) w.off();
		else again(o, w, next);
	}, ms);
}

function look(o: InkOverlayPlugin, w: Watch): number | null {
	const { view, lineAnchors } = o;
	if (!o.destroyed && o.container && o.filePath() === w.path) {
		backAtFull(o, w.path, true);
		const out = o.pinchScaleNow !== 1;
		if ((zoomedSince(o, w.path) || (out && unread(o, w.path))) && lineAnchors.lineless(inlineInk.strokes(w.path))) {
			if (out) w.plan = null;
			return !out && w.looks++ < AT_ONCE ? QUIET_MS : SLOWER_MS;
		}
	}
	if (o.destroyed || !o.container || o.filePath() !== w.path || (!w.plan && !unread(o, w.path) && !owes(o, w.path)) || o.pinchScaleNow !== 1 || !view.dom.closest(".is-live-preview") || [...instances].some((p) => p !== o && p.container && !p.destroyed && p.filePath() === w.path)) return null;
	const { scrollTop } = view.scrollDOM, { state } = view, { doc } = state, src = inlineInk.strokes(w.path), was = w.state, there = w.at === scrollTop && w.strokes === src.length, still = there && was === state;
	if (!there || !was || (was !== state && !(was.doc === doc && was.selection.eq(state.selection)))) w.plan = null;
	if (was?.doc !== doc) w.far = 0;
	[w.at, w.state, w.strokes] = [scrollTop, state, src.length];
	const waits = (): number => (w.looks++ < AT_ONCE ? QUIET_MS : SLOWER_MS), quiet = w.plan ? 0 : Math.max(o.lineDrawnAt + QUIET_MS - performance.now(), onlyCome(o, w));
	if (quiet > 1) return quiet;
	if (!still) {
		w.held = 0;
		return STILL_MS;
	}
	const pressed = (o.router?.liveTouchIds.size ?? 0) > 0 || view.scrollDOM.matches?.(":active");
	if (w.moving && !pressed && ++w.held >= HELD) w.moving = false;
	if (pressed || w.moving || !o.lineOnScreen() || !lineAnchors.sig || !atRest(o) || o.zoomedText || o.signatureUnread || o.inkAwaitsWidth || linesUntold(view) || fontsOnTheirWay(view)) return waits();
	const now = o.readLineSignature(view), size = `${now.width} ${now.fontPx}`;
	if (!underSignature(now, lineAnchors.sig) || (w.plan && w.plan.size !== size)) {
		w.plan = null;
		w.at = NaN;
		return waits();
	}
	const late = owes(o, w.path);
	if ((!w.plan || w.plan.done) && !(late ? waitsAnywhere(o, w.path, src) : lineAnchors.waitsBelow(w.path, src))) {
		if (late) came.get(o)!.left = doc;
		return null;
	}
	const given = w.given?.doc === doc && w.given.line > lineAnchors.asked ? w.given.line : 0;
	const ends = (stop: number, why: string, read = false): null => {
		const line = doc.line(Math.min(stop, doc.lines));
		ended.set(o, { doc, asked: lineAnchors.asked, stop: line.number, size, high: (why === GONE && w.plan?.drawn.get(line.from)) || view.lineBlockAt(line.from).height, hides: hidesRows([view], line), caret: why === CARET, turns: lineAnchors.turns, wide: !widthless(w.path) });
		if (!read) notRead(`line ${line.number}, ${why}`);
		return null;
	};
	const tried = (why: string, by: number): number | null => {
		const line = rowOf(why);
		if (line && line !== w.row) [w.row, w.scans] = [line, 0];
		if ((w.lost += by) > GIVE_UP) return null;
		if ((w.scans += by) < SCANS) return by > 1 ? QUIET_MS * w.scans / by : QUIET_MS;
		if (line === 0 || line === given) return null;
		if (line <= rowsOver(view)) return ends(line, why.endsWith(ANOTHER) ? ANOTHER : BARE);
		w.given = { doc, line };
		w.scans = 0;
		return QUIET_MS;
	};
	if (!w.plan) {
		const over = doc.lineAt(view.viewport.from).number - 1, other = lineAnchors.asked > 0 && sizes.get(o) !== size, passed = !other && lineAnchors.booked.length === 0 && lineAnchors.measuredThrough >= over;
		if (other) lineAnchors.asked = 0;
		sizes.set(o, size);
		if (!passed && endsThere(o, w.path, size)) return null;
		const code = codeRows(doc), next = begins(o, code, Math.min(lineAnchors.asked + 1, lineAnchors.doubt)), known = byHand.get(o) ?? Infinity;
		if (passed && !plainOn(o, next, over, code)) {
			byHand.set(o, Math.min(known, next));
			lineAnchors.asked = over;
			lineAnchors.doubt = Infinity;
			return null;
		}
		const first = begins(o, code, Math.min(next, known, late ? rowsOver(view) + 1 : Infinity));
		lineAnchors.asked = first - 1;
		if (endsThere(o, w.path, size)) return null;
		const plain = given ? bare(view, inPane(view), code, 0, above(doc, given)) : plainInPane(view, code) || bare(view, inPane(view), code);
		if (plain) return tried(plain, 1);
		w.plan = planned(o, first, code, given, size);
		if (!w.plan) return null;
		const { stop, why } = w.plan;
		if (stop && stop <= rowsOver(view)) return ends(stop, why);
		if (stop && !(late ? waitsAnywhere(o, w.path, src, stop) : lineAnchors.waitsBelow(w.path, src, stop))) {
			notRead(`line ${stop}, ${why}, and no ink waits above it`);
			return null;
		}
		ended.delete(o);
		return BETWEEN_MS;
	}
	if (!w.plan.done && loads(w)) return ASKED_MS;
	const { plan } = w, why = plan.done ? books(o, w.path, plan, given) : read(o, w.path, plan);
	[w.at, w.state] = [view.scrollDOM.scrollTop, view.state];
	if (view.state.doc !== doc) {
		w.plan = null;
		return tried("the text was changed meanwhile", A_PIECE);
	}
	if (plan.next > w.far) [w.far, w.scans, w.lost] = [plan.next, 0, 0];
	if (why === LATER || why === COMES) return BETWEEN_MS;
	if (why === "") {
		if (plan.done) {
			if (plan.stop) ends(plan.stop, plan.why, true);
			if (!owes(o, w.path)) return null;
			w.plan = null;
			return QUIET_MS;
		}
		plan.done = true;
		return BETWEEN_MS;
	}
	if (why === STOPS) return ends(plan.stop, plan.why);
	const caret = caretRow(o, plan);
	if (caret) return ends(caret, CARET);
	if (!why.endsWith("no look yet")) w.plan = null;
	return why === FONTS ? waits() : tried(why, A_PIECE);
}

const OWN_PICTURE = /^ {0,3}(?:!\[\[[^\]|#^]+\.(?:png|jpe?g|gif|bmp|webp|avif)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\((?![a-z][a-z\d+.-]*:|\/\/)[^)\s]+\.(?:png|jpe?g|gif|bmp|webp|avif)\))\s*$/i;
const MEETINGS = 4, IMAGE_MS = 1000, ASKED_MS = 100;
const NOT_DRAWN = "a picture not drawn yet", COMES = "a picture on its way";
interface Coming { lines: ReadonlySet<number>; drawn: Map<number, number>; root: string }
const coming = new WeakMap<ReadonlyMap<number, number>, Coming>();
interface Pictures { held: Map<string, HTMLImageElement>; rows: Map<string, { met: number; height: number }>; images: HTMLImageElement[]; until: number }
const pictures = new WeakMap<Watch, Pictures>();
const ANDROID = /^http:\/\/localhost\/_capacitor_file_\//;
export function vaultRoot(address: string, path: string): string {
	return /^(?!https?:)[a-z][a-z\d+.-]*:\/\/[^/]/i.test(address) || ANDROID.test(address) ? `${new URL(address).href.replace(/[?#].*$/, "").split("/").slice(0, -path.split("/").length).join("/")}/` : "";
}
export function heldImage(held: Map<string, HTMLImageElement>, root: string, { currentSrc, src }: Pick<HTMLImageElement, "currentSrc" | "src">): HTMLImageElement | null {
	const address = currentSrc || src;
	if (!root || !address.startsWith(root)) return null;
	let image = held.get(address);
	if (!image) {
		held.set(address, (image = new Image()));
		image.src = address;
	}
	return image;
}
const imagesOf = (el: Element): HTMLImageElement[] => Array.from(el.querySelectorAll<HTMLImageElement>("img:not(.cm-widgetBuffer)"));
const full = (view: EditorView, el: Element, from: number): boolean => { const images = imagesOf(el); return images.length > 0 && images.every(({ complete, naturalHeight }) => complete && naturalHeight > 0) && Math.abs(el.getBoundingClientRect().height / (view.scaleY || 1) - view.lineBlockAt(from).height) <= OFF_LIST; };
const back = (view: EditorView, root: string, el: Element, { from, text }: Line): boolean => !!root && OWN_PICTURE.test(text) && full(view, el, from) && imagesOf(el).every(({ currentSrc, src }) => (currentSrc || src).startsWith(root));
const rowAt = (view: EditorView, from: number): Element | undefined => Array.from(view.contentDOM.children).find((el) => !el.classList.contains("cm-gap") && view.posAtDOM(el) === from);
const passed = new WeakMap<ReadonlyMap<number, number>, { root: string; places: number[] }>();
const NEAR = "a picture in the pane or close above it", GONE = "a picture that does not come back at once";
function gone(view: EditorView, { drawn }: Plan): number {
	const near = passed.get(drawn);
	return near?.places.map((at) => view.state.doc.lineAt(at)).find((line) => { const el = rowAt(view, line.from); return el && !back(view, near.root, el, line); })?.number ?? 0;
}
const loads = (w: Watch): boolean => { const known = pictures.get(w); return !!known && performance.now() < known.until && !(known.images.length > 0 && known.images.every(({ complete }) => complete)); };
function pictureComes(o: InkOverlayPlugin, { drawn }: Plan, { from, number, text }: Line): string {
	const row = coming.get(drawn), w = watches.get(o), { view } = o, { doc } = view.state;
	if (!row?.lines.has(number) || row.drawn.has(from) || !w) return "";
	const known: Pictures = pictures.get(w) ?? { held: new Map(), rows: new Map(), images: [], until: 0 }, name = `${number} ${text}`, is = known.rows.get(name) ?? { met: 0, height: 0 }, { height } = view.lineBlockAt(from);
	pictures.set(w, known);
	known.rows.set(name, is);
	let there = false, own: (HTMLImageElement | null)[] = [];
	for (const el of Array.from(view.contentDOM.children)) {
		const at = el.classList.contains("cm-gap") ? -1 : view.posAtDOM(el);
		if (at < from || !row.lines.has(doc.lineAt(at).number)) continue;
		const ours = imagesOf(el).map((image) => heldImage(known.held, row.root, image));
		if (at !== from) continue;
		[own, there] = [ours, full(view, el, from)];
	}
	const images = own.filter((image) => image !== null);
	if (images.length < own.length) return NOT_DRAWN;
	is.met++;
	if (there && is.height > 0) {
		if (Math.abs(is.height - height) > OFF_LIST) return NOT_DRAWN;
		row.drawn.set(from, height);
		for (const { src } of images) known.held.delete(src);
		return "";
	}
	if (is.met >= MEETINGS) return NOT_DRAWN;
	if (there) is.height = height;
	[known.images, known.until] = [images, there ? 0 : performance.now() + (images.length > 0 && is.met === 1 ? IMAGE_MS : ASKED_MS)];
	return COMES;
}

function endsThere(o: InkOverlayPlugin, path: string, size: string): boolean {
	const end = ended.get(o), { doc } = o.view.state;
	if (!end || end.wide === widthless(path) || end.turns !== o.lineAnchors.turns || end.asked !== o.lineAnchors.asked || end.size !== size || end.stop > doc.lines) return false;
	const line = doc.line(end.stop);
	return (end.doc === doc || end.doc.sliceString(0, end.doc.line(end.stop).to) === doc.sliceString(0, line.to))
		&& Math.abs(end.high - o.view.lineBlockAt(line.from).height) <= OFF_LIST && end.hides === hidesRows([o.view], line) && (!end.caret || touched(o.view, line));
}

function caretRow(o: InkOverlayPlugin, { from, next, high }: Plan): number {
	const { doc, selection } = o.view.state, layout = o.lineLayout();
	return selection.ranges.flatMap((r) => [r.anchor, r.head]).map((pos) => doc.lineAt(pos).number).find((n) => layout && n >= from && n < next && Math.abs(layout.lineTop(n + 1) - layout.lineTop(n) - high[n]!) > OFF_LIST) ?? 0;
}

function rowsOver(view: EditorView): number {
	const [top] = inPane(view);
	return top ? view.state.doc.lineAt(view.posAtDOM(top)).number - 1 : view.state.doc.lines;
}

function begins(o: InkOverlayPlugin, code: ReadonlySet<number>, from: number): number {
	const { view, lineAnchors } = o, { doc } = view.state, layout = o.lineLayout()!, loose = looseRows(doc, code), alone = (n: number): boolean => loose.has(doc.line(n).from);
	let first = Math.min(from, doc.lines);
	while (first > 1 && !alone(first) && !alone(first - 1)) first--;
	return first > 1 && Math.abs(lineAnchors.topOn(first) * layout.pxPerWorld - layout.lineTop(first)) <= OFF_LIST ? first : 1;
}

function plainOn(o: InkOverlayPlugin, from: number, to: number, code: ReadonlySet<number>): boolean {
	const { view, lineAnchors } = o, { doc } = view.state, row = view.defaultLineHeight / o.lineLayout()!.pxPerWorld, letters = view.contentDOM.clientWidth / view.defaultCharacterWidth;
	if (lineAnchors.plainOn(from, to)) return true;
	let formula = false;
	for (let n = from; n <= to; n++) {
		const line = doc.line(n), { text } = line, high = lineAnchors.heightOn(n), rows = high / row, inCode = code.has(line.from);
		if (text.trim() && Math.round(rows) > 0 && Math.abs(rows - Math.round(rows)) < 0.05 && (inCode || BOX.test(text) || INNER_HEADING.test(text) || divider(doc, line, code) || underlined(doc, line))) return true;
		if (inCode) continue;
		const ends = text.split("$$").length % 2 === 0, opens: boolean = ends && !formula;
		if (ends) formula = opens;
		if (high > 0 && n < doc.lines && (opens || isTable(doc, n) || (CALLOUT.test(text) && QUOTED.test(doc.line(n + 1).text)))) return true;
		if (rows <= 2 + text.length / letters && text.includes("![") && growing(view, line, code).picture) return true;
	}
	return false;
}

const notRead = (why: string): void => console.debug(`Handwriting: nothing above the pane was read: ${why}`);

const above = (doc: Text, n: number): number => (n > 1 ? doc.line(n - 1).to : n === 1 ? -1 : Infinity);

function planned(o: InkOverlayPlugin, first: number, code: ReadonlySet<number>, given: number, size: string): Plan | null {
	const { view } = o, { doc } = view.state, end = doc.lineAt(view.viewport.to).number;
	let stop = given, why = given ? BARE : "";
	const properties = propertiesEnd(doc) > 0 && view.viewport.from > 0;
	const { app, file } = view.state.field(editorInfoField, false) ?? {}, root = file ? vaultRoot(app?.vault.getResourcePath?.(file) ?? "", file.path) : "", over = rowsOver(view), lines = new Set<number>(), places: number[] = [];
	const drawn = heightsDrawn(o, first, end, code, (line, near, what) => {
		const el = what === NEAR && line <= over ? rowAt(view, doc.line(line).from) : undefined;
		if (el && back(view, root, el, doc.line(line))) return places.push(doc.line(line).from) > 0;
		if (root && what === NOT_DRAWN && line <= over && OWN_PICTURE.test(doc.line(line).text)) lines.add(line);
		else if (line >= first && !(stop && stop <= line) && !(line === 1 && properties)) [stop, why] = [line, what];
		return !near;
	});
	if (typeof drawn === "string") {
		notRead(drawn);
		return null;
	}
	for (let n = first; n < (stop || end + 1); n++) if (hidesRows([view], doc.line(n))) [stop, why] = [n, HIDES];
	if (lines.size > 0) coming.set(drawn, { lines, drawn, root });
	if (places.length > 0) passed.set(drawn, { root, places });
	return { code, drawn, stop, why, end, from: first, next: first, high: [], done: false, size, pieces: 0, ms: 0 };
}

function read(o: InkOverlayPlugin, path: string, plan: Plan): string {
	const { view } = o, { code, drawn, high, next: first } = plan, { doc } = view.state, last = rowsOver(view);
	if (last < first) return "";
	const input = (o.winRef.navigator as Navigator & { scheduling?: { isInputPending?(): boolean } }).scheduling, start = performance.now();
	const lacks = (): string => bare(view, Array.from(view.contentDOM.children), code, doc.line(first).from, doc.line(last).to) || (linesUntold(view) ? UNTOLD : fontsOnTheirWay(view) ? FONTS : "");
	const at = view.scrollDOM;
	let before = start, longest = 0;
	const seen = (from: number, to: number): string => {
		const plain = lacks(), row = rowOf(plain), a = Math.max(from, first), b = Math.min(to, last), off = offList(o), layout = o.lineLayout();
		if (!layout) return UNTOLD;
		if (plain && !row) return plain;
		let n = a, why = "";
		for (; n <= b && !(row && n >= row) && !(why = n < off ? stopsAt(view, [view], doc.line(n), code) || pictureComes(o, plan, doc.line(n)) : OFF); n++) high[n] = layout.lineTop(n + 1) - layout.lineTop(n);
		plan.next = n;
		if (why === COMES) return why;
		if (why) {
			[plan.stop, plan.why] = [n, why];
			return STOPS;
		}
		if (plain) return plain;
		const now = performance.now();
		longest = Math.max(longest, now - before);
		before = now;
		return b < last && (now - start + 3 * longest > PIECE_MS || input?.isInputPending?.()) ? LATER : "";
	};
	const why = walk(o, path, last, drawn, lacks, seen, first, () => {
		rowsWereRead(o, path);
		if (view.state.doc === doc && at.scrollTop >= at.scrollHeight - at.clientHeight - 1) o.updateExtent(true);
	});
	plan.pieces++;
	plan.ms += performance.now() - start;
	const lost = view.state.doc === doc ? gone(view, plan) : 0;
	if (!lost) return why;
	[plan.stop, plan.why] = [lost, GONE];
	return STOPS;
}

function books(o: InkOverlayPlugin, path: string, plan: Plan, given: number): string {
	const { view, lineAnchors } = o, { doc } = view.state, { code, from, high } = plan, to = plan.next - 1, layout = o.lineLayout()!, start = performance.now();
	for (let n = from, top = layout.lineTop(from), off = from > 1 ? top - lineAnchors.topOn(from) * layout.pxPerWorld : 0; n <= to; n++) {
		const next = layout.lineTop(n + 1);
		off += next - top - high[n]!;
		top = next;
		if (!(Math.abs(off) <= OFF_LIST)) return `line ${n}, ${ANOTHER}`;
	}
	const end = doc.lineAt(view.viewport.to).number, rows = Array.from(view.contentDOM.children), off = offList(o), plain = to < doc.lines ? bare(view, rows, code, doc.line(to + 1).from) : "", bald = rowOf(plain);
	const stops = (line: number, why: string): void => { [plan.stop, plan.why] = [line, why]; };
	if (off <= to) {
		stops(off, OFF);
		return STOPS;
	}
	if (linesUntold(view)) return UNTOLD;
	if (fontsOnTheirWay(view)) return FONTS;
	const ties = tiesTo(o, path, to, plan.size);
	for (let n = to + 1; n <= end && n !== bald && !(plan.stop && n >= plan.stop); n++) {
		const line = doc.line(n), late = ties > 0 && n > ties ? TYPED : n < off ? stopsAt(view, [view], line, code) || (n > plan.end && growing(view, line, code).picture ? "a picture not drawn yet" : "") : OFF;
		if (late) stops(n, late);
	}
	if (bald && !(plan.stop && plan.stop <= bald)) {
		if (bald !== given) return plain;
		stops(bald, BARE);
	}
	if (lineAnchors.booked.length === 0 && lineAnchors.measuredThrough >= to && (plan.stop || lineAnchors.measuredThrough > end)) {
		if (!plan.stop) stops(end + 1, PASSED);
		return STOPS;
	}
	lineAnchors.book(from, to);
	lineAnchors.haltAt(lineAnchors.booked.length > 0 ? Math.min(plan.stop || Infinity, end + 1) : 0);
	rowsRead(lineAnchors, from, to, () => {
		if (to >= from && lineAnchors.turns === 0) lineAnchors.drawn(doc.lineAt(view.viewport.from).number, doc.lineAt(view.viewport.to).number, true, false);
		rowsWereRead(o, path);
	});
	lineAnchors.asked = to;
	lineAnchors.doubt = Infinity;
	byHand.delete(o);
	goesOn(o, path, to, plan.size, ties);
	lineAnchors.booking = ties > 0;
	try {
		passOverOldInk(o, path);
		if (lineAnchors.waitsForRest && (lineAnchors.halt > 0 || (!plan.stop && lineAnchors.measuredThrough <= end))) passOverOldInk(o, path);
	} finally { lineAnchors.booking = false; }
	if (to >= from) console.debug(`Handwriting: the rows from ${from} to ${to} above the pane were read, pieces: ${plan.pieces}, ms: ${Math.round(plan.ms)} and ${Math.round(performance.now() - start)}${plan.stop ? `, and then no further: line ${plan.stop}, ${plan.why}` : ""}`);
	return "";
}

export function rowsRead(anchors: InkOverlayPlugin["lineAnchors"], from: number, to: number, pane: () => void): void {
	const { booked } = anchors;
	anchors.booked = [];
	if (to >= from) for (const measure of [false, true]) anchors.drawn(from, to, true, measure);
	pane();
	anchors.booked = booked;
}

function offList(o: InkOverlayPlugin): number {
	const { view } = o, rows = Array.from(view.contentDOM.children).filter((el) => !el.classList.contains("cm-gap")), last = rows.at(-1);
	const off = (el: Element): boolean => { const pos = view.posAtDOM(el), { top, painted } = heldLineTop(o, { pos, el }); return !painted || Math.abs(top - view.lineBlockAt(pos).top / (view.scaleY || 1)) > OFF_LIST; };
	const one = last && off(last) ? rows.find(off) : rows.find((el, i) => i > 0 && !rows[i - 1]!.classList.contains("cm-line") && off(el));
	return one ? view.state.doc.lineAt(view.posAtDOM(one)).number : Infinity;
}
