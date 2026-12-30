import "./zoomTextOutPage";
import * as Ink from "../../src/inline/InkOverlay";
import { linesLeft } from "../../src/inline/InkOverlayMeasureHold";
import type { InkStroke } from "../../src/ink/Stroke";
import type { Read } from "./regularNoteRoomPage";
import type { Look } from "./zoomTextOutPage";
import { Platform } from "./iphoneObsidianStub";

export type At = { k: number; scroll: number; range: number; pan: number; held: number; ink: number | null; end: number };
export type Leg = { start: At; last: At; lift: At; half: At; rest: At; way: number[]; first: (number | null)[]; asked: number; asStart: number };
export type Under = { id: string | null; line: number | null; from: [number, number] };
export type Grows = "in the middle of the zoom" | "after the last frame" | "never";

const PATH = "notes/old note.md", room = (window as any).room as Record<string, (...a: any[]) => any>;
const O = (): any => Ink.overlayForPath(PATH), strokes = (): InkStroke[] => Ink.inlineInk.strokes(PATH) as InkStroke[];
const frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>(r => requestAnimationFrame(() => r())); };
const middle = (): [number, number] => { const r = O().view.scrollDOM.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
const start = (s: InkStroke): [number, number] => { const r = room.read!() as Read, p = s.points[0]!; return [r.origin[0] + p.x * r.px, r.origin[1] + (p.y + O().lineAnchorDy(s)) * r.px]; };
const byId = (id: string): InkStroke => strokes().find(s => s.id === id)!;

function inkAt(x: number, y: number, px: number): number | null {
	const o = O(), held = o.heldRaster, by = ([o.committedCanvas, held && !held.cut ? held.src.pen : null] as (HTMLCanvasElement | null)[])
		.filter((c): c is HTMLCanvasElement => !!c?.width && c.isConnected && getComputedStyle(c).visibility !== "hidden").map(c => inkOn(c, x, y, px)).filter((v): v is number => v !== null);
	return by.length ? by.reduce((a, b) => Math.abs(b) < Math.abs(a) ? b : a) : null;
}
function inkOn(c: HTMLCanvasElement, x: number, y: number, px: number): number | null {
	const r = c.getBoundingClientRect(), sx = c.width / r.width, sy = c.height / r.height;
	const l = Math.round((x + 4 * px - r.left) * sx), w = Math.max(1, Math.round(20 * px * sx)), t = Math.max(0, Math.round((y - 20 * px - r.top) * sy)), h = Math.min(c.height, Math.round((y + 20 * px - r.top) * sy)) - t;
	if (l < 0 || l + w > c.width || h <= 0) return null;
	const d = c.getContext("2d")!.getImageData(l, t, w, h).data;
	let from = -1, off: number | null = null;
	for (let i = 0; i <= h; i++) {
		let on = false;
		for (let j = i * w * 4 + 3; i < h && j < (i + 1) * w * 4; j += 4) if (d[j]! > 40) on = true;
		if (on && from < 0) from = i;
		if (on || from < 0) continue;
		const by = (t + (from + i) / 2) / sy + r.top - y;
		if (off === null || Math.abs(by) < Math.abs(off)) off = by;
		from = -1;
	}
	return off;
}

function at(u: Under, resting: boolean): At {
	const o = O(), s = o.view.scrollDOM as HTMLElement, [x, y] = middle(), px = (o.fontZoom || 1) * o.cssScale, { lines } = room.look!() as Look;
	const paper = (o.view.contentDOM as HTMLElement).getBoundingClientRect().top, ends = Object.keys(lines).map(Number);
	return { k: o.pinchScaleNow, scroll: s.scrollTop, range: s.scrollHeight - s.clientHeight, pan: o.viewportPan?.y ?? 0, held: u.line === null ? paper : lines[u.line] ?? NaN,
		ink: u.id === null ? null : inkAt(resting ? start(byId(u.id))[0] : x + u.from[0] * px, y + u.from[1] * px, px), end: lines[Math.max(...ends)] ?? NaN };
}

let waits: number[] = [], told: boolean[] = [];
Object.assign(room, {
	form: (ipad: boolean) => { Object.assign(Platform, { isIosApp: ipad }); },
	loose: async (y: number): Promise<Under> => {
		const s = strokes().filter(s => !s.lineAnchor).sort((a, b) => Math.abs(a.points[0]!.y - y) - Math.abs(b.points[0]!.y - y) || Math.abs(a.points[0]!.x - 430) - Math.abs(b.points[0]!.x - 430))[0]!;
		return room.on!(s.id);
	},
	on: async (id: string, line: number | null = null): Promise<Under> => {
		const o = O();
		for (let i = 0; i < 4; i++) { o.view.scrollDOM.scrollTop += (start(byId(id))[1] - middle()[1]) / o.cssScale; await frames(10); }
		await frames(40);
		const [a, b] = start(byId(id)), [x, y] = middle(), px = (room.read!() as Read).px;
		return { id, line, from: [(a - x) / px, (b - y) / px] };
	},
	lineAt: async (top: number): Promise<Under> => {
		O().view.scrollDOM.scrollTop = top; await frames(40);
		const y = middle()[1], [line] = Object.entries((room.look!() as Look).lines).filter(([, t]) => t <= y).sort((a, b) => b[1] - a[1])[0]!;
		return { id: null, line: Number(line), from: [0, 0] };
	},
	middleOfThePane: (): number => middle()[1],
	watchPens: (): void => {
		const o = O(), cb = o.router.cb, down = cb.onPenDown, read = o.measureOutOfPane;
		waits = []; told = [];
		cb.onPenDown = function (s: unknown, e: PointerEvent, ...a: unknown[]) { waits.push(Math.round((performance.now() - e.timeStamp) * 10) / 10); return down.call(this, s, e, ...a); };
		o.measureOutOfPane = function (...a: unknown[]) { const coming = o.router.claimY !== null, said = read.apply(this, a); if (coming) told.push(said); return said; };
	},
	pens: (): { waits: number[]; told: boolean[] } => ({ waits, told }),
	linesLeft: (): boolean => linesLeft(O().view),
	lineOf: (id: string): number | null => byId(id).lineAnchor?.line ?? null,
	inFile: (): string => JSON.stringify(JSON.parse(room.file!()).strokes),
	leg: async (k: number, u: Under, grows: Grows = "never"): Promise<Leg> => {
		const o = O(), router = o.router, sd = o.view.scrollDOM as HTMLElement, [x, y] = middle(), from = o.pinchScaleNow, touch = (type: string) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
		const apart = (half: number) => { router.touchPos.set(781, { x: x - half, y }); router.touchPos.set(782, { x: x + half, y }); };
		const grow = (): void => {
			const over = document.querySelector<HTMLElement>(".metadata-container")!, top = () => o.view.contentDOM.getBoundingClientRect().top as number, was = top();
			over.style.height = `${over.offsetHeight + 60}px`; sd.scrollTop += (top() - was) / o.cssScale;
		};
		const first = at(u, true), began = sd.scrollTop;
		apart(100); router.beginPinch(touch("pointerdown"));
		for (let i = 1; i <= 16; i++) { apart(100 * (k / from) ** (i / 16)); router.updatePinch(touch("pointermove")); if (i === 8 && grows === "in the middle of the zoom") grow(); await frames(1); }
		for (let i = 0; i < 30 && Math.abs(o.pinchScaleNow / k - 1) > 1e-9; i++) { apart((router.touchPos.get(782).x - x) * k / o.pinchScaleNow); router.updatePinch(touch("pointermove")); await frames(2); }
		await frames(3);
		if (grows === "after the last frame") grow();
		const last = at(u, false), outer = o.cssScale / o.pinchScaleNow, way: number[] = [];
		let asked = NaN;
		const own = Object.prototype.hasOwnProperty.call(o, "commitCameraScale"), real = o.commitCameraScale;
		o.commitCameraScale = function (n: number, to: { top: number }, ...a: unknown[]) { if (Number.isNaN(asked)) asked = to.top; return real.call(this, n, to, ...a); };
		try { router.touchPos.delete(782); router.endPinch(touch("pointerup"), { x, y }); router.touchPos.clear(); router.cb.onAllContactsLifted(); } finally { if (own) o.commitCameraScale = real; else delete o.commitCameraScale; }
		const painted = () => new Promise<void>(r => requestAnimationFrame(() => setTimeout(r, 0)));
		await painted();
		const lift = at(u, true), inks = [lift.ink];
		for (let i = 0; i < 36; i++) {
			await (i < 5 ? painted() : frames(1));
			const now = at(i < 5 ? u : { ...u, id: null }, true);
			way.push(Math.round((now.held - last.held) * 100) / 100);
			if (i < 5) inks.push(now.ink);
		}
		const half = at(u, true);
		await frames(40);
		return { start: first, last, lift, half, rest: at(u, true), way, first: inks, asked, asStart: Math.max(0, began - last.pan / (outer * o.pinchScaleNow)) };
	},
});
