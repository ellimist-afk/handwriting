import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { penStroke } from "./cdpPen";

declare const process: { env: Record<string, string | undefined> };

const LINES = ["cell wall gene code", "fish bird frog lamb", "", "last line here"];
const FONT_PX = 20, LINE_PX = 40;
const PANE = { w: 700, h: 400 };

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setInlineTool, setScrollExpansionEnabled, setShapeSnap } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const ids = new Map(), sidecars = new Map();
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
let rig = null;
const rectOf = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
const restOf = (overlay, view) => ({ pinchScaleNow: overlay.pinchScaleNow, cssScale: overlay.cssScale, scaleY: view.scaleY,
	pinchPreview: overlay.pinchPreview, settleHold: overlay.panAnchorHold ? overlay.panAnchorHold.outcome : null, repaintQueued: overlay.repaintQueued,
	scroll: [view.scrollDOM.scrollLeft, view.scrollDOM.scrollTop], cameraScroll: [overlay.lastSyncScrollLeft, overlay.lastSyncScrollTop],
	stroking: overlay.router?.isStroking ?? false, builder: overlay.builder !== null, frameLocked: overlay.frame.locked });
const until = async (state, ready, read, cap = 240) => {
	let held = 0;
	for (let i = 0; i <= cap; i++) {
		held = ready() ? held + 1 : 0;
		if (held >= 2) return;
		await frame();
	}
	throw new Error("not reached in " + cap + " frames: " + state + " " + JSON.stringify(read()));
};
const near = (a, b) => Math.abs(a - b) < 1e-6;

window.attachZoom = {
	async mount(k, lines, pane, fontPx, linePx) {
		setPenInk(true); setInlineTool("pen"); setShapeSnap(false); setScrollExpansionEnabled(true);
		const path = "attach-zoom-" + k + ".md", pageId = "attach-zoom-page-" + k;
		const page = emptyPage(pageId);
		page.surface = "inline";
		ids.set(path, pageId); sidecars.set(pageId, serializePage(page));
		const el = document.body.appendChild(document.createElement("div"));
		el.className = "markdown-source-view mod-cm6";
		el.style.cssText = "position:absolute;left:40px;top:30px;width:" + pane.w + "px;height:" + pane.h + "px;overflow:hidden";
		const view = new EditorView({ parent: el, state: EditorState.create({ doc: lines.join("\\n"), extensions: [history(),
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: pane.w + "px", height: pane.h + "px" }, ".cm-scroller": { overflowY: "auto" },
				".cm-content": { fontFamily: "monospace", fontSize: fontPx + "px", lineHeight: linePx + "px", padding: "40px 0" } })] }) });
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		for (let i = 0; i < 60 && !overlay.lineAnchors?.sig; i++) await frame();
		await settle(6);
		const canvas = overlay.canvasModeOn(), busy = overlay.getNoteViewportState().busy;
		const stepped = overlay.zoomNoteBy(k);
		await until("the zoom at rest at " + k, () => overlay.pinchScaleNow === k && overlay.panAnchorHold === null && !overlay.pinchPreview &&
			!overlay.repaintQueued && near(overlay.cssScale, k) && near(view.scaleY, k), () => restOf(overlay, view));
		view.scrollDOM.scrollLeft = 0; view.scrollDOM.scrollTop = 0;
		view.scrollDOM.dispatchEvent(new Event("scroll", { bubbles: true }));
		await until("the scroll settled at 0,0", () => view.scrollDOM.scrollLeft === 0 && view.scrollDOM.scrollTop === 0 &&
			overlay.lastSyncScrollLeft === 0 && overlay.lastSyncScrollTop === 0 && !overlay.repaintQueued && overlay.panAnchorHold === null,
			() => restOf(overlay, view));
		rig = { el, view, overlay, path };
		const cs = getComputedStyle(view.dom);
		return { canvas, busy, stepped, noteZoom: overlay.getNoteViewportState().zoom, pinchScaleNow: overlay.pinchScaleNow, cssScale: overlay.cssScale,
			scaleY: view.scaleY, fontZoom: overlay.fontZoom, cameraZoom: overlay.camera.snapshot.zoom, hostZoom: cs.zoom, hostTransform: cs.transform,
			scroll: { left: view.scrollDOM.scrollLeft, top: view.scrollDOM.scrollTop }, sig: !!overlay.lineAnchors?.sig };
	},
	geometry() {
		const { view } = rig, doc = view.state.doc;
		const lineEls = [...view.contentDOM.querySelectorAll(".cm-line")].map(e => rectOf(e.getBoundingClientRect()));
		const words = [];
		for (let n = 1; n <= doc.lines; n++) {
			const line = doc.line(n);
			for (const m of line.text.matchAll(/\\S+/g)) {
				const from = line.from + m.index, to = from + m[0].length;
				const a = view.coordsAtPos(from, 1), b = view.coordsAtPos(to, -1);
				words.push({ line: n, word: m[0], left: a.left, right: b.left, top: a.top, bottom: a.bottom });
			}
		}
		return { lineEls, words, defaultLineHeight: view.defaultLineHeight, pane: rectOf(rig.el.getBoundingClientRect()) };
	},
	strokeIds() { return inlineInk.strokes(rig.path).map(s => s.id); },
	async strokeLanded(before) {
		const { overlay, view, path } = rig, n = before.length;
		await until("the mark's stroke landed in the store with the pen up", () => inlineInk.strokes(path).length > n &&
			!(overlay.router?.isStroking ?? false) && overlay.builder === null && !overlay.frame.locked && !overlay.repaintQueued,
			() => ({ strokes: inlineInk.strokes(path).length, before: n, ...restOf(overlay, view) }), 120);
	},
	async attachNew(before) {
		const { overlay, path } = rig, old = new Set(before);
		const fresh = inlineInk.strokes(path).filter(s => !old.has(s.id));
		const box = fresh.length ? fresh.reduce((a, s) => ({ x0: Math.min(a.x0, s.bbox.x), y0: Math.min(a.y0, s.bbox.y), x1: Math.max(a.x1, s.bbox.x + s.bbox.width), y1: Math.max(a.y1, s.bbox.y + s.bbox.height) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }) : null;
		overlay.selection.selectExactly(fresh.map(s => s.id));
		overlay.redrawSelectionUI();
		const n0 = inlineInk.attachments(path).length;
		const offered = overlay.attachSelected();
		for (let j = 0; j < 60 && inlineInk.attachments(path).length === n0; j++) await frame();
		const list = inlineInk.attachments(path), rec = list.length > n0 ? list[list.length - 1] : null;
		overlay.selection.selectExactly([]);
		overlay.redrawSelectionUI();
		await settle(4);
		return { strokes: fresh.length, box, offered, target: rec ? { kind: rec.target.kind, text: rec.target.text } : null };
	},
	toNote(x, y) {
		const { overlay } = rig, edge = overlay.container.getBoundingClientRect(), k = overlay.cssScale;
		return overlay.camera.screenToWorld((x - edge.left - overlay.inkInputPanX()) / k, (y - edge.top - overlay.inkInputPanY()) / k);
	},
};
`;

let browser: Browser | null = null;
let script = "";

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "attachZoomPitchPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => {
	if (browser) await browser.close();
});

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([n, a]) => (window as any).attachZoom[n](...a), [method, args] as const) as Promise<any>;

type R = { left: number; right: number; top: number; bottom: number };
type Mark = { name: string; points: { x: number; y: number }[]; at: { x: number; y: number }; want: { kind: string; text: string } };

const underline = (x0: number, x1: number, y: number) => Array.from({ length: 13 }, (_, i) => ({ x: x0 + (x1 - x0) * i / 12, y }));
const loop = (cx: number, cy: number, rx: number, ry: number) => Array.from({ length: 25 }, (_, i) => ({ x: cx + rx * Math.cos(-Math.PI / 2 + 2 * Math.PI * i / 24), y: cy + ry * Math.sin(-Math.PI / 2 + 2 * Math.PI * i / 24) }));

function marks(g: { lineEls: R[]; words: (R & { line: number; word: string })[] }): Mark[] {
	const word = (w: string) => g.words.find(x => x.word === w)!;
	const row = g.lineEls[0]!.bottom - g.lineEls[0]!.top;
	const frog = word("frog"), wall = word("wall"), bird = word("bird"), lamb = word("lamb");
	const fcx = (frog.left + frog.right) / 2, fcy = (frog.top + frog.bottom) / 2;
	const k = row / LINE_PX;
	const rowY = g.lineEls[0]!.bottom + row / 8, blankY = g.lineEls[1]!.bottom + row / 6;
	const endX0 = lamb.right + 20 * k, endX1 = lamb.right + 60 * k;
	return [
		{ name: "circle", points: loop(fcx, fcy, (frog.right - frog.left) / 2 + 4, 0.6 * row), at: { x: fcx, y: fcy }, want: { kind: "range", text: "frog" } },
		{ name: "row", points: underline(wall.left, wall.right, rowY), at: { x: (wall.left + wall.right) / 2, y: rowY }, want: { kind: "range", text: "wall" } },
		{ name: "blank", points: underline(bird.left, bird.right, blankY), at: { x: (bird.left + bird.right) / 2, y: blankY }, want: { kind: "range", text: "bird" } },
		{ name: "blank-end", points: underline(endX0, endX1, blankY), at: { x: (endX0 + endX1) / 2, y: blankY }, want: { kind: "paragraph", text: LINES[1]! } },
	];
}

async function draw(cdp: CDPSession, page: Page, points: { x: number; y: number }[], before: string[]) {
	await penStroke(cdp, points, { pressure: 0.5, between: async (i) => { if (i % 4 === 0) await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(null)))); } });
	await call(page, "strokeLanded", before);
}

for (const k of [0.5, 2]) it(`note at ${k * 100} percent: a circle on a word, an underline under a row and underlines on the blank line take the same words as at 100 percent`, async () => {
	const page = await browser!.newPage({ viewport: { width: 1600, height: 1100 } });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const m = await call(page, "mount", k, LINES, PANE, FONT_PX, LINE_PX);
		const g = await call(page, "geometry");
		expect({ canvas: m.canvas, busy: m.busy, stepped: m.stepped }, "premise: Infinite Canvas on, the zoom step taken").toEqual({ canvas: true, busy: false, stepped: true });
		expect(m.noteZoom, "premise: the note's zoom is k").toBeCloseTo(k, 9);
		const off = g.words.filter((w: R) => w.left < g.pane.left || w.right > g.pane.right || w.top < g.pane.top || w.bottom > g.pane.bottom);
		expect(off.map((w: { word: string }) => w.word), `premise: every word is on screen inside the pane ${JSON.stringify(m)}`).toEqual([]);
		const cdp = await page.context().newCDPSession(page);
		const rows: Record<string, unknown>[] = [];
		const got: Record<string, unknown> = {}, want: Record<string, unknown> = {};
		for (const mk of marks(g)) {
			const before = await call(page, "strokeIds");
			await draw(cdp, page, mk.points, before);
			const r = await call(page, "attachNew", before);
			const at = await call(page, "toNote", mk.at.x, mk.at.y);
			const centre = r.box ? { x: (r.box.x0 + r.box.x1) / 2, y: (r.box.y0 + r.box.y1) / 2 } : null;
			rows.push({ mark: mk.name, strokes: r.strokes, offered: r.offered, target: r.target, drawnAt: at, boxCentre: centre });
			expect(r.strokes, `premise: ${mk.name} made one stroke`).toBe(1);
			expect(Math.abs(centre!.y - at.y), `premise: ${mk.name}'s box centre is where it was drawn (note px y)`).toBeLessThan(1.5);
			got[mk.name] = r.target;
			want[mk.name] = mk.want;
		}
		const letters = g.words[0].bottom - g.words[0].top, lineEl = g.lineEls[0].bottom - g.lineEls[0].top;
		// eslint-disable-next-line no-console
		const line = `ATTACH-ZOOM ${JSON.stringify({ k, mount: m, defaultLineHeight: g.defaultLineHeight, lineElement: lineEl, letters, rows })}`;
		console.log(line);
		if (process.env.ATTACH_ZOOM_OUT) appendFileSync(process.env.ATTACH_ZOOM_OUT, line + "\n");
		expect(errors, "page errors").toEqual([]);
		expect(m.cssScale, "premise: the overlay measures the note's scale").toBeCloseTo(k, 6);
		expect(m.scaleY, "premise: the editor measures the note's scale").toBeCloseTo(k, 6);
		expect(m.fontZoom, "premise: font zoom 1").toBe(1);
		expect(lineEl, "premise: a row on screen is the line height times the scale").toBeCloseTo(LINE_PX * k, 1);
		expect(got, `each mark's target at ${k * 100} percent`).toEqual(want);
	} finally {
		await page.close();
	}
}, 120_000);
