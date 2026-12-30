import { EditorView } from "@codemirror/view";
import { contentOrigin } from "../../src/inline/ContentOrigin";
import { inlineInk, instances, setInlineTool } from "../../src/inline/InkOverlay";
import "./inkAfterZoomPage";

const overlay = (): any => [...instances].at(-1), pane = (): EditorView => overlay().view, scale = (): number => (overlay().cssScale || 1) * (overlay().fontZoom || 1);
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r())), frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); }, r2 = (v: number) => Math.round(v * 100) / 100 + 0;
const strokes = (): any[] => inlineInk.strokes(overlay().filePath()) as any[];
const high = (s: any): number => { const o = overlay(), el = pane().contentDOM; return el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop) * (o.cssScale || 1) + (s.bbox.y + s.bbox.height / 2 + o.lineAnchorDy(s)) * scale(); };
const till = async (at: number) => { while (performance.now() < at) await new Promise<void>((r) => setTimeout(r, Math.min(20, Math.max(1, at - performance.now())))); };

function painted(left: number, top: number, right: number, bottom: number): { x: number; y: number; wide: number } | null {
	let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
	for (const c of Array.from(pane().dom.closest(".view-content")!.querySelectorAll("canvas"))) {
		const box = c.getBoundingClientRect(), k = c.width / box.width;
		if (!(k > 0) || getComputedStyle(c).visibility === "hidden") continue;
		const x0 = Math.max(0, Math.floor((left - box.left) * k)), y0 = Math.max(0, Math.floor((top - box.top) * k)), x1 = Math.min(c.width, Math.ceil((right - box.left) * k)), y1 = Math.min(c.height, Math.ceil((bottom - box.top) * k));
		if (!(x1 > x0 && y1 > y0)) continue;
		const { data, width } = c.getContext("2d")!.getImageData(x0, y0, x1 - x0, y1 - y0);
		for (let i = 3; i < data.length; i += 4) if (data[i]! > 100) { const px = (i - 3) / 4, at = box.left + (x0 + (px % width) + 0.5) / k, down = box.top + (y0 + Math.floor(px / width) + 0.5) / k; l = Math.min(l, at); r = Math.max(r, at); t = Math.min(t, down); b = Math.max(b, down); }
	}
	return r < l ? null : { x: (l + r) / 2, y: (t + b) / 2, wide: r - l };
}

export interface Look { ms: number; there: number; seen: number; off: number }
function look(since: number): Look {
	const p = pane().scrollDOM.getBoundingClientRect(), left = contentOrigin(pane().contentDOM).left!, k = scale();
	let there = 0, seen = 0, off = 0;
	for (const s of strokes().filter((q) => q.id.startsWith("old-"))) {
		const y = high(s), half = (s.bbox.width / 2) * k, x = left + s.bbox.x * k + half;
		if (x - half < p.left + 10 || x + half > p.right - 30 || y < p.top + 20 || y > p.bottom - 30) continue;
		there++;
		const is = painted(x - half - 30, y - 6, x + half + 30, y + 6);
		if (is) { seen++; off = Math.max(off, Math.hypot(is.x - x, is.y - y)); }
	}
	return { ms: Math.round(performance.now() - since), there, seen, off: r2(off) };
}

export interface Jump { ms: number; to?: number; by?: number }
export interface Then { pen?: number; fingers?: number }
export interface Paint { ms: number; what: "all" | number; zooming: boolean }
export interface Wrote { ms: number; writing: boolean; lifted: boolean; later: boolean; off: number; row: number; line: number | null; made: number }
export interface Landed { zoom: number; scrolled: [number, number]; level: number; went: number; rolls: number; told: number; looks: Look[]; paints: Paint[]; asked: string[]; blank: number; pictures: number; wrote: Wrote | null; again: number }

Object.assign((window as any).ra, {
	async lands(k: number, at: number, jump: Jump | null, then: Then, when: number[], every = false, atTop = false): Promise<Landed> {
		const o = overlay(), router = o.router, s = pane().scrollDOM, p = s.getBoundingClientRect(), x = p.left + p.width * at, y = atTop ? p.top + 1 : (p.top + p.bottom) / 2, touch = (type: string) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
		const apart = (half: number) => { router.touchPos.set(781, { x: x - half, y }); router.touchPos.set(782, { x: x + half, y }); };
		const fingers = async (to: number, steps: number, still = 0) => {
			const from = o.pinchScaleNow;
			apart(80); router.beginPinch(touch("pointerdown"));
			for (let i = 1; i <= steps; i++) { apart(80 * (to / from) ** (i / steps)); router.updatePinch(touch("pointermove")); await frame(); if (i === steps >> 1) await till(performance.now() + still); }
		};
		const up = () => { router.touchPos.delete(782); router.endPinch(touch("pointerup"), { x, y }); router.touchPos.clear(); router.cb.onAllContactsLifted(); };
		await fingers(k, 24);
		for (let i = 0; i < 30 && Math.abs(o.pinchScaleNow / k - 1) > 1e-9; i++) { apart((router.touchPos.get(782).x - x) * k / o.pinchScaleNow); router.updatePinch(touch("pointermove")); await frames(2); }
		await frames(2);
		const paints: Paint[] = [], asked: string[] = [], own = o.paintCommittedWork, asks = o.scheduleRepaint;
		let lifted = performance.now(), again = 0;
		o.paintCommittedWork = function (cam: unknown, work: "all" | unknown[], ...more: unknown[]) { if (work === "all" || work.length) paints.push({ ms: Math.round(performance.now() - lifted), what: work === "all" ? "all" : work.length, zooming: !!o.pinchPreview }); return own.call(this, cam, work, ...more); };
		o.scheduleRepaint = function (...a: unknown[]) { asked.push(`${Math.round(performance.now() - lifted)} ${a[0] ?? "whole"}`); return asks.apply(this, a); };
		up();
		lifted = performance.now();
		const stood: [number, number] = [r2(s.scrollLeft), r2(s.scrollTop)], landed: number = o.pinchScrollAt, level = strokes().map(high).filter((h) => h >= p.top + 20 && h <= p.bottom - 30).length;
		let since = lifted, went = 0, told = -1, blank = 0, pictures = 0, wrote: Wrote | null = null;
		if (every) {
			const channel = new MessageChannel(), most = look(lifted).there, next = () => { if (performance.now() - lifted > 700) return; channel.port2.postMessage(0); requestAnimationFrame(next); };
			channel.port1.onmessage = () => { const l = look(lifted); pictures++; if (l.seen < Math.min(l.there, most) || l.off > 1) blank++; };
			requestAnimationFrame(next);
		}
		if (jump) {
			await till(lifted + jump.ms);
			s.addEventListener("scroll", () => { told = Math.round(performance.now() - landed); }, { once: true });
			const from = s.scrollLeft;
			s.scrollLeft = jump.to ?? from + jump.by!;
			since = performance.now(); went = r2(s.scrollLeft - from);
		}
		if (then.fingers !== undefined) {
			await till(since + then.fingers);
			const had = paints.length;
			await fingers(k * 0.8, 30, 300);
			again = paints.slice(had).length;
			up(); await frames(4);
		}
		if (then.pen !== undefined) {
			const left = contentOrigin(pane().contentDOM).left!, ink = strokes().map(high), v = pane();
			const el = (Array.from(v.contentDOM.children) as HTMLElement[]).filter((e) => e.classList.contains("cm-line")).find((e) => { const r = e.getBoundingClientRect(), mid = (r.top + r.bottom) / 2; return mid > y + 60 && ink.every((i) => Math.abs(i - mid) > 20); })!;
			const box = el.getBoundingClientRect(), down = (box.top + box.bottom) / 2, x0 = left + 420 * scale(), had = new Set(strokes().map((q) => q.id));
			const send = (type: string, dx: number, buttons: number) => (document.elementFromPoint(x0 + dx, down) ?? v.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 78, isPrimary: true, clientX: x0 + dx, clientY: down, buttons, pressure: buttons ? 0.5 : 0 }));
			const seen = () => (painted(x0 - 5, down - 8, x0 + 65, down + 8)?.wide ?? 0) > 30, row = v.state.doc.lineAt(v.posAtDOM(el)).number;
			setInlineTool("pen");
			await till(since + then.pen);
			const ms = Math.round(performance.now() - since);
			send("pointerdown", 0, 1);
			for (let i = 1; i <= 12; i++) { await frame(); send("pointermove", i * 5, 1); }
			await frames(2);
			const writing = seen();
			send("pointerup", 60, 0); await frames(3);
			const atLift = seen(), made = strokes().filter((q) => !had.has(q.id));
			await till(performance.now() + 1000);
			const q = made[0], place = q ? { x: contentOrigin(v.contentDOM).left! + (q.bbox.x + q.bbox.width / 2) * scale(), y: high(q) } : null;
			wrote = { ms, writing, lifted: atLift, later: seen(), off: place ? r2(Math.hypot(place.x - x0 - 30, place.y - down)) : 1e6, row, line: q ? strokes().find((z) => z.id === q.id)?.lineAnchor?.line ?? null : null, made: made.length };
		}
		const looks: Look[] = [];
		for (const ms of when) { await till(since + ms); looks.push(look(since)); }
		delete o.paintCommittedWork; delete o.scheduleRepaint;
		return { zoom: r2(o.pinchScaleNow * 100), scrolled: stood, level, went, rolls: s.scrollHeight - s.clientHeight, told, looks, paints, asked, blank, pictures, wrote, again };
	},
});
