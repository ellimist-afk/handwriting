/**
 * Attach marks take the theme's colours: after a light/dark switch the link icon and the needs tag repaint in the new theme.
 *
 * Run: npx vitest run --config vitest.render.mts test/render/AttachThemeMarks.test.ts
 */
import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const PAGE_ID = "theme-marks-0001";
const TARGET = "Target paragraph with the ink beside it.";
const TEXT = "A first line of the note.\n\nA second paragraph above the target.\n\n" + TARGET + "\n\nA last line.";
const FROM = TEXT.indexOf(TARGET), TO = FROM + TARGET.length;
const WIDE = 900;

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances, repaintAllInkOverlays } from "../../src/inline/InkOverlayRegistry";
import { ATTACH_STRINGS, linkIconRect, themeColours } from "../../src/inline/AttachDecoration";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage } from "../../src/model/PageData";

installObsidianDom();
const ids = new Map(), sidecars = new Map();
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} });
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const measured = view => new Promise(res => view.requestMeasure({ read: () => null, write: () => res() }));
const quiet = async view => { await settle(8); await measured(view); await settle(8); };
const path = "Theme marks.md";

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

const readRef = (p, pos) => new Promise(res => p.view.requestMeasure({ read: () => p.overlay.followRefAt(pos), write: res }));
function shownBox(p, idsOf) {
	const want = new Set(idsOf), ms = p.overlay.noteStrokes(path).filter(s => want.has(s.id));
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const s of ms) { x0 = Math.min(x0, s.bbox.x); y0 = Math.min(y0, s.bbox.y); x1 = Math.max(x1, s.bbox.x + s.bbox.width); y1 = Math.max(y1, s.bbox.y + s.bbox.height); }
	return { members: ms.length, box: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } };
}
function devRect(p, r) {
	const o = p.overlay, cam = o.camera, c = o.committedCanvas, cr = c.getBoundingClientRect(), box = o.container.getBoundingClientRect();
	const a = cam.worldToScreen(r.x, r.y), b = cam.worldToScreen(r.x + r.width, r.y + r.height), k = c.width / cr.width;
	const dev = (sx, sy) => ({ x: (box.left + sx * o.cssScale - cr.left) * k, y: (box.top + sy * o.cssScale - cr.top) * k });
	const p0 = dev(a.x, a.y), p1 = dev(b.x, b.y);
	return { x: Math.floor(p0.x), y: Math.floor(p0.y), w: Math.ceil(p1.x) - Math.floor(p0.x), h: Math.ceil(p1.y) - Math.floor(p0.y) };
}
function pixelsIn(p, d) {
	const c = p.overlay.committedCanvas, g = c.getContext("2d");
	const x = Math.max(0, d.x), y = Math.max(0, d.y), w = Math.min(c.width - x, d.w), h = Math.min(c.height - y, d.h);
	return w <= 0 || h <= 0 ? null : g.getImageData(x, y, w, h).data;
}
/** Opaque pixels (alpha over 200) within 24 per channel of each colour. */
function countIn(p, d, cols) {
	const img = pixelsIn(p, d), n = cols.map(() => 0);
	if (!img) return n;
	for (let i = 0; i < img.length; i += 4) {
		if (img[i + 3] <= 200) continue;
		cols.forEach((k, j) => { if (Math.abs(img[i] - k[0]) <= 24 && Math.abs(img[i + 1] - k[1]) <= 24 && Math.abs(img[i + 2] - k[2]) <= 24) n[j]++; });
	}
	return n;
}
/** Painted pixels (alpha over 40) and the strongest one's colour. */
function paintedIn(p, d) {
	const img = pixelsIn(p, d);
	let n = 0, best = null;
	if (img) for (let i = 0; i < img.length; i += 4) {
		const a = img[i + 3];
		if (a <= 40) continue;
		n++;
		if (!best || a > best[3]) best = [img[i], img[i + 1], img[i + 2], a];
	}
	return { pixels: n, colour: best };
}
function iconAt(p, box) {
	const o = p.overlay;
	return paintedIn(p, devRect(p, linkIconRect(box, o.camera.snapshot.zoom, o.cssScale)));
}
/** The needs tag's rect for a box (the committed layer's bound for a tag): light and dark background pixels in it. */
function tagAt(p, box, light, dark) {
	const o = p.overlay, k = 1 / (o.camera.snapshot.zoom * o.cssScale);
	const r = { x: box.x - 7 * k, y: box.y - 25 * k, width: (ATTACH_STRINGS.needs.length * 9 + 16) * k, height: 20 * k };
	const [l, d] = countIn(p, devRect(p, r), [light, dark]);
	return { light: l, dark: d };
}
function rgbOf(css) {
	const g = document.createElement("canvas").getContext("2d"); g.fillStyle = "#000000"; g.fillStyle = css;
	const m = /^#([0-9a-f]{6})$/i.exec(g.fillStyle);
	return m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)) : null;
}
function colours(p) {
	const th = themeColours(p.overlay.view.dom);
	return { muted: rgbOf(th.muted), background: rgbOf(th.background) };
}
/** A theme switch as the app's css-change handler meets it: the body class changes, then every overlay repaints. */
async function switchTo(p, cls) {
	document.body.classList.remove("theme-dark", "theme-light");
	document.body.classList.add(cls);
	repaintAllInkOverlays();
	await quiet(p.view);
}

window.atm = {
	async prepare(sidecar, pageId, text, from) {
		setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		const p = await openPane(text, ${WIDE});
		const ref = await readRef(p, from), sig = p.overlay.lineAnchors.sig;
		return { ref, sig: sig ? { width: sig.width, fontPx: sig.fontPx } : null };
	},
	async run(sidecar, pageId, text, rec) {
		setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		const p = await openPane(text, ${WIDE});
		await quiet(p.view);
		const follow = p.overlay.lineAnchors.follow;
		const selected = p.overlay.selection.isEmpty === false, list = inlineInk.attachments(path).map(a => a.id);
		const dark = colours(p), open = shownBox(p, rec.strokeIds), follows0 = follow.followsText(rec.id), icon0 = iconAt(p, open.box);
		await switchTo(p, "theme-light");
		const light = colours(p), icon1 = iconAt(p, shownBox(p, rec.strokeIds).box);
		// The target's words deleted under the light theme: the group is held and shows its tag.
		const text0 = p.view.state.doc.toString(), from = text0.indexOf(rec.target.text);
		p.view.dispatch({ changes: { from, to: from + rec.target.text.length }, userEvent: "delete.backward" });
		await quiet(p.view);
		const held = shownBox(p, rec.strokeIds), follows1 = follow.followsText(rec.id);
		const tag1 = tagAt(p, held.box, light.background, dark.background);
		// The way back to dark with the tag showing.
		await switchTo(p, "theme-dark");
		const back = colours(p), tag2 = tagAt(p, shownBox(p, rec.strokeIds).box, light.background, dark.background);
		return { selected, list, members: [open.members, held.members], follows0, follows1, dark, light, back, icon0, icon1, tag1, tag2 };
	},
};
`;

let browser: Browser, script: string;
let prep: { ref: { x: number; y: number }; sig: { width: number; fontPx: number } };

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "attachThemeMarksPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	const page = await openPage();
	try { prep = await call(page, "prepare", sidecarText([]), PAGE_ID, TEXT, FROM) as typeof prep; } finally { await page.close(); }
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).atm[m](...a), [method, args] as const);
async function openPage() {
	const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 });
	await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addStyleTag({ content: MINIMAL_CSS });
	await page.addScriptTag({ content: script });
	return page;
}

/** Six short strokes 30 world units right of the target's first character and 8 below its top. */
function strokesNear(ref: { x: number; y: number } | null) {
	const at = ref ?? { x: 100, y: 100 }, out: Array<{ id: string; tool: string; color: string; width: number; createdAt: number; pts: number[] }> = [];
	for (let k = 0; k < 6; k++) {
		const x0 = at.x + 30 + 22 * k, y0 = at.y + 8 + (k % 2) * 4, pts: number[] = [];
		for (let i = 0; i <= 8; i++) pts.push(x0 + 2 * i, y0 + Math.sin(i) * 3, 0.5, i * 8);
		out.push({ id: "atm-" + k, tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts });
	}
	return out;
}
function sidecarText(attachments: unknown[]) {
	return JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes: strokesNear(prep?.ref ?? null), textBoxes: [], images: [], attachments });
}
function theRecord() {
	const strokes = strokesNear(prep.ref), first = strokes[0]!;
	return { v: 1, id: "atm-group", strokeIds: strokes.map((s) => s.id), target: { kind: "paragraph", from: FROM, to: TO, text: TARGET, before: TEXT.slice(Math.max(0, FROM - 32), FROM).replace(/\s+/g, " "), after: TEXT.slice(TO, TO + 32).replace(/\s+/g, " ") },
		ref: { x: prep.ref.x, y: prep.ref.y }, layout: { width: prep.sig.width, font: prep.sig.fontPx }, probe: { id: first.id, x: first.pts[0]!, y: first.pts[1]! } };
}

const far = (a: number[] | null, b: number[] | null) => (a && b ? Math.max(...a.map((v, i) => Math.abs(v - b[i]!))) : -1);

it("attach marks repaint in the new theme's colours after a light/dark switch", async () => {
	const page = await openPage(), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	try {
		const r = await call(page, "run", sidecarText([theRecord()]), PAGE_ID, TEXT, theRecord()) as any;
		const brief = `\n${JSON.stringify(r)}`;
		console.log(`[theme-marks] ${JSON.stringify(r)}`);
		expect(errors, "page errors").toEqual([]);
		expect([r.list, r.selected, r.members, r.follows0, r.follows1], `premise: one group, nothing selected, six members shown, it followed its text, then not${brief}`).toEqual([["atm-group"], false, [6, 6], true, false]);
		expect([far(r.dark.muted, r.light.muted) > 24, far(r.dark.background, r.light.background) > 24, far(r.back.background, r.dark.background)], `premise: the two themes' muted and background colours differ; back to dark reads dark again${brief}`).toEqual([true, true, 0]);
		expect([r.icon0.pixels > 0, far(r.icon0.colour?.slice(0, 3) ?? null, r.dark.muted) <= 8], `premise: the link icon is painted in the dark theme's muted colour at open${brief}`).toEqual([true, true]);
		// The link icon after the switch to light.
		expect([r.icon1.pixels > 0, far(r.icon1.colour?.slice(0, 3) ?? null, r.light.muted) <= 8], `[icon painted, icon in the light theme's muted colour] after the switch${brief}`).toEqual([true, true]);
		// The needs tag drawn under the light theme.
		expect([r.tag1.light > 0, r.tag1.dark], `[light background pixels, dark background pixels] in the tag's rect under the light theme${brief}`).toEqual([true, 0]);
		// The way back: the tag showing repaints in the dark theme.
		expect([r.tag2.dark > 0, r.tag2.light], `[dark background pixels, light background pixels] in the tag's rect back under the dark theme${brief}`).toEqual([true, 0]);
	} finally { await page.close(); }
}, 120_000);
