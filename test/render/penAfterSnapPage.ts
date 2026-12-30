import { EditorView } from "@codemirror/view";
import { contentOrigin } from "../../src/inline/ContentOrigin";
import { inlineInk, instances, setInlineTool } from "../../src/inline/InkOverlay";
import "./inkAfterZoomPage";

const overlay = (): any => [...instances].at(-1), pane = (): EditorView => overlay().view, scale = (): number => (overlay().cssScale || 1) * (overlay().fontZoom || 1);
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r())), shown = async () => { await frame(); await new Promise<void>((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); }); }, frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); }, r2 = (v: number) => Math.round(v * 100) / 100 + 0;
const rows = () => (Array.from(pane().contentDOM.children) as HTMLElement[]).filter((el) => el.classList.contains("cm-line"));
const rowAt = (y: number): [number, number] | null => { const el = rows().find((e) => { const r = e.getBoundingClientRect(); return r.top <= y && y < r.bottom; }); return el ? [pane().state.doc.lineAt(pane().posAtDOM(el)).number, r2((y - el.getBoundingClientRect().top) / scale())] : null; };

function wordOf(n: number): { x: number; y: number } | null {
	const el = rows().find((e) => pane().state.doc.lineAt(pane().posAtDOM(e)).number === n);
	if (!el) return null;
	const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
	for (let t = texts.nextNode(); t; t = texts.nextNode()) {
		const at = t.nodeValue!.search(/\S/);
		if (at < 0) continue;
		range.setStart(t, at); range.setEnd(t, at + 1);
		const box = range.getBoundingClientRect();
		if (box.width > 0) return { x: box.left, y: box.top };
	}
	return null;
}

function painted(x: number, long: number, y: number): { x: number; y: number } | null {
	let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
	for (const c of Array.from(pane().dom.closest(".view-content")!.querySelectorAll("canvas"))) {
		const box = c.getBoundingClientRect(), k = c.width / box.width, left = Math.max(0, Math.floor((x - 60 - box.left) * k)), top = Math.max(0, Math.floor((y - 30 - box.top) * k)), right = Math.min(c.width, Math.ceil((x + long + 60 - box.left) * k)), bottom = Math.min(c.height, Math.ceil((y + 30 - box.top) * k));
		if (!(right > left && bottom > top) || getComputedStyle(c).visibility === "hidden") continue;
		const { data, width } = c.getContext("2d")!.getImageData(left, top, right - left, bottom - top);
		for (let i = 3; i < data.length; i += 4) if (data[i]! > 127) { const px = (i - 3) / 4, at = box.left + (left + (px % width) + 0.5) / k, down = box.top + (top + Math.floor(px / width) + 0.5) / k; l = Math.min(l, at); r = Math.max(r, at); t = Math.min(t, down); b = Math.max(b, down); }
	}
	return r < l ? null : { x: (l + r) / 2, y: (t + b) / 2 };
}

export interface Look { zoom: number; sizes: [number, number, number]; painted: [number, number] | null; first: [number, number]; last: [number, number]; row: [number, number] | null; line: number | null; word: [number, number] | null; stands: [number, number][] | null }
export interface Written { let: number; ms: number; zoom: number; over: [[number, number] | null, [number, number] | null]; made: number; lift: Look }
export interface Landed extends Written { id: string; seen: [number, number]; far: number; pictures: number; words: [[number, number] | null, [number, number] | null, [number, number] | null] }
export interface Place { left: number; high: number }
export interface Went { from: number; to: number; right: number; down: number }

let way = { id: "", x: 0, y: 0, long: 40, row: 0 }, went: Went[] = [];
const look = (): Look => {
	const { id, x, y, long, row } = way, o = overlay(), s = inlineInk.strokes(o.filePath()).find((q) => q.id === id)!, el = pane().contentDOM, left = contentOrigin(el).left!, zero = el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop) * (o.cssScale || 1);
	const at = (p: { x: number; y: number }) => ({ x: left + p.x * scale(), y: zero + (p.y + o.lineAnchorDy(s)) * scale() }), a = at(s.points[0]!), b = at(s.points.at(-1)!), ink = painted(x, long, y), w = wordOf(row);
	const from = (p: { x: number; y: number }): [number, number] => [r2((p.x - w!.x) / scale()), r2((p.y - w!.y) / scale())];
	return { zoom: r2(o.pinchScaleNow * 100), sizes: [o.pinchScaleNow, o.cssScale, o.fontZoom], painted: ink && [r2(ink.x - x - long / 2), r2(ink.y - y)], first: [r2(a.x - x), r2(a.y - y)], last: [r2(b.x - x - long), r2(b.y - y)], row: rowAt((a.y + b.y) / 2), line: s.lineAnchor?.line ?? null, word: w && [r2(w.x - x), r2(w.y - y)], stands: w && ink && [from(ink), from(a), from(b)] };
};
function follow(n: number): void {
	const up = performance.now();
	let was = wordOf(n), then = up;
	went = [];
	const step = () => {
		const is = wordOf(n), now = performance.now(), last = went.at(-1);
		if (is && was && Math.hypot(is.x - was.x, is.y - was.y) > 0.02) {
			if (last && then - up - last.to < 200) { last.to = Math.round(now - up); last.right = r2(last.right + is.x - was.x); last.down = r2(last.down + is.y - was.y); }
			else went.push({ from: Math.round(then - up), to: Math.round(now - up), right: r2(is.x - was.x), down: r2(is.y - was.y) });
		}
		was = is ?? was; then = now;
		if (now - up < 7000) requestAnimationFrame(step);
	};
	requestAnimationFrame(step);
}

async function fingers(k: number): Promise<{ painted: number; y0: number; lift: () => void }> {
	const o = overlay(), router = o.router, p = pane().scrollDOM.getBoundingClientRect(), mid = (p.left + p.right) / 2, y0 = (p.top + p.bottom) / 2, from = o.pinchScaleNow, touch = (type: string) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
	const apart = (half: number) => { router.touchPos.set(781, { x: mid - half, y: y0 }); router.touchPos.set(782, { x: mid + half, y: y0 }); };
	apart(80); router.beginPinch(touch("pointerdown"));
	for (let i = 1; i <= 24; i++) { apart(80 * (k / from) ** (i / 24)); router.updatePinch(touch("pointermove")); await frame(); }
	for (let i = 0; i < 30 && Math.abs(o.pinchScaleNow / k - 1) > 1e-9; i++) { apart((router.touchPos.get(782).x - mid) * k / o.pinchScaleNow); router.updatePinch(touch("pointermove")); await frames(2); }
	await frames(2);
	return { painted: o.pinchScaleNow, y0, lift: () => { router.touchPos.delete(782); router.endPinch(touch("pointerup"), { x: mid, y: y0 }); router.touchPos.clear(); router.cb.onAllContactsLifted(); } };
}
async function writes(x: number, y: number, down: () => void, up: () => void, of: () => number): Promise<{ id: string; made: number }> {
	const path = overlay().filePath(), had = new Set(inlineInk.strokes(path).map((s) => s.id));
	const send = (type: string, dx: number, buttons: number) => (document.elementFromPoint(x + dx, y) ?? pane().contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 78, isPrimary: true, clientX: x + dx, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
	send("pointerdown", 0, 1); down();
	for (let i = 1; i <= 8; i++) { await frame(); send("pointermove", i * 5, 1); }
	send("pointerup", 40, 0); up(); await frames(2);
	const made = inlineInk.strokes(path).filter((s) => !had.has(s.id));
	if (made.length !== 1) throw new Error(`the pen made ${made.length} strokes`);
	way = { id: made[0]!.id, x, y, long: 40, row: of() };
	return { id: way.id, made: made.length };
}

Object.assign((window as any).ra, {
	async lets(k: number, ms: number): Promise<Written> {
		const o = overlay(), p = pane().scrollDOM.getBoundingClientRect(), { painted, y0, lift } = await fingers(k);
		lift();
		const lifted = performance.now();
		setInlineTool("pen");
		while (performance.now() - lifted < ms - 8) await frame();
		const box = rows().map((el) => el.getBoundingClientRect()).find((r) => r.top > y0 + 150)!, y = (box.top + box.bottom) / 2, x = Math.min(p.right - 120, Math.max(p.left + 40, contentOrigin(pane().contentDOM).left! + 380 * scale()));
		const before = rowAt(y), took = performance.now() - lifted;
		let after: [number, number] | null = null, zoom = 0;
		const { made } = await writes(x, y, () => { after = rowAt(y); zoom = r2(o.pinchScaleNow * 100); }, () => follow(after?.[0] ?? 0), () => after?.[0] ?? 0);
		return { let: r2(painted * 100), ms: Math.round(took), zoom, over: [before, after], made, lift: look() };
	},
	async lands(k: number, pictures: number): Promise<Landed> {
		const o = overlay(), p = pane().scrollDOM.getBoundingClientRect(), { painted, y0, lift } = await fingers(k);
		await shown();
		const far = (r: DOMRect) => Math.abs((r.top + r.bottom) / 2 - y0 - 300), box = rows().map((el) => el.getBoundingClientRect()).reduce((a, b) => (far(b) < far(a) ? b : a)), y = (box.top + box.bottom) / 2;
		const seen: [number, number] = [rowAt(y)![0], r2((y - box.top) / painted)], x = Math.min(p.right - 120, Math.max(p.left + 40, wordOf(seen[0])!.x + 380 * painted)), word = (): [number, number] | null => { const w = wordOf(seen[0]); return w && [r2(w.x - x), r2(w.y - y)]; };
		const words: Landed["words"] = [word(), null, null], over: Written["over"] = [null, null];
		let many = 0, on = true, zoom = 0, after = 0;
		const count = () => { if (!on) return; many++; requestAnimationFrame(count); };
		requestAnimationFrame(count);
		follow(seen[0]);
		lift();
		const lifted = performance.now();
		for (let i = 0; i < 20; i++) await Promise.resolve();
		for (let i = 0; i < pictures; i++) await shown();
		over[0] = rowAt(y); words[1] = word();
		const took = performance.now() - lifted;
		const { id, made } = await writes(x, y, () => { on = false; after = many; over[1] = rowAt(y); words[2] = word(); zoom = r2(o.pinchScaleNow * 100); }, () => {}, () => seen[0]);
		return { id, let: r2(painted * 100), ms: Math.round(took), zoom, over, made, seen, far: r2(y - y0), pictures: after, words, lift: look() };
	},
	async pens(n: number, down: number): Promise<{ id: string; lift: Look }> {
		const el = rows().find((e) => pane().state.doc.lineAt(pane().posAtDOM(e)).number === n)!, { id } = await writes(wordOf(n)!.x + 380 * scale(), el.getBoundingClientRect().top + down * scale(), () => {}, () => {}, () => n);
		return { id, lift: look() };
	},
	place(): Place {
		const p = pane().scrollDOM.getBoundingClientRect(), row = rows().map((el) => el.getBoundingClientRect()).find((r) => r.top > p.top)!;
		return { left: r2(contentOrigin(pane().contentDOM).left! - p.left), high: Math.round((row.bottom - row.top) * 1e4) / 1e4 };
	},
	inkNow: look,
	went: () => went,
});
