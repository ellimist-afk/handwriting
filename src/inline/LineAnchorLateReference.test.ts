import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { RigWin } from "./mountRig.test.util";
import { WheelZoomRun } from "./WheelZoom";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const REF = 16, ROW = 1.5, LINES = 2090, WIDTH = 1385, SHOWN = 88, FAR = 896;
const FIRST = Array.from({ length: 17 }, (_, i) => 3 + i * 5), ON = [...FIRST, 100, 300, 1000];
const doc = Text.of(Array.from({ length: LINES }, (_, i) => `line ${i + 1} of the note`));

let serial = 0, now = 0;
const paths: string[] = [];
beforeEach(() => { now = 1000; vi.spyOn(performance, "now").mockImplementation(() => now); vi.spyOn(console, "error").mockImplementation((...said) => { throw said.find((e) => e instanceof Error) ?? new Error(said.join(" ")); }); });
afterEach(() => { vi.restoreAllMocks(); for (const p of paths.splice(0)) inlineInk.handleDelete(p); (inlineInk as Any).host = null; });

function strokeOn(id: string, n: number): InkStroke {
	const y = (n - 1) * REF * ROW + 8;
	const points = [0, 1, 2, 3].map((i) => ({ x: 40 + i * 5, y: y + (i % 2) * 6, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as InkStroke;
}

function oldFile(): string {
	const page = emptyPage("old");
	page.surface = "inline";
	page.fontRefPx = REF;
	page.strokes = ON.map((n) => strokeOn(`line${n}`, n));
	return serializePage(page);
}

const el = (extra: object = {}): Any => ({
	setCssStyles() {}, remove() {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: { removeProperty() {}, setProperty() {} }, ...extra,
});

function open(file: string, fontPx: number) {
	const path = `late-reference-${++serial}.md`, pageId = `late-reference-id-${serial}`;
	paths.push(path);
	let release: () => void = () => {};
	const saves: PageData[] = [];
	inlineInk.attachHost({
		readPageId: () => pageId,
		claimId: async () => ({ pageId }),
		loadSidecar: () => new Promise((done) => { release = () => done(parsePage(file, pageId)); }),
		scheduleSidecar: (_id: string, page: PageData) => { saves.push(parsePage(serializePage(page), pageId).data); },
		scheduleSidecarNow: async () => {},
		notify() {},
	} as never);

	const zoomed = { k: 1 }, timers: Array<{ at: number; run: () => void }> = [], asked: Any[] = [];
	const row = () => fontPx * ROW;
	const win = Object.assign(new RigWin(), {
		getComputedStyle: () => ({ position: "relative", fontSize: `${fontPx}px`, lineHeight: `${row()}px` }),
		setTimeout: (run: () => void, ms: number) => timers.push({ at: now + ms, run }),
		innerWidth: 1400, innerHeight: 900,
	});
	const box = () => ({ left: 0, top: 0, width: 800 * zoomed.k, height: 600 * zoomed.k, right: 800 * zoomed.k, bottom: 600 * zoomed.k, x: 0, y: 0 });
	const view: Any = {
		viewport: { from: 0, to: doc.line(SHOWN).to }, inView: true, hasFocus: true, scaleX: 1, scaleY: 1, documentTop: 0,
		get defaultLineHeight() { return row(); }, defaultCharacterWidth: fontPx / 2,
		state: { doc, field: () => undefined, facet: () => [] },
		dom: el({ ownerDocument: { defaultView: win, visibilityState: "visible" }, parentElement: null, closest: () => null }),
		contentDOM: el({ clientWidth: WIDTH, children: [], getBoundingClientRect: () => ({ ...box(), width: 0, height: 0 }) }),
		scrollDOM: el({ scrollLeft: 0, scrollTop: 0, clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 600, addEventListener() {}, removeEventListener() {}, getBoundingClientRect: box }),
		lineBlockAt: (pos: number) => { const n = doc.lineAt(pos).number, h = row() * view.scaleY; return { from: doc.line(n).from, to: doc.line(n).to, top: (n - 1) * h, bottom: n * h, height: h, type: 0 }; },
		requestMeasure: (r: Any) => { if (r && !asked.includes(r)) asked.push(r); },
	};
	const o: Any = Object.create(InkOverlayPlugin.prototype);
	const canvas = () => el({ width: 0, height: 0, getContext: () => null });
	const layer = { applyDpr() {}, clear() {}, clearAll() {}, configureInlineBacking() {}, placeInline() {}, restoreFullSurface() {}, prepareLive() {} };
	Object.assign(o, {
		view, container: el({ getBoundingClientRect: box, offsetWidth: 800, offsetHeight: 600 }),
		committedCanvas: canvas(), wetCanvas: canvas(), tailCanvas: canvas(), highlightCanvas: canvas(), highlightWetCanvas: canvas(),
		committedCtx: { setTransform() {} }, highlightCtx: { setTransform() {} }, wet: layer, highlightWet: layer, tail: layer,
		contentStyle: null, refFontPx: 0, lastFontStr: "", lastSyncFontStr: "", cssScale: 1, fontZoom: 1, scale: 1, dpr: 1, cssWidth: 0, cssHeight: 0,
		frame: { locked: false, cancel() {} }, wheelZoomRun: new WheelZoomRun(), paperKindWatch: [], paperKindFrame: null, band: null, router: null, builder: null,
		axisChecked: false, lastReach: null, indexDirty: true, lastPaintCam: null, damage: { addAll() {} }, spacer: null, spacerLeft: NaN, spacerTop: NaN,
		pinchScaleNow: 1, pinchRasterScale: 1, pinchRefScale: null, mobileTools: null, noteZoomControls: null, noteCameraRestore: null, lineAnchorState: null,
		lineAnchorPassTimer: 0, lineDrawnAt: 0, lastPath: path, filePath: () => path, currentFile: () => null,
		repaint() {}, scheduleRepaint() {}, updateHandwritingPageClass() {}, updatePaperSpacing() {}, applyColumnHold() {}, columnLeft: () => 0, syncCamera() {},
		requestLineBoxes() {}, requestFollowMeasure() {}, resolveAttachedText() {},
	});
	let moves = 0;
	o.lineAnchorsMoved = () => { moves++; };
	o.lineSignatureMeasure = {
		key: {}, read: () => ({ sig: o.readLineSignature(view), zoom: o.pinchScaleNow }), write: (r: Any) => o.lineSignatureMeasured(r.sig, r.zoom),
	};
	const passes = vi.spyOn(o.lineAnchors, "anchorMeasured"), reads = vi.spyOn(o.lineAnchors, "layoutChanged");

	const measure = (between?: () => void): void => {
		const run = asked.splice(0), got = run.map((r) => r.read?.(view));
		between?.();
		run.forEach((r, i) => r.write?.(got[i], view));
	};
	const update = (flags: object): void => o.updateLineAnchors({ docChanged: false, viewportChanged: false, heightChanged: false, geometryChanged: false, transactions: [], state: view.state, startState: view.state, ...flags });
	const show = (a: number, b = a + SHOWN - 1): void => {
		now += 16;
		view.viewport = { from: doc.line(a).from, to: doc.line(Math.min(b, LINES)).to };
		update({ viewportChanged: true });
		measure();
		update({ heightChanged: true, geometryChanged: true });
		measure();
	};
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
	o.handleResize();
	o.loadInk(path);
	o.requestLineSignature();
	return {
		path, o, view, saves, passes, reads, measure, show, wait, moves: () => moves,
		zoom: (k: number): void => { zoomed.k = view.scaleX = view.scaleY = o.pinchScaleNow = k; },
		update,
		land: async (measured = true): Promise<void> => { release(); await inlineInk.ensureLoaded(path); for (let i = 0; i < 10; i++) await Promise.resolve(); if (measured) measure(); },
		off: (lines: readonly number[] = FIRST): string[] => {
			const stored = inlineInk.strokes(path), shown = o.noteStrokes(path) as InkStroke[], out: string[] = [];
			for (const n of lines) {
				const s = stored.find((x) => x.id === `line${n}`)!, by = shown.find((x) => x.id === s.id)!.bbox.y - s.bbox.y;
				if (Math.abs(by) > 0.01) out.push(`ink on line ${n} shown ${Math.round((by / (REF * ROW)) * 100) / 100} rows off`);
			}
			return out;
		},
		write: (id: string, n: number): void => { const s = strokeOn(id, n); o.anchorNewInk(path, [s]); inlineInk.applyAdd(path, [s]); },
	};
}
type Opened = ReturnType<typeof open>;

function wrongLines(page: PageData): string[] {
	const out: string[] = [];
	for (const s of page.strokes) {
		const a = s.lineAnchor, n = Number(s.id.replace(/\D/g, ""));
		if (a && (a.line !== n || Math.abs(a.top - (n - 1) * REF * ROW) > 0.01)) out.push(`ink on line ${n} saved on line ${a.line}, top ${a.top} for ${(n - 1) * REF * ROW}`);
	}
	return out;
}

function openFar(r: Opened, k = 1): void {
	r.measure(() => { if (k !== 1) r.zoom(k); });
	r.show(FAR);
}

async function writeAndReopen(r: Opened, fontPx: number): Promise<void> {
	r.write("new10", 10);
	const saved = r.saves.at(-1)!;
	expect(saved.strokes.find((s) => s.id === "new10")!.lineAnchor, "premise: the new stroke has its line").toMatchObject({ line: 10, top: 9 * REF * ROW });
	expect.soft(wrongLines(saved), "the saved page").toEqual([]);
	const again = open(serializePage(saved), fontPx);
	again.measure();
	again.show(1);
	await again.land();
	again.wait(1000);
	expect.soft(again.off([...FIRST]), "the next opening").toEqual([]);
}

function walk(r: Opened): void {
	for (let a = 1; a < 1600; a += 40) { r.show(a); r.wait(130); }
	r.show(1);
	r.wait(1000);
}

describe("old ink of a note left further down, its ink file read after the first lines were measured", () => {
	it.each([["smaller", 10], ["larger", 24]] as const)("text %s than the reference (%i px): the ink stands on its words, is saved there and opens there", async (_, fontPx) => {
		const r = open(oldFile(), fontPx);
		openFar(r);
		await r.land();
		r.wait(1000);
		r.show(1);
		expect.soft(r.off(), "the first look at the top").toEqual([]);
		r.wait(1000);
		expect.soft(r.off(), "the top, a second later").toEqual([]);
		await writeAndReopen(r, fontPx);
	});

	it("the same after a walk down the text and back", async () => {
		const r = open(oldFile(), 10);
		openFar(r);
		await r.land();
		r.wait(1000);
		walk(r);
		expect.soft(r.off([...FIRST, 100, 300, 1000]), "after the walk").toEqual([]);
		await writeAndReopen(r, 10);
	});

	it("the page goes to the top and down the text before the pass over old ink", async () => {
		const r = open(oldFile(), 10);
		openFar(r);
		await r.land();
		walk(r);
		expect.soft(r.off([...FIRST, 100, 300, 1000]), "after the walk").toEqual([]);
		await writeAndReopen(r, 10);
	});

	it("control: the reference there before the first measure", async () => {
		const r = open(oldFile(), 10);
		await r.land();
		r.show(FAR);
		r.wait(1000);
		r.show(1);
		r.wait(1000);
		expect(r.o.lineAnchors.measuredThrough, "premise: the top was measured").toBeGreaterThanOrEqual(SHOWN);
		expect(r.off(), "the top").toEqual([]);
		await writeAndReopen(r, 10);
	});

	it("a zoom in and back to 100 percent between the read and the pass", async () => {
		const r = open(oldFile(), 10);
		openFar(r);
		await r.land();
		r.zoom(1.5);
		r.update({ heightChanged: true, geometryChanged: true });
		r.measure();
		r.wait(1000);
		r.zoom(1);
		r.update({ heightChanged: true, geometryChanged: true });
		r.measure();
		r.wait(1000);
		r.show(1);
		r.wait(1000);
		expect.soft(r.off(), "the top").toEqual([]);
		await writeAndReopen(r, 10);
	});

	it("a note left zoomed: it opens at that zoom, and goes back to 100 percent at the top", async () => {
		const r = open(oldFile(), 10);
		openFar(r, 1.5);
		await r.land();
		r.wait(1000);
		r.show(1);
		r.wait(1000);
		expect.soft(r.off(), "the top, zoomed").toEqual([]);
		r.zoom(1);
		r.update({ heightChanged: true, geometryChanged: true });
		r.measure();
		r.wait(1000);
		expect.soft(r.off(), "the top at 100 percent").toEqual([]);
		await writeAndReopen(r, 10);
	});
});

describe("what an ordinary opening costs", () => {
	it.each([["at the reference's size", 16], ["at another size", 10]] as const)("a note opened at its top %s: one pass over old ink, nothing saved by itself, no ink moved", async (_, fontPx) => {
		const r = open(oldFile(), fontPx);
		r.measure();
		r.show(1);
		await r.land();
		r.wait(2000);
		expect(r.off(), "the first screen").toEqual([]);
		expect(inlineInk.strokes(r.path).filter((s) => s.lineAnchor).map((s) => s.lineAnchor!.line), "the ink of the first screen has its lines").toEqual(FIRST);
		expect({ passes: r.passes.mock.calls.length, saves: r.saves.length, moves: r.moves() }).toEqual({ passes: 1, saves: 0, moves: 0 });
	});

	it.each(["at its top", "further down", "further down and zoomed"] as const)("ink an earlier build saved on other lines stands where that build shows it, at every step of an opening %s", async (way) => {
		const page = parsePage(oldFile(), "old").data, wrong = page.strokes.filter((s) => s.bbox.y < SHOWN * 15), lineAt = (s: InkStroke) => Math.floor(s.bbox.y / 15) + 1;
		const donor = emptyPage("donor");
		donor.surface = "inline";
		donor.fontRefPx = REF;
		donor.strokes = wrong.map((s) => strokeOn(`line${lineAt(s)}`, lineAt(s)));
		const right = open(serializePage(donor), 10);
		await right.land();
		right.show(1);
		right.wait(1000);
		for (const s of wrong) s.lineAnchor = { ...inlineInk.strokes(right.path).find((x) => x.id === `line${lineAt(s)}`)!.lineAnchor!, top: (lineAt(s) - 1) * 15, y: s.bbox.y };
		const stands = wrong.map((s) => `ink on ${s.id.replace("line", "line ")} shown ${Math.round(((lineAt(s) - 1) * 9 / 24) * 100) / 100} rows off`);
		expect(stands.length, "premise: the strokes the fault had put on other lines").toBe(11);

		const file = serializePage(page), ties = parsePage(file, "old").data.strokes.filter((s) => s.lineAnchor).map((s) => [s.id, s.lineAnchor]);
		const r = open(file, 10), seen: Record<string, string[]> = {}, look = (when: string) => { seen[when] = r.off(); };
		if (way === "at its top") { r.measure(); r.show(1); } else openFar(r, way === "further down" ? 1 : 1.5);
		await r.land(false);
		look("the ink read");
		r.measure();
		look("the next measure");
		r.wait(1000);
		look("a second later");
		r.show(1);
		look("the top");
		r.wait(1000);
		look("the top, a second later");
		r.zoom(1);
		r.update({ heightChanged: true, geometryChanged: true });
		r.measure();
		r.wait(1000);
		look("the top at 100 percent");
		expect(r.saves.length, "saves").toBe(0);
		r.write("new10", 10);
		look("a stroke written");
		for (const [when, off] of Object.entries(seen)) expect.soft(off, when).toEqual(stands);
		expect(r.saves.at(-1)!.strokes.filter((s) => ties.some(([id]) => id === s.id)).map((s) => [s.id, s.lineAnchor]), "the lines saved with the next stroke").toEqual(ties);
	});

	it("ink that has its right line keeps it, and nothing is saved by opening the note", async () => {
		const first = open(oldFile(), 10);
		await first.land();
		first.show(1);
		first.wait(1000);
		first.write("new10", 10);
		const file = serializePage(first.saves.at(-1)!), had = first.saves.at(-1)!.strokes.map((s) => [s.id, s.lineAnchor]);
		expect(had.filter(([, a]) => a).length, "premise: the first screen and the new stroke have their lines").toBe(FIRST.length + 1);
		const r = open(file, 10);
		openFar(r);
		await r.land();
		r.wait(1000);
		r.show(1);
		r.wait(1000);
		expect(r.off(), "the top").toEqual([]);
		expect(r.saves.length, "saves").toBe(0);
		expect(inlineInk.strokes(r.path).map((s) => [s.id, s.lineAnchor])).toEqual(had);
	});
});
