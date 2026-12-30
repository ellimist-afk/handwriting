import type { PenStyle } from "../ink/PenStyle";
import { newStrokeId, type InkStroke } from "../ink/Stroke";
import type { CardAttachment } from "../inline/InkAttachments";
import { penReticleEnabled, repaintSurfaces } from "../inline/InkOverlayToolState";
import { newId } from "../model/PageData";
import { liveRouters } from "../inline/InlinePenRouterTrace";
import { handleInput } from "../inline/LassoTransform";
import { followPenOnlyGate, mountPenOnlyGate, unmountPenOnlyGate, type PenOnlyTap } from "../inline/PenOnlyTouch";
import { markPenHardwareSeen, markPenSeen, pointerRaisesPenTools } from "../inline/PenToolsMode";
import { tipMode } from "../inline/TipMode";
import { BoardAttachButton, cardButton, selectedCard } from "./BoardAttachButton";
import { BoardBand, type BandCanvas } from "./BoardBand";
import { BoardEraserRing, type BoardRingState } from "./BoardEraserRing";
import { BoardInkHistory, cutParent, recordCut, type CardChange } from "./BoardInkHistory";
import { BoardInkPath, noHead, noWet, type BoardHead, type BoardInkPathHost, type BoardNib, type BoardWet } from "./BoardInkPath";
import { BoardPenRouter, fingerOnCanvasButton, onCanvasButton, type BoardInkSink, type BoardKeys, type BoardRouterTarget } from "./BoardPenRouter";
import { mouseInks, type BoardPalm } from "./BoardPenRules";
import { boardCamera, boardFrameKey, boardOf, boardPathOf, cardOpen, closeOpenCard, tapBoard, type BoardLike } from "./BoardProbe";
import type { BoardEarlyInk, BoardStore } from "./BoardStore";

export interface BoardLeaf {
	view: unknown;
}

export interface BoardToolsTarget {
	live(): boolean;
	undo(): void;
	redo(): void;
	canUndo(): boolean;
	canRedo(): boolean;
	endStroke(): void;
	watch?(fn: () => void): () => void;
	checkEraserRing?(): void;
	hideHoverRing?(): void;
}

export interface BoardControllerHost {
	store: BoardStore;
	dpr(board?: BoardLike): number;
	makeLayer(board: BoardLike): { style: CSSStyleDeclaration; appendChild<T>(c: T): T; remove(): void };
	makeCanvas(board: BoardLike): BandCanvas;
	wet(canvas: BandCanvas): BoardWet;
	head(canvas: BandCanvas): BoardHead;
	nib(): BoardNib;
	style(nib: BoardNib): PenStyle;
	eraserRadiusPx(): number;
	eraseWholeStrokes(): boolean;
	palm(): BoardPalm;
	keys(leaf: BoardLeaf): BoardKeys;
	frame(fn: () => void, board?: BoardLike): number;
	cancelFrame(handle: number): void;
	now(): number;
	tools(view: unknown, target: BoardToolsTarget): (() => void) | null;
}

const EMBED_HOSTS = ".internal-embed, .hover-popover";

export function isBoardLeaf(leaf: BoardLeaf): boolean {
	const view = leaf.view as { containerEl?: { closest?: (sel: string) => unknown } } | null;
	if (!boardOf(view) || !boardPathOf(view)) return false;
	const closest = view?.containerEl?.closest;
	return typeof closest !== "function" || !closest.call(view?.containerEl, EMBED_HOSTS);
}

function windowOf(leaf: BoardLeaf): unknown {
	const doc = (leaf.view as { containerEl?: { ownerDocument?: { defaultView?: unknown } | null } } | null)?.containerEl?.ownerDocument;
	return doc?.defaultView ?? (typeof window === "undefined" ? undefined : window);
}

function frameWindow(board: BoardLike): Window | null {
	const doc = (board.wrapperEl as unknown as { ownerDocument?: { defaultView?: Window | null } | null }).ownerDocument;
	return doc?.defaultView ?? null;
}

function routerTarget(board: BoardLike): BoardRouterTarget | null {
	const el = board.wrapperEl as unknown as Partial<BoardRouterTarget>;
	return typeof el.addEventListener === "function" && typeof el.removeEventListener === "function" ? (el as BoardRouterTarget) : null;
}

function claimingSink(ink: BoardInkSink, after: () => void): BoardInkSink {
	return {
		down: (e, barrel) => {
			if (e.pointerType === "pen") markPenHardwareSeen();
			else markPenSeen();
			ink.down(e, barrel);
			after();
		},
		move: (e) => {
			ink.move(e);
			after();
		},
		up: (e) => {
			ink.up(e);
			after();
		},
		cancel: () => {
			ink.cancel();
			after();
		},
		hover: (e) => ink.hover?.(e),
		away: () => ink.away?.(),
		ownPointer: () => ink.ownPointer?.(),
		lostHold: () => ink.lostHold?.(),
	};
}

function frameBody(board: BoardLike): HTMLElement | null {
	const body = (board.wrapperEl as unknown as { ownerDocument?: { body?: Partial<HTMLElement> | null } | null }).ownerDocument?.body;
	return body && typeof body.createDiv === "function" ? (body as HTMLElement) : null;
}

function boardRing(board: BoardLike, host: BoardControllerHost): BoardEraserRing {
	return new BoardEraserRing(() => frameBody(board), () => host.now(), () => board.wrapperEl as { classList?: DOMTokenList });
}

const HOVER_OPTS: AddEventListenerOptions = { capture: true, passive: true };

function listenForPenHover(target: BoardRouterTarget): () => void {
	const onHover = (ev: Event): void => {
		const pointerType = (ev as PointerEvent).pointerType;
		if (pointerType === "pen") markPenHardwareSeen();
		else if (pointerRaisesPenTools(pointerType)) markPenSeen();
	};
	target.addEventListener("pointermove", onHover, HOVER_OPTS);
	return () => target.removeEventListener("pointermove", onHover, HOVER_OPTS);
}

type UnloadFn = (this: unknown, file: unknown) => unknown;

export function cardPlace(board: BoardLike, card: string): { x: number; y: number } | null {
	try {
		const nodes = (board as unknown as { nodes?: { get?: unknown } | null }).nodes;
		if (!nodes || typeof nodes.get !== "function") return null;
		const n = (nodes as { get(id: string): unknown }).get(card) as { x?: unknown; y?: unknown } | null | undefined;
		if (!n || typeof n.x !== "number" || typeof n.y !== "number" || !Number.isFinite(n.x) || !Number.isFinite(n.y)) return null;
		return { x: n.x, y: n.y };
	} catch {
		return null;
	}
}

function movedStroke(s: InkStroke, dx: number, dy: number): InkStroke {
	return { ...s, points: s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })), bbox: { ...s.bbox, x: s.bbox.x + dx, y: s.bbox.y + dy } };
}

type Move = { dx: number; dy: number };

interface EarlyInk {
	opening: Promise<unknown>;
	strokes: readonly InkStroke[];
	steps: Array<{ before: readonly InkStroke[]; after: readonly InkStroke[] }>;
	inStore: BoardEarlyInk | null;
}

function withoutDrawn(read: readonly InkStroke[], drawn: readonly InkStroke[]): InkStroke[] {
	const ids = new Set(drawn.map((s) => s.id));
	return read.filter((s) => !ids.has(s.id));
}

export class BoardController {
	private board: BoardLike | null = null;
	private path: string | null = null;
	private held: string | null = null;
	private band: BoardBand | null = null;
	private history: BoardInkHistory | null = null;
	private historyBoard: BoardLike | null = null;
	private router: BoardPenRouter | null = null;
	private palm: BoardPalm | null = null;
	private hoverOff: (() => void) | null = null;
	private moveOff: (() => void) | null = null;
	private readonly stepWatchers = new Set<() => void>();
	private ink: BoardInkPath | null = null;
	private eraserRing: BoardEraserRing | null = null;
	private readonly wets = new Map<BandCanvas, BoardWet>();
	private readonly heads = new Map<BandCanvas, BoardHead>();
	private unwrapUnload: (() => void) | null = null;
	private toolsOff: (() => void) | null = null;
	private repaintOff: (() => void) | null = null;
	private repaint: (() => void) | null = null;
	private repaintOwed: (() => void) | null = null;
	private committing = false;
	private frameHandle = 0;
	private lastKey = "";
	private moved = false;
	private liveHandle = 0;
	private livePending: readonly InkStroke[] | null = null;
	private epoch = 0;
	private readonly rideCopies = new WeakMap<InkStroke, InkStroke>();
	private readonly storedPieces = new WeakMap<InkStroke, InkStroke>();
	private copyCache = new Map<string, { stored: InkStroke; move: Move; drawn: InkStroke }>();
	private readonly copyMoves = new WeakMap<InkStroke, Move>();
	private carded = new Set<string>();
	private lastCards = "";
	private button: BoardAttachButton | null = null;
	private buttonSel = "";
	private buttonInk: readonly InkStroke[] | null = null;
	private early: EarlyInk | null = null;
	private leaving: Promise<void> | null = null;
	private changed = false;

	constructor(
		readonly leaf: BoardLeaf,
		private readonly host: BoardControllerHost
	) {}

	get attachedPath(): string | null {
		return this.path;
	}

	get depth(): { done: number; undone: number } {
		return this.history?.depth ?? { done: 0, undone: 0 };
	}

	async attach(): Promise<void> {
		const view = this.leaf.view;
		const board = boardOf(view);
		const path = boardPathOf(view);
		if (!board || !path) return;
		if (this.path === path && this.board === board) return;
		if (this.path) {
			await this.leave();
			return this.attach();
		}
		const epoch = ++this.epoch;
		this.path = path;
		this.board = board;
		this.held = path;
		const opening = this.host.store.open(path);
		const early: EarlyInk = { opening, strokes: [], steps: [], inStore: this.host.store.earlyInk(path) };
		this.early = early;
		this.wrapUnload(view);
		this.mountPen(board, path);
		try {
			await opening;
		} catch (err) {
			if (epoch === this.epoch) {
				this.held = null;
				this.early = null;
				this.stopInput();
				this.dropEarlyInk();
			}
			throw err;
		}
		if (epoch === this.epoch && this.ink?.active) await new Promise<void>((lifted) => (this.repaintOwed = lifted));
		if (epoch !== this.epoch) return;
		this.early = null;
		this.dropEarlyInk();
		const at = this.path ?? path;
		const read = withoutDrawn(this.host.store.strokes(at), early.strokes);
		if (!this.host.store.locked(at)) {
			early.inStore?.done();
			if (early.strokes.length > 0) this.commit(at, [...read, ...early.strokes], []);
		}
		this.build(view, board, path, this.host.store.strokes(at).slice());
		if (!this.host.store.locked(at)) for (const s of early.steps) this.history?.record([...read, ...s.before], [...read, ...s.after]);
	}

	private mountPen(board: BoardLike, path: string): void {
		const target = routerTarget(board);
		if (!target) return;
		const button = {
			at: (e: PointerEvent) => this.button?.at(e.clientX, e.clientY, handleInput(e.pointerType)) ?? false,
			press: () => this.pressButton(),
			hover: (e: PointerEvent) => this.button?.hover(e.clientX, e.clientY, e.pointerType === "mouse" ? "mouse" : "pen"),
			hoverOff: () => this.button?.hoverOff(),
		};
		const sink: BoardInkSink = {
			down: (e, barrel) => {
				if (this.early) this.readyEarlyInk(board, path, this.early);
				this.ink?.down(e, barrel);
				closeOpenCard(board);
			},
			move: (e) => this.ink?.move(e),
			up: (e) => this.ink?.up(e),
			cancel: () => this.ink?.cancel(),
			hover: (e) => this.ink?.hover(e),
			away: () => this.ink?.away(),
			ownPointer: () => this.ink?.ownPointer(),
			lostHold: () => this.ink?.lostHold(),
		};
		const palm = (this.palm = this.host.palm());
		this.router = new BoardPenRouter(target, claimingSink(sink, () => this.payRepaint()), palm, () => this.host.now(), this.host.keys(this.leaf), button);
		this.router.mount();
	}

	private fingerTap(board: BoardLike): PenOnlyTap {
		return {
			held: () => {
				const now = this.host.now();
				return !!this.ink?.active || this.palm?.blocksNewTouch(now) !== false || [...liveRouters].some((r) => r.gate.blocksNewTouch(now));
			},
			act: (target, x, y) => {
				if (this.board !== board || onCanvasButton(target) || cardOpen(board) !== false) return false;
				if (!this.button?.at(x, y, "touch")) return tapBoard(board, target);
				this.pressButton();
				return true;
			},
		};
	}

	private readyEarlyInk(board: BoardLike, path: string, early: EarlyInk): void {
		const host = this.host;
		if (!this.ink) {
			const band = new BoardBand({ board, makeLayer: () => host.makeLayer(board), makeCanvas: () => host.makeCanvas(board), dpr: () => host.dpr(board) });
			this.band = band;
			this.eraserRing = boardRing(board, host);
			this.ink = new BoardInkPath({
				...this.inkHost(board, band, path),
				strokes: () => early.strokes,
				cuts: () => undefined,
				save: (after) => {
					early.strokes = after;
					early.inStore?.hold(after);
				},
				record: (before, after) => void early.steps.push({ before, after }),
			});
		}
		if (!this.ink.active) this.band?.settle(early.strokes);
	}

	private dropEarlyInk(): void {
		this.ink = null;
		this.dropRing();
		this.dropLive();
		this.band?.destroy();
		this.band = null;
		this.wets.clear();
		this.heads.clear();
	}

	private async finishEarly(early: EarlyInk, path: string): Promise<void> {
		const store = this.host.store;
		let at = path;
		const off = store.onRenamed((from, to) => {
			if (at === from) at = to;
		});
		try {
			await early.opening;
			try {
				if (!store.locked(at) && early.inStore?.done() !== false) store.commit(at, [...withoutDrawn(store.strokes(at), early.strokes), ...early.strokes]);
				await store.flush(at);
			} finally {
				store.close(at);
			}
		} finally {
			off();
		}
	}

	private build(view: unknown, board: BoardLike, path: string, strokes: readonly InkStroke[]): void {
		const host = this.host;
		const band = new BoardBand({ board, makeLayer: () => host.makeLayer(board), makeCanvas: () => host.makeCanvas(board), dpr: () => host.dpr(board) });
		this.band = band;
		const repaint = (): void => {
			const current = this.path;
			if (!current || this.band !== band) return;
			if (this.ink?.active) {
				this.repaintOwed = repaint;
				return;
			}
			this.dropLive();
			band.redraw(this.shown(host.store.strokes(current)));
			this.updateButton(true);
		};
		this.repaint = repaint;
		this.repaintOff?.();
		repaintSurfaces.add(repaint);
		this.repaintOff = () => void repaintSurfaces.delete(repaint);
		band.redraw(this.shown(strokes));
		this.lastCards = this.cardsKey();
		this.lastKey = this.cameraKey();
		this.moved = false;
		this.frameHandle = host.frame(this.tick, board);
		if (host.store.locked(this.path ?? path)) {
			this.router?.unmount();
			this.router = null;
			return;
		}
		if (!this.history || this.historyBoard !== board) {
			this.history?.unwrap();
			this.history = new BoardInkHistory(
				board,
				(next, removed) => this.apply(next, removed),
				() => (this.path ? host.store.strokes(this.path) : []),
				() => (this.path ? host.store.cuts?.(this.path) : undefined),
				() => {
					for (const fn of [...this.stepWatchers]) fn();
				},
				(changes) => {
					if (!this.path) return;
					this.setCards(this.path, changes);
					this.repaint?.();
				},
				(records) => this.settleRide(records),
				{
					groups: () => this.path ? host.store.cardGroups(this.path) : [],
					commit: (next, removed, accept) => {
						if (!this.path) return false;
						let accepted = false;
						this.committing = true;
						try {
							host.store.commit(this.path, next, removed, () => {
								accepted = true;
								return accept();
							});
						} finally {
							this.committing = false;
						}
						if (accepted) this.repaint?.();
						return accepted;
					},
				}
			);
			this.historyBoard = board;
		}
		this.history.wrap();
		this.eraserRing?.drop();
		this.eraserRing = boardRing(board, host);
		this.ink = new BoardInkPath(this.inkHost(board, band, path));
		this.button?.destroy();
		this.button = new BoardAttachButton(board, () => host.makeLayer(board), () => host.makeCanvas(board), () => host.dpr(board));
		this.updateButton(true);
		const target = routerTarget(board);
		if (target) this.hoverOff = listenForPenHover(target);
		const win = frameWindow(board);
		if (win) mountPenOnlyGate(this, board.wrapperEl as unknown as HTMLElement, win, () => false, undefined, undefined, fingerOnCanvasButton, this.fingerTap(board));
		const frame = board.wrapperEl as unknown as { onWindowMigrated?: (fn: (moved: Window) => void) => () => void };
		if (typeof frame.onWindowMigrated === "function") {
			this.moveOff = frame.onWindowMigrated((moved) => {
				followPenOnlyGate(this, moved);
				this.frameToBoardWindow();
			});
		}
		this.toolsOff = host.tools(view, {
			live: () => this.path !== null,
			undo: () => this.history?.toolbar("undo"),
			redo: () => this.history?.toolbar("redo"),
			canUndo: () => this.history?.canStep("undo") ?? false,
			canRedo: () => this.history?.canStep("redo") ?? false,
			endStroke: () => this.endStroke(),
			watch: (fn) => {
				this.stepWatchers.add(fn);
				return () => void this.stepWatchers.delete(fn);
			},
			checkEraserRing: () => this.checkRing(false),
			hideHoverRing: () => this.hideHoverRing(),
		});
	}

	private inkHost(board: BoardLike, band: BoardBand, path: string): BoardInkPathHost {
		const host = this.host;
		const store = host.store;
		const current = (): string => this.path ?? path;
		let removals: ReturnType<BoardInkHistory["captureMixed"]>;
		return {
			toBoard: (x, y) => {
				try {
					const p = board.posFromClient({ x, y });
					return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
				} catch {
					return null;
				}
			},
			scale: () => board.scale,
			dpr: () => host.dpr(board),
			wetFit: () => band.wetFit,
			wet: (tool) => this.wetFor(tool === "highlighter" ? band.highlightWet : band.penWet),
			head: (tool) => this.headFor(tool === "highlighter" ? band.highlightHead : band.penHead),
			nib: () => host.nib(),
			style: (nib) => host.style(nib),
			strokes: () => this.shown(store.strokes(current())),
			stored: this.stored,
			cuts: () => store.cuts?.(current()),
			began: () => store.began?.(current()),
			save: (after, removed) => {
				const stored = this.toStore(current(), after);
				removals = this.history?.captureMixed(removed);
				this.commit(current(), stored, removed);
			},
			record: (before, after) => this.history?.record(before.map(this.stored), after.map(this.stored), removals),
			redraw: (after) => {
				this.dropLive();
				band.redraw(after);
			},
			live: (after) => {
				this.livePending = after;
				if (this.liveHandle) return;
				this.liveHandle = host.frame(() => {
					this.liveHandle = 0;
					const next = this.livePending;
					this.livePending = null;
					if (next && this.band === band) band.redraw(next);
				}, board);
			},
			eraserRadiusPx: () => host.eraserRadiusPx(),
			eraseWholeStrokes: () => host.eraseWholeStrokes(),
			eraserRing: (ring) => this.eraserRing?.place(ring),
			hoverRing: () => penReticleEnabled(),
			pointer: (to) => this.eraserRing?.pointer(to),
		};
	}

	private wetFor(c: BandCanvas): BoardWet {
		let w = this.wets.get(c);
		try {
			if (!w) this.wets.set(c, (w = this.host.wet(c)));
		} catch {
			return noWet();
		}
		return w;
	}

	private headFor(c: BandCanvas): BoardHead {
		let h = this.heads.get(c);
		try {
			if (!h) this.heads.set(c, (h = this.host.head(c)));
		} catch {
			return noHead();
		}
		return h;
	}

	private apply(strokes: readonly InkStroke[], removed: readonly string[]): void {
		const path = this.path;
		if (!path) return;
		this.commit(path, strokes, removed);
		this.repaint?.();
	}

	private commit(path: string, strokes: readonly InkStroke[], removed: readonly string[]): void {
		this.changed = true;
		this.committing = true;
		try {
			this.host.store.commit(path, strokes, removed);
		} finally {
			this.committing = false;
		}
	}

	private setCards(path: string, changes: ReadonlyArray<{ id: string; after: CardAttachment | null }>): boolean {
		this.changed = true;
		this.committing = true;
		try {
			return this.host.store.setCards(path, changes);
		} finally {
			this.committing = false;
		}
	}

	private rideMoves(path: string): Map<string, Move> {
		const store = this.host.store;
		const board = this.board;
		const moves = new Map<string, Move>();
		let lost = false;
		for (const g of store.cardGroups(path)) {
			const at = board ? cardPlace(board, g.target.card) : null;
			const move = at ? { dx: at.x - g.ref.x, dy: at.y - g.ref.y } : { dx: g.shown?.dx ?? 0, dy: g.shown?.dy ?? 0 };
			if (at) {
				store.showAt(path, g.id, move.dx, move.dy);
				this.carded.add(g.id);
			} else if (this.carded.delete(g.id)) lost = true;
			if (move.dx === 0 && move.dy === 0) continue;
			for (const id of store.members(path, g)) moves.set(id, move);
		}
		if (lost) store.cardGone(path);
		return moves;
	}

	private shown(strokes: readonly InkStroke[]): readonly InkStroke[] {
		const path = this.path;
		const moves = path ? this.rideMoves(path) : new Map<string, Move>();
		if (moves.size === 0) {
			this.copyCache.clear();
			return strokes;
		}
		const cache = new Map<string, { stored: InkStroke; move: Move; drawn: InkStroke }>();
		const out = strokes.map((s) => {
			const move = moves.get(s.id);
			if (!move) return s;
			const was = this.copyCache.get(s.id);
			const drawn = was && was.stored === s && was.move.dx === move.dx && was.move.dy === move.dy ? was.drawn : movedStroke(s, move.dx, move.dy);
			this.rideCopies.set(drawn, s);
			this.copyMoves.set(drawn, move);
			cache.set(s.id, { stored: s, move, drawn });
			return drawn;
		});
		this.copyCache = cache;
		return out;
	}

	private readonly stored = (s: InkStroke): InkStroke => this.rideCopies.get(s) ?? this.storedPieces.get(s) ?? s;

	private toStore(path: string, after: readonly InkStroke[]): InkStroke[] {
		const cuts = this.host.store.cuts?.(path);
		const saving = new Set(after);
		for (const [source, pieces] of cuts ?? []) {
			const parent = cutParent(pieces);
			const move = parent && this.copyMoves.get(parent);
			if (!parent || !move || !pieces.some((p) => saving.has(p) && !this.rideCopies.has(p) && !this.storedPieces.has(p))) continue;
			const stored = pieces.map((p) => {
				if (!saving.has(p) || this.rideCopies.has(p)) return p;
				const back = this.storedPieces.get(p) ?? movedStroke(p, -move.dx, -move.dy);
				this.storedPieces.set(p, back);
				return back;
			});
			cuts.set(source, recordCut(this.stored(parent), stored));
		}
		return after.map(this.stored);
	}

	private cardsKey(): string {
		const path = this.path;
		const board = this.board;
		if (!path || !board) return "";
		let key = "";
		for (const g of this.host.store.cardGroups(path)) {
			const at = cardPlace(board, g.target.card);
			key += `${g.id}:${at ? `${at.x},${at.y}` : "-"};`;
		}
		return key;
	}

	attachToCard(card: string, strokeIds: readonly string[]): boolean {
		const path = this.path;
		const board = this.board;
		if (!path || !board || !this.history || !this.ink) return false;
		const at = cardPlace(board, card);
		if (!at) return false;
		const store = this.host.store;
		const want = new Set(strokeIds);
		const grouped = new Set(store.cardGroups(path).flatMap((g) => store.members(path, g)));
		const ids = store.strokes(path).map((s) => s.id).filter((id) => want.has(id) && !grouped.has(id));
		if (ids.length === 0) return false;
		const id = newId("att");
		const changes: CardChange[] = [{ id, before: null, after: { v: 2, id, strokeIds: ids, target: { kind: "card", card }, ref: { x: at.x, y: at.y } } }];
		if (!this.setCards(path, changes.map((c) => ({ id: c.id, after: c.after })))) return false;
		this.history.recordCards(changes);
		this.repaint?.();
		return true;
	}

	detachCards(groupIds: readonly string[]): boolean {
		const path = this.path;
		if (!path || !this.board || !this.history || !this.ink) return false;
		const store = this.host.store;
		const going = store.cardGroups(path).filter((g) => groupIds.includes(g.id));
		if (going.length === 0) return false;
		const before = store.strokes(path);
		const removed: string[] = [];
		const after = this.settleRide(going, removed) ?? before;
		const changes: CardChange[] = going.map((g) => ({ id: g.id, before: g, after: null }));
		if (!this.setCards(path, changes.map((c) => ({ id: c.id, after: null })))) return false;
		if (after !== before) this.commit(path, after, removed);
		this.history.recordCards(changes, { before, after });
		this.repaint?.();
		return true;
	}

	private updateButton(force: boolean): void {
		const button = this.button;
		const path = this.path;
		const board = this.board;
		if (!button || !path || !board) return;
		const store = this.host.store;
		const sel = selectedCard(board);
		const strokes = store.strokes(path);
		const key = sel ? `${sel.id}:${sel.box.x},${sel.box.y},${sel.box.width},${sel.box.height}:${board.scale}:${this.host.dpr(board)}` : "";
		if (!force && key === this.buttonSel && strokes === this.buttonInk) return;
		this.buttonSel = key;
		this.buttonInk = strokes;
		button.show(sel ? cardButton(sel, strokes, store.cardGroups(path), (g) => store.members(path, g)) : null, force);
	}

	private pressButton(): void {
		this.updateButton(true);
		const b = this.button?.shown;
		if (!b) return;
		if (b.loose.length > 0) this.attachToCard(b.card, b.loose);
		else this.detachCards(b.groups);
	}

	get attachButton(): { card: string; attaches: boolean } | null {
		const b = this.button?.shown;
		return b ? { card: b.card, attaches: b.loose.length > 0 } : null;
	}

	private settleRide(records: readonly CardAttachment[], removed?: string[]): InkStroke[] | null {
		const path = this.path;
		if (!path) return null;
		const store = this.host.store;
		const moves = this.rideMoves(path);
		const members = new Set(records.flatMap((g) => store.members(path, g)));
		let moved = false;
		const out = store.strokes(path).map((s) => {
			if (!members.has(s.id)) return s;
			const move = moves.get(s.id);
			if (!move && !removed) return s;
			moved = true;
			removed?.push(s.id);
			const copy = { ...(move ? movedStroke(s, move.dx, move.dy) : s), id: newStrokeId() };
			store.copyStrokeFields(path, s, copy);
			return copy;
		});
		return moved ? out : null;
	}

	locked(path: string): void {
		if (this.path !== path || !this.ink) return;
		unmountPenOnlyGate(this);
		this.moveOff?.();
		this.moveOff = null;
		this.router?.unmount();
		this.router = null;
		this.hoverOff?.();
		this.hoverOff = null;
		this.ink.cancel();
		this.ink = null;
		this.dropRing();
		this.dropButton();
		this.toolsOff?.();
		this.toolsOff = null;
		this.history?.unwrap();
		this.history?.clear();
		this.history = null;
		this.repaint?.();
	}

	committed(path: string): void {
		if (!this.committing && this.path === path) this.repaint?.();
	}

	private dropButton(): void {
		this.button?.destroy();
		this.button = null;
		this.buttonSel = "";
		this.buttonInk = null;
	}

	private dropRing(): void {
		this.eraserRing?.drop();
		this.eraserRing = null;
	}

	private checkRing(moved: boolean): void {
		this.eraserRing?.check(moved, this.ringState);
	}

	private readonly ringState = (): BoardRingState => ({
		tip: penReticleEnabled() ? tipMode() : null,
		mouse: mouseInks(),
		r: this.ink?.ringRadiusPx() ?? null,
	});

	hideHoverRing(): void {
		this.eraserRing?.hideHover();
	}

	private dropLive(): void {
		if (this.liveHandle) this.host.cancelFrame(this.liveHandle);
		this.liveHandle = 0;
		this.livePending = null;
	}

	private cameraKey(): string {
		const board = this.board;
		const cam = board ? boardCamera(board) : null;
		return board && cam ? `${cam.x},${cam.y},${cam.zoom},${cam.scale},${this.host.dpr(board)},${boardFrameKey(board)}` : "";
	}

	private readonly tick = (): void => {
		this.frameHandle = 0;
		const band = this.band;
		const path = this.path;
		if (!band || !path) return;
		const key = this.cameraKey();
		const cards = this.cardsKey();
		if (cards !== this.lastCards) {
			this.lastCards = cards;
			this.repaint?.();
		}
		this.updateButton(false);
		this.checkRing(key !== this.lastKey);
		if (key !== this.lastKey) {
			this.lastKey = key;
			this.moved = true;
		} else if (this.moved && !this.ink?.active) {
			this.moved = false;
			band.settle(this.shown(this.host.store.strokes(path)));
		}
		this.frameHandle = this.host.frame(this.tick, this.board ?? undefined);
	};

	private frameToBoardWindow(): void {
		if (!this.frameHandle) return;
		const left = this.frameHandle;
		this.frameHandle = this.host.frame(this.tick, this.board ?? undefined);
		this.host.cancelFrame(left);
	}

	private wrapUnload(view: unknown): void {
		const v = view as { onUnloadFile?: UnloadFn } | null;
		const own = v?.onUnloadFile;
		if (!v || typeof own !== "function") return;
		const had = Object.prototype.hasOwnProperty.call(v, "onUnloadFile");
		const leave = (): Promise<void> => this.leave();
		const wrapped: UnloadFn = async function (this: unknown, file: unknown) {
			await leave();
			return own.call(this, file);
		};
		v.onUnloadFile = wrapped;
		this.unwrapUnload = () => {
			if (v.onUnloadFile !== wrapped) return;
			if (had) v.onUnloadFile = own;
			else delete v.onUnloadFile;
		};
	}

	renamed(oldPath: string, newPath: string): void {
		if (this.path === oldPath) this.path = newPath;
		if (this.held === oldPath) this.held = newPath;
	}

	endStroke(): void {
		this.ink?.cancel();
		this.payRepaint();
	}

	endContact(): void {
		this.router?.endContact();
		this.endStroke();
	}

	private payRepaint(): void {
		const owed = this.repaintOwed;
		if (!owed || this.ink?.active) return;
		this.repaintOwed = null;
		owed();
	}

	leave(): Promise<void> {
		return (this.leaving ??= this.leaveOnce().finally(() => (this.leaving = null)));
	}

	private async leaveOnce(): Promise<void> {
		if (this.early) return this.unmount();
		try {
			do {
				this.endStroke();
				this.changed = false;
				if (this.path) await this.host.store.flush(this.path);
			} while (this.path && (this.changed || this.ink?.active));
		} catch (err) {
			console.error("[handwriting] board ink save on leave failed", err);
		}
		const path = this.path;
		if (!path) return;
		this.epoch++;
		this.stopInput();
		this.dropBoard(path);
	}

	unmount(): void {
		const path = this.path;
		if (!path) return;
		this.epoch++;
		this.stopInput();
		const early = this.early;
		this.early = null;
		const drawn = early !== null && early.strokes.length > 0;
		if (drawn) this.held = null;
		else early?.inStore?.done();
		void (drawn ? this.finishEarly(early, path) : this.host.store.flush(path)).catch((err: unknown) => console.error("[handwriting] board ink save on close failed", err));
		this.dropBoard(path);
	}

	private stopInput(): void {
		unmountPenOnlyGate(this);
		this.moveOff?.();
		this.moveOff = null;
		this.router?.unmount();
		this.router = null;
		this.hoverOff?.();
		this.hoverOff = null;
		this.ink?.cancel();
		this.ink = null;
		this.dropRing();
		this.dropButton();
		this.dropLive();
		if (this.frameHandle) this.host.cancelFrame(this.frameHandle);
		this.frameHandle = 0;
		this.toolsOff?.();
		this.toolsOff = null;
		this.unwrapUnload?.();
		this.unwrapUnload = null;
	}

	private dropBoard(path: string): void {
		this.history?.unwrap();
		this.history?.clear();
		this.repaintOff?.();
		this.repaintOff = null;
		this.repaint = null;
		this.repaintOwed = null;
		this.band?.destroy();
		this.band = null;
		this.wets.clear();
		this.heads.clear();
		if (this.held === path) {
			this.host.store.close(path);
			this.held = null;
		}
		if (this.path === path) {
			this.path = null;
			this.board = null;
		}
	}
}

export class BoardControllers {
	private readonly byLeaf = new Map<BoardLeaf, BoardController>();

	constructor(private readonly host: BoardControllerHost) {
		host.store.onRenamed((oldPath, newPath) => {
			for (const c of this.byLeaf.values()) c.renamed(oldPath, newPath);
		});
		host.store.onCommitted((path) => {
			for (const c of this.byLeaf.values()) c.committed(path);
		});
		host.store.onLocked((path) => {
			for (const c of this.byLeaf.values()) c.locked(path);
		});
	}

	sync(leaves: readonly BoardLeaf[]): void {
		const seen = new Set<BoardLeaf>();
		for (const leaf of leaves) {
			if (!isBoardLeaf(leaf)) continue;
			seen.add(leaf);
			let c = this.byLeaf.get(leaf);
			if (!c) this.byLeaf.set(leaf, (c = new BoardController(leaf, this.host)));
			c.attach().catch((err: unknown) => console.error("[handwriting] board ink failed to open", err));
		}
		for (const [leaf, c] of [...this.byLeaf]) {
			if (seen.has(leaf)) continue;
			this.byLeaf.delete(leaf);
			c.unmount();
		}
	}

	forLeaf(leaf: BoardLeaf): BoardController | null {
		return this.byLeaf.get(leaf) ?? null;
	}

	leafActive(leaf: unknown): void {
		for (const c of this.byLeaf.values()) if (c.leaf !== leaf) c.hideHoverRing();
	}

	get size(): number {
		return this.byLeaf.size;
	}

	finishStrokes(win?: Window): void {
		for (const c of this.byLeaf.values()) if (win === undefined || windowOf(c.leaf) === win) c.endContact();
		try {
			this.host.store.keepDrawnOnLeaving?.();
		} catch (err) {
			console.error("[handwriting] board ink still waiting on a read could not be queued", err);
		}
	}

	unmountAll(): void {
		for (const c of this.byLeaf.values()) c.unmount();
		this.byLeaf.clear();
	}
}
