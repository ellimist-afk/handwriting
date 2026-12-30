import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { InkStroke } from "../ink/Stroke";
import { computeBBox } from "../ink/Stroke";
import { emptyPage } from "../model/PageData";
import { attachEmbedInk, embedInkFileOpened, initEmbedInkLineSignature, initEmbedInkPenDown, initEmbedInkRefresh, teardownEmbedInk } from "./EmbedInk";
import { lineSources } from "./EmbedInkMeasure";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors } from "./LineAnchor";

const LINE = 24, GAP = 16, WIDE = 1385, SLIM = 687, PATH = "after-open.md";
const DOC = ["Alpha.", "", "Beta and its words.", "", "Gamma.", "", "Delta."], TEXT = DOC.join("\n");
const STORED = 6 * LINE, RIGHT = 3 * (LINE + GAP);

function editor(width: number, fontPx = 16) {
	const sig = { width, fontPx, charWidth: 8 };
	const lines = new LineAnchors(() => ({ lines: DOC.length, lineText: (n) => DOC[n - 1]!, lineTop: (n) => (n - 1) * LINE, pxPerWorld: 1 }), () => true);
	lines.setSignature(sig);
	lines.tracks(PATH, inlineInk.strokes(PATH));
	return {
		sig,
		quiet: () => {
			lines.drawn(1, DOC.length);
			lines.drawn(1, DOC.length, true, true);
			lines.anchorMeasured(PATH, inlineInk.strokes(PATH));
		},
		close: () => lines.detached(),
	};
}

type Kind = "Reading view" | "embed" | "card";
const KINDS: Kind[] = ["Reading view", "embed", "card"];
const waiting = new Set<unknown>();

function open(kind: Kind) {
	const attrs = new Map<string, string>(), css: Record<string, string> = { position: "relative" }, whole = kind !== "Reading view";
	const win = {
		devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		getComputedStyle: () => ({ position: "relative", overflowX: "auto", lineHeight: `${LINE}px`, fontSize: "16px", getPropertyValue: () => "0px" }),
		setTimeout: (run: () => void, ms: number) => {
			const id: unknown = setTimeout(() => { waiting.delete(id); run(); }, ms);
			waiting.add(id);
			view.asks++;
			return id;
		},
		clearTimeout: (id: unknown) => { waiting.delete(id); clearTimeout(id as number); },
	};
	const style = { getPropertyValue: () => "", setProperty() {}, removeProperty() {} }, rect = () => ({ left: 0, top: 0, width: 668, height: 600, right: 668, bottom: 600 });
	const view = { paints: 0, asks: 0, root: null as unknown as HTMLElement, foot: () => canvas!.height, close: () => { page.isConnected = false; } };
	const context = new Proxy({} as Record<string, unknown>, { get: (own, k) => own[k as string] ?? (() => {}), set: (own, k, v) => ((own[k as string] = v), true) });
	let canvas: { height: number; [k: string]: unknown } | null = null;
	const sizer = { offsetLeft: 0, offsetTop: 0, offsetParent: null as unknown, children: [], style, querySelector: () => null, getAttribute: () => null, setAttribute() {}, removeAttribute() {}, setCssStyles() {}, getBoundingClientRect: rect };
	const page = {
		isConnected: true, parentElement: null, clientLeft: 0, clientTop: 0, clientWidth: 668, clientHeight: 600, scrollLeft: 0, scrollTop: 0, children: [], ownerDocument: { defaultView: win }, addEventListener() {}, removeEventListener() {},
		classList: { contains: (c: string) => c === (whole ? "markdown-embed-content" : "markdown-preview-view"), add() {}, remove() {} },
		style: Object.assign(css, style), setCssStyles: (s: Record<string, string>) => void Object.assign(css, s), getBoundingClientRect: rect,
		querySelector: (sel: string) => (sel.includes("canvas.handwriting-embed-ink") ? canvas : !whole && sel.includes("markdown-preview-sizer") ? sizer : null),
		closest: (sel: string) => (whole && (sel.includes(".markdown-embed") || (kind === "card" && sel.includes(".canvas-node"))) ? {} : null),
		getAttribute: (k: string) => attrs.get(k) ?? null, setAttribute: (k: string, v: string) => void attrs.set(k, v), removeAttribute: (k: string) => void attrs.delete(k),
		createEl: () => (canvas = { style: {}, width: 0, height: 0, setCssStyles() {}, remove() {}, getContext: () => (view.paints++, context) }),
	};
	sizer.offsetParent = page;
	const root = (view.root = page as unknown as HTMLElement), box = { clientWidth: 668, ownerDocument: page.ownerDocument };
	const block = (k: number) => ({
		offsetParent: root, parentElement: box, offsetTop: k * (LINE + GAP), offsetHeight: LINE, isConnected: true, ownerDocument: page.ownerDocument, getAttribute: () => null, removeAttribute() {}, style,
		firstElementChild: { tagName: "P", ownerDocument: page.ownerDocument },
	}) as unknown as HTMLElement;
	lineSources.set(root, new Map([0, 1, 2, 3].map((k) => [block(k), { section: () => ({ text: TEXT, lineStart: 2 * k, lineEnd: 2 * k }), cached: () => null }] as const)));
	attachEmbedInk(root, PATH, inlineInk.strokes(PATH));
	return view;
}

let beside: ReturnType<typeof editor> | null = null, pen = false;
const stroke = (): InkStroke => inlineInk.strokes(PATH)[0]!;
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
	vi.useFakeTimers();
	const points = [[40, STORED + 6], [90, STORED + 16]].map(([x, y], t) => ({ x: x!, y: y!, pressure: 0.5, t }));
	const rec = inlineInk.record(PATH);
	rec.pageId = "page-after-open";
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.strokes = [{ id: "delta", tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 }];
	const wide = editor(WIDE);
	wide.quiet();
	wide.close();
	expect(stroke().lineAnchor, "written at 1385").toMatchObject({ line: 7, top: STORED, width: WIDE });
	initEmbedInkRefresh((path) => inlineInk.strokes(path));
	initEmbedInkLineSignature(() => beside?.sig ?? null);
});
afterEach(() => {
	teardownEmbedInk();
	expect(waiting.size, "nothing waits once the plugin is gone").toBe(0);
	beside?.close();
	[beside, pen] = [null, false];
	vi.useRealTimers();
});

describe.each(KINDS)("%s", (kind) => {
	it("opened together with an editor of another width: right once the editor has taken the lines over, as opened anew", async () => {
		beside = editor(SLIM);
		const view = open(kind), drawn = view.foot();
		await after(100);
		expect([stroke().lineAnchor!.width, view.paints], "drawn before the editor took the lines over").toEqual([WIDE, 1]);
		await after(600);
		beside.quiet();
		expect(stroke().lineAnchor!.width, "taken over").toBe(SLIM);
		const held = JSON.stringify(inlineInk.strokes(PATH));
		await after(1500);
		const anew = open(kind);
		expect(drawn - anew.foot(), "it was drawn at the stored height").toBeCloseTo(STORED - RIGHT, 3);
		expect(view.foot(), "as opened anew").toBe(anew.foot());
		await after(60000);
		expect([view.paints, anew.paints, waiting.size], "drawn once more, and nothing goes on").toEqual([2, 1, 0]);
		expect(JSON.stringify(inlineInk.strokes(PATH)), "the ink as it was").toBe(held);
	});

	it.each([["", SLIM, 16], [", its text zoomed", WIDE, 24]])("an editor that never takes the lines over%s: asked three times, not one paint more", async (_, width, fontPx) => {
		beside = editor(width, fontPx);
		const view = open(kind), drawn = view.foot(), held = JSON.stringify(inlineInk.strokes(PATH));
		await after(100);
		expect(waiting.size, "it waits").toBe(1);
		await after(4600);
		expect([view.asks, waiting.size], "4.5 s, and it is left for good").toEqual([3, 0]);
		await after(60000);
		expect([view.asks, view.paints, view.foot(), waiting.size]).toEqual([3, 1, drawn, 0]);
		expect(JSON.stringify(inlineInk.strokes(PATH)), "the ink as it was").toBe(held);
	});

	it("under a pen nothing is placed again; once it lifts it is", async () => {
		initEmbedInkPenDown(() => pen);
		beside = editor(SLIM);
		const view = open(kind), drawn = view.foot();
		pen = true;
		await after(700);
		beside.quiet();
		await after(20000);
		expect([view.paints, view.foot()], "the pen is down").toEqual([1, drawn]);
		pen = false;
		await after(300);
		expect([view.paints, view.foot()], "lifted").toEqual([2, drawn - (STORED - RIGHT)]);
	});

	it("one line of two that never fits: asked three times, not one paint more", async () => {
		beside = editor(SLIM);
		beside.quiet();
		const never = { ...stroke(), id: "never", lineAnchor: { ...stroke().lineAnchor!, width: 900 } };
		delete never.lineAnchor.kept;
		inlineInk.record(PATH).strokes = [stroke(), never];
		const view = open(kind);
		await after(60000);
		expect([view.asks, view.paints, waiting.size]).toEqual([3, 1, 0]);
	});

	it("the divider dragged while it waits: it waits anew at each width, ends when the dragging ends, and stands as opened anew", async () => {
		beside = editor(1300);
		const view = open(kind), drawn = view.foot();
		for (let width = 1280; width >= 700; width -= 20) {
			await after(100);
			beside.close();
			beside = editor(width);
			attachEmbedInk(view.root, PATH, inlineInk.strokes(PATH));
		}
		await after(100);
		expect([view.asks, view.paints, waiting.size], "one wait for each width, one at a time, and nothing placed under way").toEqual([31, 1, 1]);
		beside.quiet();
		await after(60000);
		expect([view.asks, view.paints, view.foot(), waiting.size]).toEqual([31, 2, drawn - (STORED - RIGHT), 0]);
		expect(view.foot(), "as opened anew").toBe(open(kind).foot());
	});

	it("asked out beside an editor of one width, then drawn on beside one of another: it waits anew", async () => {
		beside = editor(SLIM);
		const view = open(kind), drawn = view.foot();
		await after(60000);
		beside.close();
		beside = editor(500);
		attachEmbedInk(view.root, PATH, inlineInk.strokes(PATH));
		await after(100);
		expect([view.paints, waiting.size]).toEqual([1, 1]);
		beside.quiet();
		await after(60000);
		expect([view.paints, view.foot(), waiting.size]).toEqual([2, drawn - (STORED - RIGHT), 0]);
	});

	it("closed in the meantime: left alone", async () => {
		beside = editor(SLIM);
		const view = open(kind);
		view.close();
		beside.quiet();
		await after(60000);
		expect([view.paints, waiting.size]).toEqual([1, 0]);
	});

	it.runIf(kind === "Reading view")("another note shown in it in the meantime: that note's ink stays, and nothing waits", async () => {
		const points = [{ x: 40, y: 400, pressure: 0.5, t: 0 }, { x: 90, y: 410, pressure: 0.5, t: 1 }], other = "after-open-other.md";
		inlineInk.record(other).strokes = [{ id: "other", tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 }];
		beside = editor(SLIM);
		const view = open(kind);
		embedInkFileOpened({ contains: () => true }, other);
		const shown = view.foot();
		expect([view.paints, waiting.size, shown > 400]).toEqual([2, 0, true]);
		beside.quiet();
		await after(60000);
		expect([view.paints, view.foot(), waiting.size]).toEqual([2, shown, 0]);
	});

	it("no editor open, or one the lines fit: right at once, and nothing waits", async () => {
		const alone = open(kind);
		beside = editor(WIDE);
		const fits = open(kind);
		await after(100);
		expect([alone.paints, fits.paints, waiting.size]).toEqual([1, 1, 0]);
		expect(fits.foot()).toBe(alone.foot());
	});
});

it("the plugin tells the views of a pen that is down in any editor", () => {
	expect(readFileSync("src/inline/InkOverlayRegistry.ts", "utf8")).toContain("initEmbedInkPenDown(() => [...instances].some((p) => p.router?.anyPenDown()));");
});
