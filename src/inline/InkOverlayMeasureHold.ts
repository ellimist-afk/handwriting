import type { EditorView } from "@codemirror/view";
import { installMethods } from "./InstallMethods";
import { drawBothSides, heightsKept } from "./HeightsFollowScale";
import { markContentForMeasure } from "./InkOverlayViewportBox";
import { oldHeights } from "./LineAnchor";
import { PINCH_SCROLL_QUIET_MS, type CmMeasureRequest, type InkOverlayPlugin, type MeasureHold, type MeasureHoldEntry } from "./InkOverlay";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		armDeferredRepaint(): void;
		clearDeferredRepaint(): void;
		holdMeasures(): void;
		resizeOutOfUpdate(): void;
		releaseMeasures(deferred?: boolean): void;
		rebasePinch(): void;
		deferPinchRaster(): boolean;
		measureOutOfPane(again?: boolean, begins?: boolean): boolean;
	}
}

const PINCH_MEASURE_HOLD_MAX_MS = 10_000;

	function armDeferredRepaint(this: InkOverlayPlugin): void {
		if (this.repaintDeferredByPinch) return;
		this.repaintDeferredByPinch = true;
		const tick = (): void => {
			this.pinchDeferTimer = 0;
			if (!this.container) { this.repaintDeferredByPinch = false; return; }
			if (!this.repaintDeferredByPinch) return;
			if (this.deferPinchRaster()) {
				this.pinchDeferTimer = this.winRef.setTimeout(tick, PINCH_SCROLL_QUIET_MS);
				return;
			}
			this.repaintDeferredByPinch = false;
			this.scheduleRepaint("partial");
		};
		this.pinchDeferTimer = this.winRef.setTimeout(tick, PINCH_SCROLL_QUIET_MS);
	}

	function clearDeferredRepaint(this: InkOverlayPlugin): void {
		this.repaintDeferredByPinch = false;
		if (this.pinchDeferTimer) {
			this.winRef.clearTimeout(this.pinchDeferTimer);
			this.pinchDeferTimer = 0;
		}
	}

	function holdMeasures(this: InkOverlayPlugin): void {
		const view = this.view as EditorView | null;
		if (!view) return;
		const held = this.measureHold ?? null;
		if (held) {
			this.winRef.clearTimeout(held.timer);
			held.timer = this.winRef.setTimeout(() => this.rebasePinch(), PINCH_MEASURE_HOLD_MAX_MS);
			return;
		}
		const hold: MeasureHold = { entries: [], requests: [], plain: false, swallowed: false, timer: 0 };
		const target = view as unknown as Record<string, unknown>;
		for (const name of ["requestMeasure", "measure"] as const) {
			const displaced = Object.getOwnPropertyDescriptor(view, name);
			const resolved: unknown = displaced ? (displaced.get ? displaced.get.call(view) : displaced.value) : (Object.getPrototypeOf(view) as Record<string, unknown> | null)?.[name];
			if (typeof resolved !== "function") continue;
			const callable = resolved as MeasureHoldEntry["callable"];
			const shadow = name === "requestMeasure"
				? (request?: CmMeasureRequest): void => {
					if (this.measureHold !== hold) { callable.call(view, request); return; }
					if (!request) { hold.plain = true; return; }
					if (hold.requests.includes(request)) return;
					const key: unknown = request.key;
					const at = key == null ? -1 : hold.requests.findIndex((r) => r.key === key);
					if (at > -1) hold.requests[at] = request; else hold.requests.push(request);
				}
				: (flush?: boolean): void => {
					if (this.measureHold !== hold) { callable.call(view, flush); return; }
					hold.swallowed = true;
				};
			Object.defineProperty(target, name, { configurable: true, writable: true, enumerable: false, value: shadow });
			hold.entries.push({ name, displaced, callable, shadow: shadow as MeasureHoldEntry["shadow"] });
		}
		if (!hold.entries.some((e) => e.name === "measure")) console.warn("Handwriting: pinch preview holds CodeMirror's scheduler only; view.measure was not found");
		hold.timer = this.winRef.setTimeout(() => this.rebasePinch(), PINCH_MEASURE_HOLD_MAX_MS);
		this.measureHold = hold;
		this.container?.setCssStyles({ overflow: "visible" });
	}

	function resizeOutOfUpdate(this: InkOverlayPlugin): void {
		if (this.resizeOutOfUpdateRaf) return;
		const view = this.view, path = this.filePath(), generation = this.viewportGeneration;
		this.resizeOutOfUpdateRaf = this.winRef.requestAnimationFrame(() => {
			this.resizeOutOfUpdateRaf = 0;
			if (this.retiring || !this.container || this.view !== view || this.filePath() !== path || this.viewportGeneration !== generation) return;
			this.handleResize();
		});
	}

	function releaseMeasures(this: InkOverlayPlugin, deferred = false): void {
		const hold = this.measureHold ?? null;
		if (!hold) return;
		this.landLiveForm();
		if (this.inUpdate && !deferred) {
			console.warn("Handwriting: measure hold released inside CodeMirror's update; measure deferred a frame", new Error().stack);
			deferred = true;
		}
		this.measureHold = null;
		this.winRef.clearTimeout(hold.timer);
		this.clearPreviewInkOffset();
		this.container?.setCssStyles({ overflow: "hidden" });
		const view = this.view as EditorView | null;
		if (!view) return;
		const target = view as unknown as Record<string, unknown>;
		for (const entry of hold.entries) {
			if (Object.getOwnPropertyDescriptor(view, entry.name)?.value !== entry.shadow) continue;
			if (entry.displaced) Object.defineProperty(target, entry.name, entry.displaced);
			else delete target[entry.name];
		}
		for (const request of hold.requests) view.requestMeasure(request);
		if (!hold.plain && !hold.swallowed && hold.requests.length === 0) return;
		const measure = hold.entries.find((e) => e.name === "measure")?.callable;
		if (!measure) view.requestMeasure();
		else if (deferred) this.winRef.requestAnimationFrame(() => {
			if (this.view !== view) return;
			const own = this.measureHold ?? null;
			if (own) { own.swallowed = true; return; }
			const entry = (view as unknown as Record<string, unknown>).measure;
			if (typeof entry === "function") (entry as (this: EditorView, flush?: boolean) => unknown).call(view, false);
			else view.requestMeasure();
		});
		else measure.call(view, false);
	}

	function rebasePinch(this: InkOverlayPlugin): void {
		if (this.frame.locked || this.builder !== null || this.mode !== "ink") {
			const held = this.measureHold ?? null;
			if (held) held.timer = this.winRef.setTimeout(() => this.rebasePinch(), PINCH_MEASURE_HOLD_MAX_MS);
			return;
		}
		if (this.pinchGive) { this.finishPinchGive(); return; }
		const anchor = this.pinchAnchor;
		if (!this.pinchPreview || !anchor || this.pinchRefScale === null || this.retiring) { this.releaseMeasures(); return; }
		const c = anchor.constraint;
		const target = c ? { x: c.clientX, y: c.clientY } : { x: anchor.targetX ?? anchor.focalX, y: anchor.targetY ?? anchor.focalY };
		const base = this.pinchLastRatio || 1;
		this.pinch("end", 1, target);
		if (this.pinchGive) return;
		this.pinch("start", 1, target);
		this.pinchRatioBase = base;
	}

	function deferPinchRaster(this: InkOverlayPlugin): boolean {
		return this.pinchPreview && performance.now() - this.pinchScrollAt < PINCH_SCROLL_QUIET_MS;
	}

	function measureOutOfPane(this: InkOverlayPlugin, again = true, begins = false): boolean {
		const view = this.view, scroller = view.scrollDOM, sizer = this.panSizer(), router = this.router;
		const pane = scroller.getBoundingClientRect();
		const inside = (near: number, far: number, from: number, to: number): number => far <= from ? from + 2 - far : near >= to ? to - 2 - near : 0;
		const out = (): [number, number] => {
			const text = view.contentDOM.getBoundingClientRect();
			return [inside(text.left, text.right, Math.max(pane.left, 0), Math.min(pane.right, this.winRef.innerWidth)), inside(text.top, text.bottom, Math.max(pane.top, 0), Math.min(pane.bottom, this.winRef.innerHeight))];
		};
		const room = (Number.parseFloat(this.contentStyle?.paddingBottom ?? "") || 0) * this.cssScale, words = view.contentDOM.getBoundingClientRect().bottom - room > Math.max(pane.top, 0);
		const seen = words && out().every((by) => by === 0);
		if (seen && !underEnd(this)) { oldHeights.delete(view); noted.delete(view); return true; }
		if (!seen && !begins) oldHeights.add(view);
		if (!sizer || !this.container || this.retiring || this.measureHold || (router?.pinchLive && !begins) || ((router?.claimY ?? null) !== null ? seen : router?.isStroking)) return seen;
		const was = sizer.style.translate, stood: string[] = [];
		const back = (): void => { if (sizer.style.translate !== was) sizer.style.translate = was; };
		let before = true, ran = false, read = false;
		const stand = (): void => {
			if (before) for (const name of ["scrollLeft", "scrollTop"] as const) {
				const at = scroller[name];
				stood.push(name);
				Object.defineProperty(scroller, name, { configurable: true, get: () => at, set: () => {} });
			}
		};
		try {
			view.requestMeasure({ read: () => { ran = true; }, write: stand });
			try { view.elementAtHeight(0); } catch { ran = false; }
			before = false;
			if (!ran) {
				if (again) queueMicrotask(() => this.measureOutOfPane(false));
				return seen;
			}
			const note = noted.get(view), had = note?.doc === view.state.doc ? note.rows : begins ? null : heldRows(view);
			this.holdMeasures();
			if (heightsKept(view)) drawBothSides(view);
			const entry = (name: MeasureHoldEntry["name"]) => this.measureHold?.entries.find((e) => e.name === name)?.callable;
			const measure = entry("measure"), request = entry("requestMeasure");
			if (measure && request) for (let round = 0; round < 3 && !read; round++) {
				const [x, y] = out();
				request.call(view, { read: () => { read = view.inView; }, write: back });
				sizer.style.translate = `${x / this.cssScale}px ${y / this.cssScale}px`;
				measure.call(view, false);
			}
			const over = (y: number): void => {
				markContentForMeasure(view);
				request!.call(view, { read: () => {}, write: back });
				sizer.style.translate = `${out()[0] / this.cssScale}px ${y / this.cssScale}px`;
				measure!.call(view, false);
			};
			if (read && had && readLost(view, had, (top) => over(Math.max(pane.top, 0) - view.documentTop - top)) > 0) over(out()[1]);
		} catch (e) {
			read = false;
			console.error("Handwriting: the editor did not measure the text outside the pane", e);
		} finally {
			back();
			for (const name of stood) Reflect.deleteProperty(scroller, name);
			this.releaseMeasures();
		}
		if (read) { oldHeights.delete(view); noted.delete(view); }
		return read || seen;
	}

const lost = new WeakMap<EditorView, { doc: unknown; rows: Map<number, readonly [number, number]> }>();
export const linesLeft = (view: EditorView): boolean => { const left = lost.get(view); return heightsKept(view) || (left !== undefined && left.doc === view.state.doc); };
const SAME_ROWS = 0.05, MOST_PANES = 12;

const lineTop = (view: EditorView, n: number): number => { const doc = view.state.doc; return n > doc.lines ? view.lineBlockAt(doc.length).bottom : view.lineBlockAt(doc.line(n).from).top; };
function rowsOf(view: EditorView): Float64Array {
	const rows = new Float64Array(view.state.doc.lines + 1);
	for (let n = 1, top = lineTop(view, 1); n < rows.length; n++) { const next = lineTop(view, n + 1); rows[n] = (next - top) / view.defaultLineHeight; top = next; }
	return rows;
}
function heldRows(view: EditorView): Float64Array {
	const rows = rowsOf(view), left = lost.get(view);
	if (left?.doc === view.state.doc) for (const [n, [read, guess]] of left.rows) if (Math.abs(rows[n]! - guess) <= SAME_ROWS) rows[n] = read;
	return rows;
}
const noted = new WeakMap<EditorView, { doc: unknown; rows: Float64Array; end: number }>();
export function noteHeights(view: EditorView): void {
	try { noted.set(view, { doc: view.state.doc, rows: heldRows(view), end: view.contentDOM.lastElementChild?.getBoundingClientRect().bottom ?? Infinity }); } catch { noted.delete(view); }
}
function underEnd(o: InkOverlayPlugin): boolean {
	const view = o.view, note = noted.get(view), y = o.panAnchorHold?.targetY, at = view.contentDOM.ownerDocument.activeElement;
	return note?.doc === view.state.doc && y !== undefined && y > note.end && !view.composing && (at === view.contentDOM || !view.contentDOM.contains(at))
		&& note.rows.some((rows, n) => n > 0 && Math.abs(rows - 1) > SAME_ROWS);
}
function readLost(view: EditorView, had: Float64Array, over: (top: number) => void): number {
	const doc = view.state.doc, now = rowsOf(view), off = (n: number, rows = now[n]!): number => Math.abs(rows - had[n]!), read: { from: number; to: number }[] = [];
	const rowsAt = (n: number): number => (lineTop(view, n + 1) - lineTop(view, n)) / view.defaultLineHeight, isRead = (n: number): boolean => { const at = doc.line(n).from; return read.some((r) => at >= r.from && at <= r.to); };
	const lines = Array.from(now.keys()).filter((n) => n > 0 && off(n) > SAME_ROWS).sort((a, b) => off(b) - off(a));
	for (const n of lines) {
		if (read.length === MOST_PANES) break;
		if (isRead(n) || off(n, rowsAt(n)) <= SAME_ROWS) continue;
		over(lineTop(view, n));
		read.push(view.viewport);
	}
	const left = lines.filter((n) => !isRead(n) && off(n, rowsAt(n)) > SAME_ROWS);
	if (left.length > 0) lost.set(view, { doc, rows: new Map(left.map((n) => [n, [had[n]!, rowsAt(n)] as const])) });
	else lost.delete(view);
	return read.length;
}

export function installMeasureHold(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		armDeferredRepaint,
		clearDeferredRepaint,
		holdMeasures,
		resizeOutOfUpdate,
		releaseMeasures,
		rebasePinch,
		deferPinchRaster,
		measureOutOfPane,
	});
}
