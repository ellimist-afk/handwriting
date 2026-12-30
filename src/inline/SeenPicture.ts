import { anchorTop } from "./DocumentTop";
import type { InkOverlayPlugin } from "./InkOverlay";
import { paintBeforeFrame } from "./InkOverlayReload";
import { goBy, holdRow, rowLetGo, rowStays } from "./PageUnderPen";
import { slideWaitOver } from "./SlideWaits";
import { othersMayScroll, scrolledByOthers, scrollUnwatched, watchScroll, weScroll } from "./WhoScrolls";

interface PictureRow { readonly el: Element; readonly pos: number; readonly nth: number; readonly top: number; readonly bottom: number }
interface Picture { readonly laid: number; told: number; readonly mark: string; readonly doc: unknown; readonly k: number; readonly left: number; readonly held: number | null; readonly rows: readonly PictureRow[]; others: number; going: boolean }
interface Kept { until: number; readonly path: string | null; readonly canvas: boolean; pictures: readonly Picture[]; others: number; tasks?: () => void }

type Win = Window & { ResizeObserver: typeof ResizeObserver; MessageChannel: typeof MessageChannel; PerformanceObserver?: typeof PerformanceObserver };

const keeping = new WeakMap<InkOverlayPlugin, Kept>();
const LANDING_MS = 3000;
const GLASS_MS = 34;
const BEHIND_MS = 100;
const PICTURES = 16;
const now = (o: InkOverlayPlugin): number => (o.winRef.performance ?? performance).now();
const gap = (el: Element): boolean => el.classList.contains("cm-gap");

function look(o: InkOverlayPlugin, laid: number, held: number | null, before?: Picture): Picture {
	const view = o.view, text = view.contentDOM, all = text.children, box = (el: Element): DOMRect => el.getBoundingClientRect();
	const pane = box(view.scrollDOM), words = box(text), doc = view.state.doc, ends = all.length ? [box(all[0]!).bottom, box(all[all.length - 1]!).top] : [];
	const mark = [o.cssScale, pane.left, pane.top, pane.right, pane.bottom, words.left, words.top, words.right, words.bottom, all.length, ...ends].join();
	const still = (r: PictureRow): boolean => { const is = box(r.el); return is.top === r.top && is.bottom === r.bottom; };
	if (before?.mark === mark && before.doc === doc && before.rows.every(still)) return before;
	const rows: PictureRow[] = [];
	if (!o.canvasMode || (held ?? -1) >= 0 || (words.right > pane.left && words.left < pane.right)) for (let el = text.firstElementChild, was = -1, nth = 0; el; el = el.nextElementSibling) {
		if (gap(el)) continue;
		const { top, bottom } = box(el);
		if (top >= pane.bottom) break;
		if (was < 0 && bottom <= pane.top) continue;
		const pos = view.posAtDOM(el);
		if (was < 0) for (let c = el.previousElementSibling; c && !gap(c) && view.posAtDOM(c) === pos; c = c.previousElementSibling) nth++;
		else nth = pos === was ? nth + 1 : 0;
		was = pos;
		if (bottom > top) rows.push({ el, pos, nth, top, bottom });
	}
	return { laid, told: Number.isFinite(laid) ? Infinity : laid, mark, doc, k: o.cssScale, left: words.left, held, rows, others: scrolledByOthers(view.scrollDOM), going: false };
}

function drawn(o: InkOverlayPlugin, of: Kept): boolean {
	if (keeping.get(o) !== of) return false;
	if (o.pinchPreview || of.path !== o.lastPath || of.canvas !== o.canvasMode) { of.pictures = []; return false; }
	const others = scrolledByOthers(o.view.scrollDOM), last = of.pictures[of.pictures.length - 1], next = look(o, now(o), null, last);
	next.others = others;
	next.going = others !== of.others;
	of.others = others;
	if (next === last) return false;
	of.pictures = last?.doc === next.doc ? [...of.pictures.slice(1 - PICTURES), next] : [next];
	return true;
}

function frameOver(pictures: readonly Picture[], at: number): void { for (const p of pictures) if (p.laid < at) p.told = Math.min(p.told, at); }

function longTasks(win: Win, began: (at: number) => void): { ask: () => void; end: () => void } | null {
	const Tasks = win.PerformanceObserver;
	if (!Tasks?.supportedEntryTypes?.includes("longtask")) return null;
	const all = (list: PerformanceEntryList): void => { for (const task of list) began(task.startTime); }, told = new Tasks(list => { all(list.getEntries()); });
	told.observe({ type: "longtask" });
	return { ask: () => { all(told.takeRecords()); }, end: () => { told.disconnect(); } };
}

function rowAt(o: InkOverlayPlugin, of: Picture, y: number): { row: PictureRow | undefined; under: boolean } {
	const last = of.rows[of.rows.length - 1], under = !!last && !o.canvasMode && y >= last.bottom && o.view.lineBlockAt(last.pos).to >= o.view.state.doc.length;
	return { row: under ? last : of.rows.find(r => y >= r.top && y < r.bottom), under };
}

const one = (a: number, b: number): boolean => Math.abs(a - b) <= 0.5;

export function canHaveShown(pictures: readonly Picture[], at: number, heard: number): readonly Picture[] {
	frameOver(pictures, heard);
	const all: Picture[] = [];
	for (let i = pictures.length - 1; i >= 0; i--) {
		const p = pictures[i]!;
		if (at < p.laid) continue;
		all.push(p);
		if (at >= p.told + GLASS_MS) return all;
	}
	return [];
}
export const behind = (pictures: readonly Picture[], at: number): readonly Picture[] => pictures.filter((p, i) => at >= p.laid && at < (pictures[i + 1]?.told ?? Infinity) + BEHIND_MS).reverse();
export const noWorse = (by: number, ways: readonly number[]): boolean => ways.every(way => Math.abs(by - way) <= Math.abs(way) + 1);
export function leastOf(ways: readonly number[]): number {
	let least = -1;
	for (const [i, way] of ways.entries()) {
		if (Math.abs(way) <= 1) return i;
		if (Math.sign(way) !== Math.sign(ways[0]!)) return -1;
		if (least < 0 || Math.abs(way) < Math.abs(ways[least]!)) least = i;
	}
	return least;
}
interface Seen { readonly seen: Picture; readonly row: PictureRow; readonly under: boolean }
function leastBack(o: InkOverlayPlugin, can: readonly Picture[], late: readonly Picture[], y: number): Seen | null {
	const all: { at: Seen; way: number }[] = [];
	for (const seen of can.length > 0 ? late : []) {
		const { row, under } = rowAt(o, seen, y);
		if (!row) return null;
		const at = { seen, row, under };
		all.push({ at, way: wayBack(o, at, y, standsNow(o, row)) });
	}
	const some = all.filter(a => can.includes(a.at.seen)), least = some[leastOf(some.map(a => a.way))];
	return least && noWorse(least.way, all.map(a => a.way)) ? least.at : null;
}
export function picturesOf(o: InkOverlayPlugin): readonly Picture[] {
	const of = keeping.get(o);
	of?.tasks?.();
	return of?.pictures ?? [];
}

function guarded(ask: () => void): void {
	try { ask(); } catch (e) { console.error("Handwriting: a picture of the page was not kept", e); }
}

function follow(o: InkOverlayPlugin, of: Kept): void {
	const win = o.winRef as Win, pane = o.view.scrollDOM, over = new win.MessageChannel();
	over.port1.onmessage = () => { frameOver(of.pictures, now(o)); };
	const long = longTasks(win, at => { frameOver(of.pictures, at); });
	of.tasks = long?.ask;
	const wheel = (e: WheelEvent): void => { if (!e.ctrlKey && e.composedPath().includes(pane)) othersMayScroll(pane); };
	win.addEventListener("wheel", wheel, { capture: true, passive: true });
	const laidOut = new win.ResizeObserver(() => { guarded(() => { if (drawn(o, of)) over.port2.postMessage(null); }); });
	const frame = (): void => {
		frameOver(of.pictures, now(o));
		laidOut.disconnect();
		if (keeping.get(o) !== of || o.retiring || !o.container || o.winRef !== win || now(o) > of.until) {
			if (keeping.get(o) === of) { keeping.delete(o); scrollUnwatched(pane); }
			win.removeEventListener("wheel", wheel, true);
			over.port1.close();
			long?.end();
			return;
		}
		laidOut.observe(pane);
		win.requestAnimationFrame(frame);
	};
	laidOut.observe(pane);
	win.requestAnimationFrame(frame);
}

export function keepPictures(o: InkOverlayPlugin, ms: number): Kept | null {
	if (!o.router || typeof (o.winRef as Partial<Win> | undefined)?.ResizeObserver !== "function") return null;
	const until = now(o) + ms;
	const of = keeping.get(o);
	if (of && of.path === o.lastPath && of.canvas === o.canvasMode) { of.until = Math.max(of.until, until); return of; }
	watchScroll(o.view.scrollDOM);
	const anew: Kept = { until, path: o.lastPath, canvas: o.canvasMode, pictures: [], others: scrolledByOthers(o.view.scrollDOM) };
	keeping.set(o, anew);
	guarded(() => { follow(o, anew); });
	return anew;
}

export function picturesGoOn(o: InkOverlayPlugin, ms: number): void {
	const of = keeping.get(o);
	if (of && of.path === o.lastPath && of.canvas === o.canvasMode && now(o) <= of.until) of.until = Math.max(of.until, now(o) + ms);
}

function zoomScrolls(o: InkOverlayPlugin, of: Kept): void {
	weScroll(o.view.scrollDOM);
	of.others = scrolledByOthers(o.view.scrollDOM);
}

export function zoomLands(o: InkOverlayPlugin, held: number | null): void {
	guarded(() => {
		const of = keepPictures(o, LANDING_MS);
		if (!of) return;
		of.pictures = [];
		zoomScrolls(o, of);
		if (held === null) return;
		if (o.textLeans) o.writeTextPan();
		of.pictures = [look(o, -Infinity, held)];
	});
}

export function stepComes(o: InkOverlayPlugin): void {
	slideWaitOver(o);
	guarded(() => {
		const of = keepPictures(o, LANDING_MS);
		if (!of) return;
		zoomScrolls(o, of);
		if (of.pictures.length === 0) of.pictures = [look(o, -Infinity, null)];
	});
}

export function picturesOver(o: InkOverlayPlugin): void {
	slideWaitOver(o);
	const of = keeping.get(o);
	if (of) of.pictures = [];
}

export function pictureUnderPen(o: InkOverlayPlugin): void {
	const router = o.router, y = router?.claimY ?? null, of = keeping.get(o), view = o.view, doc = view.state.doc;
	if (!router || y === null) return;
	rowStays(o);
	rowLetGo(o);
	if (!of || o.retiring || o.pinchPreview) return;
	if (router.activeIsFinger && (o.selection.size > 0 || !router.cb.fingerInk?.())) return;
	const pictures = picturesOf(o), all = pictures[0]?.doc === doc ? canHaveShown(pictures, router.claimAt, now(o)) : [], others = scrolledByOthers(view.scrollDOM);
	const can = all.some(p => p.going || p.others !== others) ? [] : all, late = behind(pictures, router.claimAt);
	of.pictures = [];
	if (of.path !== o.lastPath || of.canvas !== o.canvasMode || now(o) > of.until) return;
	const seen = leastBack(o, can, late, y), aside = can.every(p => p.k === can[0]!.k && one(p.left, can[0]!.left)) ? can[0] : undefined;
	const beside = aside && noWorse(wayAcross(o, aside, router.claimX), late.map(p => wayAcross(o, p, router.claimX))) ? aside : undefined;
	if (o.selection.size > 0 && (seen?.seen.held ?? null) === null) return;
	const down = !!seen && rowBack(o, seen, y), across = !!beside && acrossBack(o, beside, router.claimX);
	if (down || across) { o.syncCamera(); paintBeforeFrame(o); }
	const as = seen?.seen ?? look(o, -Infinity, null), { row, under } = seen ?? rowAt(o, as, y);
	if (row) holdRow(o, { pos: row.pos, nth: row.nth, el: row.el, foot: under || row.pos < (as.held ?? -1) }, of.until - now(o));
}

const wayAcross = (o: InkOverlayPlugin, seen: Picture, x: number): number => o.view.contentDOM.getBoundingClientRect().left + (x - seen.left) * o.cssScale / seen.k - x;
function acrossBack(o: InkOverlayPlugin, seen: Picture, x: number): boolean {
	const left = (): number => o.view.contentDOM.getBoundingClientRect().left, is = left(), off = wayAcross(o, seen, x);
	if (!(Math.abs(off) > 1)) return false;
	goBy(o, off, 0, () => is - left());
	return true;
}

interface Stands { readonly top: number; readonly bottom: number; readonly drawn: boolean }
function standsNow(o: InkOverlayPlugin, row: PictureRow): Stands {
	const view = o.view, el = row.el.isConnected && view.posAtDOM(row.el) === row.pos ? row.el : Array.from(view.contentDOM.children).filter(c => !gap(c) && view.posAtDOM(c) === row.pos)[row.nth], r = el?.getBoundingClientRect();
	if (r && r.height > 0) return { top: r.top, bottom: r.bottom, drawn: true };
	const zero = anchorTop(view, o.contentStyle?.paddingTop, o.cssScale), told = view.lineBlockAt(row.pos), scale = o.cssScale / (view.scaleY || 1);
	return { top: zero + told.top * scale, bottom: zero + told.bottom * scale, drawn: false };
}

function wayBack(o: InkOverlayPlugin, { seen, row, under }: Seen, y: number, { top, bottom }: Stands): number {
	const k = o.cssScale / seen.k;
	if (seen.held === null && !under && Math.abs(k - 1) > 0.005) return top + (y - row.top) / (row.bottom - row.top) * (bottom - top) - y;
	return under || row.pos < (seen.held ?? -1) ? bottom + (y - row.bottom) * k - y : top + (y - row.top) * k - y;
}

function rowBack(o: InkOverlayPlugin, seen: Seen, y: number): boolean {
	const view = o.view, at = view.scrollDOM, was = at.scrollTop;
	let is = standsNow(o, seen.row);
	for (let round = 0; round < 4 && !is.drawn; round++) {
		const top = at.scrollTop;
		o.setViewportScroll(at.scrollLeft + (o.scrollResidual?.x ?? 0), Math.max(0, top + (o.scrollResidual?.y ?? 0) + wayBack(o, seen, y, is) / o.cssScale));
		view.requestMeasure();
		view.elementAtHeight(0);
		if (o.regularPage) o.syncRegularPage(true);
		is = standsNow(o, seen.row);
		if (at.scrollTop === top) break;
	}
	const off = wayBack(o, seen, y, is), top = is.top;
	if (!(Math.abs(off) > 1)) return at.scrollTop !== was;
	goBy(o, 0, off, () => top - standsNow(o, seen.row).top);
	return true;
}
