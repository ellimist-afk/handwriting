import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const ARMS = ["stock", "minimal"] as const;
type Arm = typeof ARMS[number];

declare const process: { env: Record<string, string | undefined> };

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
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
const PANE_W = 1397.5, PANE_H = 800, HOST_LEFT = 300;
let rig = null;

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth; return sizer;
}
const r2 = v => Math.round(v * 100) / 100;
const INKED = (d, i) => d[i + 3] > 0;

function inkBox() {
	const { overlay, pane } = rig, cc = overlay.committedCanvas, pr = pane.getBoundingClientRect();
	const paneBox = { left: r2(pr.left), right: r2(pr.right), top: r2(pr.top), bottom: r2(pr.bottom) };
	if (!cc || !(cc.width > 0 && cc.height > 0)) return { n: 0, pane: paneBox };
	const w = cc.width, h = cc.height, d = cc.getContext("2d").getImageData(0, 0, w, h).data;
	let n = 0, minX = Infinity, maxX = -1, minY = Infinity, maxY = -1;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (INKED(d, (y * w + x) * 4)) { n++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
	if (!n) return { n, pane: paneBox };
	const r = cc.getBoundingClientRect();
	return { n, pane: paneBox, left: r2(r.left + minX * r.width / w), right: r2(r.left + (maxX + 1) * r.width / w),
		top: r2(r.top + minY * r.height / h), bottom: r2(r.top + (maxY + 1) * r.height / h) };
}

const others = () => [rig.overlay.wetCanvas, rig.overlay.wetTileCanvas, rig.overlay.tailCanvas].map(c => {
	if (!c || !c.width || !c.height) return 0;
	const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
	let n = 0;
	for (let i = 0; i < d.length; i += 4) if (INKED(d, i)) n++;
	return n;
});

function sample(phase) {
	const { view, overlay, pane } = rig;
	const pr = pane.getBoundingClientRect(), cr = view.contentDOM.getBoundingClientRect();
	const bounce = typeof overlay.overscrollBounceReadout === "function" ? overlay.overscrollBounceReadout() : null;
	return { phase, k: overlay.pinchScaleNow, preview: !!overlay.pinchPreview,
		panX: r2((overlay.viewportPan || { x: 0 }).x),
		leftEdgePx: r2(cr.left - pr.left), bounce, reserve: overlay.leftReserveHeld ?? 0,
		band: overlay.band ? { left: overlay.band.left, width: overlay.band.width } : null, repaints: rig?.repaints ?? 0, bounceSyncs: rig?.bounceSyncs ?? 0, bounceResized: rig?.bounceResized ?? 0 };
}

window.penProbe = {
	async mount(tag) {
		setScrollExpansionEnabled(true);
		setInkColorHex("pen", "#ff00ff");
		const path = "pen-probe-" + (tag || "x") + ".md";
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6";
		pane.style.cssText = "position:relative;margin-left:" + HOST_LEFT + "px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		const doc = Array.from({ length: 400 }, (_, i) => "line " + i + " alpha beta gamma delta epsilon zeta").join("\\n");
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
		const sizer = installSizer(view);
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		rig = { pane, view, overlay, sizer, path, repaints: 0, bounceSyncs: 0, bounceResized: 0 };
		const sync = overlay.syncBand.bind(overlay);
		overlay.syncBand = () => {
			if (overlay.bounceState && rig.bounceSyncs > 100) return "none";
			const r = sync();
			if (r !== "none" && overlay.bounceState) { rig.bounceSyncs++; if (r === "resized") rig.bounceResized++; }
			return r;
		};
		const repaint = overlay.repaint.bind(overlay);
		overlay.repaint = () => { rig.repaints++; repaint(); };
		return sample("natural");
	},
	async pinchOutThenPenStroke(to, widthFraction, tag, where, again = 0) {
		const { overlay, pane, view } = rig, router = overlay.router;
		const r = pane.getBoundingClientRect(), cx = r.left + r.width * widthFraction, cy = r.top + r.height / 2;
		const spread0 = 300, spread1 = 300 * to / overlay.pinchScaleNow, steps = 30;
		const touch = s => { router.touchPos.set(911, { x: cx - s / 2, y: cy }); router.touchPos.set(912, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		const rows = [sample(tag + "-before")];
		touch(spread0); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) { touch(spread0 + (spread1 - spread0) * i / steps); router.updatePinch(ev("pointermove")); await rendered(); rows.push(sample(tag + "-move-" + i)); }
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		let penned = false, inked = false, twice = !again, upAt = 0, eased = 0, still = 0;
		const since = () => upAt && r2(performance.now() - upAt);
		for (let j = 1; still < 10 && (!upAt || since() < 6000); j++) {
			await rendered();
			if (!penned && j >= 6 || !twice && upAt && since() >= again) {
				const nth = penned ? "-again" : "";
				if (penned) twice = true;
				penned = true;
				const page = view.contentDOM.getBoundingClientRect();
				const px = (where === "margin" ? r.left : page.left) + 20, py = page.top + (nth ? 60 : 20);
				const pen = (type, x, y, buttons) => view.scrollDOM.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 960, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
				pen("pointerdown", px, py, 1);
				rows.push({ ...sample(tag + "-pendown" + nth), ms: since() });
				for (let s = 1; s <= 4; s++) { pen("pointermove", px + 10 * s, py, 1); await rendered(); }
				rows.push({ ...sample(tag + "-penmove" + nth), others: others() });
				upAt = performance.now(); pen("pointerup", px + 40, py, 0);
				const up = sample(tag + "-penup" + nth); up.ink = inkBox(); inked = up.ink.n > 0; rows.push(up);
			}
			const row = sample(tag + "-post-" + j);
			row.ms = since();
			if (upAt && row.bounce?.active) eased++;
			else if (eased) still++;
			if (penned && !inked) { row.ink = inkBox(); inked = row.ink.n > 0; }
			else if (!still && (eased === 1 || eased === 2)) { row.ink = inkBox(); row.others = others(); }
			rows.push(row);
		}
		rows.at(-1).ink = inkBox();
		return rows;
	},
};
`;

let browser: Browser, script: string;
const record: unknown[] = [];

beforeAll(async () => {
	const from = "if (!offset || (!state && offset.x === 0 && offset.y === 0)) return;";
	const to = 'if (offset && state) console.log("CANCEL-BOUNCE-ACTIVE", JSON.stringify({x:offset.x,y:offset.y}), new Error().stack);\n\t\tif (!offset || (!state && offset.x === 0 && offset.y === 0)) return;';
	let planted = 0;
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "penProbePage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
		plugins: [{ name: "cancel-log", setup(builder) {
			builder.onLoad({ filter: /src[\\/]inline[\\/]InkOverlayPenSupport\.ts$/ }, args => {
				const text = readFileSync(args.path, "utf8");
				if (text.split(from).length !== 2) throw new Error("pen probe: cancelOverscrollBounce anchor not found once");
				planted++;
				return { loader: "ts", contents: text.replace(from, to) };
			});
		} }] });
	if (!planted) throw new Error("pen probe: patch never applied");
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => {
	await browser?.close();
	if (process.env.HW_PEN_OUT) writeFileSync(process.env.HW_PEN_OUT, JSON.stringify(record, null, 1));
});

const r2 = (v: number): number => Math.round(v * 100) / 100;
function standsThenEasesHome(rows: any[], penup: any): any {
	const after = rows.slice(rows.indexOf(penup) + 1), slide = after.find(r => r.bounce?.active), left = penup.leftEdgePx;
	expect(Math.abs(left), "premise: the page stands past its edge at the pen's lift, px").toBeGreaterThan(100);
	expect(slide, `the page goes home by itself after the lift (last row ${JSON.stringify(rows.at(-1))})`).toBeTruthy();
	const strayed = Math.max(...after.slice(0, after.indexOf(slide)).map(r => Math.abs(r.leftEdgePx - left))), easing = after.slice(after.indexOf(slide));
	const way = new Set(easing.map(r => r.leftEdgePx).filter(x => Math.abs(x) > 0.5 && Math.abs(x) < Math.abs(left) - 0.5)), home = easing.find(r => Math.abs(r.leftEdgePx) <= 0.5);
	console.log(`GLIDE ${penup.phase}: stood ${slide.ms} ms at ${left} px, strayed ${strayed} px, ${way.size} places on the way, home ${home?.ms} ms after the lift, at rest ${rows.at(-1).leftEdgePx} px`);
	expect(slide.ms, "how long the page stands after the lift, ms").toBeGreaterThanOrEqual(2900);
	expect(strayed, "how far it goes from the lift's place meanwhile, px").toBeLessThanOrEqual(0.5);
	expect(Math.abs(slide.bounce.x), "the resume actually started an ease: offset non-zero on its first row").toBeGreaterThan(0.5);
	expect(Math.abs(slide.leftEdgePx - slide.bounce.x + slide.bounce.fromX - left), "the ease begins where the page stood, px").toBeLessThanOrEqual(0.5);
	expect(way.size, "different places on the way home: it eases, it does not jump").toBeGreaterThanOrEqual(2);
	expect(home?.ms ?? Infinity, `ms from the lift until the painted edge is at the page's edge (last row ${JSON.stringify(rows.at(-1))})`).toBeLessThanOrEqual(5000);
	return slide;
}

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).penProbe[m](...a), [method, args] as const);

async function withPage(arm: Arm, fn: (p: Page, logs: string[]) => Promise<void>) {
	const p = await browser.newPage({ viewport: { width: 1800, height: 900 }, hasTouch: true });
	const logs: string[] = [];
	p.on("console", m => { if (m.text().startsWith("CANCEL-BOUNCE-ACTIVE")) logs.push(m.text()); });
	const errors: string[] = [];
	p.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	await p.setContent('<!doctype html><body style="margin:0"></body>');
	await p.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	if (arm === "minimal") await p.addStyleTag({ content: MINIMAL_CSS });
	await p.addScriptTag({ content: script });
	await fn(p, logs);
	if (errors.length) record.push({ pageErrors: errors });
	await p.close();
}

for (const arm of ARMS) {
	it(`${arm}: a pen stroke landing during the post-lift glide does not strand the page: rest reaches the bound after pen-up`, async () => {
		let rest: any, penup: any, rows: any[] = [], cancelLogs: string[] = [];
		await withPage(arm, async (p, logs) => {
			await call(p, "mount", "p");
			rows = await call(p, "pinchOutThenPenStroke", 0.10, 0.6, "p", "page") as any[];
			rest = rows.at(-1);
			penup = rows.find(r => r.phase.endsWith("-penup"));
			cancelLogs = logs;
			record.push({ arm, rows, cancelLogs: logs, rest, penup });
		});
		expect(cancelLogs.length, "premise: the pen contact really did cancel a playing ease").toBeGreaterThan(0);
		const slide = standsThenEasesHome(rows, penup);
		expect(rest.bounce.active, "the ease finished by the time the page is read at rest").toBe(false);
		expect(Math.abs(rest.bounce.x), "the offset decayed to 0, not left standing").toBeLessThanOrEqual(0.5);
		expect(Math.abs(rest.panX), `pan resumed to its bound instead of freezing where the pen landed (rest ${JSON.stringify(rest)})`).toBeLessThanOrEqual(0.5);
		expect(Math.abs(rest.leftEdgePx), `the painted edge reached 0, not stuck mid-glide`).toBeLessThanOrEqual(0.5);
		expect(rest.reserve, "premise: a stroke on the page holds no left reserve").toBe(0);
		const place = (r: any) => r.leftEdgePx - (r.bounce?.x ?? 0);
		const after = rows.slice(rows.indexOf(slide)).filter(r => r.phase.startsWith("p-post-"));
		const worst = after.reduce((w, r) => (Math.abs(place(r) - place(slide)) > Math.abs(place(w) - place(slide)) ? r : w), after[0]);
		expect(Math.abs(place(worst) - place(slide)), `page stroke: no frame of the ease moves the page beyond it (worst ${JSON.stringify(worst)})`).toBeLessThanOrEqual(0.5);
		const penmove = rows.find(r => r.phase.endsWith("-penmove"));
		const moved = rows.slice(rows.indexOf(penmove)).filter((r, i, a) => i > 0 && JSON.stringify(r.band) !== JSON.stringify(a[i - 1].band));
		expect(moved.length, `page stroke: the band does not move from pen-up to rest (moves ${JSON.stringify(moved.map(r => [r.phase, r.band]))})`).toBe(0);
		expect(rest.bounceSyncs - penmove.bounceSyncs, "page stroke: no band sync moves the band while the ease plays").toBe(0);
	}, 60_000);

	it(`${arm}: margin ink landing during the glide holds no room, the page moves only by the ease through rest`, async () => {
		let rows: any[] = [];
		await withPage(arm, async p => {
			await call(p, "mount", "m");
			rows = await call(p, "pinchOutThenPenStroke", 0.10, 0.6, "m", "margin") as any[];
			record.push({ arm, margin: rows });
		});
		const at = (phase: string) => rows.find(r => r.phase === phase);
		const penmove = at("m-penmove"), penup = at("m-penup"), rest = rows.at(-1);
		expect(penup.reserve, `the margin stroke holds no room left of the page at pen-up (pen-up ${JSON.stringify(penup)})`).toBe(0);
		expect(Math.abs(penup.leftEdgePx - penmove.leftEdgePx), "the pen-up frame holds the screen still").toBeLessThanOrEqual(0.5);
		const place = (r: any) => r.leftEdgePx - (r.bounce?.x ?? 0);
		const slide = standsThenEasesHome(rows, penup), after = rows.slice(rows.indexOf(slide)).filter(r => r.phase.startsWith("m-post-"));
		const worst = after.reduce((w, r) => (Math.abs(place(r) - place(slide)) > Math.abs(place(w) - place(slide)) ? r : w), after[0]);
		expect(Math.abs(place(worst) - place(slide)), `no frame of the ease moves the page beyond it (worst ${JSON.stringify(worst)})`).toBeLessThanOrEqual(0.5);
		expect(rest.bounce.active, "the ease finished by the time the page is read at rest").toBe(false);
		const easing = rows.slice(rows.indexOf(penmove)).filter(r => r === penmove || r.bounce?.active);
		const moves = easing.filter((r, i) => i > 0 && JSON.stringify(r.band) !== JSON.stringify(easing[i - 1].band));
		expect(moves.length, `the band does not move while the ease plays (moves ${JSON.stringify(moves.map(r => [r.phase, r.band]))})`).toBe(0);
		expect(rest.bounceSyncs - penmove.bounceSyncs, "no band sync moves the band while the ease plays").toBe(0);
		expect(rest.reserve, "no room is held left of the page at rest").toBe(0);
		expect(Math.abs(rest.leftEdgePx), "at rest the painted edge is back at the page's normal edge, 0").toBeLessThanOrEqual(0.5);
		const upRow = rows.slice(rows.indexOf(penup)).find(r => r.ink?.n > 0), ink = rest.ink;
		expect(upRow, "premise: the stroke reaches the committed canvas after pen-up").toBeTruthy();
		const sliding = rows.slice(rows.indexOf(upRow) + 1).filter(r => r.bounce?.active && r.ink && r.phase.startsWith("m-post-"));
		expect(sliding.length, "premise: the ease was read two frames in").toBeGreaterThan(0);
		const goes = sliding.map(r => ({ phase: r.phase, right: r.ink.right ?? null, wanted: r2(upRow.ink.right + r.leftEdgePx - upRow.leftEdgePx), pane: r.ink.pane.left }));
		console.log(`GLIDE margin ink's right end while it slides ${JSON.stringify(goes)}, at the lift ${upRow.ink.right}`);
		expect(goes.filter(g => g.wanted > g.pane && !(g.right !== null && Math.abs(g.right - g.wanted) <= 1)), "the margin stroke is painted at its place on the page as it slides, until that place is out of the pane").toEqual([]);
		expect(Math.max(...penmove.others), "premise: those canvases show a stroke while it is written, px").toBeGreaterThan(0);
		expect(sliding.map(r => r.others), "px of the wet, the wet tile's and the tail canvas as it slides").toEqual(sliding.map(() => [0, 0, 0]));
		expect(ink.n === 0 || ink.right <= ink.pane.left, `the margin stroke rests off-screen, wholly left of the pane (${JSON.stringify(ink)})`).toBe(true);
	}, 60_000);

	it(`${arm}: a second stroke a second and a half after the first one's lift: the page stands three seconds from its lift on, and goes home then`, async () => {
		let rows: any[] = [];
		await withPage(arm, async p => {
			await call(p, "mount", "a");
			rows = await call(p, "pinchOutThenPenStroke", 0.10, 0.6, "a", "page", 1500) as any[];
			record.push({ arm, again: rows });
		});
		const at = (phase: string) => rows.find(r => r.phase === phase), first = at("a-penup"), down = at("a-pendown-again"), second = at("a-penup-again");
		expect(down?.ms ?? Infinity, "premise: the second stroke comes while the page stands, ms after the first one's lift").toBeLessThan(2500);
		const meanwhile = rows.slice(rows.indexOf(first), rows.indexOf(second) + 1);
		expect(Math.max(...meanwhile.map(r => Math.abs(r.leftEdgePx - first.leftEdgePx))), "from the first lift to the second the page stands, px").toBeLessThanOrEqual(0.5);
		standsThenEasesHome(rows, second);
		expect(Math.abs(rows.at(-1).leftEdgePx), "at rest the painted edge is at the page's edge, px").toBeLessThanOrEqual(0.5);
	}, 60_000);

	it(`${arm}: a margin lift repaints at most twice more than a page lift at pen-up, and at most once more by rest`, async () => {
		const runs: { page: any; margin: any }[] = [];
		const counts = (rows: any[]) => {
			const penmove = rows.find(r => r.phase.endsWith("-penmove")), penup = rows.find(r => r.phase.endsWith("-penup")), rest = rows.at(-1);
			return { penup: penup.repaints - penmove.repaints, rest: rest.repaints - penmove.repaints };
		};
		for (let i = 0; i < 3; i++) {
			const run: any = {};
			for (const where of ["page", "margin"] as const) {
				await withPage(arm, async p => {
					await call(p, "mount", where[0] + "c" + i);
					run[where] = counts(await call(p, "pinchOutThenPenStroke", 0.10, 0.6, where[0], where) as any[]);
				});
			}
			runs.push(run);
		}
		record.push({ arm, repaintRuns: runs });
		const median = (v: number[]) => [...v].sort((a, b) => a - b)[1]!;
		const atPenup = median(runs.map(r => r.margin.penup - r.page.penup));
		const atRest = median(runs.map(r => r.margin.rest - r.page.rest));
		expect(atPenup, `median extra repaints at pen-up, margin less page (${JSON.stringify(runs)})`).toBeLessThanOrEqual(2);
		expect(atRest - atPenup, `median extra repaints from pen-up to rest, margin less page (${JSON.stringify(runs)})`).toBeLessThanOrEqual(1);
	}, 120_000);
}
