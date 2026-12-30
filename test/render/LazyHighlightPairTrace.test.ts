import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { INK_TRACE_CATEGORIES } from "../../src/diag/InkTrace";

declare const process: { env: Record<string, string | undefined>; platform: string };

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

installObsidianDom();
const ids = new Map(), sidecars = new Map();
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const rendered = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const PANE_W = 1397.5, PANE_H = 800;
let rig = null;

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth; return sizer;
}
const dims = c => c.width + "x" + c.height;

window.lazyHighlight = {
	async mount() {
		setPenInk(true); setScrollExpansionEnabled(true);
		setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 2);
		const path = "lazy-highlight-trace.md";
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6";
		pane.style.cssText = "position:relative;margin-left:300px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		const doc = Array.from({ length: 400 }, (_, i) => "line " + i + " alpha beta gamma delta epsilon zeta").join("\\n");
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" },
				".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
		installSizer(view);
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		rig = { pane, view, overlay, path };
		return this.layers();
	},
	layers() {
		const o = rig.overlay, box = c => { const r = c.getBoundingClientRect(); return Math.round(r.width) + "x" + Math.round(r.height); };
		const inkCanvases = { committed: o.committedCanvas, wet: o.wetCanvas, highlight: o.highlightCanvas, highlightWet: o.highlightWetCanvas, wetTile: o.wetTileCanvas };
		const hidden = Object.entries(inkCanvases).filter(([, c]) => !c || getComputedStyle(c).visibility === "hidden").map(([name]) => name);
		return { dpr: devicePixelRatio, committed: dims(o.committedCanvas), wet: dims(o.wetCanvas), highlight: dims(o.highlightCanvas),
			highlightWet: dims(o.highlightWetCanvas), box: box(o.committedCanvas), strokes: inlineInk.strokes(rig.path).length, hidden };
	},
	async write() {
		const r = rig.view.scrollDOM.getBoundingClientRect();
		const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true,
			pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
		for (let s = 0; s < 10; s++) {
			const x = r.left + 200 + (s % 5) * 60, y = r.top + 120 + s * 40;
			pen("pointerdown", x, y, 1); await frame();
			for (let i = 1; i <= 12; i++) { pen("pointermove", x + 25 * i, y + 6 * Math.sin(i / 2), 1); await frame(); }
			pen("pointerup", x + 300, y, 0); await frame();
		}
		await settle(8);
		return this.layers();
	},
	async flingTop() {
		const { view, overlay } = rig, router = overlay.router, sd = view.scrollDOM;
		setPenInk(false);
		sd.scrollTop = 0; sd.scrollLeft = 0;
		await settle(8);
		await new Promise(res => setTimeout(res, 1200));
		await settle(4);
		const r = sd.getBoundingClientRect(), x0 = r.left + r.width / 2, y0 = r.top + r.height / 2;
		const finger = (type, py, buttons) => {
			const e = { type, pointerType: "touch", pointerId: 951, isPrimary: true, clientX: x0, clientY: py, pressure: buttons === 0 ? 0 : 0.5,
				buttons, button: 0, timeStamp: performance.now(), tiltX: 0, tiltY: 0, width: 0, height: 0, target: sd, preventDefault() {}, stopPropagation() {} };
			if (type === "pointerdown") router.pointerDown(e); else if (type === "pointermove") router.pointerMove(e); else router.pointerUpOrCancel(e);
		};
		finger("pointerdown", y0, 1);
		for (let i = 1; i <= 16; i++) { await new Promise(res => setTimeout(res, 16)); finger("pointermove", y0 + 30 * i, 1); }
		finger("pointerup", y0 + 480, 0);
		let springFrames = 0, ended = -1;
		for (let j = 0; j < 120; j++) {
			await rendered();
			const b = overlay.overscrollBounceReadout();
			if (b.active) springFrames++;
			if (springFrames > 0 && !b.active && router.flingRaf === 0) { ended = j; break; }
		}
		await settle(12);
		return { springFrames, ended, ...this.layers() };
	},
};
`;

const INK = /src[\\/]inline[\\/]InkOverlay\.ts$/, PAPER = /src[\\/]inline[\\/]InkOverlayPaperPinch\.ts$/, PINCH = /src[\\/]inline[\\/]InkOverlayPinch\.ts$/;
const PLANT_HIDE_BLANK: { file: RegExp; from: string; to: string }[] = [
	{ file: PAPER, from: "\tfunction hideBlankPinchLayers(this: InkOverlayPlugin): void {\n\t\tthis.restorePinchLayers();\n",
		to: "\tfunction hideBlankPinchLayers(this: InkOverlayPlugin): void {\n\t\tthis.restorePinchLayers();\n\t\tthis.setLayerVisible(this.wetCanvas, true);\n" },
	{ file: PAPER, from: "\t\tthis.wet.beforeWrite = restore;this.highlightWet.beforeWrite = restore;this.tail.beforeWrite = restore;\n\t}\n",
		to: "\t\tthis.wet.beforeWrite = this.layerWriteHook(this.wet, this.wetCanvas);\n\t\tthis.highlightWet.beforeWrite = this.layerWriteHook(this.highlightWet, this.highlightWetCanvas);\n\t\tthis.tail.beforeWrite = restore;\n\t}\n" },
	{ file: PINCH, from: "\tfunction restorePinchLayers(this: InkOverlayPlugin): void {\n\t\tif (this.wet) this.wet.beforeWrite = undefined;\n",
		to: "\tfunction restorePinchLayers(this: InkOverlayPlugin): void {\n\t\tconst pinchHeld = this.pinchComposite || (this.pinchHiddenCanvases?.size ?? 0) > 0;\n\t\tif (this.wet) this.wet.beforeWrite = undefined;\n" },
	{ file: PINCH, from: "\t\tfor (const [canvas,visibility] of this.pinchHiddenCanvases ?? []) canvas.style.visibility = visibility;\n\t\tthis.pinchHiddenCanvases?.clear();\n\t}\n",
		to: "\t\tfor (const [canvas,visibility] of this.pinchHiddenCanvases ?? []) canvas.style.visibility = visibility;\n\t\tthis.pinchHiddenCanvases?.clear();\n\t\tif (pinchHeld) this.applyLayerVisibility(); else this.armLayerHooks();\n\t}\n" },
	{ file: INK, from: "\t\tthis.updateExtent();\n\t}\n}\n",
		to: "\t\tthis.updateExtent();\n\t\tthis.applyLayerVisibility();\n\t}\n" +
			"\tprivate applyLayerVisibility(): void {\n\t\tif (this.pinchComposite || this.pinchHiddenCanvases?.size) return;\n" +
			"\t\tthis.setLayerVisible(this.committedCanvas, !this.committedBlank);\n\t\tthis.setLayerVisible(this.highlightCanvas, !this.highlightBlank);\n" +
			"\t\tthis.setLayerVisible(this.wetCanvas, !this.wet?.provenBlank);\n\t\tthis.setLayerVisible(this.highlightWetCanvas, !this.highlightWet?.provenBlank);\n" +
			"\t\tthis.armLayerHooks();\n\t}\n" +
			"\tprivate setLayerVisible(canvas, visible) {\n\t\tif (!canvas?.style) return;\n\t\tconst value = visible ? \"\" : \"hidden\";\n\t\tif (canvas.style.visibility !== value) canvas.style.visibility = value;\n\t}\n" +
			"\tprivate armLayerHooks(): void {\n\t\tif (this.wet) this.wet.onBlank ??= () => this.applyLayerVisibility();\n\t\tif (this.highlightWet) this.highlightWet.onBlank ??= () => this.applyLayerVisibility();\n" +
			"\t\tif (this.wet) this.wet.beforeWrite = this.wetCanvas?.style?.visibility === \"hidden\" ? this.layerWriteHook(this.wet, this.wetCanvas) : undefined;\n" +
			"\t\tif (this.highlightWet) this.highlightWet.beforeWrite = this.highlightWetCanvas?.style?.visibility === \"hidden\"\n\t\t\t? this.layerWriteHook(this.highlightWet, this.highlightWetCanvas) : undefined;\n\t}\n" +
			"\tprivate layerWriteHook(renderer, canvas) {\n\t\treturn () => {\n\t\t\tthis.restorePinchLayers();\n\t\t\tthis.setLayerVisible(canvas, true);\n\t\t\trenderer.beforeWrite = undefined;\n\t\t};\n\t}\n" +
			"}\n" },
];
const PLANT = !!process.env.HW_LAZY_HIGHLIGHT_PLANT_HIDE_BLANK;
const GPU_ARGS = process.platform === "win32" ? ["--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--use-angle=d3d11"] : [];

let browser: Browser, script: string, planted = 0;
const record: Record<string, unknown> = {};

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "lazyHighlightPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
		plugins: PLANT ? [{ name: "lazy-highlight-plant-hide-blank", setup(pluginBuild) {
			pluginBuild.onLoad({ filter: /src[\\/]inline[\\/](InkOverlay|InkOverlayPaperPinch|InkOverlayPinch)\.ts$/ }, args => {
				let text = readFileSync(args.path, "utf8").replace(/\r\n/g, "\n");
				for (const pl of PLANT_HIDE_BLANK.filter(x => x.file.test(args.path))) {
					const found = text.split(pl.from).length - 1;
					if (found !== 1) throw new Error(`plant hide-blank: anchor found ${found} times: ${JSON.stringify(pl.from.slice(0, 60))}`);
					text = text.replace(pl.from, pl.to);
					planted++;
				}
				return { loader: "ts", contents: text };
			});
		} }] : [] });
	if (PLANT && planted !== PLANT_HIDE_BLANK.length) throw new Error(`plant hide-blank: ${planted} of ${PLANT_HIDE_BLANK.length} insertions applied`);
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, args: GPU_ARGS });
}, 180_000);
afterAll(async () => {
	await browser?.close();
	if (process.env.HW_LAZY_HIGHLIGHT_OUT) writeFileSync(process.env.HW_LAZY_HIGHLIGHT_OUT, JSON.stringify(record, null, 1));
});

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).lazyHighlight[m](...a), [method, args] as const);

type TraceEvent = { name?: string; ph?: string; ts?: number; dur?: number; args?: { snapshot?: unknown } };
type LayerRow = { type: string; w: number; h: number; draws: boolean };

function treeLayers(e: TraceEvent): LayerRow[] {
	const tree = (e.args?.snapshot as { active_tree?: { layers?: unknown[] } } | undefined)?.active_tree;
	return (tree?.layers ?? []).map(l => {
		const layer = l as { id?: string; bounds?: { width?: number; height?: number }; draws_content?: number | boolean };
		return { type: String(layer.id ?? "").split("/")[0]!, w: Number(layer.bounds?.width), h: Number(layer.bounds?.height), draws: !!layer.draws_content };
	});
}

it("a pen-only note: after writing and a top fling, no ink canvas is hidden and two full-size canvas layers draw", async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2, hasTouch: true });
	try {
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
		await page.setContent("<!doctype html><body style='margin:0'></body>");
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const mounted = await call(page, "mount") as any;
		await browser.startTracing(page, { categories: INK_TRACE_CATEGORIES });
		const written = await call(page, "write") as any;
		const writeBuffer = await browser.stopTracing();
		await browser.startTracing(page, { categories: INK_TRACE_CATEGORIES });
		const flung = await call(page, "flingTop") as any;
		const buffer = await browser.stopTracing();
		if (process.env.HW_LAZY_HIGHLIGHT_TRACE) {
			writeFileSync(process.env.HW_LAZY_HIGHLIGHT_TRACE, buffer);
			writeFileSync(`${process.env.HW_LAZY_HIGHLIGHT_TRACE}.write.json`, writeBuffer);
		}
		const read = (buf: { toString(encoding: "utf8"): string }) => {
			const trace = JSON.parse(buf.toString("utf8")) as { traceEvents?: TraceEvent[] } | TraceEvent[];
			const events = Array.isArray(trace) ? trace : trace.traceEvents ?? [];
			const ticks = events.filter(e => e.name === "SharedContextRateLimiter::Tick");
			const trees = events.filter(e => e.name === "LayerTreeHostImpl:snapshot" && treeLayers(e).length > 0)
				.sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
			const last = trees.length ? treeLayers(trees[trees.length - 1]!) : [];
			const textures = last.filter(l => l.type === "cc::TextureLayerImpl");
			const band = textures.reduce((m, l) => (l.w * l.h > m.w * m.h ? l : m), { type: "", w: 0, h: 0, draws: false });
			const bandLayers = textures.filter(l => l.w === band.w && l.h === band.h);
			return { events: events.length, ticks, trees: trees.length, textures, band, bandLayers, drawing: bandLayers.filter(l => l.draws) };
		};
		const w = read(writeBuffer), f = read(buffer);
		const ticks = [...w.ticks, ...f.ticks];
		const tickMs = ticks.reduce((sum, e) => sum + (e.dur ?? 0), 0) / 1000;
		const tickMaxMs = ticks.reduce((m, e) => Math.max(m, e.dur ?? 0), 0) / 1000;
		const band = f.band, trees = w.trees + f.trees;
		Object.assign(record, { gpuArgs: GPU_ARGS, planted, mounted, written, flung, events: w.events + f.events, ticks: ticks.length, tickMs, tickMaxMs,
			trees, treesWrite: w.trees, treesFling: f.trees, bandWrite: `${w.band.w}x${w.band.h}`, band: `${band.w}x${band.h}`,
			texturesWrite: w.textures, textures: f.textures, errors });
		const brief = JSON.stringify({ planted, mounted, written, flung, ticks: ticks.length, tickMs, tickMaxMs, treesWrite: w.trees, treesFling: f.trees,
			bandWrite: `${w.band.w}x${w.band.h}`, band: `${band.w}x${band.h}`, texturesWrite: w.textures, textures: f.textures });
		console.log(`LAZY-HIGHLIGHT planted ${planted} ticks ${ticks.length} tickMs ${tickMs} tickMaxMs ${tickMaxMs} hidden [${flung.hidden}] full-size drawing after writing ${w.drawing.length} of ${w.bandLayers.length}, after the fling ${f.drawing.length} of ${f.bandLayers.length}`);
		expect(errors, brief).toEqual([]);
		expect(written.strokes, `premise: ten strokes stored (${brief})`).toBe(10);
		expect(flung.springFrames, `premise: the fling played a spring (${brief})`).toBeGreaterThanOrEqual(10);
		expect(flung.ended, `premise: the spring ended (${brief})`).toBeGreaterThanOrEqual(0);
		expect(w.trees, `premise: the writing's trace recorded layer trees (${brief})`).toBeGreaterThan(0);
		expect(f.trees, `premise: the fling's trace recorded layer trees (${brief})`).toBeGreaterThan(0);
		expect(w.band.w * w.band.h, `premise: a full-size texture layer was found after the writing (${brief})`).toBeGreaterThan(0);
		expect(band.w * band.h, `premise: a full-size texture layer was found after the fling (${brief})`).toBeGreaterThan(0);
		expect.soft(flung.hidden, `ink canvases with computed visibility hidden at rest (${brief})`).toEqual([]);
		expect.soft(w.drawing.length, `full-size texture layers drawing content after the writing (${brief})`).toBe(2);
		expect.soft(f.drawing.length, `full-size texture layers drawing content after the fling (${brief})`).toBe(1);
	} finally {
		await page.close();
	}
}, 240_000);
