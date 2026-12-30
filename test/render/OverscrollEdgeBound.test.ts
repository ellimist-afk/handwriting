import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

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
const PANE_W = 1397.5, PANE_H = 800, HOST_LEFT = 300, TEXT_LINE = 6;
let rig = null;

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth; return sizer;
}
const lineEl = view => view.contentDOM.querySelectorAll(".cm-line")[TEXT_LINE];
const textBox = view => { const range = document.createRange(); range.selectNodeContents(lineEl(view)); const r = range.getBoundingClientRect(); return { left: r.left, cy: (r.top + r.bottom) / 2 }; };

function sample(phase) {
	const { view, overlay } = rig, t = textBox(view), k = overlay.pinchScaleNow;
	const cr = view.contentDOM.getBoundingClientRect(), sr = view.scrollDOM.getBoundingClientRect();
	const pan = overlay.viewportPan || { x: 0, y: 0 };
	return { phase, t: performance.now(), k,
		bounce: typeof overlay.overscrollBounceReadout === "function" ? overlay.overscrollBounceReadout() : null,
		contentLeft: cr.left, viewLeft: sr.left, viewRight: sr.right, contentRight: cr.right,
		contentTop: cr.top, viewTop: sr.top,
		panX: pan.x, panY: pan.y, textLeft: t.left, textCy: t.cy };
}

async function pinchAbout(to, steps, cx, cy, framesAfter) {
	const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
	const spread0 = 300, spread1 = 300 * to / from;
	const touch = s => { router.touchPos.set(911, { x: cx - s / 2, y: cy }); router.touchPos.set(912, { x: cx + s / 2, y: cy }); };
	const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
	touch(spread0); router.beginPinch(ev("pointerdown"));
	let last = null;
	for (let i = 1; i <= steps; i++) { touch(spread0 + (spread1 - spread0) * i / steps); router.updatePinch(ev("pointermove")); await rendered(); if (i === steps) last = sample("last-preview"); }
	router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
	const commitSync = sample("commit-sync");
	const rows = [];
	for (let j = 1; j <= framesAfter; j++) { await rendered(); rows.push(sample("settle-" + j)); }
	return { last, rows, commitSync };
}

window.edgeBound = {
	async mount(tag) {
		setPenInk(true); // MOUNT WITH THE CANVAS ON. This rig made its hang and its glide with a
		setScrollExpansionEnabled(true);
		setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 4);
		const path = "edge-" + (tag || "gesture") + ".md";
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6";
		pane.style.cssText = "position:relative;margin-left:" + HOST_LEFT + "px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		const doc = Array.from({ length: 400 }, (_, i) => "line " + i + " alpha beta gamma delta epsilon zeta").join("\\n");
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
		installSizer(view);
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		rig = { pane, view, overlay, path };
		const t = textBox(view);
		return { natural: sample("natural"), inkMiddleX: t.left + 170, cy: t.cy };
	},
	async atOrBeyondEdge(cx, cy, dx, dy) {
		await pinchAbout(3, 30, cx, cy, 16);
		return pinchAbout(1, 30, cx + dx, cy + dy, 30);
	},
	async insidePaneEdge(cx, cy, dx = 0, dy = 0) {
		await pinchAbout(3, 30, cx, cy, 16);
		return pinchAbout(1, 30, cx + dx, cy + dy, 48);
	},
};
`;

let browser: Browser, script: string;

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "overscrollEdgeBoundPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).edgeBound[m](...a), [method, args] as const);
async function open(tag: string) {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	await page.setContent('<!doctype html><body style="margin:0; --background-modifier-border:#777777"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addScriptTag({ content: script });
	const mounted = await call(page, "mount", tag) as any;
	return { page, errors, mounted };
}

const AXES = [
	{ name: "LEFT", dx: -340, dy: 0, insideDx: 0, insideDy: 0,
		parts: [{ content: "contentLeft", view: "viewLeft", pan: "panX", from: "fromX", offset: "x" }] },
	{ name: "TOP", dx: 0, dy: -340, insideDx: 0, insideDy: 40,
		parts: [{ content: "contentTop", view: "viewTop", pan: "panY", from: "fromY", offset: "y" }] },
	{ name: "CORNER", dx: -340, dy: -340, insideDx: 0, insideDy: 40,
		parts: [
			{ content: "contentLeft", view: "viewLeft", pan: "panX", from: "fromX", offset: "x" },
			{ content: "contentTop", view: "viewTop", pan: "panY", from: "fromY", offset: "y" },
		] },
];

for (const axis of AXES) {
	it(`EDGE AT OR BEYOND THE PANE (${axis.name}): the commit frame does not jump, and under the canvas the page stays where the fingers left it`, async () => {
		const { page, errors, mounted } = await open(`at-or-beyond-${axis.name}`);
		try {
			const { last, rows } = await call(page, "atOrBeyondEdge", mounted.inkMiddleX, mounted.cy, axis.dx, axis.dy) as { last: any; rows: any[] };
			expect(errors).toEqual([]);
			const lift30 = rows[29];
			expect(lift30, "premise: 30 frames were sampled after lift").toBeTruthy();
			for (const part of axis.parts) {
				expect(last[part.view] - last[part.content], `premise (${part.content}): the content edge is past the pane edge, no blank`).toBeGreaterThanOrEqual(10);
				expect(Math.abs(rows[0][part.content] - last[part.content]), `lift+0 (${part.content}): the commit frame paints the last preview's position`).toBeLessThanOrEqual(1);
				expect(Math.abs(lift30[part.content] - rows[28][part.content]), `lift+30 (${part.content}): the ease has come to rest`).toBeLessThanOrEqual(0.5);
				expect(lift30[part.view] - lift30[part.content], `lift+30 (${part.content}): no blank on the hanging side`).toBeGreaterThanOrEqual(-0.5);
				const hangLift = last[part.view] - last[part.content], hangRest = lift30[part.view] - lift30[part.content];
				expect(hangLift, `premise (${part.content}): the lift really hangs`).toBeGreaterThan(100);
				expect(Math.abs(hangRest - hangLift), `lift+30 (${part.content}): the page stayed where the fingers left it (hang ${hangLift.toFixed(2)} -> ${hangRest.toFixed(2)})`).toBeLessThanOrEqual(1);
			}
		} finally { await page.close(); }
	}, 240_000);

	it(`EDGE INSIDE THE PANE (${axis.name}): the round trip lands on the host's own layout - no blank across, and what blank there is eases back with no jump at the commit`, async () => {
		const { page, errors, mounted } = await open(`inside-${axis.name}`);
		try {
			const { last, rows, commitSync } = await call(page, "insidePaneEdge", mounted.inkMiddleX, mounted.cy, axis.insideDx, axis.insideDy) as { last: any; rows: any[]; commitSync: any };
			expect(errors).toEqual([]);
			const end = rows.at(-1);
			const firstBounce = rows[0].bounce;
			expect(firstBounce, "premise: the first post-lift sample carries a bounce readout").toBeTruthy();
			expect(commitSync, "premise: the commit's own turn was sampled").toBeTruthy();
			for (const part of axis.parts) {
				const blank = last[part.content] - last[part.view];
				expect(Math.abs(end[part.pan]), `(${part.content}) the page rests at the host's own layout (pan ended at ${end[part.pan]} px, blank ${end[part.content] - end[part.view]} px)`).toBeLessThanOrEqual(1);
				if (blank <= 1) {
					expect(Math.abs(end[part.content] - last[part.content]), `(${part.content}) nothing to ease: the round trip landed on its rest (blank ${blank.toFixed(2)} px at the last preview frame) and stays there`).toBeLessThanOrEqual(1);
					continue;
				}
				expect(Math.abs(commitSync[part.content] - last[part.content]), `(${part.content}) the commit's own turn paints the last preview's position (last ${last[part.content].toFixed(2)}, commit ${commitSync[part.content].toFixed(2)}, text screen y ${last.textCy.toFixed(2)} -> ${commitSync.textCy.toFixed(2)})`).toBeLessThanOrEqual(1);
				const overshoot = last[part.content] - end[part.content];
				expect(Math.abs(firstBounce[part.from] - overshoot),
					`(${part.content}) the ease was started from the whole overshoot: from ${firstBounce[part.from]} against the ${Math.round(overshoot * 100) / 100} px the page travels back to its rest ` +
					`(k at the last preview frame ${last.k}, k at rest ${end.k}, travel x k ${Math.round(overshoot * end.k * 100) / 100})`).toBeLessThanOrEqual(1);
				expect(Math.abs(firstBounce[part.offset]) / Math.abs(overshoot),
					`(${part.content}) a quarter of the correction is still owed at the first sample: offset ${firstBounce[part.offset]} of ${Math.round(overshoot * 100) / 100} px, ` +
					`${Math.round(rows[0].t - last.t)} ms after the last preview frame`).toBeGreaterThanOrEqual(0.25);
				const steps = rows.slice(1).map((r: any, i: number) => r[part.content] - rows[i][part.content]);
				expect(steps.filter((v: number) => Math.abs(v) > 0.05).length, `(${part.content}) and the ease takes several frames to do it`).toBeGreaterThanOrEqual(5);
				for (let i = 1; i < rows.length; i++) {
					expect(rows[i][part.content], `(${part.content}) frame ${i + 1} does not pass the resting position`).toBeGreaterThanOrEqual(end[part.content] - 0.5);
					expect(rows[i][part.content], `(${part.content}) frame ${i + 1} does not move back toward the blank`).toBeLessThanOrEqual(rows[i - 1][part.content] + 0.5);
				}
				continue;
			}
			if (axis.parts.length > 1) {
				const lastActive = rows.reduce((idx: number, r: any, i: number) => (r.bounce && r.bounce.active ? i : idx), -1);
				expect(lastActive, "premise: the bounce is active for at least the first sample").toBeGreaterThanOrEqual(0);
				for (let i = lastActive + 1; i < rows.length; i++) {
					expect(!!(rows[i].bounce && rows[i].bounce.active), `frame ${i + 1}: the corner's bounce stays inactive for both axes together once it ends (one shared readout)`).toBe(false);
				}
			}
		} finally { await page.close(); }
	}, 240_000);
}
