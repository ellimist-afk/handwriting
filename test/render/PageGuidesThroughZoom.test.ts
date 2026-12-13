/** Page guides through pinch, ctrl+wheel zoom and the ease back on a canvas note: painted, in place, no pop. */
import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import { decodePng, type Decoded } from "./pngInk";

declare const process: { env: Record<string, string | undefined> };
let browser: Browser, viewportScript: string;
const DPR = 2;
const REST_ZOOM = 0.15;
/** A2: 1 css px, in device px. */
const A2_CSS = 1, A2_DEV = A2_CSS * DPR;
/** Obsidian 1.13.7 app.css, the inline title's rules, verbatim as PaperTitleRewrap.test.ts carries them. */
const INLINE_TITLE_CSS = `
body { --h1-line-height: 1.2; --h1-size: 1.618em; --h1-weight: 700; --h1-font: inherit; --h1-style: normal; --h1-variant: normal; --h1-color: inherit;
  --inline-title-color: var(--h1-color); --inline-title-font: var(--h1-font); --inline-title-line-height: var(--h1-line-height);
  --inline-title-size: var(--h1-size); --inline-title-style: var(--h1-style); --inline-title-variant: var(--h1-variant);
  --inline-title-weight: var(--h1-weight); --inline-title-margin-bottom: 0.5em; }
.inline-title { color: var(--inline-title-color); white-space: pre-wrap; margin-block-end: var(--inline-title-margin-bottom); }
.inline-title:not([data-level]) { font-size: var(--inline-title-size); font-weight: var(--inline-title-weight); line-height: var(--inline-title-line-height);
  font-style: var(--inline-title-style); font-variant: var(--inline-title-variant); font-family: var(--inline-title-font); letter-spacing: -0.015em; }
`;
const TITLE_WORDS = "Handwriting notes on the lecture about amino acids and the structure of proteins in living cells across several weeks of the semester";
const EVIDENCE = process.env.HW_GUIDES_ZOOM_EVIDENCE ?? "";
const PAPERS = [{ name: "lines", bodyClass: "handwriting-paper-lines" }, { name: "none", bodyClass: "" }] as const;
type Paper = typeof PAPERS[number];

beforeAll(async () => {
	const bv = await build({
		entryPoints: [fileURLToPath(new URL("./noteViewportCameraPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
	});
	viewportScript = bv.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

/** One read of the guides and the text, in the page. Installed once per page; the frame log reads the same. */
function installGeom(): void {
	const w = window as any;
	w.__origRaf = w.__origRaf ?? window.requestAnimationFrame.bind(window);
	w.__guideGeom = (id: string) => {
		const o = w.viewportFixture.overlay(id);
		const sc = document.querySelector(".cm-scroller") as HTMLElement;
		const all = [...document.querySelectorAll(".handwriting-page-guides")] as HTMLElement[];
		const b = sc.querySelector(":scope > .handwriting-page-guides") as HTMLElement | null;
		const line = document.querySelector(".cm-content .cm-line") as HTMLElement;
		const lr = line.getBoundingClientRect();
		const painting = all.filter(x => { const cs = getComputedStyle(x); return cs.display !== "none" && cs.backgroundImage !== "none"; }).length;
		const cs = b ? getComputedStyle(b) : null, br = b?.getBoundingClientRect();
		return {
			t: performance.now(), k: o.cssScale as number, previewing: !!o.pinchPreview, bounce: !!o.bounceState,
			ownClass: !!b?.classList.contains("handwriting-page-guides-previewing"), open: !!b?.classList.contains("handwriting-page-guides-open"),
			line: { left: lr.left, top: lr.top, width: lr.width },
			box: br ? { left: br.left, top: br.top, right: br.right, bottom: br.bottom } : null,
			painting, image: cs?.backgroundImage ?? "", display: cs?.display ?? "", lines: b?.style.getPropertyValue("--handwriting-page-guide-lines-position") ?? "",
			pitch: b ? Number.parseFloat(b.style.getPropertyValue("--handwriting-page-guide-pitch")) : Number.NaN,
			rule: cs ? Number.parseFloat(cs.getPropertyValue("--handwriting-paper-rule")) : Number.NaN,
			scrollW: sc.scrollWidth, scrollH: sc.scrollHeight, full: (o.pageGuideArea?.full ?? Number.NaN) as number,
		};
	};
}
type Geom = { t: number; k: number; previewing: boolean; bounce: boolean; ownClass: boolean; open: boolean; line: { left: number; top: number; width: number }; box: { left: number; top: number; right: number; bottom: number } | null; painting: number; image: string; display: string; lines: string; pitch: number; rule: number; scrollW: number; scrollH: number; full: number };
const geom = (page: Page, id: string) => page.evaluate(i => (window as any).__guideGeom(i), id) as Promise<Geom>;

/** `title`: Obsidian's inline title above the text, filled at rest to one line at the wrap's edge. `paneHeight`: the pane's css height. */
type RigOpts = { title?: boolean; paneHeight?: number };
async function openRig(id: string, paper: Paper, extraBodyClass = "", zoom: number = REST_ZOOM, opts: RigOpts = {}) {
	const page = await browser.newPage({ viewport: { width: 700, height: 540 }, deviceScaleFactor: DPR });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	await page.setContent(`<!doctype html><body class="${paper.bodyClass} ${extraBodyClass}" style="--background-modifier-border:#ccc; --text-faint:#777; background:white"></body>`);
	await page.addStyleTag({ content: css + readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8") });
	if (opts.title) await page.addStyleTag({ content: INLINE_TITLE_CSS });
	// Before the editor is made: the pane and the editor in it this tall, where the rig's theme makes the editor 480.
	if (opts.paneHeight) await page.addStyleTag({ content: `.camera-proof[data-rig="${id}"], .camera-proof[data-rig="${id}"] > .cm-editor { height: ${opts.paneHeight}px; }` });
	await page.addScriptTag({ content: viewportScript });
	await page.evaluate(installGeom);
	await page.evaluate(i => (window as any).viewportFixture.setup(i, "empty"), id);
	if (opts.title) await page.evaluate(async a => {
		const view = (window as any).viewportFixture.overlay(a.id).view;
		const content = view.contentDOM as HTMLElement, s = document.createElement("div"), c = document.createElement("div");
		s.className = "cm-sizer"; c.className = "cm-contentContainer";
		content.parentElement!.insertBefore(s, content); s.appendChild(c); c.appendChild(content);
		if (a.title) { const t = document.createElement("div"); t.className = "inline-title"; s.insertBefore(t, c); }
		void view.scrollDOM.clientWidth;
		await (window as any).viewportFixture.settle();
	}, { id, title: !!opts.title });
	const committed = await page.evaluate(a => (window as any).edgeAudit.commit(a.id, a.z), { id, z: zoom }) as any;
	await page.evaluate(i => (window as any).viewportFixture.rest(i), id);
	// Fill the title to the wrap's edge at this zoom, then measure the origin again.
	const title = opts.title ? await page.evaluate(async a => {
		const t = document.querySelector(".cm-sizer > .inline-title") as HTMLElement;
		const linesOf = () => { const rg = document.createRange(); rg.selectNodeContents(t); return new Set([...rg.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top * 4))).size; };
		const words = a.words.split(" ");
		let n = 0;
		t.textContent = "";
		while (n < words.length * 16 && linesOf() < 2) { t.textContent = (t.textContent ? `${t.textContent} ` : "") + words[n % words.length]; n++; }
		const wrapped = linesOf();
		t.textContent = t.textContent!.split(" ").slice(0, -1).join(" ");
		(window as any).viewportFixture.overlay(a.id).updateExtent(true);
		await (window as any).viewportFixture.settle();
		return { words: n - 1, wrappedAt: wrapped, lines: linesOf(), height: t.getBoundingClientRect().height };
	}, { id, words: TITLE_WORDS }) : null;
	// Obsidian's sizer around the content, which the pan's translate moves.
	const sizer = await page.evaluate(async i => {
		const o = (window as any).viewportFixture.overlay(i);
		const view = o.view;
		if (!view.dom.querySelector(".cm-sizer")) {
			const content = view.contentDOM as HTMLElement, s = document.createElement("div"), c = document.createElement("div");
			s.className = "cm-sizer"; c.className = "cm-contentContainer";
			content.parentElement!.insertBefore(s, content); s.appendChild(c); c.appendChild(content);
			void view.scrollDOM.clientWidth;
		}
		await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
		o.syncPageGuideBox();
		return !!o.panSizer();
	}, id);
	await frames(page, 4);
	return { page, errors, committed, sizer, title };
}

const frames = async (page: Page, n: number) => { for (let i = 0; i < n; i++) await page.evaluate(() => new Promise<number>(r => (window as any).__origRaf((t: number) => r(t)))); };

function touch(page: Page) {
	return (type: string, id: number, x: number, y: number, isPrimary: boolean) =>
		page.evaluate(a => {
			const target = document.elementFromPoint(a.x, a.y);
			target?.dispatchEvent(new PointerEvent(a.type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: a.id, isPrimary: a.isPrimary, clientX: a.x, clientY: a.y, buttons: a.type === "pointerup" ? 0 : 1, width: 8, height: 8 }));
		}, { type, id, x, y, isPrimary });
}

/** Two fingers about (cx, cy), the spread going from 100 to `to` px over 12 moves, not lifted. */
async function pinchHold(page: Page, cx: number, cy: number, to: number) {
	const send = touch(page);
	await send("pointerdown", 701, cx - 50, cy, true);
	await send("pointerdown", 702, cx + 50, cy, false);
	for (let i = 1; i <= 12; i++) {
		const spread = 100 + ((to - 100) * i) / 12;
		await send("pointermove", 701, cx - spread / 2, cy, true);
		await send("pointermove", 702, cx + spread / 2, cy, false);
		await frames(page, 1);
	}
	await frames(page, 3);
	return async () => {
		await send("pointerup", 701, cx - to / 2, cy, true);
		await send("pointerup", 702, cx + to / 2, cy, false);
	};
}

/** Frames until the preview, any ease and the guides' class are all gone, then a few more. */
async function settled(page: Page, id: string) {
	for (let i = 0; i < 240; i++) {
		const g = await geom(page, id);
		if (!g.previewing && !g.bounce && !g.ownClass && i >= 20) break;
		await frames(page, 1);
	}
	await page.waitForTimeout(600);
	await frames(page, 6);
}

/** The page's frame log: one read per frame, taken after the frame's own callbacks (a task after the frame). */
const startLog = (page: Page, id: string) => page.evaluate(i => {
	const w = window as any;
	w.__log = []; w.__logOn = true;
	const loop = () => { if (!w.__logOn) return; setTimeout(() => { if (w.__logOn) w.__log.push(w.__guideGeom(i)); }, 0); w.__origRaf(loop); };
	w.__origRaf(loop);
}, id);
const stopLog = (page: Page) => page.evaluate(() => { const w = window as any; w.__logOn = false; return w.__log as unknown[]; }) as Promise<Geom[]>;

/** The guides' box alone on the screen: everything else hidden for the shot, then shown again. */
async function shot(page: Page, name: string): Promise<Decoded> {
	// Hide all but the box by an adopted sheet, never a write to html, body, the pane or head.
	await page.evaluate(() => {
		const s = new CSSStyleSheet();
		s.replaceSync("body * { visibility: hidden !important; } .cm-scroller > .handwriting-page-guides { visibility: visible !important; }");
		(window as any).__shotSheet = s;
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, s];
	});
	const png = await page.screenshot();
	await page.evaluate(() => {
		const s = (window as any).__shotSheet;
		document.adoptedStyleSheets = document.adoptedStyleSheets.filter(x => x !== s);
	});
	if (EVIDENCE) writeFileSync(`${EVIDENCE}/${name}.png`, png);
	return decodePng(png);
}

const lum = (d: Decoded, x: number, y: number) => { const i = (y * d.width + x) * d.channels; return (d.px[i]! + d.px[i + 1]! + d.px[i + 2]!) / 3; };
const INK = (v: number) => v < 245;

type Rest = { dx: number; dy: number; w: number; pitch: number; rule: number; k: number; lineW: number };
function restOf(g: Geom): Rest {
	const b = g.box!;
	return { dx: (b.left - g.line.left) / g.k, dy: (b.top - g.line.top) / g.k, w: (b.right - b.left) / g.k, pitch: g.pitch, rule: Number.isFinite(g.rule) && g.rule > 0 ? g.rule : 1, k: g.k, lineW: g.line.width };
}
/** Where the text puts each line on this frame, css px, and the painted line width. */
function want(r: Rest, g: Geom) {
	const rule = Number.isFinite(g.rule) && g.rule > 0 ? g.rule : r.rule;
	const left = g.line.left + r.dx * g.k, top = g.line.top + r.dy * g.k;
	return { left, right: left + r.w * g.k, top, end: top + (r.pitch - rule) * g.k, width: rule * g.k };
}

/** Ink counts over a window: per column (rows y0..y1) or per row (columns x0..x1). */
function counts(d: Decoded, x0: number, x1: number, y0: number, y1: number, perColumn: boolean): number[] {
	const out: number[] = [];
	const [a0, a1] = perColumn ? [x0, x1] : [y0, y1];
	for (let a = a0; a <= a1; a++) {
		let n = 0;
		if (perColumn) { for (let y = y0; y <= y1; y++) if (INK(lum(d, a, y))) n++; }
		else { for (let x = x0; x <= x1; x++) if (INK(lum(d, x, a))) n++; }
		out.push(n);
	}
	return out;
}
const clampX = (d: Decoded, v: number) => Math.max(0, Math.min(d.width - 1, Math.round(v)));
const clampY = (d: Decoded, v: number) => Math.max(0, Math.min(d.height - 1, Math.round(v)));

/** Darkness (255 less the mean of r, g and b) summed over a window: per column (rows y0..y1) or per row (columns x0..x1). */
function darkness(d: Decoded, x0: number, x1: number, y0: number, y1: number, perColumn: boolean): number[] {
	const out: number[] = [];
	const [a0, a1] = perColumn ? [x0, x1] : [y0, y1];
	for (let a = a0; a <= a1; a++) {
		let s = 0;
		if (perColumn) { for (let y = y0; y <= y1; y++) s += 255 - lum(d, a, y); }
		else { for (let x = x0; x <= x1; x++) s += 255 - lum(d, x, a); }
		out.push(s);
	}
	return out;
}
/** The ink-weighted centre (device px) of the inked run around the darkest cell; NaN if none. */
function centre(v: number[], a0: number): number {
	const max = Math.max(0, ...v);
	if (max <= 0) return Number.NaN;
	const m = v.indexOf(max), floor = max * 0.02;
	let i0 = m, i1 = m;
	while (i0 > 0 && v[i0 - 1]! > floor) i0--;
	while (i1 < v.length - 1 && v[i1 + 1]! > floor) i1++;
	let s = 0, sw = 0;
	for (let i = i0; i <= i1; i++) { s += (a0 + i + 0.5) * v[i]!; sw += v[i]!; }
	return s / sw;
}

/** The lines found on a box-only shot near where the text puts them, their ink, and which are on the glass. */
function lines(d: Decoded, w: ReturnType<typeof want>) {
	const L = w.left * DPR, R = w.right * DPR, T = w.top * DPR, E = w.end * DPR, W = w.width * DPR;
	const leftOnGlass = L >= 0 && L + W <= d.width - 2, rightOnGlass = R - W >= 0 && R <= d.width - 2, endOnGlass = E >= 0 && E + W <= d.height - 2;
	// The side lines: rows from just under the top (or the glass's top) down 80 device px, at most to the first page end.
	const y0 = clampY(d, Math.max(0, T) + 2), y1 = clampY(d, Math.min(y0 + 80, E - 2));
	const lx0 = clampX(d, L - 40), lx1 = clampX(d, Math.min(L + 40, (L + R) / 2));
	const lmax = leftOnGlass ? Math.max(0, ...counts(d, lx0, lx1, y0, y1, true)) : 0;
	const left = lmax > 0 ? centre(darkness(d, lx0, lx1, y0, y1, true), lx0) - W / 2 : Number.NaN;
	const rx0 = clampX(d, Math.max(R - 40, (L + R) / 2)), rx1 = clampX(d, R + 40);
	const rmax = rightOnGlass ? Math.max(0, ...counts(d, rx0, rx1, y0, y1, true)) : 0;
	const right = rmax > 0 ? centre(darkness(d, rx0, rx1, y0, y1, true), rx0) + W / 2 : Number.NaN;
	// The first page end: 80 columns from 3 device px right of the left line (or the glass's left), rows 40 either side.
	const ex0 = clampX(d, Math.max(0, L) + 3), ex1 = clampX(d, Math.min(Math.max(0, L) + 83, R - 3));
	const ey0 = clampY(d, E - 40), ey1 = clampY(d, E + 40);
	const emax = endOnGlass && ex1 > ex0 ? Math.max(0, ...counts(d, ex0, ex1, ey0, ey1, false)) : 0;
	const end = emax > 0 ? centre(darkness(d, ex0, ex1, ey0, ey1, false), ey0) - W / 2 : Number.NaN;
	return { want: { left: L, right: R, end: E, width: W }, left, leftInk: lmax, leftOnGlass, right, rightInk: rmax, rightOnGlass, end, endInk: emax, endOnGlass, rows: [y0, y1], endCols: [ex0, ex1] };
}
type Lines = ReturnType<typeof lines>;

/** A1: each line on the glass is ink, a side line and the first page end among them; `open`: no right line. */
function expectPainted(f: Lines, open: boolean, label: string) {
	expect(f.leftOnGlass || (f.rightOnGlass && !open), `premise: a side line is on the glass ${label}`).toBe(true);
	if (f.leftOnGlass) expect(f.leftInk, `A1 painted: the left side line reads as ink ${label}`).toBeGreaterThan(0);
	if (f.rightOnGlass && !open) expect(f.rightInk, `A1 painted: the right side line reads as ink ${label}`).toBeGreaterThan(0);
	expect(f.endOnGlass, `premise: the first page end is on the glass ${label}`).toBe(true);
	expect(f.endInk, `A1 painted: the first page end reads as ink ${label}`).toBeGreaterThan(0);
}
function expectInPlace(f: Lines, open: boolean, label: string) {
	if (f.leftOnGlass) expect(Math.abs(f.left - f.want.left), `A2 in place: the left side line within 1 css px of the text's place ${label}`).toBeLessThanOrEqual(A2_DEV);
	expect(Math.abs(f.end - f.want.end), `A2 in place: the first page end within 1 css px of the text's place ${label}`).toBeLessThanOrEqual(A2_DEV);
	if (!open && f.rightOnGlass) expect(Math.abs(f.right - f.want.right), `A2 in place: the right side line within 1 css px of the text's place ${label}`).toBeLessThanOrEqual(A2_DEV);
}
/** A3, the look swap: two fresh paints of the held frame, the rest look then the preview look, box-only shots. */
type SwapFrame = { live: boolean; k: number; x: number; y: number; ended: unknown; pinch: boolean };
type LookSwap = { had: boolean; rest: Lines; preview: Lines; before: SwapFrame; after: SwapFrame };
/** The frame the swap stands on: still a preview or an ease, its scale and the text's place, and how the last preview ended. */
const swapFrame = (page: Page, id: string) => page.evaluate(i => {
	const w = window as any, o = w.viewportFixture.overlay(i), g = w.__guideGeom(i);
	return { live: !!(g.previewing || g.bounce), k: g.k as number, x: g.line.left as number, y: g.line.top as number, ended: o.previewPaperEnded ?? null, pinch: !!o.pinchPreview };
}, id) as Promise<SwapFrame>;
async function lookSwapShots(page: Page, id: string, name: string, w: ReturnType<typeof want>): Promise<LookSwap> {
	const before = await swapFrame(page, id);
	const had = await page.evaluate(() => {
		const box = document.querySelector(".cm-scroller > .handwriting-page-guides");
		const on = !!box?.classList.contains("handwriting-page-guides-previewing");
		box?.classList.remove("handwriting-page-guides-previewing");
		return on;
	});
	const rest = lines(await shot(page, `${name}-restlook`), w);
	await page.evaluate(() => document.querySelector(".cm-scroller > .handwriting-page-guides")?.classList.add("handwriting-page-guides-previewing"));
	const preview = lines(await shot(page, `${name}-repaint`), w);
	const after = await swapFrame(page, id);
	return { had, rest, preview, before, after };
}
/** A3: each line on the glass in both fresh paints within 1 device px between them, both on the one held frame. */
function expectLookSwap(s: LookSwap, open: boolean, label: string) {
	expect(s.had, `premise: the frame carried the previewing class before the look swap ${label}`).toBe(true);
	const a = s.after, b = s.before;
	expect(b.live && a.live && Math.abs(a.k - b.k) < 1e-9 && Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01, `premise: both look-swap paints on the one held frame (still live, same scale, text unmoved) ${JSON.stringify({ before: b, after: a })}`).toBe(true);
	const r = s.rest, p = s.preview;
	if (p.leftOnGlass && r.leftOnGlass) expect(Math.abs(r.left - p.left), `A3 look swap: the left side line, rest look and preview look painted fresh on the same frame ${label}`).toBeLessThanOrEqual(1);
	if (p.rightOnGlass && r.rightOnGlass && !open) expect(Math.abs(r.right - p.right), `A3 look swap: the right side line, rest look and preview look painted fresh on the same frame ${label}`).toBeLessThanOrEqual(1);
	expect(Math.abs(r.end - p.end), `A3 look swap: the first page end, rest look and preview look painted fresh on the same frame ${label}`).toBeLessThanOrEqual(1);
}
/** The raster swap: logged, no bound of its own (each frame is held to A2). */
function rasterGap(f1: Lines, f2: Lines) {
	const d = (a: number, b: number) => (Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) * 100) / 100 : null);
	return { left: d(f1.left, f2.left), right: d(f1.right, f2.right), end: d(f1.end, f2.end) };
}
/** The overlay's scale is the text's painted scale on this frame, or the reads above are against the wrong scale. */
function expectScale(r: Rest, g: Geom, label: string) {
	expect(Math.abs((g.line.width / r.lineW) / (g.k / r.k) - 1), `premise: the text is painted at the overlay's scale ${label}`).toBeLessThanOrEqual(0.01);
}
function dump(name: string, v: unknown) { if (EVIDENCE) writeFileSync(`${EVIDENCE}/${name}.json`, JSON.stringify(v, null, 1)); }

/** A4 over a frame log: one painting box on every frame; the last frame at rest in the rest look. */
function expectOneBoxEveryFrame(log: Geom[], label: string) {
	const live = log.filter(g => g.previewing || g.ownClass || g.bounce);
	expect(live.length, `premise: the log holds preview frames ${label}`).toBeGreaterThan(2);
	const bad = log.map((g, i) => ({ i, n: g.painting, previewing: g.previewing, own: g.ownClass, bounce: g.bounce })).filter(x => x.n !== 1);
	expect(bad, `A4 never both, never neither: exactly one box paints on every frame ${label}`).toEqual([]);
	const last = log[log.length - 1]!;
	expect(last.previewing || last.bounce, `premise: the log ends after the settle ${label}`).toBe(false);
	expect(last.ownClass, `A4 after the settle the box's previewing class is off ${label}`).toBe(false);
	const pages = layerCount(last.lines) - 1;
	expect(pages, `premise: the overlay wrote its line list ${label} ${last.lines}`).toBeGreaterThanOrEqual(1);
	expect(layerCount(last.image), `A4 after the settle the rest look: one layer a line, the side lines, the top, a page end per page ${label} ${last.image}`).toBe(pages + 3);
	expect(last.image, `A4 after the settle no page-end tile ${label}`).not.toContain("conic-gradient");
}
/** Layers in a list: top-level commas plus one; 0 for an empty list. */
function layerCount(s: string): number {
	if (!s.trim()) return 0;
	let depth = 0, n = 1;
	for (const c of s) { if (c === "(") depth++; else if (c === ")") depth--; else if (c === "," && depth === 0) n++; }
	return n;
}

for (const paper of PAPERS) it(`page guides through a held pinch preview, paper ${paper.name}: painted (A1), in place (A2), no pop at the settle (A3), one box every frame (A4)`, async () => {
	const id = `guides-zoom-pinch-${paper.name}`;
	const { page, errors, committed, sizer } = await openRig(id, paper);
	try {
		expect(committed.accepted, "premise: the start zoom committed").toBe(true);
		expect(sizer, "premise: Obsidian's sizer carries the pan").toBe(true);
		const g0 = await geom(page, id);
		expect(g0.box, "premise: the box is up at rest").not.toBeNull();
		const r = restOf(g0);
		const label0 = JSON.stringify({ rest: r, box: g0.box, line: g0.line });
		expect(g0.box!.right >= 4 && g0.box!.right <= 690, `premise: the right side line is on the glass at rest ${label0}`).toBe(true);
		await startLog(page, id);
		// Zoom in about a point near the text's left; the reads take the lines on the glass.
		const lift = await pinchHold(page, Math.max(80, g0.line.left + 30), 250, 133);
		const g1 = await geom(page, id);
		const label1 = JSON.stringify({ k: g1.k, box: g1.box, line: g1.line, ownClass: g1.ownClass });
		expect(g1.previewing, `premise: a preview is held ${label1}`).toBe(true);
		expect(g1.k, `premise: the preview zoomed in ${label1}`).toBeGreaterThan(REST_ZOOM * 1.1);
		expectScale(r, g1, label1);
		const f1 = lines(await shot(page, `pinch-${paper.name}-held`), want(r, g1));
		const sw = await lookSwapShots(page, id, `pinch-${paper.name}-held`, want(r, g1));
		dump(`pinch-${paper.name}-held`, { rest: r, g: g1, f: f1, lookSwap: sw });
		expectPainted(f1, g1.open, `held pinch ${JSON.stringify(f1)}`);
		expectInPlace(f1, g1.open, `held pinch ${JSON.stringify(f1)}`);
		expectInPlace(sw.preview, g1.open, `held pinch, repainted ${JSON.stringify(sw.preview)}`);
		expectLookSwap(sw, g1.open, `held pinch ${JSON.stringify(sw)}`);
		await lift();
		await settled(page, id);
		const log = await stopLog(page);
		const g2 = await geom(page, id);
		const f2 = lines(await shot(page, `pinch-${paper.name}-settled`), want(r, g2));
		const gap = { repaint: rasterGap(f1, sw.preview), settle: rasterGap(f1, f2) };
		dump(`pinch-${paper.name}-settled`, { g: g2, f: f2, gap, log });
		console.log(`A3 RASTER GAP pinch ${paper.name} ${JSON.stringify(gap)}`);
		const label2 = JSON.stringify({ held: f1, settled: f2, textMoved: { x: g2.line.left - g1.line.left, y: g2.line.top - g1.line.top } });
		expect(Math.abs(g2.line.left - g1.line.left) <= 0.5 && Math.abs(g2.line.top - g1.line.top) <= 0.5, `premise: the page stays where the fingers left it ${label2}`).toBe(true);
		expectPainted(f2, g2.open, `settled pinch ${label2}`);
		expectInPlace(f2, g2.open, `A3 raster swap: settled pinch inside A2 ${label2}`);
		expectOneBoxEveryFrame(log, "pinch");
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}, 120_000);

for (const paper of PAPERS) it(`page guides through a held ctrl+wheel preview, paper ${paper.name}: painted (A1), in place (A2), no pop at the settle (A3), one box every frame (A4)`, async () => {
	const id = `guides-zoom-wheel-${paper.name}`;
	const { page, errors, committed, sizer } = await openRig(id, paper);
	try {
		expect(committed.accepted, "premise: the start zoom committed").toBe(true);
		expect(sizer, "premise: Obsidian's sizer carries the pan").toBe(true);
		const g0 = await geom(page, id);
		expect(g0.box, "premise: the box is up at rest").not.toBeNull();
		const r = restOf(g0);
		await startLog(page, id);
		// About a point near the text's left, level with the first page end.
		const cx = Math.max(80, g0.line.left + 30), cy = Math.max(40, Math.min(480, Math.round(want(r, g0).end)));
		for (let i = 0; i < 4; i++) {
			await page.evaluate(a => {
				const sc = document.querySelector(".cm-scroller") as HTMLElement;
				sc.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -40, deltaMode: 0, clientX: a.x, clientY: a.y }));
			}, { x: cx, y: cy });
			await frames(page, 1);
		}
		// Hold the run: the quiet timer that ends it is cleared, and frames pass until the preview stands still.
		await page.evaluate(i => { const o = (window as any).viewportFixture.overlay(i); if (o.wheelZoomTimer) { clearTimeout(o.wheelZoomTimer); o.wheelZoomTimer = 0; } }, id);
		let g1 = await geom(page, id);
		for (let i = 0; i < 60; i++) {
			await frames(page, 2);
			const g = await geom(page, id);
			const still = Math.abs(g.k - g1.k) < 1e-9 && Math.abs(g.line.left - g1.line.left) < 0.01 && Math.abs(g.line.top - g1.line.top) < 0.01;
			g1 = g;
			if (still) break;
		}
		const label1 = JSON.stringify({ k: g1.k, box: g1.box, line: g1.line, ownClass: g1.ownClass });
		expect(g1.previewing, `premise: a ctrl+wheel preview is held ${label1}`).toBe(true);
		expect(g1.k, `premise: the wheel zoomed in ${label1}`).toBeGreaterThan(REST_ZOOM * 1.05);
		expectScale(r, g1, label1);
		const f1 = lines(await shot(page, `wheel-${paper.name}-held`), want(r, g1));
		const sw = await lookSwapShots(page, id, `wheel-${paper.name}-held`, want(r, g1));
		dump(`wheel-${paper.name}-held`, { rest: r, g: g1, f: f1, lookSwap: sw });
		expectPainted(f1, g1.open, `held wheel ${JSON.stringify(f1)}`);
		expectInPlace(f1, g1.open, `held wheel ${JSON.stringify(f1)}`);
		expectInPlace(sw.preview, g1.open, `held wheel, repainted ${JSON.stringify(sw.preview)}`);
		expectLookSwap(sw, g1.open, `held wheel ${JSON.stringify(sw)}`);
		// Let the run end on its own quiet timer.
		await page.evaluate(i => (window as any).viewportFixture.overlay(i).armWheelZoomQuiet(), id);
		await settled(page, id);
		const log = await stopLog(page);
		const g2 = await geom(page, id);
		const f2 = lines(await shot(page, `wheel-${paper.name}-settled`), want(r, g2));
		const gap = { repaint: rasterGap(f1, sw.preview), settle: rasterGap(f1, f2) };
		dump(`wheel-${paper.name}-settled`, { g: g2, f: f2, gap, log });
		console.log(`A3 RASTER GAP wheel ${paper.name} ${JSON.stringify(gap)}`);
		const label2 = JSON.stringify({ held: f1, settled: f2, textMoved: { x: g2.line.left - g1.line.left, y: g2.line.top - g1.line.top } });
		expect(Math.abs(g2.line.left - g1.line.left) <= 0.5 && Math.abs(g2.line.top - g1.line.top) <= 0.5, `premise: the page stays where the run left it ${label2}`).toBe(true);
		expectPainted(f2, g2.open, `settled wheel ${label2}`);
		expectInPlace(f2, g2.open, `A3 raster swap: settled wheel inside A2 ${label2}`);
		expectOneBoxEveryFrame(log, "wheel");
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}, 120_000);

for (const paper of PAPERS) it(`page guides through the ease back after a lift past the left edge, paper ${paper.name}: painted (A1) and in place (A2) mid-ease, no pop at its end (A3), one box every frame (A4)`, async () => {
	const id = `guides-zoom-ease-${paper.name}`;
	const { page, errors, committed, sizer } = await openRig(id, paper);
	try {
		expect(committed.accepted, "premise: the start zoom committed").toBe(true);
		expect(sizer, "premise: Obsidian's sizer carries the pan").toBe(true);
		await page.evaluate(() => { (document.querySelector(".cm-scroller") as HTMLElement).scrollLeft = 0; });
		await frames(page, 3);
		const g0 = await geom(page, id);
		expect(g0.box, "premise: the box is up at rest").not.toBeNull();
		const r = restOf(g0);
		// The page's animation frames, holdable: while held, a frame callback waits; the log keeps its own frames.
		await page.evaluate(() => {
			const w = window as any;
			w.__hold = false; w.__held = [];
			window.requestAnimationFrame = (cb: FrameRequestCallback) => { if (w.__hold) { w.__held.push(cb); return -1; } return w.__origRaf(cb); };
		});
		await startLog(page, id);
		// Zoom out about a point on the right; the settle eases the page back.
		const lift = await pinchHold(page, 520, 250, 72);
		const gl = await geom(page, id);
		expect(gl.previewing, `premise: a preview is held before the lift ${JSON.stringify({ k: gl.k, line: gl.line })}`).toBe(true);
		await lift();
		const held = await page.evaluate(i => new Promise<any>(res => {
			const w = window as any, o = w.viewportFixture.overlay(i), t0 = performance.now();
			const tick = () => {
				const b = o.overscrollBounceReadout();
				if (b.active && b.startedAt !== null && performance.now() - b.startedAt >= 200) { w.__hold = true; res({ held: true, since: performance.now() - b.startedAt, x: b.x, fromX: b.fromX, y: b.y, fromY: b.fromY }); return; }
				if (performance.now() - t0 > 4000) { res({ held: false, active: b.active, fromX: b.fromX }); return; }
				w.__origRaf(tick);
			};
			w.__origRaf(tick);
		}), id);
		expect(held.held, `premise: an ease ran after the lift and was held mid-way ${JSON.stringify(held)}`).toBe(true);
		expect(held.fromX, `premise: the ease starts with the page right of its rest ${JSON.stringify(held)}`).toBeGreaterThan(8);
		await frames(page, 3);
		const g1 = await geom(page, id);
		const label1 = JSON.stringify({ held, k: g1.k, box: g1.box, line: g1.line, ownClass: g1.ownClass, bounce: g1.bounce });
		expect(g1.bounce, `premise: the ease is still running ${label1}`).toBe(true);
		expect(Math.abs(held.x), `premise: mid-ease, the page still off its rest by 4 css px or more ${label1}`).toBeGreaterThanOrEqual(4);
		expectScale(r, g1, label1);
		const f1 = lines(await shot(page, `ease-${paper.name}-mid`), want(r, g1));
		const sw = await lookSwapShots(page, id, `ease-${paper.name}-mid`, want(r, g1));
		dump(`ease-${paper.name}-mid`, { rest: r, held, g: g1, f: f1, lookSwap: sw });
		expectPainted(f1, g1.open, `mid-ease ${JSON.stringify(f1)}`);
		expect(f1.leftOnGlass, `premise: mid-ease the left side line is on the glass ${JSON.stringify(f1)}`).toBe(true);
		expectInPlace(f1, g1.open, `mid-ease ${JSON.stringify(f1)}`);
		expectInPlace(sw.preview, g1.open, `mid-ease, repainted ${JSON.stringify(sw.preview)}`);
		expectLookSwap(sw, g1.open, `mid-ease ${JSON.stringify(sw)}`);
		// Let it go: the held frames run, and the ease runs to its end.
		await page.evaluate(() => { const w = window as any; w.__hold = false; const h = w.__held.splice(0); for (const cb of h) w.__origRaf(cb); });
		await settled(page, id);
		const log = await stopLog(page);
		const g2 = await geom(page, id);
		const f2 = lines(await shot(page, `ease-${paper.name}-settled`), want(r, g2));
		const gap = { repaint: rasterGap(f1, sw.preview), settle: rasterGap(f1, f2) };
		dump(`ease-${paper.name}-settled`, { g: g2, f: f2, gap, log });
		console.log(`A3 RASTER GAP ease ${paper.name} ${JSON.stringify(gap)}`);
		expectPainted(f2, g2.open, `settled ${JSON.stringify(f2)}`);
		expectInPlace(f2, g2.open, `settled ${JSON.stringify(f2)}`);
		// A4 first: a class left on at the settle reads as A4, not as the A3 premise below.
		expectOneBoxEveryFrame(log, "ease");
		// A3 on the page's own frames: the last under the preview against the first after it.
		const lastLive = log.map(g => g.ownClass).lastIndexOf(true);
		expect(lastLive, "premise: the log holds frames under the guides' class").toBeGreaterThanOrEqual(0);
		expect(lastLive, "premise: the log runs past the class coming off").toBeLessThan(log.length - 1);
		const a = log[lastLive]!, b = log[lastLive + 1]!;
		const label3 = JSON.stringify({ last: { box: a.box, line: a.line, k: a.k }, first: { box: b.box, line: b.line, k: b.k } });
		const boxMoved = { x: b.box!.left - a.box!.left, y: b.box!.top - a.box!.top }, textMoved = { x: b.line.left - a.line.left, y: b.line.top - a.line.top };
		expect(Math.abs(boxMoved.x - textMoved.x), `A3 no pop: the box moves with the text across the end, x ${label3}`).toBeLessThanOrEqual(0.5);
		expect(Math.abs(boxMoved.y - textMoved.y), `A3 no pop: the box moves with the text across the end, y ${label3}`).toBeLessThanOrEqual(0.5);
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}, 120_000);

it("controls: Page guides off paints nothing in a preview; print shows none; Infinite Canvas off has no box, at rest or after a pinch", async () => {
	const paper = PAPERS[0];
	{
		const id = "guides-zoom-off";
		const { page, errors, committed } = await openRig(id, paper, "handwriting-page-guides-off");
		try {
			expect(committed.accepted, "premise: the start zoom committed").toBe(true);
			const g0 = await geom(page, id);
			const lift = await pinchHold(page, Math.max(80, g0.line.left + 30), 250, 133);
			const g1 = await geom(page, id);
			expect(g1.previewing, "premise: a preview is held").toBe(true);
			expect(g1.display, "guides off: the box is not shown in the preview").toBe("none");
			expect(g1.painting, "guides off: nothing paints").toBe(0);
			const d = await shot(page, "control-guides-off-held");
			let ink = 0;
			for (let y = 0; y < d.height; y += 2) for (let x = 0; x < d.width; x += 2) if (INK(lum(d, x, y))) ink++;
			expect(ink, "guides off: no ink on the box-only shot").toBe(0);
			await lift();
			expect(errors, "no page errors").toEqual([]);
		} finally {
			await page.close();
		}
	}
	{
		const id = "guides-zoom-print";
		const { page, errors } = await openRig(id, paper);
		try {
			const g0 = await geom(page, id);
			const lift = await pinchHold(page, Math.max(80, g0.line.left + 30), 250, 133);
			expect((await geom(page, id)).previewing, "premise: a preview is held").toBe(true);
			await page.emulateMedia({ media: "print" });
			expect((await geom(page, id)).display, "print: the box is not shown in the preview").toBe("none");
			await page.emulateMedia({ media: "screen" });
			await lift();
			expect(errors, "no page errors").toEqual([]);
		} finally {
			await page.close();
		}
	}
	{
		const id = "guides-zoom-canvas-off";
		const { page, errors } = await openRig(id, paper);
		try {
			expect((await geom(page, id)).box, "premise: the box is up with the canvas on").not.toBeNull();
			// What turning Infinite Canvas off does for the guides (InkOverlayZoomApi applyCanvasMode): the mode, then a sync.
			await page.evaluate(i => { const o = (window as any).viewportFixture.overlay(i); o.canvasMode = false; o.syncPageGuideBox(); }, id);
			expect((await geom(page, id)).box, "canvas off: no box at rest").toBeNull();
			const lift = await pinchHold(page, 200, 250, 133);
			expect((await geom(page, id)).box, "canvas off: no box after a pinch").toBeNull();
			await lift();
			await frames(page, 6);
			expect((await geom(page, id)).box, "canvas off: no box after the lift").toBeNull();
			expect(errors, "no page errors").toEqual([]);
		} finally {
			await page.close();
		}
	}
}, 120_000);

/** Ink rows (device px) in a 7 column window about x, rows from 44 to 4 above the page end E: a side line reaching it. */
function sideInkAbove(d: Decoded, x: number, E: number): number {
	return Math.max(0, ...counts(d, clampX(d, x - 3), clampX(d, x + 3), clampY(d, E - 44), clampY(d, E - 4), true));
}

// Pinch out from zoom 1 on a one-page note: page end and side lines paint on the held frame, no scroll room.
for (const paper of PAPERS) it(`page guides through a pinch out from zoom 1 on a one-page note, paper ${paper.name}: the page end and the side lines down to it painted (A1) and in place (A2) on the held frame, A3, no scroll room`, async () => {
	const id = `guides-zoom-out1-${paper.name}`;
	const { page, errors, committed, sizer } = await openRig(id, paper, "", 1);
	try {
		expect(committed.accepted, "premise: zoom 1 committed").toBe(true);
		expect(sizer, "premise: Obsidian's sizer carries the pan").toBe(true);
		const g0 = await geom(page, id);
		expect(g0.box, "premise: the box is up at rest").not.toBeNull();
		const r = restOf(g0);
		const label0 = JSON.stringify({ rest: r, g: g0 });
		expect(g0.full > 0, `premise: the page's full width is known ${label0}`).toBe(true);
		// The text's place for the right line is the page's full width, not the rest box's (cut at the area's edge).
		r.w = g0.full;
		expect(want(r, g0).end > 540, `premise: at zoom 1 the page end is below the glass ${label0}`).toBe(true);
		await startLog(page, id);
		const lift = await pinchHold(page, 350, 100, 38);
		const g1 = await geom(page, id);
		const label1 = JSON.stringify({ k: g1.k, box: g1.box, line: g1.line, open: g1.open });
		expect(g1.previewing, `premise: a preview is held ${label1}`).toBe(true);
		expect(g1.k, `premise: the preview zoomed out ${label1}`).toBeLessThan(0.6);
		expectScale(r, g1, label1);
		const w1 = want(r, g1);
		const d1 = await shot(page, `out1-${paper.name}-held`);
		const f1 = lines(d1, w1);
		const near = { left: sideInkAbove(d1, (w1.left + w1.width / 2) * DPR, w1.end * DPR), right: sideInkAbove(d1, (w1.right - w1.width / 2) * DPR, w1.end * DPR) };
		const sw = await lookSwapShots(page, id, `out1-${paper.name}-held`, w1);
		const room = await page.evaluate(() => {
			const sc = document.querySelector(".cm-scroller") as HTMLElement, b = sc.querySelector(":scope > .handwriting-page-guides") as HTMLElement | null;
			const on = [sc.scrollWidth, sc.scrollHeight];
			b?.style.setProperty("display", "none");
			const off = [sc.scrollWidth, sc.scrollHeight];
			b?.style.removeProperty("display");
			return { on, off, height: b?.style.height ?? null, client: [sc.clientWidth, sc.clientHeight] };
		});
		dump(`out1-${paper.name}-held`, { rest: r, g: g1, f: f1, near, lookSwap: sw, room });
		const lf = JSON.stringify({ f: f1, near, room });
		expect(f1.endOnGlass, `premise: the page end is on the glass on the held frame ${lf}`).toBe(true);
		expect(f1.leftOnGlass && f1.rightOnGlass, `premise: both side lines are on the glass ${lf}`).toBe(true);
		expectPainted(f1, g1.open, `held pinch out ${lf}`);
		expect(near.left, `A1 painted: the left side line reaches down to the page end ${lf}`).toBeGreaterThan(0);
		if (!g1.open) expect(near.right, `A1 painted: the right side line reaches down to the page end ${lf}`).toBeGreaterThan(0);
		expectInPlace(f1, g1.open, `held pinch out ${lf}`);
		expectInPlace(sw.preview, g1.open, `held pinch out, repainted ${JSON.stringify(sw.preview)}`);
		expectLookSwap(sw, g1.open, `held pinch out ${JSON.stringify(sw)}`);
		expect(room.on, `no scroll room: scrollWidth and scrollHeight the same with the box as without on the held frame ${lf}`).toEqual(room.off);
		await lift();
		await settled(page, id);
		const log = await stopLog(page);
		const g2 = await geom(page, id);
		const f2 = lines(await shot(page, `out1-${paper.name}-settled`), want(r, g2));
		const gap = { repaint: rasterGap(f1, sw.preview), settle: rasterGap(f1, f2) };
		dump(`out1-${paper.name}-settled`, { g: g2, f: f2, gap, log });
		console.log(`A3 RASTER GAP out1 ${paper.name} ${JSON.stringify(gap)}`);
		const label2 = JSON.stringify({ held: f1, settled: f2 });
		expectPainted(f2, g2.open, `settled pinch out ${label2}`);
		expectInPlace(f2, g2.open, `A3 raster swap: settled pinch out inside A2 ${label2}`);
		expectOneBoxEveryFrame(log, "pinch out");
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}, 120_000);

/** What the pane shows on screen, css px: the scroller's client box as painted, inside the rig's pane. */
const shownArea = (page: Page) => page.evaluate(() => {
	const sc = document.querySelector(".cm-scroller") as HTMLElement, pr = (sc.closest(".camera-proof") as HTMLElement).getBoundingClientRect();
	const sr = sc.getBoundingClientRect(), f = sc.offsetHeight > 0 ? sr.height / sc.offsetHeight : 1;
	return { left: Math.max(sr.left, pr.left), right: Math.min(sr.left + sc.clientWidth * f, pr.right), bottom: Math.min(sr.top + sc.clientHeight * f, pr.bottom) };
}) as Promise<{ left: number; right: number; bottom: number }>;
/** The scroller's scroll size with the guides' box and without it, and the box's written height. */
const scrollRoom = (page: Page) => page.evaluate(() => {
	const sc = document.querySelector(".cm-scroller") as HTMLElement, b = sc.querySelector<HTMLElement>(":scope > .handwriting-page-guides");
	const on = [sc.scrollWidth, sc.scrollHeight];
	b?.setCssStyles({ display: "none" });
	const off = [sc.scrollWidth, sc.scrollHeight];
	b?.style.removeProperty("display");
	return { on, off, height: b?.style.height ?? null, client: [sc.clientWidth, sc.clientHeight] };
});

// A pane whose rest area ends above the page end: the held zoom out's box reaches past that area to what the pane shows.
const SHORT_PANE = 240;
/** Held line width, device px, under which the left line's ink is logged, not asserted; its place is held when it paints. */
const CUT_LINE_DEV = 0.75;
/** The overlay fields the cell reads at rest. */
type RestOverlay = { paperGridBox: Element | null; pageGuideBox: Element | null; pageGuideArea: { top: number; h: number } | null; spacerTop: number };
type RestWindow = { viewportFixture: { overlay: (id: string) => RestOverlay } };
it(`page guides through a pinch out from zoom 1 on a one-page note in a ${SHORT_PANE} px pane, the box at rest cut above the page end, paper lines: the page end and the right side line down to it painted (A1), the left from ${CUT_LINE_DEV} device px, each painted line in place (A2) on the held frame, A3 on the first settled frame, no scroll room`, async () => {
	const paper = PAPERS[0], id = `guides-zoom-out-cut-${paper.name}`;
	const rig = await openRig(id, paper, "", 1, { paneHeight: SHORT_PANE });
	const { page, errors, sizer } = rig, committed = rig.committed as { accepted: boolean };
	try {
		expect(committed.accepted, "premise: zoom 1 committed").toBe(true);
		expect(sizer, "premise: Obsidian's sizer carries the pan").toBe(true);
		const g0 = await geom(page, id);
		expect(g0.box, "premise: the box is up at rest").not.toBeNull();
		// The rest area's three terms read from the page, layout px, and the box's written height and pitch.
		const area0 = await page.evaluate(i => {
			const o = (window as unknown as RestWindow).viewportFixture.overlay(i), sc = document.querySelector(".cm-scroller") as HTMLElement;
			const b = sc.querySelector(":scope > .handwriting-page-guides") as HTMLElement;
			let sz = sc.firstElementChild;
			while (sz && (sz === o.paperGridBox || sz === o.pageGuideBox)) sz = sz.nextElementSibling;
			const a = o.pageGuideArea;
			return {
				client: sc.clientHeight, content: sz instanceof HTMLElement ? sz.offsetTop + sz.offsetHeight : 0,
				granted: Number.isFinite(o.spacerTop) ? o.spacerTop + 1 : 0,
				top: a ? a.top : Number.NaN, h: a ? a.h : Number.NaN, transform: b.style.transform,
				height: Number.parseFloat(b.style.height), pitch: Number.parseFloat(b.style.getPropertyValue("--handwriting-page-guide-pitch")),
			};
		}, id);
		const pages0 = layerCount(g0.lines) - 1, end0 = area0.top + area0.pitch;
		const label0 = JSON.stringify({ area0, pages0, end0, g: g0 });
		dump("outcut-rest", { area0, pages0, end0, g: g0 });
		expect(pages0, `premise: a one-page note ${label0}`).toBe(1);
		expect(area0.client, `premise: the pane's client height reads ${SHORT_PANE} before the pinch, layout px ${label0}`).toBe(SHORT_PANE);
		expect(Math.max(area0.client, area0.content, area0.granted), `premise: the rest client, content and granted extent all end above the page end, layout px ${label0}`).toBeLessThan(end0);
		expect(area0.height, `premise: the box at rest is cut under the one-page cap ${label0}`).toBeLessThan(area0.pitch - 1);
		const r = restOf(g0);
		expect(g0.full > 0, `premise: the page's full width is known ${label0}`).toBe(true);
		r.w = g0.full;
		await startLog(page, id);
		const lift = await pinchHold(page, 60, 20, 18);
		const g1 = await geom(page, id);
		const label1 = JSON.stringify({ k: g1.k, box: g1.box, line: g1.line, open: g1.open });
		expect(g1.previewing, `premise: a preview is held ${label1}`).toBe(true);
		expect(g1.k, `premise: the preview zoomed out ${label1}`).toBeLessThan(0.25);
		expectScale(r, g1, label1);
		const w1 = want(r, g1), shown1 = await shownArea(page);
		const d1 = await shot(page, `outcut-${paper.name}-held`);
		const f1 = lines(d1, w1);
		const near = { left: sideInkAbove(d1, (w1.left + w1.width / 2) * DPR, w1.end * DPR), right: sideInkAbove(d1, (w1.right - w1.width / 2) * DPR, w1.end * DPR) };
		const sw = await lookSwapShots(page, id, `outcut-${paper.name}-held`, w1);
		const room = await scrollRoom(page);
		dump(`outcut-${paper.name}-held`, { rest: r, area0, g: g1, w: w1, shown: shown1, f: f1, near, lookSwap: sw, room });
		const lf = JSON.stringify({ w: w1, shown: shown1, f: f1, near, room, open: g1.open });
		expect(w1.left >= shown1.left && w1.right <= shown1.right && w1.end + w1.width <= shown1.bottom - 2, `premise: the page end and both side lines are inside what the pane shows on the held frame ${lf}`).toBe(true);
		expect(f1.endOnGlass && f1.leftOnGlass && f1.rightOnGlass, `premise: the page end and both side lines are on the glass ${lf}`).toBe(true);
		// Under CUT_LINE_DEV the left line's ink and reach are logged; a left line with no ink has no place to hold.
		const thin = f1.want.width < CUT_LINE_DEV;
		const held = (f: Lines) => (thin && f.leftInk === 0 ? { ...f, leftOnGlass: false } : f);
		console.debug(`THIN LEFT outcut ${paper.name} ${JSON.stringify({ thin, width: f1.want.width, leftInk: f1.leftInk, left: f1.left, near: near.left, swap: [sw.rest.leftInk, sw.preview.leftInk] })}`);
		expectPainted(held(f1), false, `held pinch out, rest box cut ${lf}`);
		if (!thin) expect(near.left, `A1 painted: the left side line reaches down to the page end ${lf}`).toBeGreaterThan(0);
		expect(near.right, `A1 painted: the right side line reaches down to the page end ${lf}`).toBeGreaterThan(0);
		expectInPlace(held(f1), false, `held pinch out, rest box cut ${lf}`);
		expectInPlace(held(sw.preview), false, `held pinch out, rest box cut, repainted ${JSON.stringify(sw.preview)}`);
		expectLookSwap({ ...sw, rest: held(sw.rest), preview: held(sw.preview) }, false, `held pinch out, rest box cut ${JSON.stringify(sw)}`);
		expect(room.on, `no scroll room: scrollWidth and scrollHeight the same with the box as without on the held frame ${lf}`).toEqual(room.off);
		await lift();
		// The first settled frame: one frame at a time until the preview, any ease and the guides' class are all gone.
		let waited = -1;
		for (let i = 0; i < 240 && waited < 0; i++) {
			const g = await geom(page, id);
			if (!g.previewing && !g.bounce && !g.ownClass) waited = i;
			else await frames(page, 1);
		}
		const g2 = await geom(page, id), w2 = want(r, g2), shown2 = await shownArea(page);
		const d2 = await shot(page, `outcut-${paper.name}-first-settled`);
		const f2 = lines(d2, w2);
		const near2 = { left: sideInkAbove(d2, (w2.left + w2.width / 2) * DPR, w2.end * DPR), right: sideInkAbove(d2, (w2.right - w2.width / 2) * DPR, w2.end * DPR) };
		const gap = { repaint: rasterGap(f1, sw.preview), settle: rasterGap(f1, f2) };
		console.debug(`A3 RASTER GAP outcut ${paper.name} ${JSON.stringify({ waited, gap })}`);
		const label2 = JSON.stringify({ waited, k: g2.k, w: w2, shown: shown2, held: f1, settled: f2, near: near2 });
		expect(waited, `premise: the preview, any ease and the class are gone within 240 frames ${label2}`).toBeGreaterThanOrEqual(0);
		// At rest the page's left line sits left of the pane in this rig: it is held only when on the glass.
		expect(w2.right <= shown2.right && w2.end + w2.width <= shown2.bottom - 2, `premise: the page end and the right side line are inside what the pane shows on the first settled frame ${label2}`).toBe(true);
		expectPainted(f2, false, `A3 first settled frame ${label2}`);
		if (f2.leftOnGlass) expect(near2.left, `A3 first settled frame: the left side line reaches down to the page end ${label2}`).toBeGreaterThan(0);
		expect(near2.right, `A3 first settled frame: the right side line reaches down to the page end ${label2}`).toBeGreaterThan(0);
		expectInPlace(f2, false, `A3 raster swap: first settled frame inside A2 ${label2}`);
		await settled(page, id);
		const log = await stopLog(page);
		dump(`outcut-${paper.name}-settled`, { g: g2, w: w2, shown: shown2, f: f2, near: near2, gap, waited, log });
		expectOneBoxEveryFrame(log, "pinch out, rest box cut");
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}, 120_000);

/** A held pinch in with the paper's own shift past A2's bound, read as the pinch cells, then the settle: A2, A4. */
async function heldShiftCell(id: string, name: string, paper: Paper, opts: RigOpts, shiftOf: (page: Page) => Promise<{ shift: number; [k: string]: unknown }>, premise: (rig: Awaited<ReturnType<typeof openRig>>, held: { shift: number; [k: string]: unknown }) => void) {
	const rig = await openRig(id, paper, "", REST_ZOOM, opts);
	const { page, errors, committed, sizer } = rig;
	try {
		expect(committed.accepted, "premise: the start zoom committed").toBe(true);
		expect(sizer, "premise: Obsidian's sizer carries the pan").toBe(true);
		const g0 = await geom(page, id);
		expect(g0.box, "premise: the box is up at rest").not.toBeNull();
		const r = restOf(g0);
		await startLog(page, id);
		const lift = await pinchHold(page, Math.max(80, g0.line.left + 30), 250, 133);
		const g1 = await geom(page, id);
		const held = await shiftOf(page);
		const label1 = JSON.stringify({ k: g1.k, held, box: g1.box, line: g1.line, ownClass: g1.ownClass });
		expect(g1.previewing, `premise: a preview is held ${label1}`).toBe(true);
		expect(g1.k, `premise: the preview zoomed in ${label1}`).toBeGreaterThan(REST_ZOOM * 1.1);
		premise(rig, held);
		expect(Math.abs(held.shift), `premise: the paper's own shift on the held frame is more than A2's bound, css px ${label1}`).toBeGreaterThan(A2_CSS);
		expectScale(r, g1, label1);
		const f1 = lines(await shot(page, `${name}-${paper.name}-held`), want(r, g1));
		const sw = await lookSwapShots(page, id, `${name}-${paper.name}-held`, want(r, g1));
		dump(`${name}-${paper.name}-held`, { rest: r, g: g1, held, f: f1, lookSwap: sw });
		expectPainted(f1, g1.open, `held ${name} ${JSON.stringify(f1)}`);
		expectInPlace(f1, g1.open, `held ${name} ${JSON.stringify({ f: f1, held })}`);
		expectInPlace(sw.preview, g1.open, `held ${name}, repainted ${JSON.stringify(sw.preview)}`);
		expectLookSwap(sw, g1.open, `held ${name} ${JSON.stringify(sw)}`);
		await lift();
		await settled(page, id);
		const log = await stopLog(page);
		const g2 = await geom(page, id);
		const f2 = lines(await shot(page, `${name}-${paper.name}-settled`), want(r, g2));
		const gap = { repaint: rasterGap(f1, sw.preview), settle: rasterGap(f1, f2) };
		dump(`${name}-${paper.name}-settled`, { g: g2, f: f2, gap, log });
		console.log(`A3 RASTER GAP ${name} ${paper.name} ${JSON.stringify(gap)}`);
		expectPainted(f2, g2.open, `settled ${name} ${JSON.stringify(f2)}`);
		expectInPlace(f2, g2.open, `A3 raster swap: settled ${name} inside A2 ${JSON.stringify({ held: f1, settled: f2 })}`);
		expectOneBoxEveryFrame(log, name);
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}

// Column drift forced by hand on a held pinch frame: the paper and the box move by it, the text stays.
const DRIFT_CSS = 6;
const driftState = (page: Page, id: string) => page.evaluate(i => {
	const o = (window as any).viewportFixture.overlay(i), b = document.querySelector(".cm-scroller > .handwriting-page-guides") as HTMLElement | null;
	return { drift: o.paperColumnDrift as number, previewing: !!o.pinchPreview, k: o.cssScale as number, box: b?.style.transform ?? null, paper: (o.previewPaperTransform ?? null) as string | null };
}, id);
it(`page guides on a held pinch preview with the column drift FORCED to ${DRIFT_CSS} css px and the paper's write run, paper lines: painted (A1), in place with the page (A2)`, async () => {
	const paper = PAPERS[0], id = `guides-zoom-forced-drift-${paper.name}`;
	const { page, errors, committed, sizer } = await openRig(id, paper);
	try {
		expect(committed.accepted, "premise: the start zoom committed").toBe(true);
		expect(sizer, "premise: Obsidian's sizer carries the pan").toBe(true);
		const g0 = await geom(page, id);
		expect(g0.box, "premise: the box is up at rest").not.toBeNull();
		const r = restOf(g0);
		const lift = await pinchHold(page, Math.max(80, g0.line.left + 30), 250, 133);
		const g1 = await geom(page, id);
		const s1 = await driftState(page, id);
		const label1 = JSON.stringify({ k: g1.k, box: g1.box, line: g1.line, ownClass: g1.ownClass, s1 });
		expect(g1.previewing, `premise: a preview is held ${label1}`).toBe(true);
		expect(g1.k, `premise: the preview zoomed in ${label1}`).toBeGreaterThan(REST_ZOOM * 1.1);
		expect(Math.abs(s1.drift), `premise: the product's own drift on the held frame is about 0 (under 0.01 css px) ${label1}`).toBeLessThan(0.01);
		expectScale(r, g1, label1);
		const f1 = lines(await shot(page, `forced-drift-${paper.name}-held0`), want(r, g1));
		await page.evaluate(a => { const o = (window as any).viewportFixture.overlay(a.id); o.paperColumnDrift = a.d; o.writePaperPan(); }, { id, d: DRIFT_CSS });
		await frames(page, 2);
		const g2 = await geom(page, id);
		const w2 = want(r, g2);
		const f2 = lines(await shot(page, `forced-drift-${paper.name}-held`), { ...w2, left: w2.left + DRIFT_CSS, right: w2.right + DRIFT_CSS });
		const s2 = await driftState(page, id);
		const moved = { left: Number.isFinite(f1.left) && Number.isFinite(f2.left) ? Math.round((f2.left - f1.left) * 100) / 100 : null, right: Number.isFinite(f1.right) && Number.isFinite(f2.right) ? Math.round((f2.right - f1.right) * 100) / 100 : null, end: Number.isFinite(f1.end) && Number.isFinite(f2.end) ? Math.round((f2.end - f1.end) * 100) / 100 : null, want: DRIFT_CSS * DPR };
		dump(`forced-drift-${paper.name}-held`, { rest: r, g1, g2, s1, s2, f1, f2, moved });
		console.log(`FORCED DRIFT ${paper.name} ${JSON.stringify({ moved, paper: { before: s1.paper, after: s2.paper }, box: { before: s1.box, after: s2.box }, open: g2.open })}`);
		const label2 = JSON.stringify({ f: f2, moved, s2, line: g2.line });
		expect(s2.previewing && s2.drift === DRIFT_CSS && Math.abs(s2.k - s1.k) < 1e-9, `premise: the forced drift stands on the one held frame through the shot ${label2}`).toBe(true);
		expect(Math.abs(g2.line.left - g1.line.left) < 0.01 && Math.abs(g2.line.top - g1.line.top) < 0.01, `premise: the text did not move ${label2}`).toBe(true);
		expectPainted(f2, g2.open, `forced drift ${label2}`);
		expectInPlace(f2, g2.open, `forced drift, the page's place is the text's plus ${DRIFT_CSS} css px ${label2}`);
		await page.evaluate(i => { const o = (window as any).viewportFixture.overlay(i); o.paperColumnDrift = 0; o.writePaperPan(); }, id);
		await lift();
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}, 120_000);

// The inline title above the text takes a second line under the pinch; the box rides the rewrap.
for (const paper of PAPERS) it(`page guides through a held pinch preview after the title above the text rewraps, paper ${paper.name}: painted (A1), in place (A2), A3, one box every frame (A4)`, async () => {
	await heldShiftCell(`guides-zoom-rewrap-${paper.name}`, "rewrap", paper, { title: true },
		page => page.evaluate(i => {
			const o = (window as any).viewportFixture.overlay(i), t = document.querySelector(".cm-sizer > .inline-title") as HTMLElement;
			const rg = document.createRange(); rg.selectNodeContents(t);
			const titleLines = new Set([...rg.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top * 4))).size;
			return { shift: (o.paperRewrapY as number) * (o.cssScale as number), rewrapY: o.paperRewrapY as number, shifts: (o.aboveContentShifts ?? 0) as number, titleLines };
		}, `guides-zoom-rewrap-${paper.name}`),
		(rig, held) => {
			const label = JSON.stringify({ title: rig.title, held });
			expect(rig.title?.wrappedAt, `premise: the title took a second line as it was filled ${label}`).toBe(2);
			expect(rig.title?.lines, `premise: at rest the title is one line, at the wrap's edge ${label}`).toBe(1);
			expect(held.titleLines, `premise: on the held frame the title has rewrapped to two lines ${label}`).toBe(2);
			expect(held.shifts, `premise: the rewrap reached the preview (observeAboveContent) ${label}`).toBeGreaterThanOrEqual(1);
		});
}, 120_000);

for (const [name, to] of [["zoom out", 72], ["zoom in", 133]] as const) it(`controls: on a held preview frame (${name}) the scroller's scrollWidth and scrollHeight are the same with the guides' box as without`, async () => {
	const id = `guides-zoom-room-${name.replace(" ", "-")}`;
	const { page, errors, committed } = await openRig(id, PAPERS[0]);
	try {
		expect(committed.accepted, "premise: the start zoom committed").toBe(true);
		const g0 = await geom(page, id);
		const lift = await pinchHold(page, to < 100 ? 520 : Math.max(80, g0.line.left + 30), 250, to);
		const r = await page.evaluate(i => {
			const o = (window as any).viewportFixture.overlay(i);
			const sc = document.querySelector(".cm-scroller") as HTMLElement;
			const b = sc.querySelector(":scope > .handwriting-page-guides") as HTMLElement | null;
			const on = { w: sc.scrollWidth, h: sc.scrollHeight };
			b?.style.setProperty("display", "none");
			const off = { w: sc.scrollWidth, h: sc.scrollHeight };
			b?.style.removeProperty("display");
			return { previewing: !!o.pinchPreview, k: o.cssScale, box: !!b, transform: b?.style.transform ?? null, width: b?.style.width ?? null, height: b?.style.height ?? null, on, off, client: { w: sc.clientWidth, h: sc.clientHeight } };
		}, id);
		const label = JSON.stringify(r);
		expect(r.previewing, `premise: a preview is held ${label}`).toBe(true);
		expect(r.box, `premise: the box is in the page ${label}`).toBe(true);
		expect(r.on.w, `scrollWidth the same with the box as without ${label}`).toBe(r.off.w);
		expect(r.on.h, `scrollHeight the same with the box as without ${label}`).toBe(r.off.h);
		await lift();
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}, 120_000);
