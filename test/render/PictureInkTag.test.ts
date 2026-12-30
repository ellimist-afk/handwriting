import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const PAGE_ID = "picture-ink-tag-0001";
const TEXT = "A first line of the note.\n\nA second line.\n\n\n\n\n\n\n\n\n\n\n\nA line below the picture.\n\nA last line.";
const WIDE = 900;
const IMAGE = { id: "img-ride-0001", x: 200, y: 330, width: 320, height: 200, z: 0 };
const STROKE_ID = "ride-s1", RIDE_ID = "att-ride-0001";
const LATER_STROKE_ID = "later-s1", LATER_ID = "att-later-0001";
const DRAG = { dx: -80, dy: 50, steps: 10 };

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { ATTACH_STRINGS, themeColours } from "../../src/inline/AttachDecoration";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage } from "../../src/model/PageData";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

installObsidianDom();
{ const st = document.createElement("style"); st.textContent = REAL_OBSIDIAN_CSS; document.head.appendChild(st); }
const ids = new Map(), sidecars = new Map();
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} });
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const measured = view => new Promise(res => view.requestMeasure({ read: () => null, write: () => res() }));
const quiet = async view => { await settle(8); await measured(view); await settle(8); };
const path = "Picture ink tag.md";

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
}

async function openPane(text, width) {
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = "position:absolute;left:20px;top:40px;width:" + width + "px;height:700px;overflow:hidden";
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "700px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
	installSizer(view);
	for (let i = 0; i < 200 && inlineInk.strokes(path).length === 0; i++) await settle(2);
	await settle(12); await measured(view); await settle(8);
	const overlay = [...instances].find(p => p.view === view);
	if (!overlay) throw new Error("no overlay for the pane");
	return { pane, view, overlay };
}

function devRect(p, c, r) {
	const o = p.overlay, cam = o.camera, cr = c.getBoundingClientRect(), box = o.container.getBoundingClientRect();
	if (!(cr.width > 0) || !(c.width > 0)) return null;
	const a = cam.worldToScreen(r.x, r.y), b = cam.worldToScreen(r.x + r.width, r.y + r.height), k = c.width / cr.width;
	const dev = (sx, sy) => ({ x: (box.left + sx * o.cssScale - cr.left) * k, y: (box.top + sy * o.cssScale - cr.top) * k });
	const p0 = dev(a.x, a.y), p1 = dev(b.x, b.y);
	return { x: Math.floor(p0.x), y: Math.floor(p0.y), w: Math.ceil(p1.x) - Math.floor(p0.x), h: Math.ceil(p1.y) - Math.floor(p0.y) };
}
function countIn(c, d, cols) {
	const n = cols.map(() => 0);
	if (!(c.width > 0) || !(c.height > 0)) return n;
	const r = d ?? { x: 0, y: 0, w: c.width, h: c.height };
	const x = Math.max(0, r.x), y = Math.max(0, r.y), w = Math.min(c.width - x, r.w), h = Math.min(c.height - y, r.h);
	if (w <= 0 || h <= 0) return n;
	const img = c.getContext("2d").getImageData(x, y, w, h).data;
	for (let i = 0; i < img.length; i += 4) {
		if (img[i + 3] <= 200) continue;
		cols.forEach((k, j) => { if (Math.abs(img[i] - k[0]) <= 24 && Math.abs(img[i + 1] - k[1]) <= 24 && Math.abs(img[i + 2] - k[2]) <= 24) n[j]++; });
	}
	return n;
}
function tagAt(p, c, box, cols) {
	if (!box) return null;
	const o = p.overlay, k = 1 / (o.camera.snapshot.zoom * o.cssScale);
	const r = { x: box.x - 7 * k, y: box.y - 25 * k, width: (ATTACH_STRINGS.needs.length * 9 + 16) * k, height: 20 * k };
	const d = devRect(p, c, r);
	if (!d) return { error: 0, background: 0, rect: null };
	const got = countIn(c, d, cols);
	return { error: got[0], background: got[1], rect: d };
}
function rgbOf(css) {
	const g = document.createElement("canvas").getContext("2d"); g.fillStyle = "#000000"; g.fillStyle = css;
	const m = /^#([0-9a-f]{6})$/i.exec(g.fillStyle);
	return m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)) : null;
}
const boxOf = s => (s ? { x: s.bbox.x, y: s.bbox.y, width: s.bbox.width, height: s.bbox.height } : null);

window.pit = {
	async run(sidecar, pageId, text, w) {
		setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		const p = await openPane(text, ${WIDE});
		await quiet(p.view);
		const o = p.overlay;
		const th = themeColours(o.view.dom), error = rgbOf(th.needs), background = rgbOf(th.background), cols = [error, background];
		const listOf = () => inlineInk.attachments(path).map(a => a.opaque
			? { id: a.id, opaque: true, v: a.raw.v, kind: a.raw.target ? a.raw.target.kind : null, image: a.raw.target && "image" in a.raw.target ? a.raw.target.image : null, strokeIds: a.raw.strokeIds, shown: a.raw.shown ?? null }
			: { id: a.id, opaque: false, v: a.v, kind: a.target.kind, image: null, strokeIds: a.strokeIds, shown: a.shown ?? null });
		const layer = (c, shown, stored, later) => ({ errorAll: countIn(c, null, [error])[0], atShown: tagAt(p, c, shown, cols), atStored: tagAt(p, c, stored, cols), atLater: tagAt(p, c, later, cols) });
		const read = label => {
			const shown = boxOf(o.noteStrokes(path).find(s => s.id === w.strokeId));
			const stored = boxOf(inlineInk.strokes(path).find(s => s.id === w.strokeId));
			const later = w.laterStrokeId ? boxOf(inlineInk.strokes(path).find(s => s.id === w.laterStrokeId)) : null;
			const img = inlineInk.images(path).find(i => i.id === w.imageId), cam = o.camera.snapshot;
			return { label, selectedImages: o.selection.imageIds.slice(), selectedStrokes: o.selection.strokeIds.slice(),
				image: img ? { x: img.x, y: img.y } : null, imageScreen: img ? o.camera.worldToScreen(img.x, img.y) : null,
				camera: { x: cam.x, y: cam.y, zoom: cam.zoom }, scrollTop: p.view.scrollDOM.scrollTop, shown, stored, later,
				committed: layer(o.committedCanvas, shown, stored, later), tail: layer(o.tailCanvas, shown, stored, later), list: listOf() };
		};
		const repaintWhole = async () => { o.damage.addAll(); o.scheduleRepaint(); await quiet(p.view); };
		const letGo = async () => { o.selection.clear(); o.redrawSelectionUI(); o.refreshStrip(); await quiet(p.view); };
		const out = { needs: th.needs, error, background: th.background, zoom: o.camera.snapshot.zoom, cssScale: o.cssScale };
		out.open = read("open");
		if (w.mode === "later") {
			await repaintWhole();
			out.repainted = read("repainted");
			return out;
		}
		o.selection.selectExactly([], [w.imageId]); o.redrawSelectionUI(); o.refreshStrip();
		await quiet(p.view);
		out.picked = read("picked");
		const img = inlineInk.images(path).find(i => i.id === w.imageId);
		const s0 = o.camera.worldToScreen(img.x + img.width / 2, img.y + img.height / 2);
		const sample = (x, y) => ({ x, y, timestamp: performance.now(), pressure: 0.5, tiltX: 0, tiltY: 0 });
		o.lassoDown(sample(s0.x, s0.y), "mouse");
		out.grabbed = !!o.dragTotal;
		out.pictureSnap = !!(o.spaceSnapshot && o.spaceSnapshot.images);
		const half = Math.floor(w.steps / 2);
		for (let i = 1; i <= w.steps; i++) {
			o.lassoMove([sample(s0.x + w.dx * i / w.steps, s0.y + w.dy * i / w.steps)]);
			await frame();
			if (i === half) out.midDrag = read("mid-drag");
		}
		o.hideLassoCursor(); o.lassoUp(false); o.updateExtent(true);
		await quiet(p.view);
		out.dragged = read("dragged");
		await letGo();
		await repaintWhole();
		out.released = read("released");
		if (w.mode !== "detach") return out;
		o.selection.selectExactly([w.strokeId], []); o.redrawSelectionUI(); o.refreshStrip();
		await quiet(p.view);
		out.strokePicked = read("stroke picked");
		out.detachedOk = o.detachSelected();
		await quiet(p.view);
		out.detached = read("detached");
		await letGo();
		await repaintWhole();
		out.detachedReleased = read("detached, let go, repainted");
		return out;
	},
};
`;

let browser: Browser, script: string;

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "pictureInkTagPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Mode = "drag" | "detach" | "later";

async function runOn(sidecar: string, mode: Mode): Promise<{ r: any; errors: string[] }> {
	const page: Page = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 });
	const errors: string[] = [];
	page.on("pageerror", (e: Error) => errors.push(String(e.message).slice(0, 200)));
	try {
		await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>`);
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content: script });
		await page.addStyleTag({ content: MINIMAL_CSS });
		const w = { imageId: IMAGE.id, strokeId: STROKE_ID, laterStrokeId: mode === "later" ? LATER_STROKE_ID : null, ...DRAG, mode };
		const r = await page.evaluate(([sc, id, text, ww]) => (window as any).pit.run(sc, id, text, ww), [sidecar, PAGE_ID, TEXT, w] as const);
		console.log(`[picture-ink-tag] mode=${mode} ${JSON.stringify(r)}`);
		return { r, errors };
	} finally {
		await page.close();
	}
}

function strokeFrom(id: string, x: number, y: number) {
	const pts: number[] = [];
	for (let i = 0; i <= 10; i++) pts.push(x + 16 * i, y + (i % 2 ? 12 : 0), 0.5, i * 8);
	return { id, tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts };
}

function sidecarText(later: boolean) {
	const ride = { v: 3, id: RIDE_ID, strokeIds: [STROKE_ID], target: { kind: "image", image: IMAGE.id }, ref: { x: IMAGE.x, y: IMAGE.y } };
	const strokes = [strokeFrom(STROKE_ID, 260, 470)], attachments: unknown[] = [ride];
	if (later) {
		strokes.push(strokeFrom(LATER_STROKE_ID, 600, 140));
		attachments.push({ v: 4, id: LATER_ID, strokeIds: [LATER_STROKE_ID], target: { kind: "image", image: IMAGE.id }, ref: { x: IMAGE.x, y: IMAGE.y } });
	}
	return JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes, textBoxes: [], images: [IMAGE], attachments });
}

const moved = (a: { x: number; y: number }, b: { x: number; y: number }) => [Math.round(b.x - a.x), Math.round(b.y - a.y)];
const rounded = (d: { dx: number; dy: number } | null) => (d ? [Math.round(d.dx), Math.round(d.dy)] : null);
const errorsAt = (s: any) => [s.committed.errorAll, s.tail.errorAll];

function dragPremises(r: any, brief: string): number[] {
	const first = r.open.list[0];
	expect([r.open.list.length, first?.id, first?.opaque, first?.v, first?.kind, first?.image], `premise: one v 3 record tying the stroke to the picture, held opaque${brief}`)
		.toEqual([1, RIDE_ID, true, 3, "image", IMAGE.id]);
	expect([r.picked.selectedImages, r.grabbed, r.pictureSnap, !!r.midDrag], `premise: the picture selected, grabbed, carried as a picture, read halfway${brief}`).toEqual([[IMAGE.id], true, true, true]);
	const onScreen = moved(r.open.imageScreen, r.dragged.imageScreen);
	expect([Math.abs(onScreen[0]! - DRAG.dx) <= 1, Math.abs(onScreen[1]! - DRAG.dy) <= 1], `premise: the picture moved on screen as the pointer did, ${JSON.stringify(onScreen)}${brief}`).toEqual([true, true]);
	const mv = moved(r.open.image, r.dragged.image);
	expect(mv[0] !== 0 || mv[1] !== 0, `premise: the picture moved in the note${brief}`).toBe(true);
	expect(moved(r.open.shown, r.dragged.shown), `premise: the stroke is shown moved by the picture's own move${brief}`).toEqual(mv);
	expect(moved(r.open.stored, r.dragged.stored), `premise: the stroke's stored points did not move${brief}`).toEqual([0, 0]);
	expect(rounded(r.released.list[0]?.shown), `premise: the picture's move is the record's shown${brief}`).toEqual(mv);
	return mv;
}

it("ink on a picture shows no red tag at open, with the picture selected, during and after a drag, and after a whole repaint", async () => {
	const { r, errors } = await runOn(sidecarText(false), "drag");
	const brief = `\n${JSON.stringify(r)}`;
	expect(errors, "page errors").toEqual([]);
	dragPremises(r, brief);
	const steps = ["open", "picked", "midDrag", "dragged", "released"];
	expect(steps.map((s) => errorsAt(r[s])), `error-colour pixels [committed, tail] at ${steps.join(", ")}${brief}`).toEqual(steps.map(() => [0, 0]));
	expect([r.released.committed.atStored.error, r.released.committed.atShown.error], `error-colour pixels in the tag's rect [at the stored box, at the shown box] after the drag and a whole repaint${brief}`).toEqual([0, 0]);
}, 120_000);

it("ink let go from a dragged picture with Detach shows no red tag, selected or not", async () => {
	const { r, errors } = await runOn(sidecarText(false), "detach");
	const brief = `\n${JSON.stringify(r)}`;
	expect(errors, "page errors").toEqual([]);
	const mv = dragPremises(r, brief);
	const after = r.detached.list[0];
	expect([r.strokePicked.selectedStrokes, r.detachedOk], `premise: the stroke alone selected, and Detach ran${brief}`).toEqual([[STROKE_ID], true]);
	expect([r.detached.list.length, after?.opaque, after?.v, after?.kind, after?.image, after?.strokeIds, rounded(after?.shown ?? null)], `premise: the ink let go, kept at the picture's move${brief}`)
		.toEqual([1, true, 3, "image", "", [STROKE_ID], mv]);
	expect([moved(r.released.shown, r.detachedReleased.shown), moved(r.released.stored, r.detachedReleased.stored)], `premise: Detach moved neither the shown ink nor its stored points${brief}`).toEqual([[0, 0], [0, 0]]);
	const steps = ["strokePicked", "detached", "detachedReleased"];
	expect(steps.map((s) => errorsAt(r[s])), `error-colour pixels [committed, tail] at ${steps.join(", ")}${brief}`).toEqual(steps.map(() => [0, 0]));
	expect([r.detachedReleased.committed.atStored.error, r.detachedReleased.committed.atShown.error], `error-colour pixels in the tag's rect [at the stored box, at the shown box] after Detach and a whole repaint${brief}`).toEqual([0, 0]);
}, 120_000);

it("a record this build cannot read still shows its red tag, on a note that also holds picture ink", async () => {
	const { r, errors } = await runOn(sidecarText(true), "later");
	const brief = `\n${JSON.stringify(r)}`;
	expect(errors, "page errors").toEqual([]);
	const ids = r.open.list.map((a: any) => [a.id, a.opaque, a.v]);
	expect(ids, `premise: the picture tie and the later-version record, both held opaque${brief}`).toEqual([[RIDE_ID, true, 3], [LATER_ID, true, 4]]);
	for (const s of [r.open, r.repainted]) {
		expect([s.committed.atLater.error > 0, s.committed.atLater.background > 0], `[error-colour words, background pill] in the later record's tag rect at ${s.label}${brief}`).toEqual([true, true]);
	}
}, 120_000);
