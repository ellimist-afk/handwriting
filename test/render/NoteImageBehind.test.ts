import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import { penStroke } from "./cdpPen";
import { decodePng, type Decoded } from "./pngInk";
import { BEHIND_PAGE } from "./noteImageBehindRig";

declare const process: { env: Record<string, string | undefined> };
const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const OUT = process.env.HW_BEHIND_OUT ?? "";

const FADE = 0.5;
const PEN = [0x2f, 0x6d, 0xe0] as const;
const RED = [255, 0, 0] as const;
const A = "a1a1a1a1-0000-4000-8000-00000000000a", F = "f1f1f1f1-0000-4000-8000-00000000000f";
const LINES = Array.from({ length: 14 }, (_, i) => `Line ${String(i + 1).padStart(2, "0")} MMMMMMMM WWWWWWWW MMMMMMMM WWWWWWWW MMMMMMMM`);
const NOTE = LINES.join("\n");
const LIGHT = { name: "light", bodyClass: "theme-light", background: "#ffffff", color: "#000000", bg: [255, 255, 255], ink: [0, 0, 0] } as const;
const DARK = { name: "dark", bodyClass: "theme-dark", background: "#202020", color: "#ffffff", bg: [32, 32, 32], ink: [255, 255, 255] } as const;
type Theme = typeof LIGHT | typeof DARK;
type R = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type Frame = { behind: boolean; inInkLayer: boolean; drawn: boolean; canvas: boolean; img: boolean; missing: boolean; rect: R; off?: number };
type Pt = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };

const PAGE_MORE = String.raw`
import { redo as historyRedo } from "@codemirror/commands";
Object.assign(window.B, {
	async bigPicture(p) {
		const { overlay, path } = rig, rec = inlineInk.record(path);
		const bytes = await pngBytes(p.color, p.fw, p.fh);
		const op = insertNoteImages(inlineInk, rec.historyIdentity, store, [{ image: { id: p.id, x: p.x, y: p.y, width: p.w, height: p.h, z: 0 }, bytes }], true);
		if (!op) throw new Error("picture refused " + p.id);
		if (typeof p.z === "number") {
			const now = inlineInk.images(path).find(i => i.id === p.id);
			if (now.z !== p.z && !applyImageChange(rec, { before: [now], after: [{ ...now, z: p.z }] })) throw new Error("depth refused " + p.id);
			inlineInk.save(path);
		}
		overlay.updateExtent(true); overlay.scheduleRepaint(); overlay.repaintPath(path);
		for (let i = 0; i < 240; i++) { await frame(); const f = frameOf(p.id); if (f && f.drawn && f.off < 1) break; }
		await settle(4);
		return frameOf(p.id);
	},
	async redo() { const done = historyRedo(rig.view); await settle(8); return done; },
	menu(run) {
		const items = [], runs = new Map(), i = info();
		const menu = { addItem(add) {
			const row = { title: "", icon: null, checked: null };
			items.push(row);
			add({ setTitle(v) { row.title = v; return this; }, setIcon(v) { row.icon = v; return this; }, setChecked(v) { row.checked = v; return this; },
				setSection() { return this; }, onClick(fn) { runs.set(row.title, fn); return this; } });
			return this;
		} };
		for (const cb of events.get("editor-menu") ?? []) cb(menu, i.editor, i);
		const fn = run === undefined ? undefined : runs.get(run);
		if (fn) fn();
		return { rows: items.map(r => r.title), items, ran: !!fn };
	},
	async returnFrom4x(how, n) {
		const o = rig.overlay, shown = () => this.sources().find(s => s.behind) ?? null;
		const up = o.zoomNoteBy(4 / o.pinchScaleNow);
		await settle(90);
		const before = shown(), down = how === "reset" ? o.resetNoteZoom() : o.zoomNoteBy(0.25), frames = [];
		for (let k = 0; k < n; k++) { await frame(); frames.push(shown()); }
		return { up, down, before, frames };
	},
	sources() {
		const { overlay, view } = rig;
		return [...view.dom.querySelectorAll(".handwriting-note-image")].map(el => {
			const img = el.querySelector("img"), canvas = el.querySelector("canvas");
			return { behind: !!el.closest(".handwriting-picture-behind"), img: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
				canvas: canvas ? { w: canvas.width, h: canvas.height } : null, box: { w: parseFloat(el.style.width), h: parseFloat(el.style.height) },
				cssScale: overlay.cssScale, dpr: overlay.dpr };
		});
	},
	async renderedSources() {
		const out = [];
		for (const el of rig.rendered.host.querySelectorAll(".handwriting-picture-behind image")) {
			const href = el.getAttribute("href") ?? "", img = new Image();
			img.src = href;
			try { await img.decode(); } catch {}
			const r = el.getBoundingClientRect();
			out.push({ w: img.naturalWidth, h: img.naturalHeight, scheme: href.slice(0, href.indexOf(":")), box: { w: r.width, h: r.height }, dpr: window.devicePixelRatio || 1 });
		}
		return out;
	},
	async decodeCost(fw, fh, w, h, noisy) {
		let bytes;
		if (noisy) {
			const c = document.createElement("canvas"); c.width = fw; c.height = fh;
			const g = c.getContext("2d"), row = g.createImageData(fw, 64);
			for (let i = 0; i < row.data.length; i++) row.data[i] = (i & 3) === 3 ? 255 : (Math.random() * 256) | 0;
			for (let y = 0; y < fh; y += 64) g.putImageData(row, 0, y);
			bytes = await (await new Promise(r => c.toBlob(r, "image/jpeg", 0.9))).arrayBuffer();
			c.width = c.height = 0;
		} else bytes = await pngBytes("#ff0000", fw, fh);
		const t0 = performance.now();
		const bitmap = await createImageBitmap(new Blob([bytes]), { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
		const t1 = performance.now();
		const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").drawImage(bitmap, 0, 0); bitmap.close();
		const blob = await new Promise(r => c.toBlob(r, "image/png"));
		const t2 = performance.now();
		const img = new Image(), link = URL.createObjectURL(blob); img.src = link; await img.decode(); URL.revokeObjectURL(link);
		const t3 = performance.now();
		return { decode: t1 - t0, encode: t2 - t1, show: t3 - t2, all: t3 - t0, png: blob.size, file: bytes.byteLength };
	},
});
`;

let browser: Browser | undefined, script = "";
beforeAll(async () => {
	const b = await build({
		stdin: { contents: BEHIND_PAGE + PAGE_MORE, resolveDir: here("."), loader: "ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "silent",
		alias: { obsidian: here("./iphoneObsidianStub.ts") },
	});
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	if (OUT) mkdirSync(OUT, { recursive: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Rig = { page: Page; cdp: CDPSession; errors: string[]; theme: Theme };
const call = (page: Page, fn: string, ...args: unknown[]) =>
	page.evaluate(([f, a]) => (window as any).B[f as string](...(a as unknown[])), [fn, args] as const) as Promise<any>;

async function open(theme: Theme = LIGHT, text = NOTE, o: Record<string, unknown> = {}): Promise<Rig> {
	const page = await (await browser!.newContext({ viewport: { width: 1000, height: 640 }, deviceScaleFactor: 1 })).newPage();
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 300)));
	await page.setContent(`<!doctype html><body class="${theme.bodyClass}" style="margin:0;background:${theme.background};--background-primary:${theme.background};--text-muted:#888;--background-modifier-border:#888"></body>`);
	await page.addStyleTag({ content: css });
	await page.addScriptTag({ content: script });
	const mount = await call(page, "mount", { text, paneW: 760, paneH: 560, background: theme.background, color: theme.color, ...o });
	expect(mount.loaded, "premise: the note's ink is read").toBe(true);
	const cdp = await page.context().newCDPSession(page);
	return { page, cdp, errors, theme };
}
const close = async (r: Rig) => { await r.page.context().close(); };

const picture = (r: Rig, id: string, box: { x: number; y: number; w: number; h: number }, color: string, z?: number) =>
	call(r.page, "picture", { id, ...box, color, z }) as Promise<Frame | null>;
const frameOf = (r: Rig, id: string) => call(r.page, "frameOf", id) as Promise<Frame | null>;
const record = async (r: Rig, id: string) => (await call(r.page, "images")).find((i: any) => i.id === id);

async function shot(r: Rig, name: string, clip?: { x: number; y: number; width: number; height: number }): Promise<Decoded> {
	const png = await r.page.screenshot(clip ? { clip } : {});
	if (OUT) writeFileSync(`${OUT}/${name}.png`, png);
	return decodePng(png);
}
const at = (d: Decoded, x: number, y: number): [number, number, number] => {
	const i = (Math.round(y) * d.width + Math.round(x)) * d.channels;
	return [d.px[i]!, d.px[i + 1]!, d.px[i + 2]!];
};
const near = (p: readonly number[], q: readonly number[], tol: number) => Math.abs(p[0]! - q[0]!) <= tol && Math.abs(p[1]! - q[1]!) <= tol && Math.abs(p[2]! - q[2]!) <= tol;
const mix = (over: readonly number[], under: readonly number[], a: number) => over.map((c, i) => Math.round(under[i]! + (c - under[i]!) * a));
const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
function count(d: Decoded, rect: Box, colour: readonly number[], tol: number): number {
	let n = 0;
	for (let y = Math.max(0, Math.ceil(rect.top) + 1); y < Math.min(d.height, Math.floor(rect.bottom) - 1); y++) for (let x = Math.max(0, Math.ceil(rect.left) + 1); x < Math.min(d.width, Math.floor(rect.right) - 1); x++) if (near(at(d, x, y), colour, tol)) n++;
	return n;
}
const area = (rect: Box) => Math.max(0, Math.floor(rect.right) - Math.ceil(rect.left) - 2) * Math.max(0, Math.floor(rect.bottom) - Math.ceil(rect.top) - 2);
function paintedBox(d: Decoded, colour: readonly number[], tol: number, within?: Box) {
	let left = 1e9, top = 1e9, right = -1, bottom = -1, n = 0;
	const x0 = Math.max(0, Math.floor(within?.left ?? 0)), x1 = Math.min(d.width, Math.ceil(within?.right ?? d.width)), y0 = Math.max(0, Math.floor(within?.top ?? 0)), y1 = Math.min(d.height, Math.ceil(within?.bottom ?? d.height));
	for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
		if (!near(at(d, x, y), colour, tol)) continue;
		n++;
		if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y;
	}
	return { n, left, top, right: right + 1, bottom: bottom + 1, width: right + 1 - left, height: bottom + 1 - top };
}
function bestRow(d: Decoded, box: Box, colour: readonly number[], tol: number) {
	let best = { y: -1, n: 0 };
	for (let y = Math.max(0, Math.floor(box.top)); y < Math.min(d.height, Math.ceil(box.bottom)); y++) {
		let n = 0;
		for (let x = Math.max(0, Math.floor(box.left)); x < Math.min(d.width, Math.ceil(box.right)); x++) if (near(at(d, x, y), colour, tol)) n++;
		if (n > best.n) best = { y, n };
	}
	return best;
}
function differ(a: Decoded, b: Decoded, over: number): number {
	let n = 0;
	for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
		const p = at(a, x, y), q = at(b, x, y);
		if (Math.abs(p[0] - q[0]) > over || Math.abs(p[1] - q[1]) > over || Math.abs(p[2] - q[2]) > over) n++;
	}
	return n;
}

async function pen(r: Rig, points: Pt[]): Promise<void> {
	await penStroke(r.cdp, points, { pressure: 0.5, between: async (i) => { if (i % 3 === 0) await call(r.page, "frame"); } });
	await call(r.page, "settle", 6);
}
async function draw(r: Rig, points: Pt[]): Promise<void> {
	const n = (await call(r.page, "strokes")).length;
	await penStroke(r.cdp, points, { pressure: 0.5, between: async (i) => { if (i % 3 === 0) await call(r.page, "frame"); } });
	for (let i = 0; i < 60 && (await call(r.page, "strokes")).length === n; i++) await call(r.page, "frame");
	await call(r.page, "settle", 6);
}
const lineOf = (a: Pt, b: Pt, n = 12): Pt[] => Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n }));
const loopOf = (b: Box): Pt[] => [
	...lineOf({ x: b.left, y: b.top }, { x: b.right, y: b.top }, 8), ...lineOf({ x: b.right, y: b.top }, { x: b.right, y: b.bottom }, 6).slice(1),
	...lineOf({ x: b.right, y: b.bottom }, { x: b.left, y: b.bottom }, 8).slice(1), ...lineOf({ x: b.left, y: b.bottom }, { x: b.left, y: b.top }, 6).slice(1),
];
const grown = (b: Box, by: number): Box => ({ left: b.left - by, top: b.top - by, right: b.right + by, bottom: b.bottom + by });

function expectBehind(f: Frame | null, label: string): asserts f is Frame {
	expect(f, `${label}: the picture has a frame`).not.toBeNull();
	expect(f!.drawn, `${label}: the picture is drawn`).toBe(true);
	expect({ behind: f!.behind, inInkLayer: f!.inInkLayer }, `${label}: the picture's frame is in the box under the text, off the ink layer`).toEqual({ behind: true, inInkLayer: false });
}

function log(cell: string, what: unknown): void {
	const line = `BEHIND ${cell} ${JSON.stringify(what)}`;
	console.log(line);
	if (OUT) appendFileSync(`${OUT}/log.txt`, line + "\n");
}

async function stage(r: Rig, depth = -1) {
	const l2 = await call(r.page, "lineRect", 2) as R, l3 = await call(r.page, "lineRect", 3) as R, l4 = await call(r.page, "lineRect", 4) as R;
	const w = await call(r.page, "world", { x: l2.left + 40, y: l2.top }) as Pt;
	const f = await picture(r, A, { x: w.x, y: w.y, w: 300, h: l4.bottom - l2.top }, "#ff0000", depth);
	const y = (l3.top + l3.bottom) / 2;
	await draw(r, lineOf({ x: f!.rect.left + 30, y }, { x: f!.rect.right - 30, y }));
	const strokes = await call(r.page, "strokes");
	expect(strokes.length, "premise: the stroke landed").toBe(1);
	return { f: (await frameOf(r, A))!, y, l2, l3, l4, stroke: strokes[0].id as string, length: f!.rect.width - 60 };
}

function expectStack(png: Decoded, label: string, o: { page: readonly number[]; text?: readonly number[]; run: number; scale?: number }) {
	const fade = mix(RED, o.page, FADE), k = o.scale ?? 1;
	const box = paintedBox(png, fade, 10);
	expect(box.n, `${label}: the picture shows faded over the page (${fade})`).toBeGreaterThan(8000 * k * k);
	expect(count(png, grown(box, 2), RED, 10), `${label}: none of the picture is at full strength`).toBe(0);
	if (o.text) expect(count(png, box, o.text, 40), `${label}: the text's own colour shows over the picture`).toBeGreaterThan(300 * k * k);
	const ink = bestRow(png, box, PEN, 40);
	expect(ink.n, `${label}: the ink's own colour runs unbroken over the picture and the text (row ${ink.y})`).toBeGreaterThanOrEqual(o.run * k * 0.9);
	return box;
}

it("pinch: a picture behind the text is on the ink's transform on every frame of a pinch", async () => {
	const r = await open();
	try {
		const GAP = 200, W = 120;
		const behind = await picture(r, A, { x: 60, y: 120, w: W, h: 90 }, "#ff0000", -1);
		const front = await picture(r, F, { x: 60 + GAP, y: 120, w: W, h: 90 }, "#00a000", 0);
		expectBehind(behind, "at rest");
		expect(front?.inInkLayer, "premise: the picture in front is on the ink layer").toBe(true);
		const stack = await call(r.page, "stack");
		expect(stack.box, "the box for pictures behind the text is in the scroller").toBe(true);
		expect(stack.index, "the box stands before the content in the scroller").toBeLessThan(stack.contentIndex);
		expect({ zIndex: stack.zIndex, position: stack.position, pointerEvents: stack.pointerEvents }, "the box is under the text and takes no input").toEqual({ zIndex: "-1", position: "absolute", pointerEvents: "none" });
		const shots: { label: string; png: Decoded }[] = [];
		const fadeRed = mix(RED, LIGHT.bg, FADE);
		await call(r.page, "record");
		shots.push({ label: "rest", png: await shot(r, "pinch-rest") });
		await call(r.page, "touch", "pointerdown", 701, 250, 300, true);
		await call(r.page, "touch", "pointerdown", 702, 350, 300, false);
		const STEPS = 14;
		let cx = 300, spread = 100;
		for (let i = 0; i < STEPS; i++) {
			spread = 100 - (36 * Math.min(i + 1, 8)) / 8; cx = 300 + 9 * Math.max(0, i - 7);
			await call(r.page, "touch", "pointermove", 701, cx - spread / 2, 300, true);
			await call(r.page, "touch", "pointermove", 702, cx + spread / 2, 300, false);
			await call(r.page, "frame");
			await call(r.page, "frame");
			shots.push({ label: `held-${String(i).padStart(2, "0")}`, png: await shot(r, `pinch-held-${String(i).padStart(2, "0")}`) });
		}
		await call(r.page, "touch", "pointerup", 701, cx - spread / 2, 300, true);
		await call(r.page, "touch", "pointerup", 702, cx + spread / 2, 300, false);
		for (let i = 0; i < 120; i++) await call(r.page, "frame");
		shots.push({ label: "settled", png: await shot(r, "pinch-settled") });
		const rows = await call(r.page, "recorded") as any[];

		log("pinch", { frames: rows.length, previewing: rows.filter(x => x.previewing).length, transforms: new Set(rows.map(x => x.inkLayer)).size, bands: new Set(rows.map(x => x.inkBand)).size,
			widths: new Set(rows.map(x => Math.round(x.front?.width ?? 0))).size });
		expect(rows.length, "premise: every frame of the gesture was read").toBeGreaterThan(60);
		expect(rows.filter(x => x.previewing).length, "premise: the overlay held a pinch preview").toBeGreaterThanOrEqual(8);
		expect(new Set(rows.map(x => x.inkLayer)).size, "premise: the ink layer's own transform changed during the pinch").toBeGreaterThanOrEqual(6);
		expect(new Set(rows.map(x => Math.round(x.front?.width ?? 0))).size, "premise: the pinch changed the painted size").toBeGreaterThanOrEqual(6);
		rows.forEach((s, n) => {
			const label = `frame ${n} of ${rows.length}`;
			expect(s.behind && s.front, `${label}: both pictures have a frame`).toBeTruthy();
			expect(s.root, `${label}: the stack under the text carries the ink layer's transform`).toBe(s.inkLayer);
			expect(s.band, `${label}: the stack under the text carries the ink band's box`).toBe(s.inkBand);
			expect(Math.abs(s.rootRect.left - s.inkLayerRect.left) + Math.abs(s.rootRect.top - s.inkLayerRect.top), `${label}: the stack under the text stands where the ink layer stands`).toBeLessThanOrEqual(0.01);
			const k = s.front.width / W;
			expect(Math.abs(s.behind.top - s.front.top), `${label}: on the row of the picture on the ink layer`).toBeLessThanOrEqual(0.02);
			expect(Math.abs(s.behind.width - s.front.width) + Math.abs(s.behind.height - s.front.height), `${label}: the same painted size`).toBeLessThanOrEqual(0.02);
			expect(Math.abs((s.front.left - s.behind.left) - GAP * k), `${label}: ${GAP} world px left of the picture on the ink layer`).toBeLessThanOrEqual(0.05);
		});
		let read = 0;
		const pane = { left: 0, top: 0, right: 760, bottom: 560 };
		for (const { label, png } of shots) {
			const b = paintedBox(png, fadeRed, 24, pane), f = paintedBox(png, [0, 160, 0], 24, pane);
			if (b.n < 200 || f.n < 200 || b.left <= 1 || b.top <= 1 || f.right >= 759 || f.bottom >= 559 || b.bottom >= 559) continue;
			read++;
			const k = f.width / W;
			expect(Math.abs(b.top - f.top), `${label}: the screenshot shows the two pictures on one row`).toBeLessThanOrEqual(1.5);
			expect(Math.abs(b.width - f.width) + Math.abs(b.height - f.height), `${label}: the screenshot shows them at one size`).toBeLessThanOrEqual(3);
			expect(Math.abs((f.left - b.left) - GAP * k), `${label}: the screenshot shows them ${GAP} world px apart (behind ${b.left}, front ${f.left}, scale ${k})`).toBeLessThanOrEqual(3);
		}
		expect(read, "premise: the two pictures were whole on the pane in most screenshots").toBeGreaterThanOrEqual(8);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 240_000);

it("text: the text reads over the faded picture and under the ink, and typing leaves a free picture in place", async () => {
	const r = await open();
	try {
		const l9 = await call(r.page, "lineRect", 9) as R, l11 = await call(r.page, "lineRect", 11) as R;
		const away = { x: Math.round(l9.left), y: Math.round(l9.top), width: 500, height: Math.round(l11.bottom - l9.top) };
		const textBefore = decodePng(await r.page.screenshot({ clip: away })), noPicture = await shot(r, "text-no-picture");
		const { f, y, l2 } = await stage(r);
		expectBehind(f, "at rest");
		expect({ img: f.img, canvas: f.canvas }, "under the text the picture is an img, not a canvas").toEqual({ img: true, canvas: false });
		const png = await shot(r, "text");
		const fade = mix(RED, LIGHT.bg, FADE);
		const textRow = { left: f.rect.left, right: f.rect.right, top: l2.top, bottom: l2.bottom };
		const glyph = count(png, textRow, LIGHT.ink, 24), paper = count(png, textRow, fade, 6);
		const bare = count(noPicture, textRow, LIGHT.ink, 24);
		log("text", { bare, glyph, paper });
		expect(bare, "premise: the row's letters have px of the text's own colour").toBeGreaterThan(100);
		expect(glyph, "the text's own colour shows over the picture, whole").toBeGreaterThanOrEqual(bare);
		expect(paper, "the faded picture shows round the letters").toBeGreaterThan(1500);
		expect(count(png, textRow, RED, 6), "the picture is not at full strength").toBe(0);
		const inkRow = { left: f.rect.left + 30, right: f.rect.right - 30, top: y - 2, bottom: y + 2 };
		expect(count(png, inkRow, PEN, 30), "the ink's own colour shows over the picture and the text").toBeGreaterThanOrEqual(area(inkRow) * 0.9);
		const textAfter = decodePng(await r.page.screenshot({ clip: away }));
		expect(count(textAfter, { left: 0, top: 0, right: away.width, bottom: away.height }, LIGHT.ink, 24), "premise: that part of the pane shows text").toBeGreaterThan(3 * bare);
		expect(differ(textBefore, textAfter, 0), "the text away from the picture keeps every pixel").toBe(0);
		const before = await frameOf(r, A);
		const doc = await call(r.page, "type", 0, "A line typed above.\n") as string;
		expect(doc.startsWith("A line typed above.\n"), "premise: the line was typed").toBe(true);
		const moved = await call(r.page, "lineRect", 3) as R;
		expect(moved.top - l2.top, "premise: the text moved down a row").toBeCloseTo(24, 0);
		const after = await frameOf(r, A);
		expectBehind(after, "after typing");
		expect(after.rect, "the free picture did not move").toEqual(before!.rect);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

for (const theme of [LIGHT, DARK]) it(`fade, ${theme.name} theme: the picture behind the text is drawn at the fade over the page`, async () => {
	const r = await open(theme);
	try {
		const colour = theme === LIGHT ? "#1060ff" : "#ffd040";
		const last = await call(r.page, "lineRect", LINES.length - 1) as R;
		const w = await call(r.page, "world", { x: last.left + 60, y: last.bottom + 30 }) as Pt;
		const f = await picture(r, A, { x: w.x, y: w.y, w: 200, h: 120 }, colour, -1);
		expectBehind(f, theme.name);
		const stack = await call(r.page, "stack");
		expect(Number(stack.opacity), "the box's opacity is the fade").toBeCloseTo(FADE, 5);
		const png = await shot(r, `fade-${theme.name}`);
		const want = mix(rgb(colour), theme.bg, FADE);
		const n = count(png, f.rect, want, 3);
		expect(n, `the picture's pixels are its colour at ${FADE} over the page: ${want} (centre ${at(png, (f.rect.left + f.rect.right) / 2, (f.rect.top + f.rect.bottom) / 2)})`).toBeGreaterThanOrEqual(area(f.rect) * 0.98);
		expect(count(png, f.rect, rgb(colour), 3), "none of it at full strength").toBe(0);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("control: a picture in front keeps its saved record and its drawing beside a picture behind the text", async () => {
	const r = await open();
	try {
		const l2 = await call(r.page, "lineRect", 2) as R;
		const w = await call(r.page, "world", { x: l2.left + 40, y: l2.top }) as Pt;
		const front = await picture(r, F, { x: w.x, y: w.y, w: 160, h: 72 }, "#00a000", 0);
		const was = await record(r, F);
		await picture(r, A, { x: w.x + 220, y: w.y, w: 160, h: 72 }, "#ff0000", -1);
		const now = await frameOf(r, F);
		expect(now?.inInkLayer, "the picture in front is on the ink layer").toBe(true);
		expect(now!.rect, "the picture in front did not move").toEqual(front!.rect);
		const png = await shot(r, "control-front");
		expect(count(png, now!.rect, [0, 160, 0], 3), "the picture in front is drawn at full strength over the text").toBeGreaterThanOrEqual(area(now!.rect) * 0.98);
		const saved = await call(r.page, "saved");
		expect(saved.images.find((i: any) => i.id === F), "the picture in front is saved as it was placed").toEqual(was);
		expect(saved.images.find((i: any) => i.id === A)?.z, "the depth below zero is saved as it is").toBe(-1);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("control: ink is placed where it was, and the saved strokes keep their bytes when a picture's depth changes", async () => {
	const r = await open();
	try {
		const l6 = await call(r.page, "lineRect", 6) as R, y = (l6.top + l6.bottom) / 2;
		await draw(r, lineOf({ x: l6.left + 300, y }, { x: l6.left + 520, y: y + 30 }));
		const strokes = await call(r.page, "strokes");
		expect(strokes.length, "premise: the stroke landed").toBe(1);
		const clip = { x: Math.round(l6.left + 280), y: Math.round(l6.top - 10), width: 280, height: 90 };
		const bytes = (await call(r.page, "saved")).strokes as string, json = await call(r.page, "strokesJson") as string;
		const plain = decodePng(await r.page.screenshot({ clip }));
		expect(count(plain, { left: 0, top: 0, right: clip.width, bottom: clip.height }, PEN, 30), "premise: the clip shows the stroke").toBeGreaterThan(300);
		await picture(r, A, { x: 40, y: 20, w: 120, h: 60 }, "#ff0000", 0);
		const front = decodePng(await r.page.screenshot({ clip }));
		await picture(r, F, { x: 40, y: 100, w: 120, h: 60 }, "#00a000", -1);
		const behind = decodePng(await r.page.screenshot({ clip }));
		expect(differ(plain, front, 96), "the ink's pixels stand where they stood, with a picture on the note").toBe(0);
		expect(differ(plain, behind, 96), "the ink's pixels stand where they stood, with a picture saved below zero on the note").toBe(0);
		const now = await call(r.page, "strokes");
		expect({ first: now[0].first, bbox: now[0].bbox, shown: now[0].shown }, "the stroke's points and its shown place are the same").toEqual({ first: strokes[0].first, bbox: strokes[0].bbox, shown: strokes[0].shown });
		expect(await call(r.page, "strokesJson"), "the strokes in memory are the same").toBe(json);
		expect((await call(r.page, "saved")).strokes, "the saved strokes keep their bytes").toBe(bytes);
		expect(JSON.parse(bytes).length, "premise: one saved stroke").toBe(1);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 180_000);

const SEND = "Send image behind text", BRING = "Bring image in front of text", OLD = ["Put behind text", "Bring in front of text", "Send behind text"];

it("toggle: a right-click through the text moves the picture under it behind the text and back, and no other picture", async () => {
	const r = await open();
	try {
		const l2 = await call(r.page, "lineRect", 2) as R, l4 = await call(r.page, "lineRect", 4) as R, l8 = await call(r.page, "lineRect", 8) as R;
		const w = await call(r.page, "world", { x: l2.left + 40, y: l2.top }) as Pt, w8 = await call(r.page, "world", { x: l8.left + 40, y: l8.top }) as Pt;
		await picture(r, A, { x: w.x, y: w.y, w: 300, h: l4.bottom - l2.top }, "#ff0000", 0);
		await picture(r, F, { x: w8.x, y: w8.y, w: 300, h: 48 }, "#00a000", 0);
		const a0 = await record(r, A), f0 = await record(r, F);
		const doc = await call(r.page, "doc") as string, pos = doc.split("\n").slice(0, 3).join("\n").length + 1 + 10;
		expect(doc[pos], "premise: the character is a letter").toBe("M");
		const c = await call(r.page, "coords", pos) as R, letter = { x: c.left + 5, y: (c.top + c.bottom) / 2 };
		const rightClick = async (p: Pt) => { await r.page.mouse.click(p.x, p.y, { button: "right" }); };
		const depthRows = (m: { rows: string[] }) => m.rows.filter(t => t === SEND || t === BRING);

		await rightClick(letter);
		expect(depthRows(await call(r.page, "menu")), "a right-click on a picture in front offers the one row").toEqual([SEND]);
		await rightClick(letter);
		expect((await call(r.page, "menu", SEND)).ran, "the row ran").toBe(true);
		await call(r.page, "settle", 12);
		expectBehind(await frameOf(r, A), "after Send image behind text");
		expect((await record(r, A)).z, "the picture's saved depth is below zero").toBeLessThan(0);
		expect({ ...(await record(r, A)), z: 0 }, "nothing but the depth changed").toEqual(a0);
		expect(await record(r, F), "the other picture's record is the same").toEqual(f0);
		const png = await shot(r, "toggle-behind");
		expect(count(png, { left: c.left - 2, right: c.left + 14, top: c.top, bottom: c.bottom }, LIGHT.ink, 60), "premise: the click point is on a letter that shows over the picture").toBeGreaterThanOrEqual(6);
		await rightClick(letter);
		expect(depthRows(await call(r.page, "menu")), "a right-click on a letter over the picture behind the text offers the one row").toEqual([BRING]);
		await rightClick(letter);
		expect((await call(r.page, "menu", BRING)).ran, "the row ran").toBe(true);
		await call(r.page, "settle", 12);
		const back = await frameOf(r, A);
		expect({ behind: back?.behind, inInkLayer: back?.inInkLayer }, "the picture is in front again, on the ink layer").toEqual({ behind: false, inInkLayer: true });
		expect(await record(r, A), "the picture's record is the one it had").toEqual(a0);
		expect(await record(r, F), "the other picture's record is the same").toEqual(f0);
		expect((await call(r.page, "saved")).images, "and so the note is saved").toEqual([a0, f0]);
		const l11 = await call(r.page, "lineRect", 11) as R;
		await rightClick({ x: l11.left + 100, y: (l11.top + l11.bottom) / 2 });
		expect(depthRows(await call(r.page, "menu")), "a right-click on plain text offers no such row").toEqual([]);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("command: the two commands move the picked picture behind the text and back, with no mouse", async () => {
	const r = await open();
	try {
		const l2 = await call(r.page, "lineRect", 2) as R, l4 = await call(r.page, "lineRect", 4) as R, l8 = await call(r.page, "lineRect", 8) as R;
		const w = await call(r.page, "world", { x: l2.left + 40, y: l2.top }) as Pt, w8 = await call(r.page, "world", { x: l8.left + 40, y: l8.top }) as Pt;
		await picture(r, A, { x: w.x, y: w.y, w: 300, h: l4.bottom - l2.top }, "#ff0000", 0);
		await picture(r, F, { x: w8.x, y: w8.y, w: 300, h: 48 }, "#00a000", 0);
		const a0 = await record(r, A), f0 = await record(r, F);
		const BEHIND = "picture-behind-text", FRONT = "picture-in-front-of-text";
		const offered = async () => ({ behind: (await call(r.page, "command", BEHIND)).offered, front: (await call(r.page, "command", FRONT)).offered });
		expect({ behind: await call(r.page, "command", BEHIND), front: await call(r.page, "command", FRONT) }, "both commands are registered under their words, and with nothing picked neither is offered")
			.toEqual({ behind: { registered: true, name: SEND, offered: false }, front: { registered: true, name: BRING, offered: false } });
		expect((await call(r.page, "pick", [], [A])).images, "premise: the picture is picked").toEqual([A]);
		expect(await offered(), "a picked picture in front: only Send image behind text").toEqual({ behind: true, front: false });
		await call(r.page, "command", BEHIND, true);
		await call(r.page, "settle", 12);
		expectBehind(await frameOf(r, A), "after the command");
		expect({ ...(await record(r, A)), z: 0 }, "nothing but the depth changed").toEqual(a0);
		expect((await record(r, A)).z, "the saved depth is below zero").toBeLessThan(0);
		expect(await record(r, F), "the picture that was not picked is the same").toEqual(f0);
		expect((await call(r.page, "selection")).images, "the picture stays picked").toEqual([A]);
		expect(await offered(), "a picked picture behind the text: only Bring image in front of text").toEqual({ behind: false, front: true });
		await call(r.page, "command", FRONT, true);
		await call(r.page, "settle", 12);
		const back = await frameOf(r, A);
		expect({ behind: back?.behind, inInkLayer: back?.inInkLayer }, "the picture is in front again").toEqual({ behind: false, inInkLayer: true });
		expect(await record(r, A), "the picture's record is the one it had").toEqual(a0);
		expect(await record(r, F), "the picture that was not picked is the same").toEqual(f0);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

type MenuRow = { title: string; icon: string | null; checked: boolean | null };

async function twoPictures(r: Rig, z: number) {
	const l2 = await call(r.page, "lineRect", 2) as R, l4 = await call(r.page, "lineRect", 4) as R, l8 = await call(r.page, "lineRect", 8) as R;
	const w = await call(r.page, "world", { x: l2.left + 40, y: l2.top }) as Pt, w8 = await call(r.page, "world", { x: l8.left + 40, y: l8.top }) as Pt;
	await picture(r, A, { x: w.x, y: w.y, w: 300, h: l4.bottom - l2.top }, "#ff0000", z);
	await picture(r, F, { x: w8.x, y: w8.y, w: 300, h: 48 }, "#00a000", 0);
	const doc = await call(r.page, "doc") as string, pos = doc.split("\n").slice(0, 3).join("\n").length + 1 + 10;
	expect(doc[pos], "premise: the character is a letter").toBe("M");
	const c = await call(r.page, "coords", pos) as R;
	return { letter: { x: c.left + 5, y: (c.top + c.bottom) / 2 } };
}
async function depthMenu(r: Rig, p: Pt): Promise<MenuRow[]> {
	await r.page.mouse.click(p.x, p.y, { button: "right" });
	const rows = (await call(r.page, "menu")).items as MenuRow[];
	return rows.filter(i => i.title === SEND || i.title === BRING || OLD.includes(i.title) || i.icon === "send-to-back" || i.icon === "bring-to-front");
}
async function runRow(r: Rig, p: Pt, title: string): Promise<boolean> {
	await r.page.mouse.click(p.x, p.y, { button: "right" });
	const ran = (await call(r.page, "menu", title)).ran as boolean;
	await call(r.page, "settle", 12);
	return ran;
}

it("image row: on a picture in front, the menu has one row, Send image behind text, with the send-to-back icon and no tick, and its click sends the picture behind", async () => {
	const r = await open();
	try {
		const { letter } = await twoPictures(r, 0);
		const a0 = await record(r, A), f0 = await record(r, F);
		expect(a0.z, "premise: the picture is in front").toBeGreaterThanOrEqual(0);
		expect(await depthMenu(r, letter), "one row, with its words and its icon, no tick").toEqual([{ title: SEND, icon: "send-to-back", checked: null }]);
		expect(await runRow(r, letter, SEND), "the row ran").toBe(true);
		expectBehind(await frameOf(r, A), "after the row");
		expect((await record(r, A)).z, "the saved depth is below zero").toBeLessThan(0);
		expect({ ...(await record(r, A)), z: a0.z }, "nothing but the depth changed").toEqual(a0);
		expect(await record(r, F), "the other picture's record is the same").toEqual(f0);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("image row: on a picture behind the text, the menu has one row, Bring image in front of text, with the bring-to-front icon and no tick, and its click brings the picture in front", async () => {
	const r = await open();
	try {
		const { letter } = await twoPictures(r, -1);
		const a0 = await record(r, A), f0 = await record(r, F);
		expectBehind(await frameOf(r, A), "premise: the picture is behind the text");
		expect(await depthMenu(r, letter), "one row, with its words and its icon, no tick").toEqual([{ title: BRING, icon: "bring-to-front", checked: null }]);
		expect(await runRow(r, letter, BRING), "the row ran").toBe(true);
		const back = await frameOf(r, A);
		expect({ behind: back?.behind, inInkLayer: back?.inInkLayer }, "the picture is in front, on the ink layer").toEqual({ behind: false, inInkLayer: true });
		expect((await record(r, A)).z, "the saved depth is zero or above").toBeGreaterThanOrEqual(0);
		expect({ ...(await record(r, A)), z: a0.z }, "nothing but the depth changed").toEqual(a0);
		expect(await record(r, F), "the other picture's record is the same").toEqual(f0);
		expect(await depthMenu(r, letter), "once the picture is in front the row reads Send image behind text").toEqual([{ title: SEND, icon: "send-to-back", checked: null }]);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("image commands: each shows while a picked picture is on the other side and does its words to every picked picture; a mixed pick shows both, nothing picked neither", async () => {
	const r = await open();
	try {
		await twoPictures(r, 0);
		const a0 = await record(r, A), f0 = await record(r, F);
		const BEHIND = "picture-behind-text", FRONT = "picture-in-front-of-text";
		const sides = async () => {
			const out: Record<string, { behind: boolean | undefined; saved: boolean }> = {};
			for (const id of [A, F]) out[id === A ? "A" : "F"] = { behind: (await frameOf(r, id))?.behind, saved: (await record(r, id)).z < 0 };
			return out;
		};
		const shown = async (ids: string[]) => {
			expect((await call(r.page, "pick", [], ids)).images, "premise: the pictures are picked").toEqual(ids);
			const b = await call(r.page, "command", BEHIND), f = await call(r.page, "command", FRONT);
			return { [b.name]: b.offered, [f.name]: f.offered };
		};
		const run = async (id: string) => { expect((await call(r.page, "command", id, true)).offered, `premise: ${id} is offered`).toBe(true); await call(r.page, "settle", 12); };
		const both = { behind: true, saved: true }, neither = { behind: false, saved: false };

		expect(await shown([A, F]), "both picked in front: only Send image behind text shows").toEqual({ [SEND]: true, [BRING]: false });
		await run(BEHIND);
		expect(await sides(), "both go behind").toEqual({ A: both, F: both });
		expect([{ ...(await record(r, A)), z: a0.z }, { ...(await record(r, F)), z: f0.z }], "nothing but the depths changed").toEqual([a0, f0]);

		expect(await shown([A, F]), "both picked behind: only Bring image in front of text shows").toEqual({ [SEND]: false, [BRING]: true });
		await run(FRONT);
		expect(await sides(), "both come in front").toEqual({ A: neither, F: neither });
		expect([await record(r, A), await record(r, F)], "each picture's record is the one it had").toEqual([a0, f0]);

		await shown([A]);
		await run(BEHIND);
		expect(await sides(), "premise: one behind, one in front").toEqual({ A: both, F: neither });
		const aBehind = await record(r, A);
		expect(await shown([A, F]), "a mixed pick: both show").toEqual({ [SEND]: true, [BRING]: true });
		await run(BEHIND);
		expect(await sides(), "Send image behind text on a mixed pick: both go behind").toEqual({ A: both, F: both });
		expect(await record(r, A), "the one already behind keeps its record").toEqual(aBehind);

		await shown([F]);
		await run(FRONT);
		expect(await sides(), "premise: one behind, one in front").toEqual({ A: both, F: neither });
		expect(await shown([A, F]), "a mixed pick again: both show").toEqual({ [SEND]: true, [BRING]: true });
		await run(FRONT);
		expect(await sides(), "Bring image in front of text on a mixed pick: both come in front").toEqual({ A: neither, F: neither });
		expect([await record(r, A), await record(r, F)], "each picture's record is the one it had").toEqual([a0, f0]);

		expect(await shown([]), "with nothing picked neither shows").toEqual({ [SEND]: false, [BRING]: false });
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("old words: no row and no command is named Put behind text, Bring in front of text or Send behind text", async () => {
	const r = await open();
	try {
		const { letter } = await twoPictures(r, 0);
		const named = (rows: MenuRow[]) => rows.map(i => i.title).filter(t => OLD.includes(t));
		expect(named(await depthMenu(r, letter)), "the menu on a picture in front").toEqual([]);
		await call(r.page, "pick", [], [A]);
		await call(r.page, "command", "picture-behind-text", true);
		await call(r.page, "settle", 12);
		expectBehind(await frameOf(r, A), "premise: the picture went behind");
		expect(named(await depthMenu(r, letter)), "the menu on a picture behind the text").toEqual([]);
		const commands = await call(r.page, "commandNames") as { id: string; name: string }[];
		expect(commands.filter(c => OLD.includes(c.name)), "no command has the old words").toEqual([]);
		expect(commands.filter(c => c.name === SEND || c.name === BRING), "the two commands have the new words")
			.toEqual([{ id: "picture-behind-text", name: SEND }, { id: "picture-in-front-of-text", name: BRING }]);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("click: a plain click on a picture behind the text places the caret and picks nothing", async () => {
	const r = await open(LIGHT, NOTE, { canvas: false });
	try {
		const l2 = await call(r.page, "lineRect", 2) as R, l4 = await call(r.page, "lineRect", 4) as R, l8 = await call(r.page, "lineRect", 8) as R;
		const w = await call(r.page, "world", { x: l2.left + 40, y: l2.top }) as Pt, w8 = await call(r.page, "world", { x: l8.left + 40, y: l8.top }) as Pt;
		const f = await picture(r, A, { x: w.x, y: w.y, w: 300, h: l4.bottom - l2.top }, "#ff0000", -1);
		const front = await picture(r, F, { x: w8.x, y: w8.y, w: 300, h: 48 }, "#00a000", 0);
		expectBehind(f, "at rest");
		const l12 = await call(r.page, "lineRect", 12) as R;
		await draw(r, lineOf({ x: l12.left + 500, y: l12.top + 4 }, { x: l12.left + 560, y: l12.top + 16 }, 6));
		expect((await call(r.page, "strokes")).length, "premise: the pen stroke landed").toBe(1);
		await call(r.page, "settle", 60);
		await r.page.mouse.click((front!.rect.left + front!.rect.right) / 2, (front!.rect.top + front!.rect.bottom) / 2);
		await call(r.page, "settle", 6);
		expect((await call(r.page, "selection")).images, "premise: a click on a picture in front picks it").toEqual([F]);
		const doc = await call(r.page, "doc") as string, pos = doc.split("\n").slice(0, 3).join("\n").length + 1 + 10;
		const c = await call(r.page, "coords", pos) as R, p = { x: c.left + 1, y: (c.top + c.bottom) / 2 };
		expect(p.x > f.rect.left && p.x < f.rect.right && p.y > f.rect.top && p.y < f.rect.bottom, "premise: the click point is inside the picture").toBe(true);
		expect(await call(r.page, "caret"), "premise: the caret is elsewhere").not.toBe(pos);
		await r.page.mouse.click(p.x, p.y);
		await call(r.page, "settle", 6);
		expect(await call(r.page, "selection"), "the click picked no picture and no ink").toEqual({ strokes: [], images: [] });
		expect((await call(r.page, "strokes")).length, "and drew nothing").toBe(1);
		expect(await call(r.page, "caret"), "the caret stands where the click was").toBe(pos);
		expectBehind(await frameOf(r, A), "after the click");
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

async function lassoStage(r: Rig) {
	const l2 = await call(r.page, "lineRect", 2) as R, l6 = await call(r.page, "lineRect", 6) as R;
	const w = await call(r.page, "world", { x: l2.left + 60, y: l2.top }) as Pt;
	const f = await picture(r, A, { x: w.x, y: w.y, w: 240, h: l6.bottom - l2.top }, "#ff0000", -1);
	expectBehind(f, "at rest");
	const cy = (f.rect.top + f.rect.bottom) / 2;
	await draw(r, lineOf({ x: f.rect.left + 60, y: cy - 10 }, { x: f.rect.left + 120, y: cy + 10 }, 8));
	await draw(r, lineOf({ x: f.rect.right + 120, y: cy - 10 }, { x: f.rect.right + 200, y: cy + 10 }, 8));
	const strokes = await call(r.page, "strokes");
	expect(strokes.length, "premise: both strokes landed").toBe(2);
	return { f, on: strokes[0].id as string, beside: strokes[1].id as string, cy, image: await record(r, A), json: await call(r.page, "strokesJson") as string };
}

it("loop: a loop round part of a picture behind the text takes only the ink in it, and a loop round all of it takes the picture", async () => {
	const r = await open();
	try {
		const s = await lassoStage(r);
		await call(r.page, "tool", "lasso");
		await pen(r, loopOf({ left: s.f.rect.left + 40, top: s.cy - 30, right: s.f.rect.left + 140, bottom: s.cy + 30 }));
		expect(await call(r.page, "selection"), "the loop inside the picture takes the stroke and not the picture").toEqual({ strokes: [s.on], images: [] });
		await pen(r, loopOf(grown(s.f.rect, 16)));
		const picked = await call(r.page, "selection");
		expect(picked.images, "the loop round the whole picture takes it").toEqual([A]);
		expect(picked.strokes, "with the ink the loop holds, and not the stroke beside it").toEqual([s.on]);
		expectBehind(await frameOf(r, A), "picked");
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("move: a lasso drag moves a picked picture behind the text, and ink that is not picked stays", async () => {
	const r = await open();
	try {
		const s = await lassoStage(r);
		await call(r.page, "tool", "lasso");
		expect((await call(r.page, "pick", [], [A])).images, "premise: the picture is picked").toEqual([A]);
		const from = { x: s.f.rect.left + 180, y: s.f.rect.top + 30 };
		expect(await call(r.page, "contact", from.x, from.y), "premise: the pen lands on the selection's body").toBe("box");
		await pen(r, lineOf(from, { x: from.x + 50, y: from.y + 48 }, 10));
		await call(r.page, "settle", 12);
		const now = await record(r, A), f = await frameOf(r, A);
		expect({ dx: Math.round(now.x - s.image.x), dy: Math.round(now.y - s.image.y), width: now.width, height: now.height, z: now.z }, "the picture is saved 50 right and 48 down, the same size, still behind")
			.toEqual({ dx: 50, dy: 48, width: s.image.width, height: s.image.height, z: s.image.z });
		expectBehind(f, "after the drag");
		expect({ dx: Math.round(f.rect.left - s.f.rect.left), dy: Math.round(f.rect.top - s.f.rect.top) }, "and it is drawn there").toEqual({ dx: 50, dy: 48 });
		expect(await call(r.page, "strokesJson"), "no stroke moved").toBe(s.json);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("resize: a corner drag sizes a picked picture behind the text at its own shape, and ink that is not picked stays", async () => {
	const r = await open();
	try {
		const s = await lassoStage(r);
		await call(r.page, "tool", "lasso");
		expect((await call(r.page, "pick", [], [A])).images, "premise: the picture is picked").toEqual([A]);
		const b = await call(r.page, "bounds");
		expect(await call(r.page, "contact", b.to.x, b.to.y), "premise: the pen lands on the corner handle").toBe("handle");
		await pen(r, lineOf(b.to, { x: b.to.x + 60, y: b.to.y + 20 }, 10));
		await call(r.page, "settle", 12);
		const now = await record(r, A), f = await frameOf(r, A);
		expect(now.width, "the picture grew").toBeGreaterThan(s.image.width + 20);
		expect(now.width / now.height, "at the shape it had").toBeCloseTo(s.image.width / s.image.height, 2);
		expect(now.z, "still behind the text").toBe(s.image.z);
		expectBehind(f, "after the resize");
		expect(f.rect.width / f.rect.height, "and it is drawn at that shape").toBeCloseTo(s.image.width / s.image.height, 2);
		expect(f.rect.width, "and at that size").toBeCloseTo(now.width, 0);
		expect(await call(r.page, "strokesJson"), "no stroke changed").toBe(s.json);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("attach: a picture behind the text and its ink, attached, follow their line, with the ink on top", async () => {
	const r = await open();
	try {
		const s = await lassoStage(r);
		await call(r.page, "tool", "lasso");
		expect(await call(r.page, "pick", [s.on], [A]), "premise: the picture and the stroke on it are picked").toEqual({ strokes: [s.on], images: [A] });
		await call(r.page, "attach");
		let ties: any[] = [];
		for (let i = 0; i < 90; i++) { await call(r.page, "frame"); ties = await call(r.page, "ties"); if (ties.some(t => t.kind === "pin")) break; }
		expect(ties.filter(t => t.kind === "pin").map(t => t.image), "the picture is pinned to its line").toEqual([A]);
		expect(ties.filter(t => t.kind === "ride").map(t => ({ image: t.image, strokes: t.strokes })), "the stroke on it rides with it").toEqual([{ image: A, strokes: [s.on] }]);
		await call(r.page, "settle", 12);
		const before = await frameOf(r, A), ink0 = (await call(r.page, "strokes")).find((x: any) => x.id === s.on).shown;
		expectBehind(before, "attached");
		await call(r.page, "type", 0, "A line typed above.\n");
		for (let i = 0; i < 60; i++) { await call(r.page, "frame"); if (((await frameOf(r, A))?.rect.top ?? 0) > before.rect.top + 12) break; }
		await call(r.page, "settle", 12);
		const after = await frameOf(r, A), ink1 = (await call(r.page, "strokes")).find((x: any) => x.id === s.on).shown;
		expectBehind(after, "after typing");
		expect(after.rect.top - before.rect.top, "the picture went down a row").toBeCloseTo(24, 0);
		expect(ink1.y - ink0.y, "and its ink with it").toBeCloseTo(24, 0);
		const png = await shot(r, "attach");
		const fade = mix(RED, LIGHT.bg, FADE);
		expect(count(png, after.rect, fade, 8), "the picture shows faded where it stands now").toBeGreaterThan(area(after.rect) * 0.4);
		expect(count(png, after.rect, PEN, 40), "the ink's own colour shows over it").toBeGreaterThan(100);
		expect(count(png, after.rect, RED, 8), "none of the picture is at full strength").toBe(0);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("auto: with automatic attach on, a stroke that starts on a picture behind the text joins it at the lift", async () => {
	const r = await open();
	try {
		const l2 = await call(r.page, "lineRect", 2) as R, l6 = await call(r.page, "lineRect", 6) as R;
		const w = await call(r.page, "world", { x: l2.left + 60, y: l2.top }) as Pt;
		const f = await picture(r, A, { x: w.x, y: w.y, w: 240, h: l6.bottom - l2.top }, "#ff0000", -1);
		expectBehind(f, "at rest");
		await call(r.page, "autoAttach", true);
		const cy = (f.rect.top + f.rect.bottom) / 2;
		await draw(r, lineOf({ x: f.rect.left + 60, y: cy - 10 }, { x: f.rect.left + 150, y: cy + 10 }, 8));
		const strokes = await call(r.page, "strokes");
		expect(strokes.length, "premise: the stroke landed").toBe(1);
		let ties: any[] = [];
		for (let i = 0; i < 60; i++) { await call(r.page, "frame"); ties = await call(r.page, "ties"); if (ties.length) break; }
		expect(ties.filter(t => t.kind === "ride").map(t => ({ image: t.image, strokes: t.strokes })), "the stroke joined the picture behind the text").toEqual([{ image: A, strokes: [strokes[0].id] }]);
		expectBehind(await frameOf(r, A), "after the lift");
		const png = await shot(r, "auto");
		expect(count(png, f.rect, PEN, 40), "the ink's own colour shows over the picture").toBeGreaterThan(100);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

const HOST = { left: 0, top: 600, width: 760, height: 560, background: LIGHT.background, color: LIGHT.color };
const TALL = { width: 1000, height: 1300 };
const clipOf = (rect: R) => ({ x: Math.max(0, Math.floor(rect.left)), y: Math.max(0, Math.floor(rect.top)), width: Math.ceil(rect.width), height: Math.min(Math.ceil(rect.height), 700) });
type Under = { tag: string; rect: R; shown: boolean; zIndex: string; opacity: string; position: string; pointerEvents: string; images: number; canvases: number; in: string; isolation: string; after: string | null; layerRect: R | null };
type Rendered = { host: R; root: R; under: Under[]; ink: { tag: string; cls: string; rect: R; shown: boolean; images: number; paths: number }[]; firstLine: R | null };

function expectUnder(v: Rendered, label: string): Under[] {
	const shown = v.under.filter(u => u.shown);
	expect(shown.length, `${label}: a box under the text holds the picture`).toBeGreaterThanOrEqual(1);
	for (const u of shown) {
		expect({ zIndex: u.zIndex, opacity: Number(u.opacity), position: u.position, pointerEvents: u.pointerEvents, isolation: u.isolation, canvases: u.canvases }, `${label}: the box is under the text, faded, and takes no input`)
			.toEqual({ zIndex: "-1", opacity: FADE, position: "absolute", pointerEvents: "none", isolation: "isolate", canvases: 0 });
		expect(u.images, `${label}: the box holds the picture`).toBeGreaterThanOrEqual(1);
		expect(Math.abs(u.rect.left - u.layerRect!.left) + Math.abs(u.rect.top - u.layerRect!.top), `${label}: the box stands where its ink layer stands (${u.after})`).toBeLessThanOrEqual(0.5);
	}
	expect(v.ink.filter(i => i.shown).reduce((n, i) => n + i.images, 0), `${label}: no ink layer over the text holds the picture`).toBe(0);
	return shown;
}

it("PDF: Export to PDF draws the picture faded under the text and the ink over both", async () => {
	const r = await open();
	try {
		const s = await stage(r);
		expectBehind(s.f, "in the editor");
		await r.page.setViewportSize(TALL);
		await call(r.page, "render", "pdf", HOST);
		await call(r.page, "printOn");
		await r.page.emulateMedia({ media: "print" });
		await call(r.page, "settle", 12);
		const v = await call(r.page, "rendered") as Rendered;
		log("pdf", v);
		const under = expectUnder(v, "the export");
		expect(under.every(u => u.after!.startsWith("svg.")), "each box follows a print layer or strip").toBe(true);
		expect(v.ink.filter(i => i.shown && i.tag === "svg").reduce((n, i) => n + i.paths, 0), "the ink is drawn as paths over the text").toBeGreaterThanOrEqual(1);
		expectStack(await shot(r, "pdf", clipOf(v.host)), "the export", { page: LIGHT.bg, text: LIGHT.ink, run: s.length });
		await r.page.emulateMedia({ media: "screen" });
		await call(r.page, "printOff");
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("print: a printed Reading view draws the picture faded under the text and the ink over both", async () => {
	const r = await open();
	try {
		const s = await stage(r);
		expectBehind(s.f, "in the editor");
		await r.page.setViewportSize(TALL);
		await call(r.page, "render", "print", HOST);
		await call(r.page, "printOn");
		await r.page.emulateMedia({ media: "print" });
		await call(r.page, "settle", 12);
		const v = await call(r.page, "rendered") as Rendered;
		log("print", v);
		const under = expectUnder(v, "the print");
		expect(under.every(u => u.after!.startsWith("svg.")), "each box follows a print layer or strip").toBe(true);
		expect(v.ink.filter(i => i.shown && i.tag === "canvas").length, "the screen's canvas is not printed").toBe(0);
		expectStack(await shot(r, "print", clipOf(v.host)), "the print", { page: LIGHT.bg, text: LIGHT.ink, run: s.length });
		await r.page.emulateMedia({ media: "screen" });
		const back = await call(r.page, "printOff") as Rendered;
		expect(expectUnder(back, "after the print").map(u => u.after), "the screen's canvas has its box again").toEqual(["canvas.handwriting-embed-ink"]);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("snip: a snip draws a picture behind the text faded, and the ink over it", async () => {
	const r = await open();
	try {
		const s = await stage(r);
		expectBehind(s.f, "in the editor");
		await call(r.page, "tool", "lasso");
		expect(await call(r.page, "pick", [s.stroke], [A]), "premise: the picture and the stroke are picked").toEqual({ strokes: [s.stroke], images: [A] });
		const snip = await call(r.page, "snip");
		expect(snip.ok, "premise: the snip was made").toBe(true);
		const bytes = Uint8Array.from(atob(snip.png as string), ch => ch.charCodeAt(0));
		if (OUT) writeFileSync(`${OUT}/snip.png`, bytes);
		const png = decodePng(bytes);
		const page = at(png, 1, 1);
		expectStack(png, "the snip", { page, run: s.length });
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("mobile: a phone or tablet export hands on the picture faded under the text and the ink over both", async () => {
	const r = await open();
	try {
		const s = await stage(r);
		expectBehind(s.f, "in the editor");
		await r.page.setViewportSize(TALL);
		expect(await call(r.page, "armMobile"), "premise: the phone and tablet export is armed").toBe(true);
		await call(r.page, "render", "pdf", { ...HOST, cls: "theme-light" });
		const ZOOM = 0.8, before = await call(r.page, "swaps") as number;
		const v = await call(r.page, "zoomExport", ZOOM) as Rendered;
		log("mobile", v);
		const built = await call(r.page, "swaps") as number;
		expect(built - before, "the export built its ink once for the zoom").toBe(1);
		await call(r.page, "settle", 30);
		expect(await call(r.page, "swaps"), "and did not build it again").toBe(built);
		const under = expectUnder(v, "the export");
		expect(under.every(u => u.after!.startsWith("svg.")), "each box follows a print layer or strip").toBe(true);
		const html = await call(r.page, "phoneString") as string;
		const second = await (await browser!.newContext({ viewport: TALL, deviceScaleFactor: 1, javaScriptEnabled: false })).newPage();
		try {
			await second.setContent(html);
			const shotBytes = await second.screenshot();
			if (OUT) writeFileSync(`${OUT}/mobile.png`, shotBytes);
			expectStack(decodePng(shotBytes), "the handed-on page", { page: LIGHT.bg, text: LIGHT.ink, run: s.length, scale: ZOOM });
		} finally { await second.context().close(); }
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("reading: Reading view draws the picture faded under the text and the ink over both", async () => {
	const r = await open();
	try {
		const s = await stage(r);
		expectBehind(s.f, "in the editor");
		await r.page.setViewportSize(TALL);
		const v = await call(r.page, "render", "reading", HOST) as Rendered;
		log("reading", v);
		expect(expectUnder(v, "Reading view").map(u => ({ after: u.after, in: u.in })), "one box, after the view's ink canvas, in the view").toEqual([{ after: "canvas.handwriting-embed-ink", in: "root" }]);
		expectStack(await shot(r, "reading", clipOf(v.host)), "Reading view", { page: LIGHT.bg, text: LIGHT.ink, run: s.length });
		await call(r.page, "pick", [], [A]);
		await call(r.page, "command", "picture-in-front-of-text", true);
		let now = v;
		for (let i = 0; i < 90; i++) { await call(r.page, "frame"); now = await call(r.page, "rendered") as Rendered; if (!now.under.length) break; }
		expect(now.under, "with the picture in front the view holds no box under its text").toEqual([]);
		const front = await shot(r, "reading-front", clipOf(v.host));
		expect(paintedBox(front, RED, 10).n, "and the picture is drawn at full strength").toBeGreaterThan(8000);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("note embed: a note embedded in another draws the picture faded under the text and the ink over both", async () => {
	const r = await open();
	try {
		const s = await stage(r);
		expectBehind(s.f, "in the editor");
		await r.page.setViewportSize(TALL);
		const v = await call(r.page, "render", "embed", HOST) as Rendered;
		log("embed", v);
		expect(expectUnder(v, "the embed").map(u => ({ after: u.after, in: u.in })), "one box, after the embed's ink canvas, in the embed's content box").toEqual([{ after: "canvas.handwriting-embed-ink", in: "markdown-embed-content" }]);
		expectStack(await shot(r, "embed", clipOf(v.host)), "the embed", { page: LIGHT.bg, text: LIGHT.ink, run: s.length });
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

function expectInkOnly(made: { path: string; text: string }[], label: string) {
	expect(made.length, `${label}: one file was written`).toBe(1);
	const svg = made[0]!.text;
	expect(made[0]!.path.endsWith(".svg") && svg.includes("<svg"), `${label}: it is an SVG`).toBe(true);
	expect((svg.match(/<path/g) ?? []).length, `${label}: it holds the handwriting`).toBeGreaterThanOrEqual(1);
	expect({ image: /<image/i.test(svg), bytes: /data:image|blob:/i.test(svg), id: svg.includes(A) }, `${label}: it holds no picture`).toEqual({ image: false, bytes: false, id: false });
}

it("manual SVG: the SVG export of the ink holds the handwriting only, with a picture behind the text on the note", async () => {
	const r = await open();
	try {
		const s = await stage(r);
		expectBehind(s.f, "in the editor");
		const out = await call(r.page, "exportSvg");
		expect(out.offered, "premise: the command is offered").toBe(true);
		expectInkOnly(out.made, "the export");
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("automatic SVG: the automatic SVG copy of the ink holds the handwriting only, with a picture behind the text on the note", async () => {
	const r = await open();
	try {
		const s = await stage(r);
		expectBehind(s.f, "in the editor");
		const out = await call(r.page, "autoSvg");
		expectInkOnly(out.made, "the copy");
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

function decodeBound(w: number, h: number, zoom: number, dpr: number) {
	const width = Math.max(1, Math.floor(w * zoom * dpr)), height = Math.max(1, Math.floor(h * zoom * dpr));
	const scale = Math.min(1, 8192 / Math.max(width, height), Math.sqrt(12_000_000 / (width * height)));
	return { w: Math.max(1, Math.floor(width * scale)), h: Math.max(1, Math.floor(height * scale)) };
}
type Source = { behind: boolean; img: { w: number; h: number } | null; canvas: { w: number; h: number } | null; box: { w: number; h: number }; cssScale: number; dpr: number };
const FILE = { fw: 6000, fh: 4000 };
const behindSource = async (r: Rig) => (await call(r.page, "sources") as Source[]).find(s => s.behind);
const within = (s: Source | undefined) => {
	if (!s?.img) return false;
	const need = decodeBound(s.box.w, s.box.h, s.cssScale, s.dpr);
	return s.img.w <= 2 * need.w && s.img.h <= 2 * need.h && s.img.w >= need.w && s.img.h >= need.h;
};
function expectBounded(s: Source | undefined, label: string) {
	expect(!!(s?.behind && s.img), `${label}: premise: the picture behind the text shows an img`).toBe(true);
	const need = decodeBound(s!.box.w, s!.box.h, s!.cssScale, s!.dpr), img = s!.img!;
	expect({ w: img.w <= 2 * need.w, h: img.h <= 2 * need.h }, `${label}: the img's source, ${img.w} by ${img.h} px, is on each side at most twice the ${need.w} by ${need.h} px its box asks for`).toEqual({ w: true, h: true });
	expect({ w: img.w >= need.w, h: img.h >= need.h }, `${label}: and not under it, so the picture is not soft`).toEqual({ w: true, h: true });
	return need;
}

it("bounded decode, editor: a picture behind the text whose file is 6000 by 4000 px, in a small box, is drawn from a source no larger than its box asks, at rest and after a zoom", async () => {
	const r = await open();
	try {
		const w = await call(r.page, "world", { x: 240, y: 250 }) as Pt;
		const f = await call(r.page, "bigPicture", { id: A, x: w.x, y: w.y, w: 150, h: 100, color: "#ff0000", z: -1, ...FILE }) as Frame;
		expectBehind(f, "at rest");
		const rest = await behindSource(r);
		log("bounded-editor-rest", rest);
		const need0 = expectBounded(rest, "at rest");
		const sizes = new Set<string>([`${rest!.img!.w}x${rest!.img!.h}`]);
		await call(r.page, "touch", "pointerdown", 711, 280, 300, true);
		await call(r.page, "touch", "pointerdown", 712, 360, 300, false);
		let spread = 80;
		for (let i = 0; i < 12; i++) {
			spread = 80 + 5 * (i + 1);
			await call(r.page, "touch", "pointermove", 711, 320 - spread / 2, 300, true);
			await call(r.page, "touch", "pointermove", 712, 320 + spread / 2, 300, false);
			await call(r.page, "frame");
			await call(r.page, "frame");
			const s = await behindSource(r);
			if (s?.img) sizes.add(`${s.img.w}x${s.img.h}`);
		}
		await call(r.page, "touch", "pointerup", 711, 320 - spread / 2, 300, true);
		await call(r.page, "touch", "pointerup", 712, 320 + spread / 2, 300, false);
		let zoomed: Source | undefined;
		for (let i = 0; i < 360; i++) {
			await call(r.page, "frame");
			zoomed = await behindSource(r);
			if (zoomed?.img) sizes.add(`${zoomed.img.w}x${zoomed.img.h}`);
			if (i >= 120 && within(zoomed)) break;
		}
		log("bounded-editor-zoomed", { zoomed, sizes: [...sizes] });
		const need1 = decodeBound(zoomed!.box.w, zoomed!.box.h, zoomed!.cssScale, zoomed!.dpr);
		expect(need1.w, "premise: the pinch zoomed the picture in").toBeGreaterThan(need0.w * 1.2);
		expectBounded(zoomed, "after the zoom");
		const cost: unknown[] = [];
		for (const noisy of [false, true]) for (const [bw, bh] of [[150, 100], [1200, 800]]) for (let i = 0; i < 3; i++) {
			cost.push({ noisy, box: `${bw}x${bh}`, ...(await call(r.page, "decodeCost", FILE.fw, FILE.fh, bw, bh, noisy)) });
		}
		log("bounded-editor-cost", cost);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 240_000);

it("bounded decode, return from 4x: straight from 4x to 1x, no frame shows a source over the 4x bound or the whole file, and the picture settles to the 1x source", async () => {
	const r = await open();
	try {
		const w = await call(r.page, "world", { x: 300, y: 220 }) as Pt;
		const f = await call(r.page, "bigPicture", { id: A, x: w.x, y: w.y, w: 150, h: 100, color: "#ff0000", z: -1, ...FILE }) as Frame;
		expectBehind(f, "at rest");
		const a0 = await record(r, A);
		for (const how of ["reset", "zoom by a quarter"]) {
			const c = await call(r.page, "returnFrom4x", how, 120) as { up: boolean; down: boolean; before: Source | null; frames: (Source | null)[] };
			log("bounded-return", { how, up: c.up, down: c.down, before: c.before, frames: c.frames.map(s => s?.img ? `${s.cssScale}:${s.img.w}x${s.img.h}` : "none") });
			expect({ up: !!c.up, down: !!c.down, zoom: c.before?.cssScale }, `${how}: premise: the note went to 4x and came back`).toEqual({ up: true, down: true, zoom: 4 });
			const at4 = expectBounded(c.before!, `${how}: at 4x`);
			expect(c.frames.filter(s => !s?.img).length, `${how}: no frame after the return is without the picture`).toBe(0);
			const over = c.frames.filter(s => s!.img!.w > 2 * at4.w || s!.img!.h > 2 * at4.h || (s!.img!.w >= FILE.fw && s!.img!.h >= FILE.fh));
			expect(over, `${how}: every frame after the return shows a source within the 4x bound, ${2 * at4.w} by ${2 * at4.h} px, and none is the whole file`).toEqual([]);
			expect(c.frames.every(s => s!.cssScale === 1 && s!.box.w === 150 && s!.box.h === 100), `${how}: every frame is at 1x, in the picture's own box`).toBe(true);
			expectBounded(c.frames.at(-1)!, `${how}: settled at 1x`);
		}
		expect(await record(r, A), "the picture's record is the one it had").toEqual(a0);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 180_000);

it("bounded decode, Reading view: a picture behind the text whose file is 6000 by 4000 px, in a small box, is shown from a source no larger than its box asks", async () => {
	const r = await open();
	try {
		const l2 = await call(r.page, "lineRect", 2) as R, l3 = await call(r.page, "lineRect", 3) as R, l4 = await call(r.page, "lineRect", 4) as R;
		const w = await call(r.page, "world", { x: l2.left + 40, y: l2.top }) as Pt;
		const f = await call(r.page, "bigPicture", { id: A, x: w.x, y: w.y, w: 150, h: l4.bottom - l2.top, color: "#ff0000", z: -1, ...FILE }) as Frame;
		expectBehind(f, "in the editor");
		const y = (l3.top + l3.bottom) / 2;
		await draw(r, lineOf({ x: f.rect.left + 20, y }, { x: f.rect.right - 20, y }));
		await r.page.setViewportSize(TALL);
		const v = await call(r.page, "render", "reading", HOST) as Rendered;
		expectUnder(v, "Reading view");
		const shown = await call(r.page, "renderedSources") as { w: number; h: number; scheme: string; box: { w: number; h: number }; dpr: number }[];
		log("bounded-reading", shown);
		expect(shown.length, "premise: one picture under the text").toBe(1);
		const s = shown[0]!, need = decodeBound(s.box.w, s.box.h, 1, s.dpr);
		expect(s.w > 0 && s.h > 0, "premise: the source was read").toBe(true);
		expect({ w: s.w <= 2 * need.w, h: s.h <= 2 * need.h }, `the svg image's source, ${s.w} by ${s.h} px, is on each side at most twice the ${need.w} by ${need.h} px its box asks for`).toEqual({ w: true, h: true });
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);

it("undo and redo: Send image behind text and Bring image in front of text are one step each, and behind then front saves the bytes the note started with", async () => {
	const r = await open();
	try {
		const l2 = await call(r.page, "lineRect", 2) as R, l4 = await call(r.page, "lineRect", 4) as R, l8 = await call(r.page, "lineRect", 8) as R;
		const w = await call(r.page, "world", { x: l2.left + 40, y: l2.top }) as Pt, w8 = await call(r.page, "world", { x: l8.left + 40, y: l8.top }) as Pt;
		await picture(r, A, { x: w.x, y: w.y, w: 300, h: l4.bottom - l2.top }, "#ff0000", 0);
		await picture(r, F, { x: w8.x, y: w8.y, w: 300, h: 48 }, "#00a000", 0);
		const l11 = await call(r.page, "lineRect", 11) as R, y = (l11.top + l11.bottom) / 2;
		await draw(r, lineOf({ x: l11.left + 100, y }, { x: l11.left + 300, y: y + 10 }));
		const strokes = await call(r.page, "strokesJson") as string;
		expect(JSON.parse(strokes).length, "premise: the stroke landed").toBe(1);
		const a0 = await record(r, A), f0 = await record(r, F);
		const start = (await call(r.page, "saved")).raw as string;
		const BEHIND = "picture-behind-text", FRONT = "picture-in-front-of-text";
		const side = async () => { const fr = await frameOf(r, A); return { z: (await record(r, A)).z, behind: fr?.behind, inInkLayer: fr?.inInkLayer }; };
		const behind = { z: -1 - a0.z, behind: true, inInkLayer: false }, front = { z: a0.z, behind: false, inInkLayer: true };
		const run = async (id: string) => {
			await call(r.page, "pick", [], [A]);
			expect((await call(r.page, "command", id, true)).offered, `premise: ${id} is offered`).toBe(true);
			await call(r.page, "settle", 12);
		};

		await run(BEHIND);
		expect(await side(), "premise: Send image behind text put the picture behind").toEqual(behind);
		expect(await call(r.page, "undo"), "Undo ran").toBe(true);
		expect(await side(), "one Undo of Send image behind text brings the picture back in front").toEqual(front);
		expect(await call(r.page, "strokesJson"), "and leaves the stroke drawn before it").toBe(strokes);
		expect(await call(r.page, "redo"), "Redo ran").toBe(true);
		expect(await side(), "one Redo puts it behind again").toEqual(behind);

		await run(FRONT);
		expect(await side(), "premise: Bring image in front of text brought the picture back").toEqual(front);
		expect(await call(r.page, "undo"), "Undo ran").toBe(true);
		expect(await side(), "one Undo of Bring image in front of text puts the picture behind again").toEqual(behind);
		expect(await call(r.page, "strokesJson"), "and leaves the stroke drawn before it").toBe(strokes);
		expect(await call(r.page, "redo"), "Redo ran").toBe(true);
		expect(await side(), "one Redo brings it in front again").toEqual(front);

		expect(await record(r, A), "the picture's record is the one it had").toEqual(a0);
		expect(await record(r, F), "the other picture's record is the same").toEqual(f0);
		expect(await call(r.page, "strokesJson"), "no stroke changed").toBe(strokes);
		expect((await call(r.page, "saved")).raw, "behind, then in front: the note saves the bytes it started with").toBe(start);
		expect(r.errors, "no page errors").toEqual([]);
	} finally { await close(r); }
}, 120_000);
