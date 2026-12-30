import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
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
const PANE_W = 1397.5, PANE_H = 800, HOST_LEFT = 300, TEXT_LINE = 6;
let rig = null;

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth; return sizer;
}
const lineEl = view => view.contentDOM.querySelectorAll(".cm-line")[TEXT_LINE];
const textBox = view => { const range = document.createRange(); range.selectNodeContents(lineEl(view)); const r = range.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, cy: (r.top + r.bottom) / 2 }; };
const MAGENTA = p => p[3] > 200 && p[0] > 200 && p[1] < 60 && p[2] > 200;

function backingInk() {
	const cc = rig.overlay.committedCanvas, w = cc.width, h = cc.height;
	if (!(w > 0 && h > 0)) return null;
	const d = cc.getContext("2d").getImageData(0, 0, w, h).data;
	let minY = Infinity, maxY = -1, minX = Infinity, maxX = -1, n = 0;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (MAGENTA([d[i], d[i + 1], d[i + 2], d[i + 3]])) { n++; if (y < minY) minY = y; if (y > maxY) maxY = y; if (x < minX) minX = x; if (x > maxX) maxX = x; } }
	if (!n) return { n };
	const r = cc.getBoundingClientRect();
	return { n, cy: r.top + ((minY + maxY + 1) / 2) * r.height / h,
		left: r.left + minX * r.width / w, right: r.left + (maxX + 1) * r.width / w };
}

const r2 = v => Math.round(v * 100) / 100;

function sample(phase) {
	const { view, overlay, pane } = rig, t = textBox(view), ink = backingInk(), k = overlay.pinchScaleNow;
	const s = view.scrollDOM, pr = pane.getBoundingClientRect(), sr = s.getBoundingClientRect(), cr = view.contentDOM.getBoundingClientRect();
	const pan = overlay.viewportPan || { x: 0, y: 0 };
	const layout = overlay.viewportLayout;
	const viewportState = typeof overlay.getNoteViewportState === "function" ? overlay.getNoteViewportState() : null;
	return { phase, k, preview: !!overlay.pinchPreview, busy: viewportState ? viewportState.busy : null,
		panX: r2(pan.x), panY: r2(pan.y), rasterPanX: r2(overlay.rasterPan ? overlay.rasterPan.x : 0), rasterPanY: r2(overlay.rasterPan ? overlay.rasterPan.y : 0),
		rangeX: r2(s.scrollWidth - s.clientWidth), rangeY: r2(s.scrollHeight - s.clientHeight), scrollLeft: r2(s.scrollLeft), scrollTop: r2(s.scrollTop),
		paneLeft: r2(pr.left), paneRight: r2(pr.right), textLeft: r2(t.left), textRight: r2(t.right), textCy: r2(t.cy),
		viewLeft: r2(sr.left), viewRight: r2(sr.right), contentLeft: r2(cr.left), contentRight: r2(cr.right),
		fitReadout: typeof overlay.panFitReadout === "function" ? overlay.panFitReadout() : null,
		sizerTransform: rig.sizer.style.transform || "",
		gutter: r2(sr.width - s.clientWidth * sr.width / s.offsetWidth),
		inkN: ink ? ink.n : 0, inkLeft: ink && ink.n ? r2(ink.left) : null, inkRight: ink && ink.n ? r2(ink.right) : null,
		dyNote: ink && ink.n ? (ink.cy - t.cy) / k : null,
		bounce: typeof overlay.overscrollBounceReadout === "function" ? overlay.overscrollBounceReadout() : null,
		paneWidthPx: layout ? r2(layout.paneWidth) : null, externalScale: layout ? layout.externalScale : null,
		columnBoxPx: layout && layout.columnBox !== undefined ? r2(layout.columnBox) : null,
		extentX: rig.path ? r2(surfaceExtents.get(rig.path).x) : null, fontZoom: overlay.fontZoom };
}

window.standingPan = {
	async mount(readable, tag, infiniteCanvas) {
		setPenInk(true); setScrollExpansionEnabled(infiniteCanvas !== false);
		setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 4);
		const path = "standing-pan-" + readable + "-" + (tag || "gesture") + ".md";
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6" + (readable ? " is-readable-line-width" : "");
		pane.style.cssText = "position:relative;margin-left:" + HOST_LEFT + "px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		const doc = Array.from({ length: 400 }, (_, i) => "line " + i + " alpha beta gamma delta epsilon zeta").join("\\n");
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
		const sizer = installSizer(view);
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		rig = { pane, view, overlay, sizer, path };
		const t = textBox(view), x = t.left + 80, y = t.cy;
		const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
		pen("pointerdown", x, y, 1); for (let i = 1; i <= 6; i++) pen("pointermove", x + 30 * i, y, 1); pen("pointerup", x + 180, y, 0);
		await settle(12);
		return { strokes: inlineInk.strokes(path).length, natural: sample("natural"), inkMiddleX: textBox(view).left + 170, pane: pane.getBoundingClientRect().toJSON() };
	},
	async plant(on) { rig.overlay.committedCanvas.style.translate = on ? "0 10px" : ""; await settle(2); return sample(on ? "plant-on" : "plant-off"); },
	async pinch(to, steps, cx, cy, tag) {
		const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const spread0 = 300, spread1 = 300 * to / from;
		const touch = s => { router.touchPos.set(911, { x: cx - s / 2, y: cy }); router.touchPos.set(912, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		const rows = [sample(tag + "-before")];
		touch(spread0); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) { touch(spread0 + (spread1 - spread0) * i / steps); router.updatePinch(ev("pointermove")); await rendered(); rows.push(sample(tag + "-move-" + i)); }
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) { await rendered(); rows.push(sample(tag + "-settle-" + j)); }
		for (let j = 1; j <= 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; j++) { await rendered(); rows.push(sample(tag + "-glide-" + j)); }
		return rows;
	},
	async pinchPath(to, steps, cxStart, cxEnd, cy, tag, slopKick) {
		const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const spread0 = 300, spread1 = 300 * to / from, kick = slopKick || 0;
		const touch = (s, cx) => { router.touchPos.set(911, { x: cx - s / 2, y: cy }); router.touchPos.set(912, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		const rows = [sample(tag + "-before")];
		touch(spread0, cxStart); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) {
			const t = i / steps;
			const spread = kick && i === 1 ? spread0 + kick : kick ? spread0 + kick + (spread1 - spread0 - kick) * (i - 1) / (steps - 1) : spread0 + (spread1 - spread0) * t;
			touch(spread, cxStart + (cxEnd - cxStart) * t);
			router.updatePinch(ev("pointermove")); await rendered(); rows.push(sample(tag + "-move-" + i));
		}
		router.endPinch(ev("pointerup"), { x: cxEnd, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) { await rendered(); rows.push(sample(tag + "-settle-" + j)); }
		for (let j = 1; j <= 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; j++) { await rendered(); rows.push(sample(tag + "-glide-" + j)); }
		return rows;
	},
	async dragPath(steps, dx, dy, cx, cy, tag) {
		const { overlay } = rig, router = overlay.router;
		const spread0 = 300;
		const touch = (px, py, sp) => { router.touchPos.set(911, { x: px - sp / 2, y: py }); router.touchPos.set(912, { x: px + sp / 2, y: py }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		const rows = [sample(tag + "-before")];
		touch(cx, cy, spread0); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) {
			const t = i / steps;
			const sp = spread0 + 14;
			touch(cx + dx * t, cy + dy * t, sp);
			router.updatePinch(ev("pointermove")); await rendered(); rows.push(sample(tag + "-move-" + i));
		}
		router.endPinch(ev("pointerup"), { x: cx + dx, y: cy + dy }); router.touchPos.clear();
		for (let j = 1; j <= 40; j++) { await rendered(); rows.push(sample(tag + "-settle-" + j)); }
		for (let j = 1; j <= 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; j++) { await rendered(); rows.push(sample(tag + "-glide-" + j)); }
		return rows;
	},
	async pinchRound(peak, steps, cxStart, cxEnd, cy, tag) {
		const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const spread0 = 300, spreadPeak = 300 * peak / from, total = steps * 2;
		const touch = (s, cx) => { router.touchPos.set(911, { x: cx - s / 2, y: cy }); router.touchPos.set(912, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		const rows = [sample(tag + "-before")];
		touch(spread0, cxStart); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= total; i++) {
			const up = i <= steps ? i / steps : (total - i) / steps;
			touch(spread0 + (spreadPeak - spread0) * up, cxStart + (cxEnd - cxStart) * i / total);
			router.updatePinch(ev("pointermove")); await rendered(); rows.push(sample(tag + "-move-" + i));
		}
		router.endPinch(ev("pointerup"), { x: cxEnd, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) { await rendered(); rows.push(sample(tag + "-settle-" + j)); }
		for (let j = 1; j <= 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; j++) { await rendered(); rows.push(sample(tag + "-glide-" + j)); }
		return rows;
	},
	sample,
	async later(ms, phase) { await new Promise(r => setTimeout(r, ms));
		for (let i = 0; i < 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; i++) await frame();
		await settle(4); return sample(phase); },
	async screenInk(b64) {
		const img = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
		const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0);
		const d = g.getImageData(0, 0, c.width, c.height).data;
		const dpr = c.width / window.innerWidth, pr = rig.pane.getBoundingClientRect();
		const t = textBox(rig.view);
		const x0 = Math.max(0, Math.floor(pr.left * dpr)), x1 = Math.min(c.width, Math.ceil(pr.right * dpr));
		const py0 = Math.max(0, Math.floor(pr.top * dpr)), py1 = Math.min(c.height, Math.ceil(pr.bottom * dpr));
		const y0 = Math.max(py0, Math.floor((t.cy - 120) * dpr)), y1 = Math.min(py1, Math.ceil((t.cy + 120) * dpr));
		let n = 0, minX = Infinity, maxX = -1, minY = Infinity, maxY = -1, whole = 0;
		for (let y = py0; y < py1; y++) for (let x = x0; x < x1; x++) { const i = (y * c.width + x) * 4; if (MAGENTA([d[i], d[i + 1], d[i + 2], d[i + 3]])) {
			whole++;
			if (y >= y0 && y < y1) { n++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; } } }
		if (!n) return { n, dpr, whole };
		return { n, dpr, whole, left: r2(minX / dpr), right: r2((maxX + 1) / dpr), cy: r2((minY + maxY + 1) / 2 / dpr) };
	},
};
`;

let browser: Browser, script: string;
const DPR = 2;
const record: unknown[] = [];

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "standingPanPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => {
	await browser?.close();
	if (process.env.HW_STANDING_PAN_OUT) writeFileSync(process.env.HW_STANDING_PAN_OUT, JSON.stringify(record, null, 1));
});

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).standingPan[m](...a), [method, args] as const);
async function screen(p: Page) {
	const b64 = (await p.screenshot({ type: "png" })).toString("base64");
	return call(p, "screenInk", b64) as any;
}
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const CENTRE_OFFSET_PX = 340;
const PAN_MIN_VISIBLE_PX = 24;
function floorXOf(row: any): number {
	const effective = row.k * row.externalScale;
	const room = Math.max(0, row.paneWidthPx * row.externalScale - PAN_MIN_VISIBLE_PX);
	const extent = Math.max(row.columnBoxPx ?? 0, row.extentX * row.fontZoom) * effective;
	return Math.min(0, room - extent);
}



it("an in-then-out pinch that ends at its starting scale is a pan to the settle: not clamped, RLL=false", async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: DPR, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const mounted = await call(page, "mount", false, "round") as any;
		expect(mounted.strokes, "the stroke committed").toBe(1);
		const natural = mounted.natural, centre = mounted.inkMiddleX as number, cy = natural.textCy as number;
		const round = await call(page, "pinchRound", 3, 30, centre, centre - CENTRE_OFFSET_PX, cy, "round") as any[];
		const peak = round[30], lastPreview = round[60], settled = round.at(-1);
		const later = await call(page, "later", 400, "later") as any;
		record.push({ edge: "in-then-out", natural, round, later, errors });
		// eslint-disable-next-line no-console
		console.log("STANDINGPAN-EDGE " + JSON.stringify({ peakK: peak.k, k: settled.k, naturalContentLeft: natural.contentLeft, lastPreviewContentLeft: lastPreview.contentLeft,
			contentLeft: settled.contentLeft, viewLeft: settled.viewLeft, rangeX: settled.rangeX, panX: settled.panX, laterContentLeft: later.contentLeft,
			boundHits: settled.fitReadout ? settled.fitReadout.boundHits : null }));
		expect(errors).toEqual([]);
		expect(peak.k, "the gesture really zoomed in").toBeGreaterThan(2.5);
		expect(settled.k, "and came back to the scale it began at").toBeCloseTo(1, 6);
		expect(settled.rangeX, "premise: the canvas granted this note sideways room").toBeGreaterThan(1);
		const commitRow = round.find((r: any) => r.phase === "round-settle-1");
		expect(commitRow, "premise: the commit frame was sampled").toBeTruthy();
		const glideSoFar = commitRow.bounce ? commitRow.bounce.fromX - commitRow.bounce.x : 0;
		expect(Math.abs((commitRow.contentLeft + glideSoFar) - lastPreview.contentLeft),
			`zero snap: the commit frame paints the last preview's position, px (painted ${commitRow.contentLeft} + glide so far ${r3(glideSoFar)} against ${lastPreview.contentLeft})`).toBeLessThanOrEqual(0.5);
		expect(Math.abs(settled.panX), `at rest the pan is spent, px (read ${r3(settled.panX)})`).toBeLessThanOrEqual(1);
		expect(Math.abs(later.contentLeft - settled.contentLeft), "and stays there a moment later, px").toBeLessThanOrEqual(0.5);
	} finally { await page.close(); }
}, 180_000);

const BAND_CASES = [
	{ readable: false, start: 0.6, ratio: 1.03, travel: 360 },
	{ readable: false, start: 0.6, ratio: 1.12, travel: 360 },
] as const;

for (const b of BAND_CASES) {
	it(`a two-finger gesture ending at ${b.ratio} of its starting scale (${b.start * 100}%) on a page that fits: a drag, it stays where the fingers left it, RLL=${b.readable}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: DPR, hasTouch: true });
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
			await page.addScriptTag({ content: script });
			const mounted = await call(page, "mount", b.readable, "band") as any;
			expect(mounted.strokes, "the stroke committed").toBe(1);
			const natural = mounted.natural, centre = mounted.inkMiddleX as number, cy = natural.textCy as number;
			const toStart = await call(page, "pinchPath", b.start, 30, centre, centre, cy, "to-start") as any[];
			const begin = toStart.at(-1);
			const rows = await call(page, "pinchPath", b.start * b.ratio, 30, centre, centre - b.travel, cy, "band", 20) as any[];
			const lastPreview = rows[30], settled = rows.at(-1);
			const hitsBefore = rows[0].fitReadout ? rows[0].fitReadout.boundHits : 0;
			const later = await call(page, "later", 400, "later") as any;
			record.push({ band: b, natural, rows, later, errors });
			// eslint-disable-next-line no-console
			console.log("STANDINGPAN-BAND " + JSON.stringify({ ...b, beginK: begin.k, k: settled.k, rangeX: settled.rangeX, hitsBefore, lastPreviewContentLeft: lastPreview.contentLeft, contentLeft: settled.contentLeft,
				contentRight: settled.contentRight, viewLeft: settled.viewLeft, viewRight: settled.viewRight, laterContentLeft: later.contentLeft,
				boundHits: settled.fitReadout ? settled.fitReadout.boundHits : null, boundMaxPx: settled.fitReadout ? r3(settled.fitReadout.boundMaxPx) : null }));
			expect(errors).toEqual([]);
			expect(begin.k, "the arm began at its start scale").toBeCloseTo(b.start, 3);
			expect(settled.k / begin.k, "the gesture ended at its ratio of the starting scale").toBeCloseTo(b.ratio, 2);
			if (settled.fitReadout) expect(settled.fitReadout.fitsX, "the overlay's own fit says the page fits at the end scale").toBe(true);
			if (Math.abs(b.ratio - 1) < 0.05) {
				const room = rows[0].contentLeft - rows[0].viewLeft;
				expect(b.travel, `premise: the ask exceeded the room (travel ${b.travel}, room ${r3(room)})`).toBeGreaterThan(room + 1);
				expect(lastPreview.contentLeft, "a drag under the canvas: the page followed the fingers past the pane's left edge").toBeLessThan(lastPreview.viewLeft - 50);
			} else expect(lastPreview.contentLeft, "a zoom: the gesture carried the page past the pane's left edge").toBeLessThan(lastPreview.viewLeft - 0.5);
			const commitRow = rows.find((r: any) => r.phase === "band-settle-1");
			expect(commitRow, "premise: the commit frame was sampled").toBeTruthy();
		const glideSoFar = commitRow.bounce ? commitRow.bounce.fromX - commitRow.bounce.x : 0;
		expect(Math.abs((commitRow.contentLeft + glideSoFar) - lastPreview.contentLeft),
			`zero snap: the commit frame paints the last preview's position, px (painted ${commitRow.contentLeft} + glide so far ${r3(glideSoFar)} against ${lastPreview.contentLeft})`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(settled.contentLeft - lastPreview.contentLeft),
				`at rest the page is where the fingers left it, px (rest ${r3(settled.contentLeft)}, last preview ${r3(lastPreview.contentLeft)})`).toBeLessThanOrEqual(1);
			expect(Math.abs(later.contentLeft - settled.contentLeft), "and nothing moves a moment later, px").toBeLessThanOrEqual(0.5);
		} finally { await page.close(); }
	}, 180_000);
}

const ALLOWANCE_PX = 96;
const allowanceOf = (row: any): number => ALLOWANCE_PX * (row.externalScale ?? 1);

it("canvas off: a pinch is ignored - no preview, the page does not move, the scale stays at 100%, the zoom bar reads busy", async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: DPR, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });

		const onMount = await call(page, "mount", true, "refusal-control", true) as any;
		const onRows = await call(page, "pinch", 0.4, 20, onMount.inkMiddleX, onMount.natural.textCy, "control") as any[];
		const onEnd = onRows.at(-1);
		expect(errors).toEqual([]);
		expect(onRows.some((r: any) => r.preview), "control: the canvas-on gesture entered a preview").toBe(true);
		expect(Math.abs(onEnd.k - 1), `control: the canvas-on pinch moved the scale (k ${onEnd.k})`).toBeGreaterThan(0.05);
		expect(onRows[0].busy, "control: the zoom bar is live with the canvas on").toBe(false);

		const offMount = await call(page, "mount", true, "refusal-pin", false) as any;
		const offRows = await call(page, "pinch", 0.4, 20, offMount.inkMiddleX, offMount.natural.textCy, "refused") as any[];
		const before = offRows[0], after = offRows.at(-1);
		record.push({ cell: "refusal pin", control: { k: onEnd.k, previews: onRows.filter((r: any) => r.preview).length }, before, after });
		expect(errors).toEqual([]);

		expect(before.k, "premise: the canvas-off note starts at 100%").toBe(1);
		expect(after.k, "canvas off: the scale after the pinch").toBe(1);
		expect(offRows.some((r: any) => r.preview), "canvas off: no preview frame was entered").toBe(false);
		expect(after.busy, "canvas off: the zoom bar, its buttons, Fit and the zoom commands read busy").toBe(true);
		expect(Math.abs(after.panX - before.panX), "canvas off: the pan moved sideways").toBeLessThanOrEqual(0.5);
		expect(Math.abs(after.panY - before.panY), "canvas off: the pan moved vertically").toBeLessThanOrEqual(0.5);
		expect(Math.abs(after.textLeft - before.textLeft), "canvas off: the text's screen left moved").toBeLessThanOrEqual(0.5);
		expect(Math.abs(after.textCy - before.textCy), "canvas off: the text's screen centre moved").toBeLessThanOrEqual(0.5);
	} finally { await page.close(); }
}, 240_000);
