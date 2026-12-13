/**
 * Infinite Canvas on, one note in two editor panes at two widths, free ink with no line anchor in the file: where the ink
 * shows in each pane and how many takes each pane's old-ink pass makes. A record cell; the asserts are its premises.
 * Run: npx vitest run --config vitest.render.mts test/render/PeerHoldCanvasOn.test.ts. HW_PH_OUT=<file> writes the record.
 */
import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const PAGE_ID = "peer-hold-canvas-0001";
const LONG = "This paragraph is long enough that the narrow pane wraps it onto one more line than the wide pane does, so every line below it sits lower there unless the column is held.";
const TARGET = "Target paragraph with the ink beside it.";
const TEXT = "A first line of the note.\n\n" + LONG + "\n\n" + TARGET + "\n\nA last line.";
const FROM = TEXT.indexOf(TARGET);
const WIDE = 900, NARROW = 600;

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { LineAnchors } from "../../src/inline/LineAnchor";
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
const path = "Peer hold canvas.md";

// Old-ink passes counted per pane: runs, and anchors taken.
const passes = new WeakMap();
const realPass = LineAnchors.prototype.anchorMeasured;
LineAnchors.prototype.anchorMeasured = function (...a) {
	const c = passes.get(this) ?? { runs: 0, took: 0 };
	passes.set(this, c);
	c.runs++;
	const n = realPass.apply(this, a);
	c.took += n;
	return n;
};
const countOf = p => ({ ...(passes.get(p.overlay.lineAnchors) ?? { runs: 0, took: 0 }) });

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
}

async function openPane(text, width, left) {
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = "position:absolute;left:" + left + "px;top:40px;width:" + width + "px;height:700px;overflow:hidden";
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "700px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
	installSizer(view);
	for (let i = 0; i < 200 && inlineInk.strokes(path).length === 0; i++) await settle(2);
	await settle(12);
	const overlay = [...instances].find(p => p.view === view);
	if (!overlay) throw new Error("no overlay for the pane");
	return { pane, view, overlay };
}

/** Frame-paced wait, no timer: up to 240 frames while the condition holds or the pane's pass is still armed. */
async function until(p, wanted) {
	let n = 0;
	for (; n < 240 && (!wanted() || p.overlay.lineAnchorPassTimer > 0); n++) await frame();
	return { frames: n, met: wanted(), passPending: p.overlay.lineAnchorPassTimer > 0 };
}

const readRef = (p, pos) => new Promise(res => p.view.requestMeasure({ read: () => p.overlay.followRefAt(pos), write: res }));

async function snap(p, from) {
	const o = p.overlay, la = o.lineAnchors, sig = la.sig, ref = await readRef(p, from);
	const shown = new Map(o.noteStrokes(path).map(s => [s.id, s]));
	const strokes = inlineInk.strokes(path).map(s => {
		const a = s.lineAnchor, dy = la.dyOf(s), v = shown.get(s.id);
		return { id: s.id, anchor: a ? { line: a.line, top: a.top, width: a.width, fontPx: a.fontPx } : null, dy,
			stored: ref ? { x: s.points[0].x - ref.x, y: s.points[0].y - ref.y } : null,
			shown: ref && v ? { x: v.points[0].x - ref.x, y: v.points[0].y - ref.y } : null };
	});
	return { held: o.columnHeld ?? null, sig: sig ? { width: sig.width, fontPx: sig.fontPx } : null, ref, strokes, passes: countOf(p) };
}

window.ph = {
	async prepare(sidecar, pageId, text, from) {
		setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		const p = await openPane(text, ${WIDE}, 20);
		const ref = await readRef(p, from), sig = p.overlay.lineAnchors.sig;
		return { ref, sig: sig ? { width: sig.width, fontPx: sig.fontPx } : null };
	},
	async twoPanes(sidecar, pageId, text, from) {
		setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		const fileAnchors = JSON.parse(sidecar).strokes.filter(s => s.lineAnchor).length;
		const a = await openPane(text, ${WIDE}, 20);
		const waitA = await until(a, () => inlineInk.strokes(path).every(s => s.lineAnchor));
		const a0 = await snap(a, from);
		const b = await openPane(text, ${NARROW}, 20 + ${WIDE} + 20);
		const waitB = await until(b, () => countOf(b).runs >= 1);
		await settle(8);
		const b1 = await snap(b, from), a1 = await snap(a, from);
		return { fileAnchors, waitA, waitB, a0, b1, a1 };
	},
};
`;

let browser: Browser, script: string;
const record: unknown[] = [];
let prep: { ref: { x: number; y: number }; sig: { width: number; fontPx: number } };

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "peerHoldCanvasPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	const page = await openPage();
	try { prep = await call(page, "prepare", sidecarText(), PAGE_ID, TEXT, FROM) as typeof prep; } finally { await page.close(); }
}, 180_000);
afterAll(async () => {
	await browser?.close();
	if (process.env.HW_PH_OUT) writeFileSync(process.env.HW_PH_OUT, JSON.stringify(record, null, 1));
});

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).ph[m](...a), [method, args] as const);
async function openPage() {
	const page = await browser.newPage({ viewport: { width: 1600, height: 800 }, deviceScaleFactor: 2 });
	await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addStyleTag({ content: MINIMAL_CSS });
	await page.addScriptTag({ content: script });
	return page;
}

/** Three short free strokes 30 world units right of the target's first character and 8 below its top; no line anchor. */
function strokesNear(ref: { x: number; y: number } | null) {
	const at = ref ?? { x: 100, y: 100 }, out: Array<{ id: string; tool: string; color: string; width: number; createdAt: number; pts: number[] }> = [];
	for (let k = 0; k < 3; k++) {
		const x0 = at.x + 30 + 22 * k, y0 = at.y + 8 + (k % 2) * 4, pts: number[] = [];
		for (let i = 0; i <= 8; i++) pts.push(x0 + 2 * i, y0 + Math.sin(i) * 3, 0.5, i * 8);
		out.push({ id: "ph-" + k, tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts });
	}
	return out;
}
function sidecarText() {
	return JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes: strokesNear(prep?.ref ?? null), textBoxes: [], images: [], attachments: [] });
}

it("premise: the target's reference point was read in the wide pane", () => {
	expect(prep.ref, "a reference point").not.toBeNull();
	expect(prep.sig, "a line signature").not.toBeNull();
});

it("Infinite Canvas on, two panes at two widths: where the free ink shows in each and how many takes each pass makes (record)", async () => {
	const page = await openPage(), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	try {
		const r = await call(page, "twoPanes", sidecarText(), PAGE_ID, TEXT, FROM) as any;
		record.push({ cell: "two panes, canvas on", r });
		const brief = "\n" + JSON.stringify(r);
		console.log(`[peer-hold-canvas] ${JSON.stringify(r)}`);
		expect(errors, "page errors").toEqual([]);
		expect(r.fileAnchors, "premise: no stroke in the file carries a line anchor").toBe(0);
		expect([r.waitA.met, r.a0.strokes.every((s: { anchor: unknown }) => s.anchor !== null)], `premise: the first pane's pass anchored every stroke${brief}`).toEqual([true, true]);
		expect(r.a0.held, `premise: the first pane holds the column${brief}`).not.toBeNull();
		expect(r.waitB.met, `premise: the second pane's pass ran${brief}`).toBe(true);
	} finally { await page.close(); }
}, 120_000);
