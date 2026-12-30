import { MapMode, type Text } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import type { CameraState } from "../camera/coordinates";
import { anchorTop } from "./DocumentTop";
import type { InkOverlayPlugin } from "./InkOverlay";
import { paintBeforeFrame } from "./InkOverlayReload";
import { slideWillWait } from "./SlideWaits";
import { scrollWatched, weScroll } from "./WhoScrolls";

interface Stands { painted: number; told: number }
export interface Row { pos: number; foot: boolean; el: Element; nth?: number; landed: Stands }

interface Own {
	px: number;
	from: number | null;
	left: number;
	top: number;
	scrollLeft: number;
	scrollTop: number;
	row: Row | null;
	path: string | null;
	zoom: number;
	changed: boolean;
	ahead?: { dy: number; id: string };
	off?: { x: number; y: number };
	laid: object | null;
	low: number;
	came: boolean;
	paid: boolean;
}
const own = new WeakMap<InkOverlayPlugin, Own>();

function count(o: InkOverlayPlugin, at: Own): void {
	if (at.from === null) return;
	const now = o.view.scrollDOM.scrollTop;
	at.px += now - at.from;
	at.from = now;
}

function watch(o: InkOverlayPlugin): void {
	const at = own.get(o);
	if (!at || at.from !== null) return;
	at.from = o.view.scrollDOM.scrollTop;
	queueMicrotask(() => { count(o, at); at.from = null; });
}

const growing = new WeakMap<InkOverlayPlugin, { until: number; path: string | null }>();
export function rowsCanGrow(o: InkOverlayPlugin, ms: number): void { growing.set(o, { until: performance.now() + ms, path: o.lastPath }); }
export function canGrow(o: InkOverlayPlugin): boolean {
	const now = growing.get(o);
	return !!now && performance.now() < now.until && o.lastPath === now.path;
}

const drawn = (el: Element, r: DOMRect): boolean => r.height > 0 && !el.classList.contains("cm-gap");

function stands(o: InkOverlayPlugin, row: Omit<Row, "landed">): Stands {
	const view = o.view, block = view.lineBlockAt(row.pos), edge = row.foot ? "bottom" : "top";
	let el: Element | null | undefined = row.el;
	if (!el.isConnected || view.posAtDOM(el) !== row.pos) {
		const all = Array.from(view.contentDOM.children).filter((c) => !c.classList.contains("cm-gap") && view.posAtDOM(c) === row.pos);
		el = row.nth !== undefined ? all[row.nth] : row.foot ? all.at(-1) : all[0];
	}
	const r = el?.getBoundingClientRect();
	return {
		painted: el && r && drawn(el, r) ? (r[edge] - anchorTop(view, o.contentStyle?.paddingTop, o.cssScale)) / o.scale : NaN,
		told: block[edge] / ((view.scaleY || 1) * o.fontZoom),
	};
}

function asked<T>(ask: () => T): T | null {
	try { return ask(); } catch (err) { console.error("[handwriting] reading the row under the pen failed", err); return null; }
}

export function rowUnder(o: InkOverlayPlugin, y: number): Row | null {
	const view = o.view;
	let el: Element | null = null, foot = false;
	for (let c = view.contentDOM.firstElementChild ?? null; c; c = c.nextElementSibling) {
		const r = c.getBoundingClientRect();
		if (!drawn(c, r)) continue;
		if (r.top > y) break;
		el = c;
		foot = r.bottom <= y;
	}
	if (!el) return null;
	const pos = view.posAtDOM(el);
	for (let prev = el.previousElementSibling; !foot && prev && view.posAtDOM(prev) === pos; prev = prev.previousElementSibling) el = prev;
	const row = { pos, foot, el };
	return { ...row, landed: stands(o, row) };
}

export function contactBegins(o: InkOverlayPlugin, y: number): void {
	const rect = o.router?.rect;
	if (!rect) return;
	const { scrollLeft, scrollTop } = o.view.scrollDOM, { left, top } = rect, held = holds.get(o)?.row;
	const row = held ? asked(() => ({ ...held, landed: stands(o, held) })) : canGrow(o) ? asked(() => rowUnder(o, y)) : null;
	own.set(o, { px: 0, from: null, left, top, scrollLeft, scrollTop, row, path: o.filePath(), zoom: o.pinchScaleNow, changed: false, laid: null, low: 0, came: false, paid: false });
}

const ID_ROW = /^---\nhandwriting-page-id:.*\n---\n|^handwriting-page-id:.*\n/m;
const wordsTo = (doc: Text, pos: number): string => doc.sliceString(0, pos).replace(ID_ROW, "");

function follow<R extends Omit<Row, "landed">>(row: R | null, u: ViewUpdate): R | null {
	const on = row && u.changes.mapPos(row.pos, 1, MapMode.TrackAfter);
	if (!row || on === null) return null;
	const was = u.startState.doc, now = u.state.doc, pos = now.lineAt(on).from;
	return wordsTo(was, row.foot ? was.length : row.pos) === wordsTo(now, row.foot ? now.length : pos) ? { ...row, pos } : null;
}

export function inkWentAhead(o: InkOverlayPlugin, dy: number, id: string): void {
	const at = own.get(o);
	if (at) at.ahead = { dy: (at.ahead?.dy ?? 0) + dy, id };
}

export function rowShift(o: InkOverlayPlugin, owed: number, reframe: number): number {
	const at = own.get(o), row = at?.row;
	if (at?.laid) o.syncCamera();
	if (!at?.changed || o.pinchPreview || o.pinchScaleNow !== at.zoom || o.filePath() !== at.path) return owed;
	if (!row) return at.laid && reframe === 1 ? (at.paid ? 0 : owed) + at.low * o.cssScale / o.scale : owed;
	const least = at.laid ? Math.min(1, 1 / o.scale) : 1;
	const way = (): number => {
		const now = asked(() => stands(o, row));
		if (!now) return NaN;
		const as = Number.isFinite(now.painted) && Number.isFinite(row.landed.painted) ? "painted" : "told";
		return now[as] - row.landed[as] * reframe;
	};
	const toCome = at.ahead?.dy ?? 0;
	if (reframe === 1 && Math.abs(way()) < least) return toCome;
	o.syncCamera();
	const went = way();
	return Number.isFinite(went) ? (Math.abs(went) < least ? 0 : went) + toCome : owed;
}

export function contactEnds(o: InkOverlayPlugin): void {
	const at = own.get(o);
	if (at?.px) o.router?.refreshRect();
	if (at?.laid && o.container) o.syncCamera();
	own.delete(o);
	const held = holds.get(o);
	if (held && !held.asked) handMoved(o, held);
}

interface Held { row: Omit<Row, "landed">; place: number; page: number; readonly until: number; readonly of: string; asked: boolean; busy: boolean }
const holds = new WeakMap<InkOverlayPlugin, Held>();

const pageAt = (o: InkOverlayPlugin): number => o.viewportPan.y - (o.view.scrollDOM.scrollTop + (o.scrollResidual?.y ?? 0)) * o.cssScale;
const takenIn = (o: InkOverlayPlugin): string => [o.lastPath, o.canvasMode, o.pinchScaleNow, o.view.scrollDOM.offsetWidth, o.view.scrollDOM.offsetHeight].join();

function edgeAt(o: InkOverlayPlugin, row: Omit<Row, "landed">): number {
	const is = asked(() => stands(o, row));
	return is ? anchorTop(o.view, o.contentStyle?.paddingTop, o.cssScale) + (Number.isFinite(is.painted) ? is.painted : is.told) * o.scale : NaN;
}

export function holdRow(o: InkOverlayPlugin, row: Omit<Row, "landed">, ms: number): void {
	const place = edgeAt(o, row);
	if (Number.isFinite(place)) holds.set(o, { row, place, page: pageAt(o), until: performance.now() + ms, of: takenIn(o), asked: false, busy: false });
}
export function rowLetGo(o: InkOverlayPlugin): void { holds.delete(o); }
export const rowHeld = (o: InkOverlayPlugin): boolean => holds.has(o);

function handMoved(o: InkOverlayPlugin, held: Held): number {
	const by = pageAt(o) - held.page;
	held.page += by;
	if (Math.abs(by) > 1) held.place += by;
	return by;
}

function over(o: InkOverlayPlugin, held: Held): boolean {
	return holds.get(o) !== held || o.retiring || !o.container || !!o.pinchPreview || !!o.panAnchorHold || !!o.bounceState || o.view.scrollDOM.clientHeight === 0 || takenIn(o) !== held.of ||
		(!own.has(o) && performance.now() > held.until);
}

function rowGrows(o: InkOverlayPlugin, u: ViewUpdate): void {
	const held = holds.get(o);
	if (!held || held.busy) return;
	const under = own.has(o);
	if (u.docChanged) {
		const row = follow(held.row, u), was = u.startState.doc, now = u.state.doc;
		if (!row || (!under && wordsTo(was, was.length) !== wordsTo(now, now.length))) { rowLetGo(o); return; }
		held.row = row;
	}
	if (held.asked) return;
	if (over(o, held) || (Math.abs(handMoved(o, held)) > 1 && !under)) { rowLetGo(o); return; }
	held.asked = true;
	queueMicrotask(() => { rowStays(o); });
}

export function rowStays(o: InkOverlayPlugin): void {
	const held = holds.get(o);
	if (!held?.asked) return;
	held.asked = false;
	if (over(o, held)) { rowLetGo(o); return; }
	const at = own.get(o), view = o.view, lies = (): number => (o.container?.getBoundingClientRect().top ?? 0) + o.viewportPan.y, shown = o.shownMoves, pan = o.viewportPan.y;
	if (at) count(o, at);
	const px = at?.px ?? 0, from = lies(), page = held.page;
	held.busy = true;
	try {
		for (let round = 0; round < 5; round++) {
			view.requestMeasure();
			view.elementAtHeight(0);
			if (!at && o.regularPage) o.syncRegularPage(true);
			const off = edgeAt(o, held.row) - held.place, was = pageAt(o);
			if (!(Math.abs(off) > 0.5)) break;
			goBy(o, 0, off, () => was - pageAt(o));
			if (pageAt(o) === was) break;
		}
	} catch (err) {
		rowLetGo(o);
		console.error("[handwriting] holding the row under the pen failed", err);
	} finally {
		held.busy = false;
		held.page = pageAt(o);
		if (at) { at.from = null; layerStays(o, at, px + (from - lies()) / o.cssScale); }
	}
	if (at) return;
	if (held.page !== page || o.shownMoves !== shown) { o.syncCamera(); paintBeforeFrame(o); }
	if (o.viewportPan.y !== pan) slideWillWait(o);
}

function layerStays(o: InkOverlayPlugin, at: Own, up: number): void {
	const router = o.router, band = o.band, erases = o.mode === "erase", grid = o.committedBacking ?? o.backingNow();
	if (up === 0) { at.px = 0; return; }
	const by = band && o.container && grid > 0 && !o.blockContact && (erases || (o.mode === "ink" && o.builder)) ? Math.round(up * grid) / grid : 0;
	at.px = up - by;
	if (!by || !band || !router) { layerMoved(o); return; }
	const box = { ...band, top: band.top + by };
	o.band = at.laid = box;
	at.low += by;
	at.paid = at.came;
	o.container?.setCssStyles(o.bandPlacement(box.left, box.top));
	if (o.pageContact?.landed) o.pageContact.landed.layer += by;
	router.refreshRect();
	if (erases) {
		const { x, zoom } = o.camera.snapshot, fresh = o.freshFrame();
		if (fresh) o.camera.setState(x, fresh.y, zoom);
	} else {
		const { left, top, width, height } = router.rect;
		router.rect = new DOMRect(left, top + at.px * o.cssScale, width, height);
	}
}

export function inkCamera(o: InkOverlayPlugin): CameraState {
	const cam = o.camera.snapshot, fresh = own.get(o)?.laid && o.frame.locked ? o.freshFrame() : null;
	return fresh ? { ...cam, y: fresh.y } : cam;
}

export function goBy(o: InkOverlayPlugin, across: number, down: number, moved: () => number): void {
	const at = o.view.scrollDOM, by = across || down;
	o.setViewportScroll(at.scrollLeft + (o.scrollResidual?.x ?? 0) + across / o.cssScale, Math.max(0, at.scrollTop + (o.scrollResidual?.y ?? 0) + down / o.cssScale));
	const rest = by - moved();
	if (Math.abs(rest) <= 1) return;
	if (across) o.viewportPan.x -= rest; else o.viewportPan.y -= rest;
	o.writeViewportPan();
}

export function heightsChanged(o: InkOverlayPlugin, u: ViewUpdate): void {
	const at = own.get(o);
	if (!u.geometryChanged) return;
	const pane = o.view.scrollDOM;
	if (u.transactions.length === 0) weScroll(pane);
	else if (scrollWatched(pane)) o.view.requestMeasure({ key: weScroll, read: () => { weScroll(pane); } });
	if (at) {
		at.changed = true;
		if (u.docChanged) {
			const was = at.row?.pos;
			at.row = follow(at.row, u);
			if (at.row && at.row.pos !== was) at.came = true;
		}
		o.eraserBlocks?.moved();
		if (u.transactions.length > 0) o.view.requestMeasure({ key: own, read: () => watch(o) });
		else watch(o);
	}
	rowGrows(o, u);
}

export function editorScrolled(o: InkOverlayPlugin): number { return own.get(o)?.px ?? 0; }

export function rowToCome(o: InkOverlayPlugin, came = false): string | undefined {
	const at = own.get(o), id = at?.ahead?.id;
	if (at && came) at.ahead = undefined;
	return id;
}

export function onLayer<T extends { x: number; y: number }>(o: InkOverlayPlugin, s: T): T {
	const off = own.get(o)?.off;
	return off ? { ...s, x: s.x + off.x, y: s.y + off.y } : s;
}

export function layerMoved(o: InkOverlayPlugin): void {
	const router = o.router, at = own.get(o);
	if (!router) return;
	router.refreshRect();
	if (!at) return;
	o.eraserBlocks?.moved();
	router.mouseTrail.reset();
	count(o, at);
	if (at.laid && o.band && at.laid !== o.band) { at.laid = o.band; o.damage.addAll(); }
	const { left, top, width, height } = router.rect, k = o.cssScale;
	if (o.blockContact) {
		const { scrollLeft, scrollTop } = o.view.scrollDOM;
		router.rect = new DOMRect(at.left - (scrollLeft - at.scrollLeft) * k, at.top - (scrollTop - at.scrollTop - at.px) * k, width, height);
		at.off = { x: (router.rect.left - left) / k, y: (router.rect.top - top) / k };
	} else if (at.px && o.mode !== "erase") {
		router.rect = new DOMRect(left, top + at.px * k, width, height);
	}
}
