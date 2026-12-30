import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { BESIDE_100, MAX_PINCH_SCALE, MIN_PINCH_SCALE, pinchScale } from "./PinchScale";
import { nextZoomStep } from "./ZoomStep";
import { RigWin } from "./mountRig.test.util";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const REF = 10, ROW = 15, WIDE = 987, LAST = 259, SHOWN = 40;
const TALL: Record<number, number> = { 4: 21.34, 8: 533.33, 11: 533.33, 14: 533.33, 17: 21.34, 128: 21.34, 239: 533.33, 241: 533.33, 243: 533.33, 245: 533.33, 246: 21.34 };
const HIGH = Array.from({ length: LAST }, (_, i) => TALL[i + 1] ?? ROW), FOOT = HIGH.reduce((a, b) => a + b, 0);
const topAt = (n: number): number => HIGH.slice(0, n - 1).reduce((a, b) => a + b, 0);

let serial = 0, now = 0;
const savesOf = new Map<string, PageData[]>(), idOf = (path: string): string => path.replace(".md", "-id"), paths: string[] = [];
beforeEach(() => { now = 1000; vi.spyOn(performance, "now").mockImplementation(() => now); vi.spyOn(console, "error").mockImplementation((...said) => { throw said.find((e) => e instanceof Error) ?? new Error(said.join(" ")); }); });
afterEach(() => { vi.restoreAllMocks(); for (const p of paths.splice(0)) inlineInk.handleDelete(p); (inlineInk as Any).host = null; });

function stroke(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 5, y: y + 4 + (i % 2) * 6, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as InkStroke;
}
function fileOf(strokes: InkStroke[]): string {
	const page = emptyPage("old");
	page.surface = "inline";
	page.fontRefPx = REF;
	page.strokes = strokes;
	return serializePage(page);
}
const el = (extra: object = {}): Any => ({
	setCssStyles() {}, remove() {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: { removeProperty() {}, setProperty() {} }, ...extra,
});

const believed = (was: number, k: number): number => { const s = k > 0.995 && k < 1.005 ? 1 : k * (1 + 5e-5); return Math.abs(s - was) > 0.005 ? s : was; };

interface Note { doc: Text; high: number[] }
const NOTE: Note = { doc: Text.of(Array.from({ length: LAST }, (_, i) => `line ${i + 1} of the note`)), high: HIGH };

async function open(file: string, zoom = 1, note = NOTE) {
	const path = `off-scale-${++serial}.md`, pageId = idOf(path), saves: PageData[] = [];
	paths.push(path);
	savesOf.set(pageId, saves);
	inlineInk.attachHost({
		readPageId: idOf, claimId: async (p: string) => ({ pageId: idOf(p) }), loadSidecar: async () => parsePage(file, pageId),
		scheduleSidecar: (id: string, page: PageData) => { savesOf.get(id)!.push(parsePage(serializePage(page), id).data); },
		scheduleSidecarNow: async () => {}, notify() {},
	} as never);
	let doc = note.doc, tops: number[] | null = null;
	const high = note.high.slice();
	const has = high.map(() => ROW), timers: { at: number; run: () => void }[] = [], asked: Any[] = [];
	let k = 1;
	const win = Object.assign(new RigWin(), {
		getComputedStyle: () => ({ position: "relative", fontSize: `${REF}px`, lineHeight: `${ROW}px` }),
		setTimeout: (run: () => void, ms: number) => timers.push({ at: now + ms, run }), innerWidth: 1400, innerHeight: 900,
	});
	const box = () => ({ left: 0, top: 0, width: 800 * k, height: 600 * k, right: 800 * k, bottom: 600 * k, x: 0, y: 0 });
	const topOf = (n: number): number => {
		if (!tops) { tops = [0, 0]; for (let i = 0; i < has.length; i++) tops.push(tops[i + 1]! + has[i]!); }
		return tops[n]!;
	};
	const view: Any = {
		viewport: { from: 0, to: doc.line(SHOWN).to }, inView: true, hasFocus: true, scaleX: 1, scaleY: 1, documentTop: 0, defaultLineHeight: ROW, defaultCharacterWidth: REF / 2,
		state: { doc, field: () => undefined, facet: () => [] },
		dom: el({ ownerDocument: { defaultView: win, visibilityState: "visible" }, parentElement: null, closest: () => null }),
		contentDOM: el({ clientWidth: WIDE, children: [], getBoundingClientRect: () => ({ ...box(), width: 0, height: 0 }) }),
		scrollDOM: el({ scrollLeft: 0, scrollTop: 0, clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 600, addEventListener() {}, removeEventListener() {}, getBoundingClientRect: box }),
		lineBlockAt: (pos: number) => { const n = doc.lineAt(pos).number, top = topOf(n) * view.scaleY, bottom = topOf(n + 1) * view.scaleY; return { from: doc.line(n).from, to: doc.line(n).to, top, bottom, height: bottom - top, type: 0 }; },
		requestMeasure: (r: Any) => { if (r && !asked.includes(r)) asked.push(r); }, dispatch() {},
	};
	const o: Any = Object.create(InkOverlayPlugin.prototype), none = (): void => {}, canvas = () => el({ width: 0, height: 0, getContext: () => null });
	const layer = { applyDpr() {}, clear() {}, clearAll() {}, configureInlineBacking() {}, placeInline() {}, restoreFullSurface() {}, prepareLive() {} };
	Object.assign(o, {
		view, container: el({ getBoundingClientRect: box, offsetWidth: 800, offsetHeight: 600 }),
		committedCanvas: canvas(), wetCanvas: canvas(), tailCanvas: canvas(), highlightCanvas: canvas(), highlightWetCanvas: canvas(),
		committedCtx: { setTransform() {} }, highlightCtx: { setTransform() {} }, wet: layer, highlightWet: layer, tail: layer,
		contentStyle: null, refFontPx: 0, lastFontStr: "", lastSyncFontStr: "", cssScale: 1, fontZoom: 1, scale: 1, dpr: 1, cssWidth: 0, cssHeight: 0,
		frame: { locked: false, cancel() {} }, wheelZoomRun: null, paperKindWatch: [], paperKindFrame: null, band: null, router: null, builder: null,
		axisChecked: false, lastReach: null, indexDirty: true, lastPaintCam: null, damage: { addAll() {} }, spacer: null, spacerLeft: NaN, spacerTop: NaN,
		pinchScaleNow: 1, pinchRasterScale: 1, pinchRefScale: null, mobileTools: null, noteZoomControls: null, noteCameraRestore: null, lineAnchorState: null,
		lineAnchorPassTimer: 0, lineDrawnAt: 0, lastPath: path, filePath: () => path, currentFile: () => null,
		repaint() {}, scheduleRepaint() {}, updateHandwritingPageClass() {}, updatePaperSpacing() {}, applyColumnHold() {}, columnLeft: () => 0, syncCamera() {},
		requestLineBoxes() {}, requestFollowMeasure() {}, resolveAttachedText() {}, lineAnchorsMoved() {},
		endLiveGestureForHistory() {}, opPath: (op: Any) => op.path, selection: { size: 0, prune() {} },
	});
	o.lineSignatureMeasure = { key: {}, read: () => ({ sig: o.readLineSignature(view), zoom: o.pinchScaleNow }), write: (r: Any) => o.lineSignatureMeasured(r.sig, r.zoom) };
	o.lineWindowMeasure = { key: {}, read: () => null, write: () => o.lineWindowMeasured() };

	const measure = (): void => { const run = asked.splice(0), got = run.map((r) => r.read?.(view)); run.forEach((r, i) => r.write?.(got[i], view)); };
	const update = (flags: object): void => o.updateLineAnchors({ docChanged: false, viewportChanged: false, heightChanged: false, geometryChanged: false, transactions: [], state: view.state, startState: view.state, ...flags });
	const read = (flags: object = {}): void => {
		let moved = Object.keys(flags).length > 0;
		for (let n = doc.lineAt(view.viewport.from).number, to = doc.lineAt(view.viewport.to).number; n <= to; n++) {
			const h = high[n - 1]! * k / view.scaleY;
			if (Math.abs(h - has[n - 1]!) * view.scaleY > 0.01) moved = true;
			has[n - 1] = h;
		}
		tops = null;
		if (moved) update({ heightChanged: true, geometryChanged: true, ...flags });
		measure();
	};
	const draw = (a: number, b: number): void => { view.viewport = { from: doc.line(a).from, to: doc.line(b).to }; };
	const wait = (ms: number): void => {
		for (const end = now + ms; ;) {
			const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
			if (!due) { now = end; return; }
			timers.splice(timers.indexOf(due), 1);
			now = Math.max(now, due.at);
			due.run();
			measure();
		}
	};
	const see = (a: number, b = Math.min(a + SHOWN - 1, doc.lines)): void => {
		now += 16;
		read();
		draw(a, b);
		update({ viewportChanged: true });
		read();
	};
	const rest = (to: number, a = LAST - 14, b = LAST): void => {
		now += 16;
		o.pinchRefScale = 1;
		const s = believed(view.scaleY, to);
		if (Math.round(ROW * s) !== Math.round(ROW * view.scaleY)) has.fill(ROW);
		else has.forEach((h, i) => { has[i] = h * view.scaleY / s; });
		k = o.pinchScaleNow = to;
		view.scaleX = view.scaleY = s;
		o.pinchRefScale = null;
		read({ geometryChanged: true });
		see(a, b);
	};
	const shown = (id: string): number => (o.noteStrokes(path) as InkStroke[]).find((s) => s.id === id)!.bbox.y;
	o.handleResize();
	o.loadInk(path);
	o.requestLineSignature();
	read({ geometryChanged: true });
	await inlineInk.ensureLoaded(path);
	for (let i = 0; i < 10; i++) await Promise.resolve();
	measure();
	if (zoom !== 1) rest(zoom, 1, SHOWN);
	const strokes = (): readonly InkStroke[] => inlineInk.strokes(path);
	return {
		path, o, saves, shown, wait, see, rest, strokes,
		up: (): void => { for (let a = doc.lines - SHOWN + 1; ; a = Math.max(1, a - 30)) { see(a); wait(130); if (a === 1) break; } wait(1000); },
		walk: (): void => { for (let a = 1; ; a = Math.min(doc.lines - SHOWN + 1, a + 30)) { see(a); wait(130); if (a === doc.lines - SHOWN + 1) break; } wait(1000); },
		write: (id: string, x: number, y: number): void => { const s = stroke(id, x, y); o.anchorNewInk(path, [s]); inlineInk.applyAdd(path, [s]); },
		save: (): PageData => { inlineInk.save(path); return saves.at(-1)!; },
		ties: (): number => strokes().filter((s) => s.lineAnchor && PAGE.has(s.id)).length,
	};
}
type Opened = Awaited<ReturnType<typeof open>>;

const UP = [1, 2, 3, 4, 5].map((i) => `old${i}`), LOW = [6, 7, 8, 9, 10].map((i) => `old${i}`);
const ink = [...[...UP, ...LOW].map((id, i) => stroke(id, 300 + i * 20, FOOT - 76.65 + i * 18)), ...[1, 2, 3, 4, 5].map((i) => stroke(`violet${i}`, 700, FOOT - 256.65 + i * 60)),
	...Array.from({ length: 40 }, (_, i) => stroke(`far${i}`, 100, 40 + i * 180))];
const PAGE = new Map(ink.map((s) => [s.id, s.bbox.y])), ABOVE = 49;

const px = (d: number): number => Math.round(d * 100) / 100 + 0;
const biggest = (by: number[]): number => px(by.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0));
const worst = (r: Opened): number => biggest((r.o.noteStrokes(r.path) as InkStroke[]).filter((s) => PAGE.has(s.id)).map((s) => s.bbox.y - PAGE.get(s.id)!));
const wrong = (page: PageData): number => biggest(page.strokes.filter((s) => s.lineAnchor && PAGE.has(s.id)).map((s) => s.lineAnchor!.top - topAt(s.lineAnchor!.line)));
const kept = (page: PageData): void => {
	const old = page.strokes.filter((s) => PAGE.has(s.id));
	expect(old.map((s) => s.id).sort(), "every old stroke is in the file, once").toEqual([...PAGE.keys()].sort());
	expect(old.map((s) => s.points[0]!.y), "its points").toEqual(old.map((s) => ink.find((q) => q.id === s.id)!.points[0]!.y));
};
const anew = async (page: PageData, note = NOTE): Promise<Opened> => { const r = await open(serializePage(page), 1, note); r.walk(); return r; };
async function across(from: number, to: number): Promise<{ file: number; opened: number }> {
	const r = await open(fileOf(ink));
	if (from !== 1) r.rest(from, 1, SHOWN);
	for (const [a, b] of [[1, 55], [56, 130]] as const) { r.see(a, b); r.wait(1000); }
	r.rest(to, 131, 170);
	for (const a of [160, 190, LAST - SHOWN + 1]) { r.see(a); r.wait(1000); }
	r.write("new", 520, r.shown("old3"));
	const page = r.save();
	kept(page);
	return { file: wrong(page), opened: worst(await anew(page)) };
}

describe("a small change of zoom, the lines above not drawn again", () => {
	it.each([[1, 1 + BESIDE_100], [1, 1 - BESIDE_100], [1 + BESIDE_100, 1], [1 - BESIDE_100, 1], [1, pinchScale(1, 1.0121)], [1, 0.6], [0.6, 1]])("from %s to %s: old ink takes no wrong top", async (from, to) => {
		const off = await across(from, to);
		console.log(`SMALL ${from} to ${to}: ${JSON.stringify(off)}`);
		expect(Math.abs(off.file), `the tops in the file, px: ${JSON.stringify(off)}`).toBeLessThan(0.5);
		expect(Math.abs(off.opened), `opened anew, px: ${JSON.stringify(off)}`).toBeLessThan(0.5);
	});
	it.each([[0.323, 1], [0.164, 1], [0.13, 1], [0.1045, -1]] as const)("a tap on the zoom bar from %s, direction %s: old ink takes no wrong top", async (from, direction) => {
		const to = nextZoomStep(from, direction, MIN_PINCH_SCALE, MAX_PINCH_SCALE), off = await across(from, to);
		console.log(`SMALL the bar, ${from} to ${to}: ${JSON.stringify(off)}`);
		expect(Math.abs(off.file), `the tops in the file, px: ${JSON.stringify(off)}`).toBeLessThan(0.5);
		expect(Math.abs(off.opened), `opened anew, px: ${JSON.stringify(off)}`).toBeLessThan(0.5);
	});
	it("control: from 1 to 1.00151, where no zoom comes to rest, old ink takes tops that are off", async () => {
		const from = 1, to = 1.00151, off = await across(from, to);
		console.log(`SMALL ${from} to ${to}: ${JSON.stringify(off)}`);
		expect(Math.abs(off.file)).toBeGreaterThan(1);
	});
});
