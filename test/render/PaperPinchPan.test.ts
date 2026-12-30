import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import { decodePng } from "./pngInk";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { MAX_PINCH_SCALE } from "../../src/inline/PinchScale";

let realBrowser: Browser, script: string;
const OBSIDIAN_CAMERA_CSS = readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8");
const DSF = 2, TOL_DEV = 2, PAN_CLEAR_DEV = 4;
const TOL_PREVIEW_DEV = TOL_DEV + 0.5;
const PAGE_GREY = 255, RULE_GREY = 0x77;

declare const process: { env: Record<string, string | undefined> };

const PLANTS: { env: string; file: RegExp; from: string; to: string }[] = [
	{ env: "HW_PAPER_PAN_PLANT_OLD_ORIGIN", file: /src[\\/]inline[\\/]InkOverlayPinch\.ts$/, from: "return anchorTop(this.view, this.contentStyle?.paddingTop, this.cssScale) - this.panY();", to: "return this.view.documentTop - this.panY();" },
	{ env: "HW_PAPER_PAN_PLANT_NO_PAN", file: /src[\\/]inline[\\/]InkOverlayPaperPinch\.ts$/, from: "const x = (this.panX() + this.paperColumnDrift) * s - (carry?.x ?? 0), y = this.panY() * s + this.paperRewrapY - (carry?.y ?? 0);", to: "const x = this.paperColumnDrift * s - (carry?.x ?? 0), y = this.paperRewrapY - (carry?.y ?? 0);" },
	{ env: "HW_PAPER_PAN_PLANT_NO_WRAP", file: /src[\\/]inline[\\/]PaperPan\.ts$/, from: "\tif (!Number.isFinite(pitch) || pitch <= 0) return Math.round(v * 64) / 64;", to: "\treturn Math.round(v * 64) / 64;" },
	{ env: "HW_PAPER_PAN_PLANT_NO_DRIFT", file: /src[\\/]inline[\\/]InkOverlayPanSettle\.ts$/, from: "const drift = columnLocal === null || a.columnLocal === null ? 0 : (columnLocal - a.columnLocal + (nativeLeft - a.scrollLeft) * outer) * next;", to: "const drift = 0;" },
	{ env: "HW_PAPER_PAN_PLANT_SNAP_TWICE", file: /src[\\/]inline[\\/]InkOverlayPaperPinch\.ts$/, from: "\t\tconst carry = this.pinchPreview ? this.paperSnapResidual : null;\n", to: "\t\tconst carry = this.pinchPreview ? this.paperSnapResidual : { x: -this.paperSnapResidual.x, y: -this.paperSnapResidual.y };\n" },
	{ env: "HW_PAPER_PAN_PLANT_PAN_LEFT", file: /src[\\/]inline[\\/]InkOverlayZoomApi\.ts$/, from: "this.setViewportScroll(target.left, target.top);", to: "this.setViewportScroll(target.left, Math.max(0, target.top - 3));" },
];

beforeAll(async () => {
	const active = PLANTS.filter(pl => process.env[pl.env]);
	let planted = 0;
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./noteViewportCameraPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
		plugins: active.length ? [{ name: "paper-pan-plants", setup(builder) {
			builder.onLoad({ filter: /src[\\/]inline[\\/](InkOverlay|InkOverlayPaperPinch|InkOverlayPanSettle|InkOverlayPinch|InkOverlayZoomApi|PaperPan)\.ts$/ }, args => {
				let text = readFileSync(args.path, "utf8").replace(/\r\n/g, "\n");
				for (const pl of active.filter(x => x.file.test(args.path))) {
					if (text.split(pl.from).length !== 2) throw new Error(`${pl.env}: anchor not found once`);
					text = text.replace(pl.from, pl.to);
					planted++;
				}
				return { loader: "ts", contents: text };
			});
		} }] : [],
	});
	if (planted !== active.length) throw new Error(`plants requested ${active.length}, applied ${planted}`);
	script = b.outputFiles[0]!.text;
	realBrowser = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${DSF}`, "--window-size=900,700"] });
}, 180_000);

afterAll(async () => { await realBrowser?.close(); });

async function realPage(): Promise<Page> {
	const ctx = await realBrowser.newContext({ viewport: null });
	return ctx.newPage();
}

async function mountPaper(p: Page, kind: "lines" | "grid" | "dots" = "lines", doc = "x", readable = false, ink = "far", note: "lines" | "grid" | "dots" | "" = "") {
	await p.setContent(`<!doctype html><body class="handwriting-paper-${kind}" style="margin:0; background:#ffffff; --background-modifier-border:#777777"></body>`);
	await p.addStyleTag({ content: pageCss() + OBSIDIAN_CAMERA_CSS });
	await p.addStyleTag({ content: ".handwriting-page-guides { visibility: hidden !important; }" });
	if (readable) {
		await p.addStyleTag({ content: `${REAL_OBSIDIAN_CSS}\nbody { --file-line-width: 320px; }` });
		await p.evaluate(() => {
			new MutationObserver(recs => { for (const r of recs) r.addedNodes.forEach(n => { if (n instanceof HTMLElement && n.classList.contains("camera-proof")) n.classList.add("mod-cm6", "is-readable-line-width"); }); })
				.observe(document.body, { childList: true });
		});
	}
	await p.addScriptTag({ content: script });
	await p.evaluate(async ({ doc, ink }) => {
		await (window as any).viewportFixture.setup("paper", ink, 1, 1, doc);
		const content = document.querySelector(".cm-content") as HTMLElement;
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		content.parentElement!.insertBefore(sizer, content); sizer.appendChild(container); container.appendChild(content);
		await (window as any).viewportFixture.settle();
	}, { doc, ink });
	if (note) await p.evaluate(async note => {
		const host = document.querySelector('[data-rig="paper"]')!;
		const wrap = document.createElement("div"); wrap.dataset.handwritingPaper = note;
		host.before(wrap); wrap.appendChild(host);
		await (window as any).viewportFixture.settle();
	}, note);
}

async function deviceRowGreys(p: Page, clip: { x: number; y: number; width: number; height: number }): Promise<number[]> {
	const d = decodePng(await p.screenshot({ clip }));
	const rows: number[] = [];
	for (let row = 0; row < d.height; row++) {
		let sum = 0;
		for (let col = 0; col < d.width; col++) {
			const i = (row * d.width + col) * d.channels;
			sum += (d.px[i]! + d.px[i + 1]! + d.px[i + 2]!) / 3;
		}
		rows.push(sum / d.width);
	}
	return rows;
}

function ruleEnds(greys: number[]): number[] {
	const frac = greys.map(g => Math.max(0, Math.min(1, (PAGE_GREY - g) / (PAGE_GREY - RULE_GREY))));
	const ends: number[] = [];
	for (let i = 0; i < frac.length; i++) {
		if (frac[i]! <= 0.5) continue;
		let j = i;
		while (j + 1 < frac.length && frac[j + 1]! > 0.5) j++;
		ends.push(j + 1);
		i = j;
	}
	return ends;
}

const circ = (a: number, p: number) => { const r = ((a % p) + p) % p; return Math.min(r, p - r); };
function focalY(k: number, pitch: number, cy0 = 230): number {
	const pDev = pitch * k * DSF, off = (cy: number) => circ(cy * (k - 1) * DSF, pDev);
	if (!(pDev > 0) || off(cy0) >= 2 * PAN_CLEAR_DEV) return cy0;
	for (let cy = cy0 + 1; cy <= cy0 + Math.ceil(pitch * k); cy++) if (off(cy) >= pDev / 4) return cy;
	return cy0;
}

type Geo = { scrollerTop: number; scrollerLeft: number; scrollerHeight: number; lineTop: number; zoom: number; sizer: string; scrollTop: number; scrollLeft: number; vars: string; hostZoom: string; padTop: number; preview: boolean; pitch: number };

const readGeo = (p: Page): Promise<Geo> => p.evaluate(() => {
	const sc = document.querySelector(".cm-scroller") as HTMLElement, line = document.querySelector(".cm-line") as HTMLElement;
	const sizer = document.querySelector(".cm-sizer") as HTMLElement;
	const r = sc.getBoundingClientRect();
	return { scrollerTop: r.top, scrollerLeft: r.left, scrollerHeight: r.height, lineTop: line.getBoundingClientRect().top,
		zoom: (window as any).viewportFixture.snap("paper").state.zoom, sizer: sizer.style.transform, scrollTop: sc.scrollTop, scrollLeft: sc.scrollLeft,
		vars: ["--handwriting-paper-pitch", "--handwriting-paper-rule", "--handwriting-paper-phase"].map(k => getComputedStyle(sc).getPropertyValue(k).trim()).join("|"),
		hostZoom: getComputedStyle(document.querySelector(".cm-editor") as HTMLElement).zoom, padTop: Number.parseFloat(getComputedStyle(document.querySelector(".cm-content") as HTMLElement).paddingTop),
		preview: (window as any).viewportFixture.preview("paper") as boolean,
		pitch: Number.parseFloat(getComputedStyle(document.querySelector(".cm-editor") as HTMLElement).getPropertyValue("--handwriting-paper-pitch")) };
});

type PreviewPaperState = { present: boolean; all: number; previewing: boolean; tx: number; ty: number; marginX: number; marginY: number; pitch: number; panX: number; panY: number };
const previewPaper = (p: Page): Promise<PreviewPaperState> => p.evaluate(() => (window as any).viewportFixture.previewPaper("paper"));

async function expectFoldedPreview(p: Page, axis: "x" | "y", zoom: number) {
	const e = await previewPaper(p);
	expect(e.present && e.all === 1 && e.previewing, `premise: the live frame's paper is the one preview element ${JSON.stringify(e)}`).toBe(true);
	const t = axis === "x" ? e.tx : e.ty, margin = axis === "x" ? e.marginX : e.marginY, dev = 1 / (zoom * DSF);
	expect(t >= -dev - 1e-9 && t <= margin + 1e-9, `THE FOLD: the preview paper's ${axis} translate lies in [-1 device px, margin]: ${t} (margin ${margin}, pitch ${e.pitch})`).toBe(true);
}

const panY = (sizer: string) => { const m = /translate\(\s*(-?[\d.e+-]+)px\s*,\s*(-?[\d.e+-]+)px\s*\)/.exec(sizer); return m ? Number(m[2]) : 0; };

async function readLines(p: Page, label: string) {
	const before = await readGeo(p);
	const clip = { x: Math.round(before.scrollerLeft + 4), y: Math.round(before.scrollerTop), width: 8, height: Math.min(420, Math.max(80, Math.floor(before.scrollerHeight - 10))) };
	const pDev = before.pitch * before.zoom * DSF;
	const allEnds = ruleEnds(await deviceRowGreys(p, clip));
	const ends = allEnds.filter(e => allEnds.some(f => f !== e && Math.abs(Math.abs(f - e) - pDev) <= 2));
	const after = await readGeo(p);
	const originDev = (before.lineTop - clip.y) * DSF;
	const gaps = ends.slice(1).map((e, i) => e - ends[i]!);
	const measuredPitch = gaps.length ? gaps.slice().sort((a, b) => a - b)[Math.floor(gaps.length / 2)]! : Number.NaN;
	const offs = ends.map(e => circ(e - originDev, pDev));
	const panDev = panY(before.sizer) * before.zoom * DSF;
	return { label, geo: before, stable: JSON.stringify(before) === JSON.stringify(after), pDev, measuredPitch, originDev, ends: ends.slice(0, 6), off: offs.length ? Math.max(...offs.slice(0, 6)) : Number.NaN, panDev, panOffPitch: circ(panDev, pDev) };
}

async function pinchTo(p: Page, ratio: number, cx: number, cy: number, steps = 24, spread0 = 300) {
	await p.evaluate(async ({ ratio, cx, cy, steps, spread0 }) => {
		const send = (type: string, pid: number, x: number, y: number) => {
			const target = document.elementFromPoint(x, y);
			if (!target) throw new Error(`pinch point (${x},${y}) outside the page`);
			target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: pid, isPrimary: pid === 701, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, width: 8, height: 8 }));
		};
		const raf = () => new Promise<void>(r => requestAnimationFrame(() => r()));
		const spread = (i: number) => spread0 * ratio ** (i / (steps - 1));
		send("pointerdown", 701, cx - spread(0) / 2, cy);
		send("pointerdown", 702, cx + spread(0) / 2, cy);
		await raf();
		for (let i = 1; i < steps; i++) {
			send("pointermove", 701, cx - spread(i) / 2, cy);
			send("pointermove", 702, cx + spread(i) / 2, cy);
			await raf();
		}
		(window as any).__pinchEnd = { x1: cx - spread(steps - 1) / 2, x2: cx + spread(steps - 1) / 2, y: cy, send };
	}, { ratio, cx, cy, steps, spread0 });
}

async function release(p: Page) {
	await p.evaluate(async () => {
		const e = (window as any).__pinchEnd;
		e.send("pointerup", 701, e.x1, e.y);
		e.send("pointerup", 702, e.x2, e.y);
		await (window as any).viewportFixture.settle();
	});
}

it("LINES: on a live pinch frame the rules keep their place under the text, and again once the pinch settles", async () => {
	const p = await realPage();
	try {
		await mountPaper(p, "lines");
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			const sc = document.querySelector(".cm-scroller") as HTMLElement;
			sc.scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const rest = await readLines(p, "at rest before the pinch");
		expect(rest.geo.zoom, "premise: at 100 percent").toBeCloseTo(1, 6);
		expect(rest.ends.length, `premise: rules found at rest ${JSON.stringify(rest)}`).toBeGreaterThanOrEqual(4);
		expect(rest.off, `control, at rest: rule bottom edges vs the note origin, device rows ${JSON.stringify(rest)}`).toBeLessThanOrEqual(TOL_DEV);

		await pinchTo(p, 0.6, 300, 230);
		const live = await readLines(p, "live pinch frame");
		expect(live.geo.preview, "frame identity: the pinch preview is still live for this reading").toBe(true);
		expect(live.stable, `premise: the preview did not move while it was read ${JSON.stringify(live)}`).toBe(true);
		await expectFoldedPreview(p, "y", live.geo.zoom);
		expect(live.geo.zoom, `premise: the preview reached 60 percent ${JSON.stringify(live.geo)}`).toBeCloseTo(0.6, 2);
		expect(Math.abs(live.measuredPitch - live.pDev), `premise: the rules read at the page's pitch x z x dsf device rows ${JSON.stringify(live)}`).toBeLessThanOrEqual(1);
		expect(live.panOffPitch, `premise: the focal pan is not a whole number of pitches ${JSON.stringify(live)}`).toBeGreaterThanOrEqual(PAN_CLEAR_DEV);
		expect.soft(live.off, `LIVE PINCH: rule bottom edges vs the note origin, device rows (pan ${live.panDev.toFixed(1)} rows) ${JSON.stringify(live)}`).toBeLessThanOrEqual(TOL_PREVIEW_DEV);

		await release(p);
		const settled = await readLines(p, "after the settle");
		expect(settled.geo.preview, "frame identity: the preview has ended for the settled reading").toBe(false);
		expect.soft(settled.off, `SETTLED: rule bottom edges vs the note origin, device rows (standing pan ${settled.panDev.toFixed(1)} rows) ${JSON.stringify(settled)}`).toBeLessThanOrEqual(TOL_DEV);
		// eslint-disable-next-line no-console
		console.log("PAPER-PAN LINES", JSON.stringify({ rest, live, settled }));
	} finally {
		await p.close();
	}
});

it("LINES AT 600%: on a live pinch frame the rules keep their place under the text, and again once the pinch settles", async () => {
	expect(MAX_PINCH_SCALE, "premise: 600% is inside the real ceiling").toBeGreaterThanOrEqual(6);
	const p = await realPage();
	try {
		await mountPaper(p, "lines");
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			const sc = document.querySelector(".cm-scroller") as HTMLElement;
			sc.scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const rest = await readLines(p, "at rest before the pinch");
		expect(rest.geo.zoom, "premise: at 100 percent").toBeCloseTo(1, 6);
		expect(rest.ends.length, `premise: rules found at rest ${JSON.stringify(rest)}`).toBeGreaterThanOrEqual(4);
		expect(rest.off, `control, at rest: rule bottom edges vs the note origin, device rows ${JSON.stringify(rest)}`).toBeLessThanOrEqual(TOL_DEV);

		await pinchTo(p, 6, 300, focalY(6, rest.geo.pitch), 24, 60);
		const live = await readLines(p, "live pinch frame");
		expect(live.geo.preview, "frame identity: the pinch preview is still live for this reading").toBe(true);
		expect(live.stable, `premise: the preview did not move while it was read ${JSON.stringify(live)}`).toBe(true);
		expect(live.geo.zoom, `premise: the preview reached the new ceiling, not the old one ${JSON.stringify(live.geo)}`).toBeCloseTo(6, 2);
		expect(Math.abs(live.measuredPitch - live.pDev), `premise: the rules read at the page's pitch x z x dsf device rows ${JSON.stringify(live)}`).toBeLessThanOrEqual(1);
		expect(live.panOffPitch, `premise: the focal pan is not a whole number of pitches ${JSON.stringify(live)}`).toBeGreaterThanOrEqual(PAN_CLEAR_DEV);
		expect.soft(live.off, `LIVE PINCH AT 600%: rule bottom edges vs the note origin, device rows (pan ${live.panDev.toFixed(1)} rows) ${JSON.stringify(live)}`).toBeLessThanOrEqual(TOL_DEV);

		await release(p);
		const settled = await readLines(p, "after the settle");
		expect(settled.geo.preview, "frame identity: the preview has ended for the settled reading").toBe(false);
		expect(settled.geo.zoom, "premise: the settle actually committed the new ceiling").toBeCloseTo(6, 2);
		expect.soft(settled.off, `SETTLED AT 600%: rule bottom edges vs the note origin, device rows (standing pan ${settled.panDev.toFixed(1)} rows) ${JSON.stringify(settled)}`).toBeLessThanOrEqual(TOL_DEV);
		// eslint-disable-next-line no-console
		console.log("PAPER-PAN LINES-600", JSON.stringify({ rest, live, settled }));
	} finally {
		await p.close();
	}
});

type Axis = "x" | "y";
const AXES: readonly Axis[] = ["x", "y"];
const PATCH = { dx: 20, dy: 20, w: 200, h: 200 };
let shotCount = 0;

function bandCentres(profile: number[]): number[] {
	const lo = Math.min(...profile), hi = Math.max(...profile);
	if (hi - lo < 0.03) return [];
	const cut = lo + (hi - lo) / 4, out: number[] = [];
	for (let i = 0; i < profile.length; i++) {
		if (profile[i]! <= cut) continue;
		let j = i, w = 0, m = 0;
		while (j < profile.length && profile[j]! > cut) { const v = profile[j]! - cut; w += v; m += v * (j + 0.5); j++; }
		out.push(m / w);
		i = j;
	}
	return out;
}

const panXY = (sizer: string) => { const m = /translate\(\s*(-?[\d.e+-]+)px\s*,\s*(-?[\d.e+-]+)px\s*\)/.exec(sizer); return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: 0, y: 0 }; };

async function readPatch(p: Page, dots = false, patch = PATCH) {
	const g = () => p.evaluate(() => {
		const sc = document.querySelector(".cm-scroller") as HTMLElement, sizer = document.querySelector(".cm-sizer") as HTMLElement;
		const r = sc.getBoundingClientRect(), s = sizer.getBoundingClientRect();
		const line = (document.querySelector(".cm-line") as HTMLElement).getBoundingClientRect();
		return { scrollerLeft: r.left, scrollerTop: r.top, zoom: (window as any).viewportFixture.snap("paper").state.zoom as number, sizerLeft: s.left, sizerTop: s.top,
			lineLeft: line.left, lineTop: line.top, rule: Number.parseFloat(getComputedStyle(document.querySelector(".cm-editor") as HTMLElement).getPropertyValue("--handwriting-paper-rule")) || 1,
			pitch: Number.parseFloat(getComputedStyle(document.querySelector(".cm-editor") as HTMLElement).getPropertyValue("--handwriting-paper-pitch")),
			sizer: sizer.style.transform, scrollLeft: sc.scrollLeft, scrollTop: sc.scrollTop, preview: (window as any).viewportFixture.preview("paper") as boolean,
			vars: ["--handwriting-paper-pitch", "--handwriting-paper-rule", "--handwriting-paper-dot", "--handwriting-paper-phase"].map(k => getComputedStyle(sc).getPropertyValue(k).trim()).join("|") };
	});
	const before = await g();
	const clip = { x: Math.round(before.scrollerLeft + patch.dx), y: Math.round(before.scrollerTop + patch.dy), width: patch.w, height: patch.h };
	const shot = await p.screenshot({ clip });
	if (process.env.HW_PAPER_PAN_SHOTS) writeFileSync(`${process.env.HW_PAPER_PAN_SHOTS}-${++shotCount}.png`, shot);
	const d = decodePng(shot);
	const rows: number[] = new Array(d.height).fill(0), cols: number[] = new Array(d.width).fill(0);
	for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
		const i = (y * d.width + x) * d.channels;
		const f = Math.max(0, Math.min(1, (PAGE_GREY - (d.px[i]! + d.px[i + 1]! + d.px[i + 2]!) / 3) / (PAGE_GREY - RULE_GREY)));
		rows[y] = rows[y]! + f / d.width; cols[x] = cols[x]! + f / d.height;
	}
	const after = await g();
	const k = before.zoom, pitch = before.pitch;
	const centres: Record<Axis, number[]> = { x: bandCentres(cols), y: bandCentres(rows) };
	if (dots) {
		const f = new Float32Array(d.width * d.height);
		for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
			const i = (y * d.width + x) * d.channels;
			f[y * d.width + x] = Math.max(0, Math.min(1, (PAGE_GREY - (d.px[i]! + d.px[i + 1]! + d.px[i + 2]!) / 3) / (PAGE_GREY - RULE_GREY)));
		}
		const seen = new Uint8Array(f.length);
		centres.x = []; centres.y = [];
		for (let s = 0; s < f.length; s++) {
			if (seen[s] || f[s]! <= 0.25) continue;
			const stack = [s]; seen[s] = 1;
			let w = 0, mx = 0, my = 0, n = 0, edgeTouch = false;
			while (stack.length) {
				const c = stack.pop()!, cx = c % d.width, cy = (c - cx) / d.width;
				w += f[c]!; mx += f[c]! * (cx + 0.5); my += f[c]! * (cy + 0.5); n++;
				if (cx === 0 || cy === 0 || cx === d.width - 1 || cy === d.height - 1) edgeTouch = true;
				for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]] as const) {
					if (nx < 0 || ny < 0 || nx >= d.width || ny >= d.height) continue;
					const q = ny * d.width + nx;
					if (!seen[q] && f[q]! > 0.25) { seen[q] = 1; stack.push(q); }
				}
			}
			if (edgeTouch || n > 80) continue;
			centres.x.push(mx / w); centres.y.push(my / w);
		}
	}
	const pLattice = pitch * k * DSF;
	for (const a of ["x", "y"] as const) {
		const all = centres[a];
		centres[a] = all.filter(c => all.some(o => { const d = Math.abs(o - c); const n = Math.round(d / pLattice); return n >= 1 && Math.abs(d - n * pLattice) <= 2; }));
	}
	const edge: Record<Axis, number> = { x: (before.sizerLeft - clip.x) * DSF, y: (before.sizerTop - clip.y) * DSF };
	const rel = (a: Axis) => {
		const c = centres[a];
		if (!c.length) return Number.NaN;
		const ang = c.map(v => 2 * Math.PI * (((((v - edge[a]) / (k * DSF)) % pitch) + pitch) % pitch) / pitch);
		const m = Math.atan2(ang.reduce((s, v) => s + Math.sin(v), 0), ang.reduce((s, v) => s + Math.cos(v), 0));
		return (((m / (2 * Math.PI)) * pitch) + pitch) % pitch;
	};
	const tight = (a: Axis) => {
		const c = centres[a];
		if (!c.length) return 0;
		const ang = c.map(v => 2 * Math.PI * (((((v - edge[a]) / (k * DSF)) % pitch) + pitch) % pitch) / pitch);
		return Math.hypot(ang.reduce((s, v) => s + Math.sin(v), 0), ang.reduce((s, v) => s + Math.cos(v), 0)) / c.length;
	};
	const medianGap = (xs: number[]) => { const gs = xs.slice(1).map((v, i) => v - xs[i]!).sort((a, b) => a - b); return gs.length ? gs[Math.floor(gs.length / 2)]! : Number.NaN; };
	const pan = panXY(before.sizer);
	const pDevHere = pitch * k * DSF, ruleDev = before.rule * k * DSF;
	const anchor: Record<Axis, number> = { x: (before.lineLeft - clip.x) * DSF, y: (before.lineTop - clip.y) * DSF };
	const markOffset = dots ? pDevHere / 2 : -ruleDev / 2;
	const abs = (a: Axis) => centres[a].length ? Math.max(...centres[a].slice(0, 6).map(c => circ(c - (anchor[a] + markOffset), pDevHere))) : Number.NaN;
	return { geo: before, pitch, stable: JSON.stringify(before) === JSON.stringify(after), abs: { x: abs("x"), y: abs("y") } as Record<Axis, number>,
		centres: { x: centres.x.slice(0, 5).map(v => Math.round(v * 10) / 10), y: centres.y.slice(0, 5).map(v => Math.round(v * 10) / 10) },
		rel: { x: rel("x"), y: rel("y") } as Record<Axis, number>, tight: { x: tight("x"), y: tight("y") } as Record<Axis, number>, count: { x: centres.x.length, y: centres.y.length } as Record<Axis, number>, pitchDev: { x: medianGap(centres.x), y: medianGap(centres.y) } as Record<Axis, number>,
		pan: { x: pan.x * k * DSF, y: pan.y * k * DSF } as Record<Axis, number> };
}

const relOffDev = (a: number, b: number, k: number, pitch: number) => circ(a - b, pitch) * k * DSF;

async function bothAxesArm(kind: "grid" | "dots", scale = 1.5, spread0 = 300, patch = PATCH) {
	const p = await realPage();
	try {
		await mountPaper(p, kind);
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			const sc = document.querySelector(".cm-scroller") as HTMLElement;
			sc.scrollTop = 1200; sc.scrollLeft = 600;
			await (window as any).viewportFixture.settle();
		});
		const rest = await readPatch(p, kind === "dots", patch);
		expect(rest.geo.zoom, "premise: at 100 percent").toBeCloseTo(1, 6);
		expect(rest.geo.scrollLeft, `premise: the note scrolls sideways, so the x pan has a scroll to spend into ${JSON.stringify(rest.geo)}`).toBeGreaterThan(0);
		for (const a of AXES) {
			expect(rest.count[a], `premise: the ${kind} lattice is found on ${a} at rest ${JSON.stringify(rest)}`).toBeGreaterThanOrEqual(4);
			expect(rest.tight[a], `premise: the ${kind} ${a} positions form one lattice at the page's pitch x dsf at rest ${JSON.stringify(rest)}`).toBeGreaterThanOrEqual(0.9);
		}

		await pinchTo(p, scale, 320, focalY(scale, rest.pitch), 24, spread0);
		const live = await readPatch(p, kind === "dots", patch);
		const k = live.geo.zoom, pDev = live.pitch * k * DSF;
		expect(live.geo.preview, "frame identity: the pinch preview is still live for this reading").toBe(true);
		expect(live.stable, `premise: the preview did not move while it was read ${JSON.stringify(live.geo)}`).toBe(true);
		expect(k, `premise: the preview reached the target scale, not a lower ceiling ${JSON.stringify(live.geo)}`).toBeCloseTo(scale, 2);
		for (const a of AXES) {
			expect(live.count[a], `premise: the ${kind} lattice is found on ${a} on the live frame ${JSON.stringify(live)}`).toBeGreaterThanOrEqual(3);
			expect(live.tight[a], `premise: the ${kind} ${a} positions form one lattice at the page's pitch x z x dsf on the live frame ${JSON.stringify(live)}`).toBeGreaterThanOrEqual(0.9);
			expect(circ(live.pan[a], pDev), `premise: the ${a} pan is not a whole number of pitches ${JSON.stringify(live)}`).toBeGreaterThanOrEqual(PAN_CLEAR_DEV);
			expect.soft(relOffDev(live.rel[a], rest.rel[a], k, live.pitch), `LIVE PINCH ${kind} ${a}: the lattice against the text's box, device px from its at-rest place (pan ${live.pan[a].toFixed(1)} px); rest ${rest.rel[a].toFixed(3)} live ${live.rel[a].toFixed(3)} ${JSON.stringify(live)}`).toBeLessThanOrEqual(TOL_PREVIEW_DEV);
		}

		await release(p);
		const settled = await readPatch(p, kind === "dots", patch);
		expect(settled.geo.preview, "frame identity: the preview has ended for this reading").toBe(false);
		expect(settled.geo.zoom, "premise: the settle actually committed the target scale").toBeCloseTo(scale, 2);
		for (const a of AXES) {
			expect.soft(relOffDev(settled.rel[a], rest.rel[a], settled.geo.zoom, settled.pitch), `SETTLED ${kind} ${a}: the lattice against the text's box, device px from its at-rest place (standing pan ${settled.pan[a].toFixed(1)} px); rest ${rest.rel[a].toFixed(3)} settled ${settled.rel[a].toFixed(3)} ${JSON.stringify(settled)}`).toBeLessThanOrEqual(TOL_DEV);
		}
		// eslint-disable-next-line no-console
		console.log(`PAPER-PAN ${kind.toUpperCase()}`, JSON.stringify({ rest, live, settled }));
	} finally {
		await p.close();
	}
}

it("GRID: on a live pinch frame both rule directions keep their place under the text, and again once the pinch settles", () => bothAxesArm("grid"));

it("DOTS: on a live pinch frame the dots keep their place under the text on both axes, and again once the pinch settles", () => bothAxesArm("dots"));

it("GRID AT 600%: on a live pinch frame both rule directions keep their place under the text, and again once the pinch settles", () => {
	expect(MAX_PINCH_SCALE, "premise: 600% is inside the real ceiling").toBeGreaterThanOrEqual(6);
	return bothAxesArm("grid", 6, 60, { dx: 20, dy: 20, w: 600, h: 600 });
});

it("EMPTY NOTE: after a pinch settles the rules are still on the note origin, as on a note with text", async () => {
	const p = await realPage();
	try {
		await mountPaper(p, "lines", "");
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			const sc = document.querySelector(".cm-scroller") as HTMLElement;
			sc.scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const rest = await readLines(p, "empty note at rest");
		expect(rest.off, `control, at rest: rule bottom edges vs the note origin, device rows ${JSON.stringify(rest)}`).toBeLessThanOrEqual(TOL_DEV);
		await pinchTo(p, 0.6, 300, 230);
		const live = await readLines(p, "empty note, live pinch frame");
		expect(live.geo.preview, "frame identity: the pinch preview is still live for this reading").toBe(true);
		expect(live.geo.zoom, `premise: the preview reached 60 percent ${JSON.stringify(live.geo)}`).toBeCloseTo(0.6, 2);
		expect(live.panOffPitch, `premise: the focal pan is not a whole number of pitches ${JSON.stringify(live)}`).toBeGreaterThanOrEqual(PAN_CLEAR_DEV);
		expect.soft(live.off, `EMPTY NOTE LIVE PINCH: rule bottom edges vs the note origin, device rows (pan ${live.panDev.toFixed(1)} rows) ${JSON.stringify(live)}`).toBeLessThanOrEqual(TOL_PREVIEW_DEV);
		await release(p);
		const settled = await readLines(p, "empty note after the settle");
		expect(settled.geo.preview, "frame identity: the preview has ended for this reading").toBe(false);
		expect(Math.abs(settled.panDev), `premise: the settle spent the pan ${JSON.stringify(settled)}`).toBeLessThan(PAN_LEFT_DEV);
		expect.soft(settled.off, `EMPTY NOTE SETTLED: rule bottom edges vs the note origin, device rows (phase ${settled.geo.vars}) ${JSON.stringify(settled)}`).toBeLessThanOrEqual(TOL_DEV);
		// eslint-disable-next-line no-console
		console.log("PAPER-PAN EMPTY", JSON.stringify({ rest, live, settled }));
	} finally {
		await p.close();
	}
});

const PAN_LEFT_DEV = DSF / 64;
const PAN_ROUND_DEV = 0.5 + PAN_LEFT_DEV;

const atRest = (p: Page) => p.evaluate(dsf => {
	const f = (window as any).viewportFixture, o = f.overlay("paper"), line = (document.querySelector(".cm-line") as HTMLElement).getBoundingClientRect().top;
	const c = o.committedCanvas as HTMLCanvasElement, r = c.getBoundingClientRect(), cam = o.lastPaintCam, zoom = f.snap("paper").state.zoom as number;
	const ink = r.top - cam.y * cam.zoom * o.committedBacking * r.height / c.height, paper = f.paperOrigin("paper");
	const pitch = paper.pitch * paper.k, gap = ((paper.y - line) % pitch + pitch) % pitch, sc = document.querySelector(".cm-scroller") as HTMLElement;
	return { zoom, pan: o.panY() * dsf, panX: o.panX() * dsf, ink: (ink - line) / zoom * dsf, paper: Math.min(gap, pitch - gap) * dsf, scrollTop: sc.scrollTop, line: line * dsf, rules: paper.y * dsf, pitch: pitch * dsf };
}, DSF);

const openedAnew = (p: Page) => p.evaluate(async () => {
	const f = (window as any).viewportFixture;
	f.overlay("paper").view.destroy();
	document.querySelector('[data-rig="paper"]')!.remove();
	await f.setup("paper", "far", 1, 1, "");
	const content = document.querySelector(".cm-content") as HTMLElement;
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	content.parentElement!.insertBefore(sizer, content); sizer.appendChild(container); container.appendChild(content);
	await f.rest();
});

it("EMPTY NOTE, TEN PINCHES: the pan a lift leaves does not add up, and ink and rules stay on the note's top", async () => {
	const p = await realPage();
	try {
		await mountPaper(p, "lines", "");
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const before = await atRest(p), rows: (Awaited<ReturnType<typeof atRest>> & { off: number })[] = [];
		for (let i = 0; i < 10; i++) {
			await pinchTo(p, i % 2 ? 1.5 : 0.6, 300, 230);
			expect((await readGeo(p)).preview, `frame identity: pinch ${i + 1} is live`).toBe(true);
			await release(p);
			await p.evaluate(() => (window as any).viewportFixture.rest());
			rows.push({ ...await atRest(p), off: (await readLines(p, `pinch ${i + 1}`)).off });
		}
		const tenth = rows[9]!, tenthEnds = (await readLines(p, "after the tenth")).ends;
		await openedAnew(p);
		const anew = await atRest(p), read = await readLines(p, "opened anew");
		// eslint-disable-next-line no-console
		console.log("PAPER-PAN TEN", JSON.stringify({ before, rows, anew: { ...anew, off: read.off, ends: read.ends, tenthEnds } }));
		expect(new Set(rows.map(r => r.zoom.toFixed(3))).size, "premise: the pinches rest at different zooms").toBeGreaterThanOrEqual(5);
		expect(rows.filter(r => !(Math.abs(r.pan) <= PAN_ROUND_DEV)).map(r => [r.zoom, r.pan]), "the pan left at rest, device px").toEqual([]);
		expect(rows.filter(r => !(r.off <= TOL_DEV)).map(r => [r.zoom, r.off]), "the rules against the note's top, device rows").toEqual([]);
		expect(rows.filter(r => !(Math.abs(r.ink - before.ink) * r.zoom < 0.5)).map(r => [r.zoom, r.ink, before.ink]), "the ink against the first line, half a device px").toEqual([]);
		expect(anew.zoom, "premise: opened anew at the same zoom").toBeCloseTo(tenth.zoom, 6);
		expect(anew.scrollTop, "premise: opened anew at the same place").toBeCloseTo(tenth.scrollTop, 2);
		expect(circ(anew.rules - tenth.rules, tenth.pitch), "opened anew: the rules on the screen against where they were, device px").toBeLessThanOrEqual(PAN_ROUND_DEV);
		expect(read.off, "opened anew: the rules against the note's top, device rows").toBeLessThanOrEqual(TOL_DEV);
	} finally {
		await p.close();
	}
});

it.each([0.5, 0.8, 0.1])("EMPTY NOTE, SETTLE AT %s: the paper's phase is planned from the text's top", async k => {
	const p = await realPage();
	try {
		await mountPaper(p, "lines", "");
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const phase = () => p.evaluate(() => getComputedStyle(document.querySelector(".cm-editor") as HTMLElement).getPropertyValue("--handwriting-paper-phase").trim());
		const pad = await p.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".cm-content") as HTMLElement).paddingTop));
		expect(pad, "premise: the content's top padding, the origin the phase must carry").toBe(4);
		expect(await phase(), "control: at rest at 100 percent").toBe("4px");
		await pinchTo(p, k, 300, 230);
		expect((await readGeo(p)).zoom, "premise: the pinch reached k").toBeCloseTo(k, 2);
		await release(p);
		expect((await readGeo(p)).zoom, "premise: the settle kept k").toBeCloseTo(k, 2);
		const onGrid = Math.round(4 * k * DSF) / (k * DSF);
		expect(await phase(), `SETTLED AT ${k}: the phase after the settle, the text's top on the device px grid (27cc50dd planned ${(4 / k) % 28}px)`).toBe(`${Math.round(onGrid * 64) / 64}px`);
	} finally {
		await p.close();
	}
});

async function pinchStart(p: Page, cx: number, cy: number, spread = 300) {
	await p.evaluate(({ cx, cy, spread }) => {
		const send = (type: string, pid: number, x: number, y: number) => {
			const target = document.elementFromPoint(x, y);
			if (!target) throw new Error(`pinch point (${x},${y}) outside the page`);
			target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: pid, isPrimary: pid === 701, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, width: 8, height: 8 }));
		};
		send("pointerdown", 701, cx - spread / 2, cy);
		send("pointerdown", 702, cx + spread / 2, cy);
		(window as any).__staged = { cx, cy, ratio: 1, half0: spread / 2, send };
	}, { cx, cy, spread });
}

async function pinchStage(p: Page, to: number, steps = 12) {
	await p.evaluate(async ({ to, steps }) => {
		const st = (window as any).__staged;
		const raf = () => new Promise<void>(r => requestAnimationFrame(() => r()));
		const from = st.ratio;
		for (let i = 1; i <= steps; i++) {
			const ratio = from * (to / from) ** (i / steps), half = st.half0 * ratio;
			st.send("pointermove", 701, st.cx - half, st.cy);
			st.send("pointermove", 702, st.cx + half, st.cy);
			await raf();
		}
		st.ratio = to;
	}, { to, steps });
}

async function stagedRelease(p: Page) {
	await p.evaluate(async () => {
		const st = (window as any).__staged, half = st.half0 * st.ratio;
		st.send("pointerup", 701, st.cx - half, st.cy);
		st.send("pointerup", 702, st.cx + half, st.cy);
		await (window as any).viewportFixture.rest();
	});
}

const recentring = (now: Awaited<ReturnType<typeof readPatch>>, rest: Awaited<ReturnType<typeof readPatch>>) =>
	((now.geo.sizerLeft - now.geo.scrollerLeft) - panXY(now.geo.sizer).x * now.geo.zoom - ((rest.geo.sizerLeft - rest.geo.scrollerLeft) - panXY(rest.geo.sizer).x * rest.geo.zoom)) * DSF;

it.each([["grid", true], ["grid", false], ["dots", true], ["dots", false]] as const)("AT REST %s, readable line length %s: the paper sits on the text column's left edge and the note's top", async (kind, readable) => {
	const p = await realPage();
	try {
		await mountPaper(p, kind, "x", readable);
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const rest = await readPatch(p, kind === "dots");
		const pDev = rest.pitch * rest.geo.zoom * DSF;
		const columnFromEdge = (rest.geo.lineLeft - rest.geo.scrollerLeft) * DSF;
		expect(rest.tight.x, `premise: one lattice on x ${JSON.stringify(rest)}`).toBeGreaterThanOrEqual(0.9);
		// eslint-disable-next-line no-console
		console.log(`PAPER-PAN AT-REST ${kind} RLL=${readable}`, JSON.stringify({ columnFromEdge, abs: rest.abs, rest }));
		if (circ(columnFromEdge, pDev) >= PAN_CLEAR_DEV) {
			expect.soft(rest.abs.x, `AT REST ${kind} RLL=${readable} x: marks vs the column's left edge, device px (column ${columnFromEdge.toFixed(1)} px from the scroller's edge)`).toBeLessThanOrEqual(TOL_DEV);
		}
		expect.soft(rest.abs.y, `AT REST ${kind} RLL=${readable} y: marks vs the note's top, device px`).toBeLessThanOrEqual(TOL_DEV);
	} finally {
		await p.close();
	}
});

it.each([["grid", true], ["dots", true], ["grid", false]] as const)("ZOOM IN %s, readable line length %s: the paper stays on the text column through a re-centring pinch and its settle", async (kind, readable) => {
	const p = await realPage();
	try {
		await mountPaper(p, kind, "x", readable);
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const rest = await readPatch(p, kind === "dots");
		const readings: { label: string; r: Awaited<ReturnType<typeof readPatch>> }[] = [];
		await pinchStart(p, 400, 380, 200);
		for (const [label, to] of [["stage 1", 1.22], ["stage 2", 1.48], ["stage 3", 1.8]] as const) {
			await pinchStage(p, to);
			const r = await readPatch(p, kind === "dots");
			expect(r.geo.preview, `frame identity: the pinch preview is still live at ${label}`).toBe(true);
			readings.push({ label, r });
		}
		if (readable) {
			await expectFoldedPreview(p, "x", readings.at(-1)!.r.geo.zoom);
		}
		const last = readings.at(-1)!.r;
		expect(last.geo.zoom, `premise: the preview reached 180 percent ${JSON.stringify(last.geo)}`).toBeCloseTo(1.8, 1);
		const moved = recentring(last, rest);
		if (readable) expect(Math.abs(moved), `premise: the column re-centred against the scroller (device px) ${JSON.stringify(last.geo)}`).toBeGreaterThanOrEqual(PAN_CLEAR_DEV);
		else expect(Math.abs(moved), `premise, control: without readable line length the column does not re-centre ${JSON.stringify(last.geo)}`).toBeLessThan(1);
		await stagedRelease(p);
		readings.push({ label: "settled", r: await readPatch(p, kind === "dots") });
		expect(readings.at(-1)!.r.geo.preview, "frame identity: the preview has ended for this reading").toBe(false);
		const axesRead: readonly Axis[] = kind === "grid" ? ["x"] : AXES;
		for (const { label, r } of readings) {
			expect(r.stable, `premise: ${label} did not move while it was read`).toBe(true);
			for (const a of axesRead) {
				expect.soft(relOffDev(r.rel[a], rest.rel[a], r.geo.zoom, r.pitch), `ZOOM IN ${kind} RLL=${readable} ${label} ${a}: the lattice against the text's box, device px from its at-rest place`).toBeLessThanOrEqual(label === "settled" ? TOL_DEV : TOL_PREVIEW_DEV);
				expect.soft(r.abs[a], `ZOOM IN ${kind} RLL=${readable} ${label} ${a}: the marks against the column's left edge / the note's top, device px`).toBeLessThanOrEqual(label === "settled" ? TOL_DEV : TOL_PREVIEW_DEV);
			}
		}
		// eslint-disable-next-line no-console
		console.log(`PAPER-PAN ZOOM-IN ${kind} RLL=${readable}`, JSON.stringify({ moved, rest, readings }));
	} finally {
		await p.close();
	}
});

it("ZOOM OUT grid, readable line length on: no re-centring, and the paper stays on the column and the note's top", async () => {
	const p = await realPage();
	try {
		await mountPaper(p, "grid", "x", true);
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const rest = await readPatch(p);
		await pinchStart(p, 480, 380);
		await pinchStage(p, 0.6, 24);
		const live = await readPatch(p);
		expect(live.geo.preview, "frame identity: the pinch preview is still live for this reading").toBe(true);
		expect(live.geo.zoom, "premise: the preview reached 60 percent").toBeCloseTo(0.6, 1);
		await stagedRelease(p);
		const settled = await readPatch(p);
		expect(settled.geo.preview, "frame identity: the preview has ended for this reading").toBe(false);
		for (const [label, r] of [["live", live], ["settled", settled]] as const) {
			for (const a of AXES) {
				expect.soft(relOffDev(r.rel[a], rest.rel[a], r.geo.zoom, r.pitch), `ZOOM OUT ${label} ${a}: the lattice against the text's box, device px`).toBeLessThanOrEqual(label === "live" ? TOL_PREVIEW_DEV : TOL_DEV);
				expect.soft(r.abs[a], `ZOOM OUT ${label} ${a}: the marks against the column's left edge / the note's top, device px`).toBeLessThanOrEqual(label === "live" ? TOL_PREVIEW_DEV : TOL_DEV);
			}
		}
		// eslint-disable-next-line no-console
		console.log("PAPER-PAN ZOOM-OUT grid RLL=true", JSON.stringify({ moved: recentring(live, rest), rest, live, settled }));
	} finally {
		await p.close();
	}
});

it("SETTLE FRAMES: the paper does not move against the text on the settle frame or any frame after it", async () => {
	const p = await realPage();
	try {
		await mountPaper(p, "grid", "x", true);
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		await p.evaluate(() => {
			(window as any).__paperModel = () => {
				const line = (document.querySelector(".cm-line") as HTMLElement).getBoundingClientRect(), sc = document.querySelector(".cm-scroller") as HTMLElement;
				const o = (window as any).viewportFixture.paperOrigin("paper") as { source: string; x: number; y: number; k: number; pitch: number };
				const wrap = (v: number) => { const m = ((v % o.pitch) + o.pitch) % o.pitch; return Math.min(m, o.pitch - m); };
				return { k: o.k, source: o.source, offY: wrap((line.top - o.y) / o.k) * o.k * 2, offX: wrap((line.left - o.x) / o.k) * o.k * 2, scrollTop: sc.scrollTop, scrollLeft: sc.scrollLeft, sizer: (document.querySelector(".cm-sizer") as HTMLElement).style.transform };
			};
		});
		const modelNow = () => p.evaluate(() => (window as any).__paperModel() as { k: number; source: string; offX: number; offY: number });
		const rest = await readPatch(p), restModel = await modelNow();
		expect(restModel.source, "premise: at rest the paper is the scroller's own background").toBe("scroller");
		expect(Math.abs(restModel.offX - rest.abs.x) <= 1.5 && Math.abs(restModel.offY - rest.abs.y) <= 1.5, `instrument: the frame computation agrees with the pixels at rest ${JSON.stringify({ restModel, abs: rest.abs })}`).toBe(true);
		await pinchStart(p, 400, 380, 200);
		await pinchStage(p, 1.6, 24);
		const live = await readPatch(p), liveModel = await modelNow();
		expect(live.geo.preview, "frame identity: the pinch preview is still live for this reading").toBe(true);
		expect(liveModel.source, "premise: on a live frame the paper is the preview element, so the computation reads the element").toBe("element");
		expect(Math.abs(liveModel.offX - live.abs.x) <= 1.5 && Math.abs(liveModel.offY - live.abs.y) <= 1.5, `instrument: the frame computation agrees with the pixels on a live frame ${JSON.stringify({ liveModel, abs: live.abs })}`).toBe(true);
		const frames = await p.evaluate(async () => {
			const st = (window as any).__staged, half = st.half0 * st.ratio;
			const rendered = () => new Promise<void>(r => requestAnimationFrame(() => setTimeout(r, 0)));
			const read = (window as any).__paperModel as () => unknown;
			const out: unknown[] = [read()];
			st.send("pointerup", 701, st.cx - half, st.cy);
			st.send("pointerup", 702, st.cx + half, st.cy);
			out.push(read());
			for (let i = 0; i < 12; i++) { await rendered(); out.push(read()); }
			return out;
		}).catch(() => null);
		expect(frames, "the per-frame reader ran").not.toBeNull();
		const rows = frames as { offX: number; offY: number; source: string }[];
		const worst = rows.map((f, i) => ({ i, source: f.source, off: Math.max(f.offX, f.offY) })).filter(f => f.off > (f.source === "element" ? TOL_PREVIEW_DEV : TOL_DEV));
		expect(worst, `SETTLE FRAMES: frames where the paper stood off the text by more than ${TOL_DEV} device px (${TOL_PREVIEW_DEV} on the preview element) ${JSON.stringify(rows)}`).toEqual([]);
		expect(rows[0]?.source, "frame identity: the first frame read is the last preview frame, on the preview element").toBe("element");
		expect(rows.at(-1)?.source, "frame identity: twelve frames after the release the paper is the scroller's own again").toBe("scroller");
	} finally {
		await p.close();
	}
});

it("REGISTERED: a pan written on the scroller moves the painted rules by its value, and nothing inside the scroller inherits it", async () => {
	const p = await realPage();
	try {
		await mountPaper(p, "lines", "x");
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const registration = await p.evaluate(() => {
			const sc = document.querySelector(".cm-scroller") as HTMLElement, child = document.querySelector(".cm-sizer") as HTMLElement;
			const unset = getComputedStyle(sc).getPropertyValue("--handwriting-paper-pan-y").trim();
			sc.style.setProperty("--handwriting-paper-pan-y", "10px");
			const onScroller = getComputedStyle(sc).getPropertyValue("--handwriting-paper-pan-y").trim();
			const onChild = getComputedStyle(child).getPropertyValue("--handwriting-paper-pan-y").trim();
			sc.style.removeProperty("--handwriting-paper-pan-y");
			return { unset, onScroller, onChild };
		});
		expect(registration, "registered (unset reads the initial value) and not inherited (a child reads the initial value)").toEqual({ unset: "0px", onScroller: "10px", onChild: "0px" });
		const rest = await readLines(p, "rest, no pan property");
		expect(rest.off, `control: at rest the rules sit on the note origin ${JSON.stringify(rest)}`).toBeLessThanOrEqual(TOL_DEV);
		await p.evaluate(async () => { (document.querySelector(".cm-scroller") as HTMLElement).style.setProperty("--handwriting-paper-pan-y", "10px"); await (window as any).viewportFixture.settle(); });
		const moved = await readLines(p, "pan-y 10px on the scroller");
		const expected = circ(10 * moved.geo.zoom * DSF, moved.pDev);
		expect(Math.abs(moved.off - expected), `WRITTEN: the rules moved by the written 10 layout px (${expected} device rows) ${JSON.stringify(moved)}`).toBeLessThanOrEqual(TOL_DEV);
		await p.evaluate(async () => { (document.querySelector(".cm-scroller") as HTMLElement).style.removeProperty("--handwriting-paper-pan-y"); await (window as any).viewportFixture.settle(); });
		const back = await readLines(p, "pan-y removed");
		expect(back.off, `REMOVED: the rules are back on the note origin ${JSON.stringify(back)}`).toBeLessThanOrEqual(TOL_DEV);
	} finally {
		await p.close();
	}
});

it.fails("NO-PAN CONTROL: a pinch in and back about one point, fingers down, carries no pan and the paper reads as at rest", async () => {
	const p = await realPage();
	try {
		await mountPaper(p, "grid", "x");
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const rest = await readPatch(p);
		await pinchStart(p, 400, 380, 200);
		await pinchStage(p, 1.5, 16);
		await pinchStage(p, 1, 16);
		const live = await readPatch(p);
		expect(live.geo.preview, "frame identity: the pinch preview is still live for this reading").toBe(true);
		expect(live.geo.zoom, `premise: back at its starting scale ${JSON.stringify(live.geo)}`).toBeCloseTo(1, 2);
		for (const a of AXES) {
			expect(Math.abs(live.pan[a]), `premise: no ${a} pan is left, device px ${JSON.stringify(live.geo)}`).toBeLessThanOrEqual(TOL_DEV);
			expect.soft(relOffDev(live.rel[a], rest.rel[a], live.geo.zoom, live.pitch), `NO-PAN CONTROL ${a}: the lattice against the text's box, device px`).toBeLessThanOrEqual(TOL_PREVIEW_DEV);
		}
		await stagedRelease(p);
	} finally {
		await p.close();
	}
});

function pageCss(): string {
	if (!process.env.HW_PAPER_PAN_PLANT_NO_POSITION_RESET) return css;
	const decl = "\tbackground-position: 0 0;\n", text = css.replace(/\r\n/g, "\n");
	if (text.split(decl).length !== 3) throw new Error("position reset plant: expected the declaration twice");
	return text.split(decl).join("");
}

it.each([["lines", "dots"], ["grid", "dots"], ["dots", "lines"]] as const)("A NOTE SET TO %s UNDER GLOBAL %s: its paper sits on the text at rest and on a live pinch frame", async (note, global) => {
	const p = await realPage();
	try {
		await mountPaper(p, global, "x", false, "far", note);
		await p.evaluate(async () => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-scroller") as HTMLElement).scrollTop = 1200;
			await (window as any).viewportFixture.settle();
		});
		const position = await p.evaluate(() => getComputedStyle(document.querySelector(".cm-scroller") as HTMLElement).backgroundPosition);
		const read = async () => note === "lines" ? await readLines(p, `${note} under ${global}`) : await readPatch(p, note === "dots");
		const offOf = (r: Awaited<ReturnType<typeof read>>): Record<Axis, number> => "off" in r ? { x: 0, y: r.off } : r.abs;
		const rest = await read();
		expect(rest.geo.preview, "frame identity: the preview has ended for this reading").toBe(false);
		// eslint-disable-next-line no-console
		console.log(`PAPER-PAN NOTE ${note} under ${global}`, JSON.stringify({ position, rest }));
		for (const a of note === "lines" ? (["y"] as const) : AXES) {
			expect.soft(offOf(rest)[a], `REST, a note set to ${note} under global ${global}, ${a}: marks against the text, device px (position ${position})`).toBeLessThanOrEqual(TOL_DEV);
		}
		await pinchStart(p, 400, 380, 200);
		await pinchStage(p, 1.5, 16);
		const live = await read();
		expect(live.geo.preview, "frame identity: the pinch preview is still live for this reading").toBe(true);
		expect(live.geo.zoom, "premise: the preview reached 150 percent").toBeCloseTo(1.5, 1);
		for (const a of note === "lines" ? (["y"] as const) : AXES) {
			expect.soft(offOf(live)[a], `LIVE, a note set to ${note} under global ${global}, ${a}: marks against the text, device px`).toBeLessThanOrEqual(TOL_PREVIEW_DEV);
		}
		await stagedRelease(p);
	} finally {
		await p.close();
	}
});

it.each([[0, "on the device grid"], [10 / 64, "off the device grid"]] as const)("LIFT JUMP, origin +%s layout px (%s): the settle moves the paper against the text by at most half a device px", async (margin, _label) => {
	const p = await realPage();
	try {
		await mountPaper(p, "lines", "x");
		await p.evaluate(async margin => {
			await (window as any).edgeAudit.commit("paper", 1);
			(document.querySelector(".cm-content") as HTMLElement).style.marginTop = `${margin}px`;
			await (window as any).viewportFixture.fontPx("paper", 16);
			await (window as any).viewportFixture.growTo("paper", 0, 0);
		}, margin);
		const read = () => p.evaluate(() => {
			const content = document.querySelector(".cm-content") as HTMLElement;
			const k = (window as any).viewportFixture.snap("paper").state.zoom as number;
			const o = (window as any).viewportFixture.paperOrigin("paper") as { source: string; y: number; pitch: number; phase: number };
			const textY = content.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(content).paddingTop) * k;
			return { k, pitch: o.pitch, phase: o.phase, source: o.source, paperY: o.y, textY, preview: (window as any).viewportFixture.preview("paper") as boolean };
		});
		const offDev = (g: Awaited<ReturnType<typeof read>>) => {
			const raw = ((((g.paperY - g.textY) / g.k) % g.pitch) + g.pitch) % g.pitch;
			return (raw > g.pitch / 2 ? raw - g.pitch : raw) * g.k * DSF;
		};
		const rest = await read();
		expect(rest.k, "premise: at rest at 100 percent").toBeCloseTo(1, 6);
		await pinchStart(p, 320, 240, 200);
		await pinchStage(p, 1.5);
		const live = await read();
		expect(live.preview, "premise: the fingers are still down").toBe(true);
		expect(live.source, "premise: mid-gesture the paper read is the preview element").toBe("element");
		expect(live.k, "premise: the preview reached 150 percent").toBeCloseTo(1.5, 1);
		await stagedRelease(p);
		const settled = await read();
		expect(settled.preview, "premise: the settle has ended the preview").toBe(false);
		expect(settled.source, "premise: settled, the paper read is the scroller's own").toBe("scroller");
		expect(Math.abs(settled.phase * settled.k * DSF - Math.round(settled.phase * settled.k * DSF)), "premise: the settled phase is on the settled zoom's device px grid, so a paper landed on whole device px at the text's nearest px is where the settle puts it").toBeLessThanOrEqual(1e-6);
		expect(settled.k, "premise: the settle kept 150 percent").toBeCloseTo(1.5, 1);
		const jump = offDev(settled) - offDev(live);
		// eslint-disable-next-line no-console
		console.log("PAPER-LIFT-JUMP", JSON.stringify({ margin, rest: { ...rest, offDev: offDev(rest) }, live: { ...live, offDev: offDev(live) }, settled: { ...settled, offDev: offDev(settled) }, jump }));
		expect.soft(Math.abs(offDev(live)), `LIFT JUMP +${margin}: mid-gesture the paper lands on the whole device px nearest the text, device px`).toBeLessThanOrEqual(0.55);
		expect.soft(Math.abs(jump), `LIFT JUMP +${margin}: the paper's move against the text at the settle, device px at 150 percent`).toBeLessThanOrEqual(margin === 0 ? 0.05 : 0.5);
		expect.soft(Math.abs(offDev(settled)), `LIFT JUMP +${margin}: at rest the paper lands on the whole device px nearest the text, device px`).toBeLessThanOrEqual(0.55);
	} finally {
		await p.close();
	}
});
