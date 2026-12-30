import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import { decodePng } from "./pngInk";

declare const process: { env: Record<string, string | undefined> };

const DSF = 2, PAGE_GREY = 255, RULE_GREY = 0x77, BAND_CUT = 0.1, WIN = { w: 900, h: 700 };
const K_HI = 8, K_LO = 6, STRIP_DEV = 24, SOLID = 0.97;
const STEPS = Math.max(2, Number(process.env.HW_ZPF_STEPS ?? "40"));
const OUT = process.env.HW_ZPF_OUT ?? "";
const OBSIDIAN_CAMERA_CSS = readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8");
let realBrowser: Browser, script: string;

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./noteViewportCameraPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
	});
	script = b.outputFiles[0]!.text;
	realBrowser = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${DSF}`, `--window-size=${WIN.w},${WIN.h}`] });
}, 180_000);

afterAll(async () => { await realBrowser?.close(); });

async function open(): Promise<{ p: Page; close: () => Promise<void> }> {
	const ctx = await realBrowser.newContext({ viewport: null });
	const p = await ctx.newPage();
	return { p, close: () => ctx.close() };
}

async function mount(p: Page, zoom: number) {
	await p.setContent(`<!doctype html><body class="handwriting-paper-grid" style="margin:0; background:#ffffff; --background-modifier-border:#777777"></body>`);
	await p.addStyleTag({ content: `${css}\n${OBSIDIAN_CAMERA_CSS}\n.handwriting-page-guides { visibility: hidden !important; }` });
	await p.addScriptTag({ content: script });
	await p.evaluate(async zoom => {
		const fx = (window as any).viewportFixture;
		await fx.setup("paper", "far", 1, 1, "x");
		const content = document.querySelector(".cm-content") as HTMLElement;
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		content.parentElement!.insertBefore(sizer, content); sizer.appendChild(container); container.appendChild(content);
		await fx.settle();
		await (window as any).edgeAudit.commit("paper", zoom);
		(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
		await fx.settle();
	}, zoom);
}

async function pinchStart(p: Page, cx: number, cy: number, spread = 200) {
	await p.evaluate(({ cx, cy, spread }) => {
		const send = (type: string, pid: number, x: number, y: number) => {
			const target = document.elementFromPoint(x, y);
			if (!target) throw new Error(`pinch point (${x},${y}) outside the page`);
			target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: pid, isPrimary: pid === 701, clientX: x, clientY: y, buttons: 1, width: 8, height: 8 }));
		};
		send("pointerdown", 701, cx - spread / 2, cy);
		send("pointerdown", 702, cx + spread / 2, cy);
		(window as any).__staged = { cx, cy, dx: 0, dy: 0, ratio: 1, half0: spread / 2, send };
	}, { cx, cy, spread });
}

async function pinchStage(p: Page, to: number, steps = 12, dx = 0, dy = 0) {
	await p.evaluate(async ({ to, steps, dx, dy }) => {
		const st = (window as any).__staged;
		const raf = () => new Promise<void>(r => requestAnimationFrame(() => r()));
		const from = st.ratio, fx = st.dx, fy = st.dy;
		for (let i = 1; i <= steps; i++) {
			const ratio = from * (to / from) ** (i / steps), half = st.half0 * ratio, ox = fx + (dx * i) / steps, oy = fy + (dy * i) / steps;
			st.send("pointermove", 701, st.cx + ox - half, st.cy + oy);
			st.send("pointermove", 702, st.cx + ox + half, st.cy + oy);
			await raf();
		}
		st.ratio = to; st.dx = fx + dx; st.dy = fy + dy;
	}, { to, steps, dx, dy });
}

async function installOracle(p: Page) {
	await p.evaluate(() => {
		const o = (window as any).viewportFixture.overlay("paper");
		const real = o.movePreviewPaper;
		const fold = (v: number, pitch: number) => {
			if (!Number.isFinite(v)) return 0;
			if (!Number.isFinite(pitch) || pitch <= 0) return Math.round(v * 64) / 64;
			const r = v % pitch, folded = r < 0 ? r + pitch : r + 0, snapped = Math.round(folded * 64) / 64;
			return snapped >= pitch ? 0 : snapped;
		};
		const frac = (v: number) => (!Number.isFinite(v) || Math.abs(v - Math.round(v)) < 1e-6 ? 0 : v - Math.floor(v));
		const log: { k: number; same: boolean; got: string; want: string }[] = [];
		o.movePreviewPaper = function (this: any, x: number, y: number) {
			real.call(this, x, y);
			const box = this.previewPaperBox, pitch = this.previewPaperPitch, kd = this.cssScale * (this.dpr || 1);
			if (!this.previewPaperEl || !box || !(pitch > 0) || !(Number.isFinite(kd) && kd > 0)) return;
			const margin = (Math.ceil(pitch * kd - 1e-6) + 1) / kd;
			const inset = `${box.top - margin}px ${box.right - margin}px ${box.bottom - margin}px ${box.left - margin}px`;
			const fx = frac(this.previewPaperPhaseX * kd), fy = frac(this.previewPaperPhaseY * kd);
			const tx = (Math.round(fold(x - this.paperScrollLeft + margin, pitch) * kd + fx) - fx) / kd;
			const ty = (Math.round(fold(y - this.paperScrollTop + margin, pitch) * kd + fy) - fy) / kd;
			const want = `${inset}|translate(${tx}px, ${ty}px)`, got = `${this.previewPaperInset}|${this.previewPaperTransform}`;
			log.push({ k: this.cssScale, same: want === got, got, want });
		};
		(window as any).__oracle = log;
	});
}
type OracleRow = { k: number; same: boolean; got: string; want: string };
const oracleLog = (p: Page): Promise<OracleRow[]> => p.evaluate(() => (window as any).__oracle);

const domRead = (p: Page) => p.evaluate(() => {
	const o = (window as any).viewportFixture.overlay("paper");
	const ed = document.querySelector(".cm-editor") as HTMLElement, sc = document.querySelector(".cm-scroller") as HTMLElement;
	const line = (document.querySelector(".cm-line") as HTMLElement).getBoundingClientRect(), r = sc.getBoundingClientRect(), es = getComputedStyle(ed);
	return {
		k: o.cssScale as number, dpr: devicePixelRatio, pitch: o.previewPaperPitch as number, rule: Number.parseFloat(es.getPropertyValue("--handwriting-paper-rule")),
		editorPitch: Number.parseFloat(es.getPropertyValue("--handwriting-paper-pitch")), textX: line.left, textY: line.top,
		present: !!ed.querySelector(":scope > .handwriting-paper-preview"), previewing: !!o.pinchPreview, inset: o.previewPaperInset as string, transform: o.previewPaperTransform as string,
		sc: { l: r.left, t: r.top, r: r.right, b: r.bottom },
	};
});
type Dom = Awaited<ReturnType<typeof domRead>>;

const contrast = (r: number, g: number, b: number) => Math.max(0, Math.min(1, (PAGE_GREY - (r + g + b) / 3) / (PAGE_GREY - RULE_GREY)));
const median = (xs: number[]) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : Number.NaN; };
type Shot = ReturnType<typeof decodePng>;

function profile(d: Shot, axis: "x" | "y", at: number): number[] {
	const n = axis === "y" ? d.height : d.width, out: number[] = [];
	for (let i = 0; i < n; i++) {
		const vals: number[] = [];
		for (let j = at; j < at + STRIP_DEV; j++) { const q = (axis === "y" ? i * d.width + j : j * d.width + i) * d.channels; vals.push(contrast(d.px[q]!, d.px[q + 1]!, d.px[q + 2]!)); }
		out.push(median(vals));
	}
	return out;
}

function bandsOf(prof: number[]) {
	const bands: { centre: number; peak: number; mass: number }[] = [];
	for (let i = 0; i < prof.length; i++) {
		if (prof[i]! <= BAND_CUT) continue;
		let j = i, peak = 0, mass = 0, moment = 0;
		while (j < prof.length && prof[j]! > BAND_CUT) { peak = Math.max(peak, prof[j]!); mass += prof[j]!; moment += prof[j]! * (j + 0.5); j++; }
		if (i > 0 && j < prof.length) bands.push({ centre: moment / mass, peak, mass });
		i = j;
	}
	return bands;
}

function readAxis(prof: number[], startCss: number, text: number, k: number, pitch: number, rule: number) {
	const per = k * pitch, half = (k * rule) / 2, rules: { n: number; d: number; peak: number }[] = [], seen = new Set<number>(), faint: { c: number; peak: number }[] = [], off: { c: number; d: number }[] = [];
	let extras = 0, dupes = 0, gaps = 0;
	for (const b of bandsOf(prof)) {
		const c = startCss + b.centre / DSF, n = Math.round((c - text + half) / per), d = (c - (text + n * per - half)) * DSF;
		if (b.peak < SOLID) { faint.push({ c, peak: b.peak }); continue; }
		if (Math.abs(d) > (per * DSF) / 4) { extras++; off.push({ c, d }); continue; }
		if (seen.has(n)) dupes++;
		seen.add(n);
		rules.push({ n, d, peak: b.peak });
	}
	for (let n = Math.ceil((startCss - text + half) / per); text + n * per - half < startCss + prof.length / DSF; n++) {
		const at = (text + n * per - half - startCss) * DSF, reach = half * DSF + 2;
		if (at - reach > 0 && at + reach < prof.length && !seen.has(n)) gaps++;
	}
	return { rules, extras, dupes, gaps, faint, off };
}

function stripAt(clipStart: number, clipLen: number, frac: number, text: number, k: number, pitch: number, rule: number, len: number) {
	const per = k * pitch, half = (k * rule) / 2, want = clipStart + clipLen * frac;
	const mid = text + (Math.round((want - text + half) / per - 0.5) + 0.5) * per - half;
	return Math.max(0, Math.min(len - STRIP_DEV, Math.round((mid - clipStart) * DSF) - STRIP_DEV / 2));
}

function clipOf(dom: Dom) {
	const x = Math.ceil(Math.max(dom.sc.l, 0) + 4), y = Math.ceil(Math.max(dom.sc.t, 0) + 64);
	return { x, y, width: Math.floor(Math.min(dom.sc.r, WIN.w) - 20) - x, height: Math.floor(Math.min(dom.sc.b, WIN.h) - 20) - y };
}

const twoFrames = (p: Page) => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

it(`ZOOM-IN PAPER: pinching 800 to 600 percent in ${STEPS} steps, every grid rule within 0.5 device px of the text 9 reads in 10, none 0.75 or more`, async () => {
	const { p, close } = await open();
	const errors: string[] = [];
	p.on("pageerror", e => errors.push(String(e)));
	try {
		await mount(p, K_HI);
		await installOracle(p);
		const rest = await domRead(p);
		const origin = await p.evaluate(() => (window as any).viewportFixture.paperOrigin("paper"));
		const wrapDev = (v: number, per: number) => { const m = ((v % per) + per) % per; return Math.min(m, per - m) * DSF; };
		const restOff = { x: wrapDev(origin.x - rest.textX, rest.k * rest.editorPitch), y: wrapDev(origin.y - rest.textY, rest.k * rest.editorPitch) };
		expect(rest.dpr, "premise: the browser's device ratio is 2").toBe(DSF);
		expect(Math.abs(rest.k - K_HI), `premise: at rest at ${K_HI}`).toBeLessThan(1e-6);
		expect(rest.present, "premise: no preview paper at rest").toBe(false);
		expect(origin.source, "premise: the scroller paints the paper at rest").toBe("scroller");
		expect(Math.max(restOff.x, restOff.y), `premise: the rest paper sits on the text's line box within its half device px snap ${JSON.stringify(restOff)}`).toBeLessThanOrEqual(0.55);
		const c0 = clipOf(rest);
		await pinchStart(p, Math.round(c0.x + c0.width / 2), Math.round(c0.y + c0.height / 2));
		await pinchStage(p, 0.9, 6);
		await pinchStage(p, 1, 4);
		const reads: { i: number; k: number; stable: boolean; present: boolean; previewing: boolean; pitchOk: boolean; transform: string; inset: string; x: ReturnType<typeof readAxis>; y: ReturnType<typeof readAxis> }[] = [];
		for (let i = 0; i <= STEPS; i++) {
			if (i > 0) await pinchStage(p, (K_LO / K_HI) ** (i / STEPS), 1);
			await twoFrames(p);
			const a = await domRead(p), clip = clipOf(a);
			const d = decodePng(await p.screenshot({ clip }));
			const b = await domRead(p);
			const pitch = a.pitch, rule = a.rule;
			const yAt = stripAt(clip.x, clip.width, 0.3, a.textX, a.k, pitch, rule, d.width), xAt = stripAt(clip.y, clip.height, 0.5, a.textY, a.k, pitch, rule, d.height);
			reads.push({ i, k: a.k, stable: JSON.stringify(a) === JSON.stringify(b), present: a.present, previewing: a.previewing, pitchOk: a.pitch === a.editorPitch, transform: a.transform, inset: a.inset,
				x: readAxis(profile(d, "x", xAt), clip.x, a.textX, a.k, pitch, rule), y: readAxis(profile(d, "y", yAt), clip.y, a.textY, a.k, pitch, rule) });
		}
		const all = reads.flatMap(r => [...r.x.rules, ...r.y.rules]);
		const worst = Math.max(...all.map(r => Math.abs(r.d))), within = all.filter(r => Math.abs(r.d) <= 0.5).length;
		const axis = (key: "x" | "y") => { const v = reads.flatMap(r => r[key].rules); return { worst: Math.max(...v.map(r => Math.abs(r.d))), within: v.filter(r => Math.abs(r.d) <= 0.5).length, of: v.length }; };
		const oracle = await oracleLog(p);
		const summary = { steps: STEPS, reads: reads.length, rules: all.length, worst, within, fraction: within / all.length, x: axis("x"), y: axis("y"), restOff,
			faint: reads.reduce((s, r) => s + r.x.faint.length + r.y.faint.length, 0), kFirst: reads[0]!.k, kLast: reads[reads.length - 1]!.k, oracleCalls: oracle.length, oracleDiffer: oracle.filter(r => !r.same).length };
		// eslint-disable-next-line no-console
		console.log("ZOOM-IN PAPER " + JSON.stringify(summary));
		if (OUT) { mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, "zoom-in-paper.json"), JSON.stringify({ summary, rest, origin, reads }, null, 1)); }
		expect(errors, "no page errors").toEqual([]);
		for (const r of reads) {
			expect(r.present && r.previewing, `premise: read ${r.i} is a preview frame with the preview paper up`).toBe(true);
			expect(r.stable, `premise: read ${r.i}: nothing moved between the DOM read and the shot`).toBe(true);
			expect(r.pitchOk, `premise: read ${r.i}: the copy's pitch is the editor's`).toBe(true);
			expect(r.x.rules.length > 0 && r.y.rules.length > 0, `premise: read ${r.i} found rules on both axes`).toBe(true);
			expect([r.x.extras, r.x.dupes, r.x.gaps, r.y.extras, r.y.dupes, r.y.gaps], `reader: read ${r.i}: no band off the lattice, none twice, no rule missed (x then y)`).toEqual([0, 0, 0, 0, 0, 0]);
		}
		expect(Math.abs(reads[0]!.k / K_HI - 1), "premise: the first read is at 800 percent").toBeLessThan(0.01);
		expect(Math.abs(reads[reads.length - 1]!.k / K_LO - 1), "premise: the last read is at 600 percent").toBeLessThan(0.01);
		expect(reads.slice(1).every((r, j) => r.k < reads[j]!.k), "premise: the zoom falls on every step").toBe(true);
		expect.soft(worst, "the worst rule's painted centre against the text, device px").toBeLessThan(0.75);
		expect.soft(within / all.length, `rules within 0.5 device px of the text: ${within} of ${all.length}`).toBeGreaterThanOrEqual(0.9);
	} finally {
		await close();
	}
}, 240_000);

async function expectBaseForm(p: Page, label: string, pick: (k: number) => boolean) {
	const log = await oracleLog(p), picked = log.filter(r => pick(r.k));
	// eslint-disable-next-line no-console
	console.log(`ZOOM-PAPER BASE FORM ${label} ` + JSON.stringify({ calls: log.length, picked: picked.length, differ: log.filter(r => !r.same).slice(0, 3), distinct: new Set(picked.map(r => r.got)).size }));
	expect(picked.length, `premise: ${label}: preview paper moves were logged`).toBeGreaterThan(0);
	expect(new Set(picked.map(r => r.got)).size, `premise: ${label}: the paper moved between frames`).toBeGreaterThan(1);
	expect(log.every(r => r.k <= 1 + 1e-9), `premise: ${label}: no frame above 100 percent`).toBe(true);
	expect(log.filter(r => !r.same), `${label}: inset and transform byte-equal to the 1.5.5 formula on every frame`).toEqual([]);
}

it("AT 100 PERCENT: a drag at the held spread writes the 1.5.5 inset and transform, byte for byte", async () => {
	const { p, close } = await open();
	try {
		await mount(p, 1);
		await installOracle(p);
		const c = clipOf(await domRead(p));
		await pinchStart(p, Math.round(c.x + c.width / 2), Math.round(c.y + c.height / 2));
		await pinchStage(p, 0.9, 6);
		await pinchStage(p, 1, 4);
		await pinchStage(p, 1, 8, 37, 23);
		await expectBaseForm(p, "at 100", k => Math.abs(k - 1) <= 1e-9);
	} finally {
		await close();
	}
});

it("BELOW 100 PERCENT: a pinch from 100 to 50 writes the 1.5.5 inset and transform, byte for byte", async () => {
	const { p, close } = await open();
	try {
		await mount(p, 1);
		await installOracle(p);
		const c = clipOf(await domRead(p));
		await pinchStart(p, Math.round(c.x + c.width / 2), Math.round(c.y + c.height / 2));
		await pinchStage(p, 0.5, 12);
		await expectBaseForm(p, "below 100", k => k < 1 - 1e-9);
	} finally {
		await close();
	}
});
