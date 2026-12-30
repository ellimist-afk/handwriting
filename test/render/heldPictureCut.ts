import type { Page } from "playwright";
import { decodePng, type Decoded } from "./pngInk";

export interface HeldCount { ink: number; twice: number; gap: number; half: number; mostTwice: number; mostGap: number }
export interface HeldLook {
	stop: string; scale: number; cut: boolean; paneHidden: string[]; still: boolean;
	hole?: { x0: number; y0: number; x1: number; y1: number };
	added?: number;
	addedAt?: number[] | null;
	dot?: { px: number; off: number; box: number[] | null };
	inside?: HeldCount; edgeIn?: HeldCount; edgeOut?: HeldCount; outside?: HeldCount;
	control?: { inside: number; edge: number };
	sides?: Record<"left" | "top" | "right" | "bottom", [number, number]>;
	lines?: { shown: ReturnType<typeof across>; alone: ReturnType<typeof across>; uncut: ReturnType<typeof across> };
}

const CUT = "${x}px ${y}px, ${x}px ${y + c.h}px, ${x + c.w}px ${y + c.h}px, ${x + c.w}px ${y}px, ${x}px ${y}px)";
export const HELD_CUT_PLANTS: Record<string, [string, string, string]> = {
	nocut: ["InkOverlayPaperPinch", CUT, "${x}px ${y}px)"],
	small: ["InkOverlayPaperPinch", CUT, "${x + 3}px ${y + 3}px, ${x + 3}px ${y + c.h - 3}px, ${x + c.w - 3}px ${y + c.h - 3}px, ${x + c.w - 3}px ${y + 3}px, ${x + 3}px ${y + 3}px)"],
	big: ["InkOverlayPaperPinch", CUT, "${x - 3}px ${y - 3}px, ${x - 3}px ${y + c.h + 3}px, ${x + c.w + 3}px ${y + c.h + 3}px, ${x + c.w + 3}px ${y - 3}px, ${x - 3}px ${y - 3}px)"],
};

const ROOM = 24;
const EDGE = 2;
const BORDER = 8;

function count(shown: Decoded, pane: Decoded, none: Decoded, whole: Decoded, hole: { x0: number; y0: number; x1: number; y1: number }) {
	const { width: w, height: h, channels: c } = none;
	const dark = (d: Decoded) => {
		const out = new Int16Array(w * h);
		for (let i = 0; i < out.length; i++) { const at = i * c; out[i] = none.px[at]! - d.px[at]! + none.px[at + 1]! - d.px[at + 1]! + none.px[at + 2]! - d.px[at + 2]!; }
		return out;
	};
	const a = dark(shown), b = dark(pane), one = dark(whole);
	const zero = (): HeldCount => ({ ink: 0, twice: 0, gap: 0, half: 0, mostTwice: 0, mostGap: 0 });
	const out = { added: 0, addedAt: null as number[] | null, inside: zero(), edgeIn: zero(), edgeOut: zero(), outside: zero(), sides: { left: [0, 0], top: [0, 0], right: [0, 0], bottom: [0, 0] } as NonNullable<HeldLook["sides"]> };
	for (let y = BORDER; y < h - BORDER; y++) for (let x = BORDER; x < w - BORDER; x++) {
		const i = y * w + x, left = x + .5 - hole.x0, right = hole.x1 - x - .5, top = y + .5 - hole.y0, bottom = hole.y1 - y - .5, deep = Math.min(left, right, top, bottom);
		const part = deep > EDGE ? out.inside : deep > 0 ? out.edgeIn : deep >= -EDGE ? out.edgeOut : out.outside;
		let most = -Infinity, least = Infinity;
		for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const n = i + v * w + u; most = Math.max(most, b[n]!, one[n]!); least = Math.min(least, one[n]!); }
		if (one[i]! > 40) {
			part.ink++;
			const tool = none.px[i * c]! - whole.px[i * c]! > 60 ? 0 : 1;
			if (part === out.edgeIn || part === out.edgeOut) out.sides[deep === left ? "left" : deep === top ? "top" : deep === right ? "right" : "bottom"][tool]++;
		}
		if (a[i]! > most + ROOM) part.twice++;
		part.mostTwice = Math.max(part.mostTwice, a[i]! - most);
		if (part === out.edgeIn || part === out.edgeOut) {
			const own = deep > 0 ? b : one, step = deep === left || deep === right ? w : 1;
			let has = 0, want = 0;
			for (let v = -2; v <= 2; v++) { has += a[i + v * step]!; want += own[i + v * step]!; }
			if (own[i]! > 40) { part.mostGap = Math.max(part.mostGap, want - has); if (has < want - ROOM) part.gap++; if (has < want / 2) part.half++; }
		} else {
			part.mostGap = Math.max(part.mostGap, least - a[i]!);
			if (a[i]! < least - ROOM) { part.gap++; if (a[i]! < least / 2) part.half++; }
		}
		if (part === out.inside) for (let k = 0; k < 3; k++) if (Math.abs(shown.px[i * c + k]! - pane.px[i * c + k]!) > 2) {
			out.added++;
			const p = out.addedAt ?? [x, y, x, y];
			out.addedAt = [Math.min(p[0]!, x), Math.min(p[1]!, y), Math.max(p[2]!, x), Math.max(p[3]!, y)];
			break;
		}
	}
	return out;
}

function across(d: Decoded, none: Decoded, hole: { x0: number; y0: number; x1: number; y1: number }) {
	const { width: w, height: h, channels: c } = none, out: Record<string, { pen: [number, number]; wash: [number, number] }> = {};
	const side = (name: string, at: number, from: number, to: number, end: number, far: number, index: (row: number, along: number) => number) => {
		const got = out[name] = { pen: [0, 0] as [number, number], wash: [0, 0] as [number, number] };
		for (let row = Math.round(at) - EDGE; row < Math.round(at) + EDGE; row++) {
			if (row < BORDER || row >= end - BORDER) continue;
			let n = 0, red = 0, most = 0;
			for (let along = Math.max(BORDER, Math.ceil(from) + EDGE); along <= Math.min(far - BORDER, Math.floor(to) - EDGE); along++) {
				const i = index(row, along) * c, r = none.px[i]! - d.px[i]!, dark = r + none.px[i + 1]! - d.px[i + 1]! + none.px[i + 2]! - d.px[i + 2]!;
				if (dark > ROOM) { n++; red = Math.max(red, r); most = Math.max(most, dark); continue; }
				if (n > 0 && n <= 30) { const line = got[red > 60 ? "pen" : "wash"]; line[0] = Math.max(line[0], n); line[1] = Math.max(line[1], most); }
				n = red = most = 0;
			}
		}
	};
	side("left", hole.x0, hole.y0, hole.y1, w, h, (x, y) => y * w + x);
	side("right", hole.x1, hole.y0, hole.y1, w, h, (x, y) => y * w + x);
	side("top", hole.y0, hole.x0, hole.x1, h, w, (y, x) => y * w + x);
	side("bottom", hole.y1, hole.x0, hole.x1, h, w, (y, x) => y * w + x);
	return out;
}

async function picture(page: Page, held: "as it is" | "whole" | "off", pane: boolean, dot = false): Promise<Decoded> {
	const clip = await page.evaluate(([held, pane, dot]) => (window as any).heldStop.dress(held, pane, dot), [held, pane, dot] as const);
	return decodePng(await page.screenshot({ clip }));
}

async function look(page: Page, dsf: number): Promise<HeldLook> {
	const at = await page.evaluate(() => (window as any).heldStop.state());
	if (!at.cut) return at;
	const box = await page.evaluate(() => (window as any).heldStop.dot()) as number[] | null, dotted = await picture(page, "as it is", true, true);
	const shown = await picture(page, "as it is", true), pane = await picture(page, "off", true), none = await picture(page, "off", false);
	const whole = await picture(page, "whole", false), both = await picture(page, "whole", true);
	await page.evaluate(() => (window as any).heldStop.dress("as it is", true, true));
	const after = await page.evaluate(() => (window as any).heldStop.state());
	const hole = { x0: at.hole.x0 * dsf, y0: at.hole.y0 * dsf, x1: at.hole.x1 * dsf, y1: at.hole.y1 * dsf };
	const control = count(both, pane, none, whole, hole), dot = { px: 0, off: 0, box: box && box.map(v => v * dsf) };
	for (let i = 0; i < shown.width * shown.height; i++) {
		const c = shown.channels, x = i % shown.width, y = (i - x) / shown.width;
		if (![0, 1, 2].some(k => Math.abs(shown.px[i * c + k]! - dotted.px[i * c + k]!) > 2)) continue;
		dot.px++;
		if (!dot.box || x < dot.box[0]! - 4 || y < dot.box[1]! - 4 || x > dot.box[2]! + 4 || y > dot.box[3]! + 4) dot.off++;
	}
	return { ...at, hole, dot, still: JSON.stringify(after) === JSON.stringify(at), ...count(shown, pane, none, whole, hole), control: { inside: control.inside.twice, edge: control.edgeIn.twice + control.edgeOut.twice },
		lines: { shown: across(shown, none, hole), alone: across(whole, none, hole), uncut: across(both, none, hole) } };
}

export async function pinchOnHeldFrames(page: Page, dsf: number, startScale: number, ratio: number, stand?: { left: number; top: number; pan: number }): Promise<{ r: any; looks: HeldLook[]; place: any; rest: any }> {
	await page.evaluate(([startScale, ratio, stand]) => {
		const w = window as any, o = w.zoomDrift.overlay(), scroller = o.view.scrollDOM as HTMLElement, last = w.heldStop;
		const raf: typeof requestAnimationFrame = last?.raf ?? w.requestAnimationFrame.bind(w), cancel: typeof cancelAnimationFrame = last?.cancel ?? w.cancelAnimationFrame.bind(w);
		const kept = new Map<number, FrameRequestCallback>(), stops: Array<[string, number]> = [["first", -1], ["middle", .5], ["last", .975]];
		const canvases = () => [o.committedCanvas, o.highlightCanvas] as HTMLCanvasElement[];
		const S: any = { raf, cancel, stop: 0, frozen: false, done: false, frame: -1, tell: () => {}, place: null, out: null, error: null };
		const due = () => !!o.heldRaster && !!o.pinchPreview && S.stop < stops.length && (o.pinchScaleNow / startScale - 1) / (ratio - 1) >= stops[S.stop]![1];
		w.requestAnimationFrame = (cb: FrameRequestCallback) => {
			const id: number = raf(t => {
				if (t !== S.frame) { S.frame = t; if (!S.frozen && due()) { S.frozen = true; S.tell(); } }
				if (S.frozen) kept.set(id, cb); else cb(t);
			});
			return id;
		};
		w.cancelAnimationFrame = (id: number) => { kept.delete(id); cancel(id); };
		S.go = () => { S.stop++; S.frozen = false; const all = [...kept.values()]; kept.clear(); raf(t => { S.frame = t; for (const cb of all) cb(t); }); };
		S.wait = () => new Promise<any>(done => { S.tell = () => done({ done: S.done, error: S.error }); if (S.frozen || S.done) S.tell(); });
		S.state = () => {
			const c = canvases()[0]!.getBoundingClientRect(), p = o.view.dom.getBoundingClientRect(), h = o.heldRaster;
			return { stop: stops[S.stop]?.[0], scale: o.pinchScaleNow, cut: !!h?.cut, paneHidden: canvases().map(v => getComputedStyle(v).visibility), still: true,
				hole: { x0: c.left - p.left, y0: c.top - p.top, x1: c.right - p.left, y1: c.bottom - p.top } };
		};
		const off = new Map<HTMLCanvasElement, string>();
		S.dot = () => { const e = o.penCursorEl as HTMLElement | null, p = o.view.dom.getBoundingClientRect(), r = e?.getBoundingClientRect(); return r && r.width > 0 && getComputedStyle(e!).opacity !== "0" ? [r.left - p.left, r.top - p.top, r.right - p.left, r.bottom - p.top] : null; };
		S.dress = (held: string, pane: boolean, dot: boolean) => {
			for (const [c, was] of off) c.style.visibility = was;
			off.clear();
			let sheet = document.getElementById("held-look");
			if (!sheet) { sheet = document.head.appendChild(document.createElement("style")); sheet.id = "held-look"; }
			sheet.textContent = held === "off" ? ".handwriting-ink-held, .handwriting-ink-held * { visibility: hidden !important; }" : held === "whole" ? ".handwriting-ink-held { clip-path: none !important; }" : "";
			if (!dot) sheet.textContent += " .handwriting-pen-cursor { visibility: hidden !important; }";
			if (!pane) for (const c of canvases()) { off.set(c, c.style.visibility); c.style.visibility = "hidden"; }
			const p = o.view.dom.getBoundingClientRect();
			return { x: p.left, y: p.top, width: p.width, height: p.height };
		};
		S.rest = () => { const c = o.lastPaintCam, e = o.extentRaster?.cam0, r = o.scrollResidual;
			return { scroll: [scroller.scrollLeft, scroller.scrollTop], left: r ? [r.x, r.y] : null, pan: [o.panX(), o.panY()], cam: c ? [c.x, c.y, c.zoom] : null, painted: e ? [e.x, e.y, e.zoom] : null, backing: o.committedBacking }; };
		const source = o.heldRasterSource;
		o.heldRasterSource = function (this: any, ...args: any[]) {
			const pick = source.apply(this, args), cam = args[1], e = this.extentRaster;
			if (!S.place) { const k = e ? cam.zoom * e.backing : NaN; S.place = { way: !pick ? "none" : pick.clip ? "cut" : "in place", of: !pick ? "" : pick.src === e ? "extent" : pick.src === this.standIn ? "stand-in" : "overview", moved: e ? [(cam.x - e.cam0.x) * k, (cam.y - e.cam0.y) * k] : null, ...S.rest() }; }
			return pick;
		};
		w.heldStop = S;
		const end = () => { delete o.heldRasterSource; w.requestAnimationFrame = raf; w.cancelAnimationFrame = cancel; S.done = true; S.tell(); };
		w.zoomDrift.continuousPinch(ratio, false, true, false, { startScale, hover: true, moving: true, stand: stand ?? undefined }).then((r: any) => { S.out = r; end(); }, (e: unknown) => { S.error = String(e); end(); });
	}, [startScale, ratio, stand ?? null] as const);
	const looks: HeldLook[] = [];
	let at = await page.evaluate(() => (window as any).heldStop.wait());
	while (!at.done) {
		looks.push(await look(page, dsf));
		await page.evaluate(() => (window as any).heldStop.go());
		at = await page.evaluate(() => (window as any).heldStop.wait());
	}
	if (at.error) throw Error(at.error);
	const { r, place, rest } = await page.evaluate(() => { const s = (window as any).heldStop; return { r: s.out, place: s.place, rest: s.rest() }; });
	return { r, looks, place, rest };
}
