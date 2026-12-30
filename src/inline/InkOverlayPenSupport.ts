import { EditorView, type ViewUpdate } from "@codemirror/view";
import { Notice } from "obsidian";
import { tipMode } from "./TipMode";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { PenSample, silentLift } from "../input/PointerRouter";
import { releaseVelocity, type VelocitySample } from "../input/Fling";
import { emptyPageNoticeText, EmptyPageTool } from "./EmptyPageNotice";
import { noteToVisual } from "./ZoomScale";
import { isPenProbeEnabled, markMappedTip, recordProbe } from "./PenProbe";
import { scrollProbeExtent } from "./ScrollProbe";
import { recordPresentAge } from "../ink/LatencyEstimate";
import { installMethods } from "./InstallMethods";
import { canvasNearX, pannedPages, regularPanBounds, regularRestX, writeLivePan } from "./InkOverlayPanSettle";
import { settleAnchorLines } from "./InkOverlayPinch";
import { keepPictures, picturesGoOn, pictureUnderPen } from "./SeenPicture";
import { slideHeldBack, slideWaitOver } from "./SlideWaits";
import { heldLineTop, listOff } from "./HeldLineTop";
import { canGrow, rowLetGo, rowsCanGrow, rowUnder, type Row } from "./PageUnderPen";
import { linesUntold, tellLines } from "./ToldLines";
import { paintBeforeFrame } from "./InkOverlayReload";
import { markContentForMeasure } from "./InkOverlayViewportBox";
import { toolbarCorner } from "./InkOverlayToolState";
import { consumeViewportScroll, inlineInk, metrics, type InkOverlayPlugin } from "./InkOverlay";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		probeSample(sample: PenSample, ev: PointerEvent, point: { x: number; y: number } | undefined, coalesced: number, accepted: boolean, source: "down" | "rawupdate" | "coalesced"): void;
		panX(): number;
		panY(): number;
		restPanX(): number;
		restPanY(): number;
		inkPanX(): number;
		inkPanY(): number;
		inkInputPanX(): number;
		inkInputPanY(): number;
		cancelOverscrollBounce(): void;
		resumeStrandedPan(): boolean;
		firstSettleConsumer(): boolean;
		retirePanSettle(reason: string): void;
		drawOwedLines(): void;
		startFrameTicker(): void;
		stopFrameTicker(): void;
		sayIfPageEmpty(path: string | null, kind: EmptyPageTool): void;
		panMove(ev: PointerEvent, samples?: readonly PenSample[]): void;
		penOnlyGlideStart(penOnly: boolean, marginFrom?: { x: number; y: number }): void;
		penOnlyGlideEnd(ev: PointerEvent | undefined): void;
		applyToolbarCorner(): void;
		refreshStrip(): void;
		dressTail(highlighter: boolean): void;
	}
}

	function probeSample(
		this: InkOverlayPlugin,
		sample: PenSample,
		ev: PointerEvent,
		point: { x: number; y: number } | undefined,
		coalesced: number,
		accepted: boolean,
		source: "down" | "rawupdate" | "coalesced"
	): void {
		if (!isPenProbeEnabled()) return;
		const rect = this.container?.getBoundingClientRect();
		if (!rect) return;
		const head = this.activeWet?.head();
		const headX = head?.to.x ?? point?.x ?? 0;
		const headY = head?.to.y ?? point?.y ?? 0;
		const screen = this.camera.worldToScreen(headX, headY);
		const backX = rect.left + noteToVisual(screen.x, this.cssScale);
		const backY = rect.top + noteToVisual(screen.y, this.cssScale);
		const noteWorld = this.camera.screenToWorld(sample.x, sample.y);
		const rawScreen = this.camera.worldToScreen(noteWorld.x, noteWorld.y);
		const rawBackX = rect.left + noteToVisual(rawScreen.x, this.cssScale);
		const rawBackY = rect.top + noteToVisual(rawScreen.y, this.cssScale);
		recordProbe({
			at: performance.now(),
			source,
			clientX: ev.clientX,
			clientY: ev.clientY,
			eventTs: ev.timeStamp,
			deliveryAgeMs: performance.now() - ev.timeStamp,
			coalesced,
			accepted,
			noteX: noteWorld.x,
			noteY: noteWorld.y,
			headX,
			headY,
			backX,
			backY,
			errPx: Math.hypot(rawBackX - ev.clientX, rawBackY - ev.clientY),
			tipGapPx: Math.hypot(backX - ev.clientX, backY - ev.clientY),
		});
		markMappedTip(backX, backY);
	}

	function panX(this: InkOverlayPlugin): number {
		const bounce = this.bounceOffset;
		return this.restPanX() + (bounce && Number.isFinite(bounce.x) ? bounce.x : 0);
	}
	function panY(this: InkOverlayPlugin): number {
		const bounce = this.bounceOffset;
		return this.restPanY() + (bounce && Number.isFinite(bounce.y) ? bounce.y : 0);
	}
	function restPanX(this: InkOverlayPlugin): number {
		const pan = this.viewportPan;
		return pan && Number.isFinite(pan.x) ? pan.x : 0;
	}
	function restPanY(this: InkOverlayPlugin): number {
		const pan = this.viewportPan;
		return pan && Number.isFinite(pan.y) ? pan.y : 0;
	}
	function inkPanX(this: InkOverlayPlugin): number { return this.panX() - (this.rasterPan?.x ?? 0) * this.cssScale; }
	function inkPanY(this: InkOverlayPlugin): number { return this.panY() - (this.rasterPan?.y ?? 0) * this.cssScale; }
	function inkInputPanX(this: InkOverlayPlugin): number { return this.inkPanX() + this.previewInkOffset * this.cssScale; }
	function inkInputPanY(this: InkOverlayPlugin): number { return this.inkPanY() + (this.previewInkOffsetY || 0) * this.cssScale; }

	function cancelOverscrollBounce(this: InkOverlayPlugin): void {
		const offset = this.bounceOffset, state = this.bounceState;
		if (!offset || (!state && offset.x === 0 && offset.y === 0)) return;
		if (state?.raf) this.winRef.cancelAnimationFrame(state.raf);
		this.bounceState = null;
		this.inkLayer?.setCssStyles({ willChange: "" });
		this.panSizer()?.setCssStyles({ willChange: "" });
		if (offset.x !== 0 || offset.y !== 0) {
			this.viewportPan.x += offset.x; this.viewportPan.y += offset.y;
		}
		offset.x = 0; offset.y = 0;
		this.writeViewportPan();
	}

	function resumeStrandedPan(this: InkOverlayPlugin): boolean {
		if (this.bounceState || this.pinchPreview || this.frame.locked) return false;
		const pan = this.viewportPan;
		const hold = this.panAnchorHold, at = hold ? this.view.scrollDOM : null;
		const settles = !!hold && !!at && hold.outcome === "pending" && this.ownsPanSettle(hold) && at.scrollLeft === hold.left && at.scrollTop === hold.top;
		const paid = (): void => { if (settles && hold && at) { hold.left = at.scrollLeft; hold.top = at.scrollTop; } };
		const page = regularPanBounds(this);
		if (page && (pan.x || pan.y)) {
			const x = page.left - pan.x, y = page.top - pan.y;
			this.setViewportScroll(Math.max(0, x / page.scale), Math.max(0, y / page.scale));
			const now = regularPanBounds(this)!;
			pan.x = now.left - x;
			pan.y = now.top - y;
			this.writeViewportPan();
			paid();
		} else if (pan.x > 0) {
			const scroller = this.view.scrollDOM, scale = this.cssScale > 0 ? this.cssScale : 1;
			const painted = (): { x: number; y: number } => {
				const r = this.scrollResidual;
				return { x: scroller.scrollLeft + (r?.x ?? 0), y: scroller.scrollTop + (r?.y ?? 0) };
			};
			const before = painted();
			const reserve = this.leftReserveHeld > 0 ? this.leftReserveHeld : 0;
			const want = Math.min(pan.x, Math.max(0, before.x - reserve) * scale);
			if (want > 0) {
				this.setViewportScroll(before.x - want / scale, before.y);
				pan.x -= (before.x - painted().x) * scale;
				this.writeViewportPan();
				paid();
			}
		}
		const bounds = regularPanBounds(this);
		const targetX = bounds ? regularRestX(this, bounds, pan.x) : this.canvasMode ? Math.min(pan.x, canvasNearX(this)) : Math.max(this.boundReadout.floorX, Math.min(pan.x, 0));
		const targetY = bounds ? bounds.y(pan.y) : this.canvasMode ? Math.min(pan.y, 0) : Math.max(this.boundReadout.floorY, Math.min(pan.y, 0));
		const dx = pan.x - targetX, dy = pan.y - targetY;
		if (dx === 0 && dy === 0) { slideWaitOver(this); return false; }
		if (slideHeldBack(this)) return false;
		pan.x = targetX; pan.y = targetY;
		if (!this.startOverscrollBounce({}, dx, dy)) { pan.x += dx; pan.y += dy; return false; }
		this.writeViewportPan();
		return true;
	}

	function firstSettleConsumer(this: InkOverlayPlugin): boolean {
		return this.view.state.facet(EditorView.scrollHandler)[0] === consumeViewportScroll;
	}

	function retirePanSettle(this: InkOverlayPlugin, reason: string): void {
		if (reason === "a scroll request the overlay did not issue") { lateLooks.get(this)?.end(); rowLetGo(this); }
		const hold = this.panAnchorHold;
		if (this.bouncedHold === hold) this.bouncedHold = null;
		if (hold?.outcome === "pending") {
			hold.outcome = "cancelled";
			scrollProbeExtent(`settle hold cancelled while pending: ${reason}`);
		}
		this.panAnchorHold = null;
		if (hold?.request) {
			if (hold.toScale !== hold.fromScale) { rowsCanGrow(this, LATE_MS); keepPictures(this, LATE_MS); fingerKeeps(this); }
			const look = lineKeeper(this, hold), fresh = { hold, look };
			freshLooks.set(this, fresh);
			queueMicrotask(() => { if (freshLooks.get(this) === fresh) freshLooks.delete(this); look(); });
			this.winRef.requestAnimationFrame(look);
		}
		if (reason !== "viewport input") return;
		lookAsPenLands(this);
		lateLooks.get(this)?.end();
		try { pictureUnderPen(this); }
		catch (e) { console.error("Handwriting: the page was not put back under the pen", e); }
	}

	const freshLooks = new WeakMap<InkOverlayPlugin, { hold: NonNullable<InkOverlayPlugin["panAnchorHold"]>; look: () => void }>();
	function lookAsPenLands(o: InkOverlayPlugin): void {
		const ended = freshLooks.get(o);
		if (!ended || (o.router?.claimY ?? null) === null || ended.hold.toScale === ended.hold.fromScale || !linesUntold(o.view)) return;
		freshLooks.delete(o);
		try { (ended.hold.outcome === "cancelled" ? lineKeeper(o, ended.hold, true) : ended.look)(); }
		catch (e) { console.error("Handwriting: the page was not put right as the pen came down", e); }
	}

	interface LateLook { left: number | null; until: number; asked: boolean; measured: boolean; busy: boolean; readonly look: () => void; readonly end: () => void }
	const lateLooks = new WeakMap<InkOverlayPlugin, LateLook>(), LATE_MS = 3000;
	export function linesGrewLate(o: InkOverlayPlugin, u: ViewUpdate): void {
		const late = lateLooks.get(o);
		if (!late || late.busy || late.left === null) return;
		if (performance.now() > late.until || (!late.measured && o.view.scrollDOM.scrollTop !== late.left)) { late.end(); return; }
		if (u.transactions.length === 0) late.measured = true;
		if (late.asked) return;
		late.asked = true;
		queueMicrotask(late.look);
	}
	function fingerKeeps(o: InkOverlayPlugin): void {
		const router = o.router, view = o.view, at = view.scrollDOM;
		if (!router) return;
		let row: Row | null = null, place = 0, doc = view.state.doc, taken = "";
		const stands = (): number => (row ? heldLineTop(o, row).top - at.scrollTop : place);
		const gives = (px: number): boolean => Math.abs(px) >= 0.5;
		const free = (): boolean => o.retiring || !o.container || !canGrow(o) || at.clientHeight === 0 || !!o.panAnchorHold || !!o.pinchPreview || penIsDown(o) || gives(router.overscrollPullY) || gives(o.bounceOffset?.y ?? 0);
		const frame = (): string => [o.viewportGeneration, o.canvasMode, at.offsetWidth, at.offsetHeight].join();
		const late: LateLook = {
			left: null, until: Infinity, asked: false, measured: false, busy: false,
			look: () => {
				const moved = late.measured ? Math.abs(editorScroll(view) - at.scrollTop * view.scaleY) > 1 : at.scrollTop !== late.left, shown = o.shownMoves;
				const over = (): boolean => moved || free() || taken !== frame() || view.state.doc !== doc || lateLooks.get(o) !== late;
				late.busy = true;
				try {
					for (let round = 0, off = 0; round < 5 && !over() && Math.abs(off = stands() - place) * o.cssScale > 1; round++) {
						if (round > 0) {
							const top = at.scrollTop;
							o.setViewportScroll(at.scrollLeft + (o.scrollResidual?.x ?? 0), Math.max(0, top + (o.scrollResidual?.y ?? 0) + off));
							if (at.scrollTop === top) break;
							drawUndrawnLines(o, true);
						}
						view.requestMeasure();
						view.elementAtHeight(0);
						if (o.regularPage) o.syncRegularPage(true);
					}
				} finally { late.asked = late.measured = late.busy = false; }
				if (over()) { late.end(); return; }
				late.left = at.scrollTop;
				if (o.shownMoves !== shown) paintBeforeFrame(o);
			},
			end: () => { if (lateLooks.get(o) === late) lateLooks.delete(o); at.removeEventListener("wheel", late.end, true); },
		};
		const lead = (): void => {
			if (canGrow(o)) picturesGoOn(o, LATE_MS);
			if (free()) { late.end(); if (!canGrow(o)) router.fingerLeads = undefined; return; }
			if (lateLooks.get(o) !== late) {
				lateLooks.get(o)?.end();
				lateLooks.set(o, late);
				at.addEventListener("wheel", late.end, { capture: true, passive: true });
				row = null; doc = view.state.doc; taken = frame();
			}
			const pane = at.getBoundingClientRect(), r = row?.el.isConnected ? row.el.getBoundingClientRect() : null;
			if (!r || r.bottom < pane.top || r.top > pane.bottom) row = rowUnder(o, router.assistPointerId === null ? (pane.top + pane.bottom) / 2 : Math.min(pane.bottom, Math.max(pane.top, router.assistLastY)));
			if (!row) { late.end(); return; }
			place = stands();
			late.left = at.scrollTop;
		};
		router.fingerLeads = () => { try { lead(); } catch (e) { late.end(); console.error("Handwriting: the row under the finger was not read", e); } };
	}
	const editorScroll = (view: EditorView): number => (view as unknown as { viewState?: { scrollTop?: number } }).viewState?.scrollTop ?? view.scrollDOM.scrollTop * view.scaleY;

	function lineKeeper(o: InkOverlayPlugin, hold: NonNullable<InkOverlayPlugin["panAnchorHold"]>, lands = false): () => void {
		const view = o.view, at = view.scrollDOM, doc = view.state.doc, mode = o.canvasMode, zoomed = (lands || hold.outcome !== "cancelled") && hold.toScale !== hold.fromScale, line = zoomed ? settleAnchorLines.get(hold) : undefined;
		const stands = (): number => (line ? heldLineTop(o, line).top : 0) - at.scrollTop;
		const measure = (): void => { view.requestMeasure(); view.elementAtHeight(0); };
		const place = stands();
		let looks = 0;
		const late: LateLook = {
			left: null, until: 0, asked: false, measured: false, busy: false, look: () => guarded(true),
			end: () => { if (lateLooks.get(o) === late) lateLooks.delete(o); at.removeEventListener("wheel", late.end, true); late.measured = false; },
		};
		const look = (): void => {
			if (line && looks === 0) {
				lateLooks.get(o)?.end();
				late.until = performance.now() + LATE_MS;
				lateLooks.set(o, late);
				at.addEventListener("wheel", late.end, { capture: true, passive: true });
			}
			guarded(false);
		};
		const guarded = (called: boolean): void => {
			late.busy = true;
			try { run(called); } finally { late.asked &&= !called; late.measured = late.busy = false; }
		};
		const run = (called: boolean): void => {
			const moved = late.left !== null && (late.measured ? Math.abs(editorScroll(view) - at.scrollTop * view.scaleY) > 1 : at.scrollTop !== late.left), shown = o.shownMoves;
			const over = (): boolean => !zoomed || moved || o.retiring || at.clientHeight === 0 || !!o.panAnchorHold || !!o.pinchPreview || penIsDown(o) || hold.generation !== o.viewportGeneration || o.canvasMode !== mode || view.state.doc !== doc || (called && (!o.container || lateLooks.get(o) !== late));
			if (called && over()) { late.end(); return; }
			let again = true;
			for (let round = 0; again && round < 4; round++) {
				again = drawUndrawnLines(o, !over());
				if (over()) return;
				if (!again && linesUntold(view) && tellLines(view)) { view.dispatch({}); again = true; }
				const reads = looks + round === 0 && ((!!line && heldLineTop(o, line).off) || listOff(o));
				if (!line && !reads) return;
				if (reads) { markContentForMeasure(view); o.measureOutOfPane(); again = true; }
				if (again || (called && round === 0)) measure();
				if (called && over()) return;
				const off = stands() - place, top = at.scrollTop;
				if (Math.abs(off) * o.cssScale > 1) {
					o.setViewportScroll(at.scrollLeft + (o.scrollResidual?.x ?? 0), Math.max(0, top + (o.scrollResidual?.y ?? 0) + off));
					if (at.scrollTop !== top) { again = true; measure(); }
				}
				again &&= !!line;
			}
			if (o.regularPage) o.syncRegularPage(true);
			late.left = at.scrollTop;
			if (o.shownMoves !== shown) paintBeforeFrame(o);
			if (looks++ > 0 && again && looks < 12) o.winRef.requestAnimationFrame(look);
		};
		return look;
	}

	function drawUndrawnLines(o: InkOverlayPlugin, tell = false): boolean {
		if (o.retiring) return false;
		if (penIsDown(o)) { owedLines.add(o); return false; }
		const view = o.view;
		for (let room = view.contentDOM.firstElementChild; room; room = room.nextElementSibling) {
			if (!room.classList.contains("cm-gap")) continue;
			const next = room.nextElementSibling, end = next ? view.posAtDOM(next) - 1 : view.state.doc.length;
			if (view.posAtDOM(room) <= view.viewport.to && end >= view.viewport.from) { if (tell) tellLines(view); view.dispatch({}); return true; }
		}
		return false;
	}
	const owedLines = new WeakSet<InkOverlayPlugin>();
	const penIsDown = (o: InkOverlayPlugin): boolean => !!o.frame?.locked || (!!o.router?.isStroking && (o.router.claimY ?? null) === null);
	function drawOwedLines(this: InkOverlayPlugin): void { if (owedLines.delete(this)) queueMicrotask(() => drawUndrawnLines(this)); }

	function startFrameTicker(this: InkOverlayPlugin): void {
		if (this.frameTicking) return;
		this.frameTicking = true;
		const token = this.frameTickToken = {};
		const tick = (ts: number): void => {
			if (this.frameTickToken !== token) return;
			this.frameRaf = 0;
			this.snapPreview?.check();
			if (this.frameTickToken !== token) return;
			metrics.recordFrame(ts);
			const probeTs = this.presentProbeTs;
			if (typeof probeTs === "number") {
				this.presentProbeTs = null;
				this.presentProbePending = false;
				const presentAge = performance.now() - probeTs;
				recordPresentAge(presentAge);
				metrics.recordPresent(presentAge);
			}
			this.frameRaf = this.winRef.requestAnimationFrame(tick);
		};
		this.frameRaf = this.winRef.requestAnimationFrame(tick);
	}

	function stopFrameTicker(this: InkOverlayPlugin): void {
		this.frameTicking = false;
		this.frameTickToken = null;
		if (this.frameRaf) this.winRef.cancelAnimationFrame(this.frameRaf);
		this.frameRaf = 0;
		const held = this.presentProbeTs;
		if (typeof held === "number") {
			this.presentProbeTs = null;
			this.presentProbePending = false;
			this.schedulePresentProbe(held);
		}
	}

	function sayIfPageEmpty(this: InkOverlayPlugin, path: string | null, kind: EmptyPageTool): void {
		if (!path) return;
		const presence = inlineInk.inkPresence(path);
		if (presence === "unknown") {
			this.loadInk(path);
			return;
		}
		const text = emptyPageNoticeText(presence, kind);
		if (text !== null && this.emptyNotice.claim(path, kind)) new Notice(text);
	}

	const panOwed = new WeakMap<object, { x: number; y: number }>();

	const penOnlyGlide = new WeakMap<object, VelocitySample[]>();

	const MARGIN_PICK_PX = 8;

	const MARGIN_PICK_SLACK_PX = 1e-6;

	const marginWay = new WeakMap<object, { from: { x: number; y: number }; way: "unpicked" | "upDown" | "free" }>();

	function penOnlyGlideStart(this: InkOverlayPlugin, penOnly: boolean, marginFrom?: { x: number; y: number }): void {
		if (penOnly) penOnlyGlide.set(this, []);
		else penOnlyGlide.delete(this);
		if (penOnly && marginFrom) marginWay.set(this, { from: marginFrom, way: "unpicked" });
		else marginWay.delete(this);
	}

	function marginPoints(o: InkOverlayPlugin, ev: PointerEvent, samples: readonly PenSample[]): Array<{ x: number; y: number }> {
		const router = o.router;
		const back = router && typeof router.clientPointForSample === "function" ? samples.map((s) => router.clientPointForSample(s)) : [];
		return [...back, { x: ev.clientX, y: ev.clientY }];
	}

	function penLifted(ev: PointerEvent | undefined): boolean {
		if (ev?.type === "pointerup") return true;
		return (ev?.type === "pointermove" || ev?.type === "pointerrawupdate") && silentLift(ev);
	}

	function penOnlyGlideEnd(this: InkOverlayPlugin, ev: PointerEvent | undefined): void {
		const moves = penOnlyGlide.get(this);
		penOnlyGlide.delete(this);
		const way = marginWay.get(this)?.way ?? "free";
		marginWay.delete(this);
		if (!moves || !penLifted(ev)) return;
		const v = releaseVelocity(way === "free" ? moves : moves.map((m) => ({ ...m, x: 0 })), performance.now());
		if (!v || !this.router) return;
		this.router.scrollCarryX = null;
		this.router.scrollCarryY = null;
		this.router.startFling(v.vx, v.vy);
	}

	function panMove(this: InkOverlayPlugin, ev: PointerEvent, samples: readonly PenSample[] = []): void {
		if (!this.panLast) return;
		slideWaitOver(this);
		const moves = penOnlyGlide.get(this);
		if (moves) {
			moves.push({ t: performance.now(), x: ev.clientX, y: ev.clientY });
			if (moves.length > 12) moves.shift();
		}
		const m = marginWay.get(this);
		if (!m) {
			panStep(this, ev.clientX, ev.clientY, true);
			return;
		}
		for (const p of marginPoints(this, ev, samples)) {
			if (m.way === "unpicked") {
				const tx = p.x - m.from.x;
				const ty = p.y - m.from.y;
				if (Math.hypot(tx, ty) >= MARGIN_PICK_PX - MARGIN_PICK_SLACK_PX) m.way = Math.abs(ty) >= Math.abs(tx) - MARGIN_PICK_SLACK_PX ? "upDown" : "free";
			}
			panStep(this, p.x, p.y, m.way === "free");
		}
	}

	function panStep(o: InkOverlayPlugin, x: number, y: number, sideways: boolean): void {
		const last = o.panLast;
		if (!last) return;
		const dx = x - last.x;
		const dy = y - last.y;
		if (dx === 0 && dy === 0) return;
		const next = { x, y };
		o.panLast = next;
		const el = o.view.scrollDOM, b = sideways && dx ? regularPanBounds(o) : null;
		if (b?.shiftX) {
			const at = b.left - o.panX(), to = Math.max(Math.min(-b.nearX, at), Math.min(Math.max(b.farX - b.gx, at), at - dx));
			pannedPages.add(o.regularPage!);
			writeLivePan(o, o.viewportPan.x + at - to, o.viewportPan.y, el.scrollLeft, el.scrollTop, b.scale);
			o.noteCameraMoved();
			o.scheduleRepaint("scroll");
			sideways = false;
		}
		const scale = o.cssScale > 0 ? o.cssScale : 1;
		if (scale === 1) {
			if (sideways) el.scrollLeft -= dx;
			el.scrollTop -= dy;
			return;
		}
		const owed = panOwed.get(last);
		const kept = (left: number): number => (Math.abs(left) < 1 ? left : 0);
		const wantY = el.scrollTop - dy / scale + (owed ? owed.y : 0);
		let owedX = 0;
		if (sideways) {
			const wantX = el.scrollLeft - dx / scale + (owed ? owed.x : 0);
			el.scrollLeft = wantX;
			owedX = kept(wantX - el.scrollLeft);
		}
		el.scrollTop = wantY;
		panOwed.set(next, { x: owedX, y: kept(wantY - el.scrollTop) });
	}

	function applyToolbarCorner(this: InkOverlayPlugin): void {
		this.mobileTools?.setCorner(toolbarCorner);
	}

	function refreshStrip(this: InkOverlayPlugin): void {
		if(tipMode()!=="space")this.clearSpaceFeedback();
		this.snapPreview?.check();
		this.mobileTools?.refresh();
		this.noteZoomControls?.refresh();
	}

	function dressTail(this: InkOverlayPlugin, highlighter: boolean): void {
		if (this.tailWashed === highlighter) return;
		this.tailWashed = highlighter;
		this.tailCanvas?.setCssStyles({ opacity: highlighter ? String(HIGHLIGHTER_ALPHA) : "1" });
	}

export function washedStripEnd(o: InkOverlayPlugin): Readonly<{ x: number; y: number; hw: number }> | undefined {
	if (!o.tailWashed || o.builder === null || o.activeWet !== o.highlightWet) return undefined;
	return o.activeWet.stripEnd();
}

export function installPenSupport(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		probeSample,
		panX,
		panY,
		restPanX,
		restPanY,
		inkPanX,
		inkPanY,
		inkInputPanX,
		inkInputPanY,
		cancelOverscrollBounce,
		resumeStrandedPan,
		firstSettleConsumer,
		retirePanSettle,
		drawOwedLines,
		startFrameTicker,
		stopFrameTicker,
		sayIfPageEmpty,
		panMove,
		penOnlyGlideStart,
		penOnlyGlideEnd,
		applyToolbarCorner,
		refreshStrip,
		dressTail,
	});
}
