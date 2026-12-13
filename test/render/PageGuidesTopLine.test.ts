/** The first page's top line and first page end at rest: placed, painted, in place, no scroll room. */
import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import { decodePng, type Decoded } from "./pngInk";

const DPR = 2;
const PAD = 32;
const PAPERS = [{ name: "lines", bodyClass: "handwriting-paper-lines" }, { name: "none", bodyClass: "" }] as const;
let browser: Browser, viewportScript: string;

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

type Read = { k: number; box: { left: number; top: number; right: number } | null; line: { top: number } | null; rule: number; room: { on: [number, number]; off: [number, number] } };

async function openAt(paper: (typeof PAPERS)[number], zoom: number): Promise<{ page: Page; errors: string[]; committed: any; r: Read }> {
	const id = `guides-top-${paper.name}-${zoom}`;
	const page = await browser.newPage({ viewport: { width: 700, height: 540 }, deviceScaleFactor: DPR });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	await page.setContent(`<!doctype html><body class="${paper.bodyClass}" style="--background-modifier-border:#ccc; --text-faint:#777; background:white"></body>`);
	await page.addStyleTag({ content: css + readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8") });
	await page.addScriptTag({ content: viewportScript });
	await page.evaluate(i => (window as any).viewportFixture.setup(i, "empty"), id);
	// Obsidian's file margin on the scroller before the zoom and the rest, so the origin the band reads carries it.
	await page.evaluate(a => { ((window as any).viewportFixture.overlay(a.id).view.scrollDOM as HTMLElement).style.paddingTop = `${a.pad}px`; }, { id, pad: PAD });
	const committed = await page.evaluate(a => (window as any).edgeAudit.commit(a.id, a.z), { id, z: zoom }) as any;
	await page.evaluate(i => (window as any).viewportFixture.rest(i), id);
	const r = await page.evaluate(async a => {
		const o = (window as any).viewportFixture.overlay(a.id);
		const view = o.view, sc = view.scrollDOM as HTMLElement;
		if (!view.dom.querySelector(".cm-sizer")) {
			const content = view.contentDOM as HTMLElement, s = document.createElement("div"), c = document.createElement("div");
			s.className = "cm-sizer"; c.className = "cm-contentContainer";
			content.parentElement!.insertBefore(s, content); s.appendChild(c); c.appendChild(content);
		}
		void sc.clientWidth;
		const two = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
		await two();
		o.syncPageGuideBox();
		sc.scrollTop = 0;
		await two();
		const b = sc.querySelector(":scope > .handwriting-page-guides") as HTMLElement | null;
		const br = b?.getBoundingClientRect(), line = document.querySelector(".cm-content .cm-line") as HTMLElement | null;
		const on: [number, number] = [sc.scrollWidth, sc.scrollHeight];
		if (b) b.style.display = "none";
		const off: [number, number] = [sc.scrollWidth, sc.scrollHeight];
		if (b) b.style.display = "";
		await two();
		const rule = b ? Number.parseFloat(getComputedStyle(b).getPropertyValue("--handwriting-paper-rule")) : Number.NaN;
		return {
			k: o.cssScale as number, rule,
			box: br ? { left: br.left, top: br.top, right: br.right } : null,
			line: line ? { top: line.getBoundingClientRect().top } : null,
			room: { on, off },
		};
	}, { id }) as Read;
	return { page, errors, committed, r };
}

async function boxShot(page: Page): Promise<Decoded> {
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
	return decodePng(png);
}

const lum = (d: Decoded, x: number, y: number) => { const i = (y * d.width + x) * d.channels; return (d.px[i]! + d.px[i + 1]! + d.px[i + 2]!) / 3; };

/** Darkness per row over rows y0..y1 and columns x0..x1, and the ink-weighted centre of the run around the darkest. */
function rowCentre(d: Decoded, x0: number, x1: number, y0: number, y1: number) {
	const v: number[] = [];
	for (let y = y0; y <= y1; y++) { let s = 0; for (let x = x0; x <= x1; x++) s += 255 - lum(d, x, y); v.push(s); }
	const max = Math.max(0, ...v);
	if (max <= 0) return { ink: 0, centre: Number.NaN, rows: v.map(Math.round) };
	const m = v.indexOf(max), floor = max * 0.02;
	let i0 = m, i1 = m;
	while (i0 > 0 && v[i0 - 1]! > floor) i0--;
	while (i1 < v.length - 1 && v[i1 + 1]! > floor) i1++;
	let s = 0, sw = 0;
	for (let i = i0; i <= i1; i++) { s += (y0 + i + 0.5) * v[i]!; sw += v[i]!; }
	return { ink: max, centre: s / sw, rows: v.map(Math.round) };
}

for (const paper of PAPERS) for (const zoom of [1, 0.5, 0.15]) it(`the first page's top line, paper ${paper.name}, zoom ${zoom}: on the box's top edge, 32 px above the text, no scroll room`, async () => {
	const { page, errors, committed, r } = await openAt(paper, zoom);
	try {
		const label = JSON.stringify(r);
		expect(committed.accepted, "premise: the zoom committed").toBe(true);
		expect(r.box, `premise: the box is up ${label}`).not.toBeNull();
		expect(r.line, `premise: a text line ${label}`).not.toBeNull();
		expect(Math.abs(r.line!.top - r.box!.top - PAD * r.k), `PLACE: the box's top is 32 px times the zoom above the first line ${label}`).toBeLessThanOrEqual(0.5);
		const d = await boxShot(page);
		const T = r.box!.top * DPR, W = (Number.isFinite(r.rule) && r.rule > 0 ? r.rule : 1) * r.k * DPR;
		expect(T >= 0 && T + W <= d.height - 2, `premise: the box's top is on the glass with the padding ${label}`).toBe(true);
		// Columns between the side lines, clear of both: 3 device px in from the left line (or the glass's left), 80 on.
		const x0 = Math.max(0, Math.round(Math.max(0, r.box!.left * DPR) + 3)), x1 = Math.min(d.width - 1, x0 + 80, Math.round(r.box!.right * DPR) - 3);
		const y0 = Math.max(0, Math.floor(T) - 6), y1 = Math.min(d.height - 1, Math.ceil(T + W) + 6);
		const f = rowCentre(d, x0, x1, y0, y1);
		const read = JSON.stringify({ T, W, x: [x0, x1], y: [y0, y1], ...f });
		expect(f.ink, `PAINTED: ink on the box's top edge ${read}`).toBeGreaterThan(0);
		expect(Math.abs(f.centre - W / 2 - T), `IN PLACE: the line's top within 1 device px of the box's top ${read}`).toBeLessThanOrEqual(1);
		expect(r.room.on, `ROOM: scrollWidth and scrollHeight the same with the box shown and hidden ${label}`).toEqual(r.room.off);
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}, 120_000);

for (const paper of PAPERS) for (const zoom of [1, 0.3338, 0.15]) it(`the first page end at rest, paper ${paper.name}, zoom ${zoom}: painted, within 1 device px of its place`, async () => {
	const { page, errors, committed, r } = await openAt(paper, zoom);
	try {
		expect(committed.accepted, "premise: the zoom committed").toBe(true);
		expect(r.box, `premise: the box is up ${JSON.stringify(r)}`).not.toBeNull();
		// The first page end onto the glass by a native scroll (no pan): its screen row near 270, then the box read again.
		const g = await page.evaluate(async k => {
			const sc = document.querySelector(".cm-scroller") as HTMLElement, b = sc.querySelector(":scope > .handwriting-page-guides") as HTMLElement;
			const two = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
			const pitch = Number.parseFloat(b.style.getPropertyValue("--handwriting-page-guide-pitch"));
			const rule = Number.parseFloat(getComputedStyle(b).getPropertyValue("--handwriting-paper-rule")) || 1;
			const endOf = () => b.getBoundingClientRect().top + (pitch - rule) * k;
			if (endOf() > 480) { sc.scrollTop += (endOf() - 270) / k; await two(); }
			const br = b.getBoundingClientRect();
			return { pitch, rule, top: br.top, left: br.left, right: br.right, end: endOf(), scrollTop: sc.scrollTop };
		}, r.k);
		const label = JSON.stringify({ k: r.k, ...g });
		const d = await boxShot(page);
		const E = g.end * DPR, W = g.rule * r.k * DPR;
		expect(E >= 8 && E + W <= d.height - 8, `premise: the first page end is on the glass ${label}`).toBe(true);
		const x0 = Math.max(0, Math.round(Math.max(0, g.left * DPR) + 3)), x1 = Math.min(d.width - 1, x0 + 80, Math.round(g.right * DPR) - 3);
		const y0 = Math.max(0, Math.floor(E) - 6), y1 = Math.min(d.height - 1, Math.ceil(E + W) + 6);
		const f = rowCentre(d, x0, x1, y0, y1);
		const read = JSON.stringify({ E, W, x: [x0, x1], y: [y0, y1], ...f });
		expect(f.ink, `PAINTED: ink on the first page end's row ${read} ${label}`).toBeGreaterThan(0);
		expect(Math.abs(f.centre - W / 2 - E), `IN PLACE: the page end's top within 1 device px of its place ${read} ${label}`).toBeLessThanOrEqual(1);
		expect(errors, "no page errors").toEqual([]);
	} finally {
		await page.close();
	}
}, 120_000);
