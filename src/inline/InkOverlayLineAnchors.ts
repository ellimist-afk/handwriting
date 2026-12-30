import { type BlockInfo, BlockType, EditorView, ViewUpdate } from "@codemirror/view";
import { type ChangeDesc, type ChangeSet, type EditorState, type Line, type StateEffect, type Text, Transaction } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { changeTies, imageChips, lineInstead } from "../images/NoteImageAttach";
import { isRide, packed, tie, textTie, hasOwner } from "../images/NoteImageFollow";
import { pageImages } from "../images/NoteImageSelection";
import { shiftedStroke as shiftedRider } from "./LineAnchor";
import type { ImageChange } from "../images/NoteImageStore";
import { inkApplied, inkEffect, refreshMappedPin, rememberPinText, type InkOp } from "./InkHistory";
import { ATTACHMENT_CONTEXT, alignShown, attachGroup, attachmentSelection, cellEdgeReached, cellStart, cellWords, cutLineOf, detachGroup, dropCutLines, flatText, insertSpaceMembers, isOpaqueAttachment, keepCutLines, LINK_OR_EMBED, NOTE_LINK, mapTarget, normalizeText, refindCollapsed, refindInTables, refreshTarget, resolveAttachments, resolveTarget, sameFileLinkSwaps, standsAt, startsUndrawn, tableAround, tableCellIn, tableRows, targetAt, wordRangeUnder, wordsIn, type AttachmentData, type AttachmentRecord, type AttachmentStatus, type AttachmentTarget, type AttachStep, type FlatText, type TableCell, type TableRows, type WordPlace } from "./InkAttachments";
import { GROUP_READS_PER_MEASURE, shownList, type AttachFollow, type FollowSnapshot } from "./AttachFollow";
import { newId } from "../model/PageData";
import { computeBBox, InkStroke, type BBox } from "../ink/Stroke";
import { bboxOverlaps, unionBounds } from "../objects/Selection";
import { editorLineLayout, leftBare, type LineLayout, type LineRange, type LineSignature, type PlacedBlockBox, type StepLine, strokeById } from "./LineAnchor";
import { installMethods } from "./InstallMethods";
import { linesUntold } from "./ToldLines";
import { canGrow } from "./PageUnderPen";
import { noteZoomed, rowsBeingRead, stillGrows } from "./ReadRowsFirst";
import { caretHeld, landingRead, rowsAboveSoon, rowsStand } from "./RowsAboveRead";
import { segmentIntersectsViewport } from "./InkOverlayClipboard";
import { attachStands } from "./InkOverlayOps";
import { inkUnderBlocks } from "./EarlyInk";
import { inlineInk, instances, type InkOverlayPlugin } from "./InkOverlay";
import { blockBetween, isBlockWidget, onBlockOver, ownText } from "./InkAboveBlock";
import { fontZoomFactor, visualToNote } from "./ZoomScale";
import { type App, Notice, type TFile, editorInfoField } from "obsidian";
import { ATTACH_STRINGS } from "./AttachDecoration";
import { canLinkSelection, LINK_STRINGS, lineLinkRefusal, linkInsertPoint, linkWidthPx } from "./LassoLink";
import { pickLinkTarget } from "../commands/LassoLinkPicker";
import type { Point2 } from "../ink/Smoothing";
import { anchorTop } from "./DocumentTop";
import { embedInkChanged } from "./EmbedInk";
import { SPRITE_PAD, type AttachedGroup } from "./InkOverlayAttachedLayer";
import { committedFloorFor } from "./InkOverlayRegistry";
import { noteHeightsRead, noteUpdated, setShownTexts } from "./MovedLines";
import { tracePinDrop, type PinDropEnd } from "../diag/InkActionRows";
import type { InkReach } from "./FrontierCache";
import type { CameraState } from "../camera/coordinates";

export interface AutoAttachPick {
	now: boolean;
	attached(target: AttachmentTarget): void;
}

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		lineWindowMeasured(): void;
		readLineSignature(view: EditorView): LineSignature;
		lineSignatureMeasured(sig: LineSignature, readAtZoom?: number): void;
		requestLineSignature(): void;
		requestLineBoxes(fresh?: boolean): void;
		updateLineAnchors(u: ViewUpdate): void;
		lineAnchorsDrawn(path: string, doc: Text, src: readonly InkStroke[], measure: boolean, only?: LineRange): void;
		lineAnchorInkLoaded(path: string): void;
		anchorNewInk(path: string, strokes: readonly InkStroke[]): void;
		resolveAttachedText(path: string, doc?: Text): void;
		armLineAnchorPass(path: string, ms: number, own?: boolean): void;
		lineAnchorsMoved(path: string, read?: boolean): void;
		followMoved(path: string, before: FollowSnapshot): void;
		firstsWaiting?: { old: InkStroke; now: InkStroke }[] | null;
		placeFirstsWaiting(): void;
		followMeasureNow(): void;
		followPinchEnded(): void;
		scheduleRowsIdle(): void;
		rowsIdleRun(): void;
		rowsIdle?: number | null;
		lineOnScreen(): boolean;
		lineLayout(): LineLayout | null;
		noteStrokes(path: string): readonly InkStroke[];
		freeStrokes(path: string): readonly InkStroke[];
		inkReach(path: string): InkReach;
		attachedGroups(path: string): AttachedGroup[];
		paintAttached(cam: CameraState, all: boolean): void;
		exportStrokes(path: string): readonly InkStroke[];
		lineAnchorDy(stroke: InkStroke): number;
		retakeLineAnchors(path: string, ids: readonly string[], dys?: readonly number[], was?: (s: InkStroke, i: number) => number): void;
		applyAttachSettle(op: AttachStep & { path: string }, docChanged?: boolean, live?: boolean): boolean;
		attachSelected(): boolean;
		attachInBox(ids: readonly string[], box: BBox | null, auto?: AutoAttachPick): boolean;
		attachTargetNow(ids: readonly string[], box: BBox): AttachmentTarget | null;
		keepTillHoldEnds(key: string, again: () => void): void;
		forgetHeldReads(): void;
		attachAt(path: string, id: string, ids: readonly string[], target: AttachmentTarget, ref: { x: number; y: number }, history?: boolean): void;
		linkSelected(): Promise<"linked" | "refused" | "cancelled"> | null;
		followDocChanged(path: string, u: ViewUpdate): void;
		followRefAt(pos: number, reader?: TableReader, legacy?: (t: TableRows, pos: number) => boolean): { x: number; y: number } | null;
		requestFollowMeasure(): void;
		detachAttachment(path: string, id: string): boolean;
		detachEffect(path: string, id: string): StateEffect<InkOp> | null;
		detachSelected(): boolean;
		dropAttachPin(id: string, w: Point2): boolean;
		expandToAttachedGroups(): void;
		dispatchDrop(path: string, ids: readonly string[], dx: number, dy: number, images?: ImageChange): void;
		spaceGroups(seam: number, rows?: object): { move: Set<string>; hold: Set<string> } | undefined;
		spaceGroupSides(a: number, b: number, rows?: object): boolean;
		spaceStoreIds(ids: string[]): string[];
		spaceHeldShift(path: string, ids: readonly string[], dy: number): InkOp[];
	}
}

type FollowRead = { changed: boolean; more: boolean; before: FollowSnapshot; held: boolean; lagged: boolean };
interface TableDom {
	src: TableRows;
	cells: Element[][];
	texts: Map<number, CellText | null>;
}
interface CellText {
	cell: TableCell;
	rest: Int32Array;
	map: Int32Array;
	nodes: { node: CharacterData; start: number }[];
}
type TableReader = { table(block: { from: number; to: number }): TableDom | null; text(): string };
const attachedSnaps = new WeakMap<InkOverlayPlugin, object | null>();
const followRequests = new WeakMap<InkOverlayPlugin, { key: object; read: () => FollowRead; write: (m: FollowRead) => void }>();
const laggedReads = new WeakSet<InkOverlayPlugin>();
export const HELD_READ_LIFE_MS = 2000;
type HeldRead = { again: () => void; timer: ReturnType<typeof setTimeout>; lost?: () => void };
const heldReads = new WeakMap<InkOverlayPlugin, Map<string, HeldRead>>();
const checkedLists = new WeakMap<InkOverlayPlugin, readonly AttachmentData[]>();
const adoptedMet = new WeakMap<InkOverlayPlugin, number>();
const mappedInto = new WeakMap<readonly AttachmentData[], Text>();
const stepLines = new WeakMap<readonly string[], Map<string, StepLine>>();
const NO_SEARCH = { flat: "", starts: [], ends: [] };
const boxRetries = new WeakMap<InkOverlayPlugin, number>();
const boxWaits = new WeakMap<InkOverlayPlugin, number>();
const BOX_WAIT_FRAMES = 8;
const boxFrames = new WeakMap<InkOverlayPlugin, number>();
type BoxRead = { path: string; tops: Map<number, number>; reads: number; wait: boolean } | null;
const boxRequests = new WeakMap<InkOverlayPlugin, { key: object; read: () => BoxRead; write: (m: BoxRead) => void }>();

const LINE_ANCHOR_QUIET_MS = 300;
const LATE_ROWS_MS = 1200;
const NOT_A_MEMBER = Symbol("not a member");
const BOX_SCALE_SLACK = 0.01;

function selectionLines(u: ViewUpdate): LineRange[] {
	const { doc, selection } = u.state as Partial<ViewUpdate["state"]>;
	if (!doc || !selection) return [];
	return selection.ranges.map((r) => ({ from: doc.lineAt(r.from).number, to: doc.lineAt(r.to).number }));
}

function selectionAlone(u: ViewUpdate): boolean {
	return u.selectionSet && u.transactions.length > 0 && u.transactions.every((tr) => !tr.docChanged && (tr.effects?.length ?? 0) === 0 && !tr.reconfigured);
}

	function lineWindowMeasured(this: InkOverlayPlugin): void {
		const path = this.filePath();
		if (path && this.lineAnchors.closeWindow(path, inlineInk.strokes(path))) this.lineAnchorsMoved(path);
	}
	function readLineSignature(this: InkOverlayPlugin, view: EditorView): LineSignature {
		const charWidth = view.defaultCharacterWidth;
		return {
			width: view.contentDOM.clientWidth,
			fontPx: Number.parseFloat((this.contentStyle ?? this.winRef.getComputedStyle(view.contentDOM)).fontSize),
			charWidth: charWidth > 0 ? charWidth : 0,
		};
	}
	function lineLayoutTaken(p: InkOverlayPlugin): void {
		const path = p.filePath();
		if (!path) return;
		if (p.lineAnchors.layoutChanged(path, inlineInk.strokes(path), "signature")) p.lineAnchorsMoved(path);
		p.lineAnchorsDrawn(path, p.view.state.doc, inlineInk.strokes(path), false);
	}
	function lineSignatureMeasured(this: InkOverlayPlugin, sig: LineSignature, readAtZoom: number = this.pinchScaleNow): void {
		if (this.container === null) return;
		if (readAtZoom !== 1) {
			const text = this.zoomedText, old = this.lineAnchors.sig;
			if (!text) {
				if (old && this.lineAnchors.setSignature(old, false, this.fontZoom)) lineLayoutTaken(this);
				return;
			}
			sig = { ...text, charWidth: old && old.charWidth > 0 ? (old.charWidth * text.fontPx) / old.fontPx : text.fontPx / 2 };
		}
		this.zoomedText = undefined;
		if (!(sig.width > 0) || !(sig.fontPx > 0)) return;
		const taken = this.lineAnchors.setSignature(sig, this.signatureUnread === true && readAtZoom === 1, this.fontZoom), path = this.filePath();
		this.signatureUnread = readAtZoom !== 1;
		if (!path) return;
		if (taken) lineLayoutTaken(this);
		const waits = this.inkAwaitsWidth;
		if (!waits) return;
		this.inkAwaitsWidth = undefined;
		const src = inlineInk.strokes(path), late = src.filter((s) => waits.has(s.id));
		if (late.length === 0) return;
		this.anchorNewInk(path, late);
		this.lineAnchors.relist(src);
		inlineInk.save(path);
	}
	function requestLineSignature(this: InkOverlayPlugin): void {
		this.view.requestMeasure?.(this.lineSignatureMeasure);
	}

	const widthSeen = new WeakMap<InkOverlayPlugin, { width: unknown; since: number }>();
	function seeWidth(p: InkOverlayPlugin): void {
		const width = (p.view as unknown as { viewState?: { editorWidth?: unknown } }).viewState?.editorWidth, had = widthSeen.get(p);
		if (!had || had.width !== width) widthSeen.set(p, { width, since: performance.now() });
	}

	const restsAt = new WeakMap<InkOverlayPlugin, { win: Window; at: number }>();
	function tieAtRest(p: InkOverlayPlugin): void {
		const win = p.winRef;
		if (restsAt.get(p)?.win === win) return;
		const rest = { win, at: NaN };
		restsAt.set(p, rest);
		const look = (): void => {
			if (restsAt.get(p) !== rest) return;
			const at = p.view.scrollDOM.scrollTop, stood = at === rest.at;
			rest.at = at;
			if ((!stood || p.router?.hasActiveNavigation) && !p.destroyed) {
				win.requestAnimationFrame(look);
				return;
			}
			restsAt.delete(p);
			if (!p.zoomedText && !p.signatureUnread) tieDrawnInk(p);
		};
		win.requestAnimationFrame(look);
	}
	const askedAlone = new WeakMap<InkOverlayPlugin, { at: number; zooms: number }>();
	const zoomNow = (p: InkOverlayPlugin): { at: number; zooms: number } => ({ at: p.pinchScaleNow, zooms: p.lineAnchors.zooms });
	function askLineAnchorPass(p: InkOverlayPlugin, path: string): void {
		askedAlone.delete(p);
		if (!(p.lineAnchorPassTimer > 0)) p.armLineAnchorPass(path, LINE_ANCHOR_QUIET_MS);
	}
	const tiedSoon = new WeakSet<InkOverlayPlugin>();

	export function tieDrawnInk(p: InkOverlayPlugin): void {
		const path = p.filePath(), seen = widthSeen.get(p);
		if (!path || !p.container || p.destroyed || !(p.pinchScaleNow < 1) || p.pinchRefScale !== null || p.pinchPreview || p.frame.locked || p.router?.hasActiveNavigation) return;
		if (!seen || performance.now() - seen.since < LINE_ANCHOR_QUIET_MS || p.view.dom.ownerDocument.fonts?.status === "loading") return;
		if (!p.lineOnScreen() || p.zoomedText || p.signatureUnread || linesUntold(p.view)) return;
		for (const o of instances) if ((o.builder !== null || o.router?.isStroking) && o.filePath() === path) return;
		const gen = p.lineAnchors.generation;
		if (p.lineAnchors.anchorMeasured(path, inlineInk.strokes(path), false, true) > 0) tiedSoon.add(p);
		if (p.lineAnchors.generation !== gen) p.lineAnchorsMoved(path);
	}


	function updateLineAnchors(this: InkOverlayPlugin, u: ViewUpdate): void {
		if (rowsBeingRead(this)) {
			const { view } = this;
			if (u.heightChanged || u.geometryChanged) this.lineAnchors.follow.heightsFound((pos) => (pos <= view.state.doc.length ? view.lineBlockAt(pos).top : NaN));
			return;
		}
		const path = this.filePath();
		seeWidth(this);
		if (!path) return;
		const was = textNamed.get(this), opened = was !== undefined && was.path !== path && was.file !== this.currentFile?.();
		textOfNoteBefore(this);
		if (this.container) noteUpdated(inlineInk, path, u, opened, noteZoomed(path));
		if (u.heightChanged) queueMicrotask(() => inkUnderBlocks(this));
		const anchors = this.lineAnchors, src = inlineInk.strokes(path), measure = u.transactions.length === 0;
		const tracked = anchors.tracks(path, src);
		anchors.selected?.(selectionLines(u));
		if (!measure && !u.docChanged && !selectionAlone(u)) anchors.transactionRead?.();
		const still = measure && (u.viewportChanged || anchors.unread) && this.pinchScaleNow < 1 && anchors.standsStill;
		if (measure && (u.viewportChanged || u.heightChanged || u.geometryChanged || anchors.unseeded)) this.lineAnchorsDrawn(path, this.view.state.doc, src, true);
		if (still && anchors.tieWaits(src)) tieAtRest(this);
		if (tracked) {
			if (u.docChanged) {
				anchors.docChanged(path, src, u.startState.doc, u.changes, u.state.doc);
				if (anchors.windowOpen) this.view.requestMeasure(this.lineWindowMeasure);
			} else if (u.geometryChanged) {
				if (anchors.layoutChanged(path, src, measure ? "measure" : selectionAlone(u) ? "selection" : "transaction")) this.lineAnchorsMoved(path);
			} else if (measure && anchors.windowOpen && anchors.windowViewed(path, src)) this.lineAnchorsMoved(path);
		} else if (u.geometryChanged) {
			if (u.docChanged) anchors.skipped(u.startState.doc, u.changes, u.state.doc);
			else anchors.skipped();
		}
		if (u.docChanged) this.followDocChanged(path, u);
		else if (u.geometryChanged || u.heightChanged) anchors.follow.layoutChanged();
		if (anchors.follow.any && (u.docChanged || u.geometryChanged || u.heightChanged || u.viewportChanged)) this.requestFollowMeasure();
		if (tracked && (u.docChanged || u.geometryChanged || u.heightChanged || u.viewportChanged)) this.requestLineBoxes(true);
		if (measure) return;
		if (u.viewportChanged || u.heightChanged || (!u.docChanged && (u.geometryChanged || anchors.unseeded || (u.selectionSet && caretHeld(this))))) this.lineAnchorsDrawn(path, this.view.state.doc, src, false);
		else if (u.docChanged) this.lineAnchorsDrawn(path, this.view.state.doc, src, false, anchors.changedLines);
	}

	export function rowsWereRead(p: InkOverlayPlugin, path: string): void {
		const anchors = p.lineAnchors, src = inlineInk.strokes(path);
		noteHeightsRead(inlineInk, path);
		p.lineAnchorsDrawn(path, p.view.state.doc, src, true);
		if (!anchors.tracks(path, src)) anchors.skipped();
		else if (anchors.layoutChanged(path, src, "measure")) p.lineAnchorsMoved(path);
		anchors.follow.layoutChanged();
		if (anchors.follow.any) p.requestFollowMeasure();
		p.requestLineBoxes(true);
	}

	function lineAnchorsDrawn(this: InkOverlayPlugin, path: string, doc: Text, src: readonly InkStroke[], measure: boolean, only?: LineRange): void {
		const drawn = this.view.viewport;
		if (!drawn) return;
		this.lineDrawnAt = performance.now();
		let from = doc.lineAt(drawn.from).number, to = doc.lineAt(drawn.to).number;
		if (only) {
			from = Math.max(from, only.from);
			to = Math.min(to, only.to);
		}
		if (from > to) return;
		const anchors = this.lineAnchors, asked = anchors.drawn(from, to, !only, measure);
		if (!(src.length > 0)) return;
		if (!only) rowsAboveSoon(this, path);
		if ((asked && !anchors.alone) || anchors.markable) askLineAnchorPass(this, path);
		else if (asked || this.lineAnchorPassWaits) {
			const none = !(this.lineAnchorPassTimer > 0);
			if (asked && (askedAlone.has(this) || (none && !this.lineAnchorPassWaits))) askedAlone.set(this, zoomNow(this));
			if (none) this.armLineAnchorPass(path, LINE_ANCHOR_QUIET_MS, askedAlone.has(this));
		}
	}

	function lineAnchorInkLoaded(this: InkOverlayPlugin, path: string): void {
		const anchors = this.lineAnchors;
		inkUnderBlocks(this);
		this.resolveAttachedText(path);
		if (inlineInk.strokes(path).length > 0 && (anchors.measuredFor(path) > 0 || anchors.markable)) askLineAnchorPass(this, path);
		if (inlineInk.strokes(path).length > 0) {
			readLineBoxesAtFrame(this);
			rowsAboveSoon(this, path);
		}
	}

	function anchorNewInk(this: InkOverlayPlugin, path: string, strokes: readonly InkStroke[]): void {
		let waits = false;
		if (this.zoomedText || !this.lineAnchors.sig) for (const s of strokes) (this.inkAwaitsWidth ??= new Set()).add(s.id);
		if (this.lineAnchors.besideUntied?.(path, strokes, inlineInk.strokes(path))) {
			inlineInk.columnRefPx(path, strokes.map((s) => ({ ...s, lineAnchor: { line: 0, top: 0, y: 0, key: 0, ...this.lineAnchors.sig!, ...this.zoomedText } })));
			for (const s of strokes) {
				delete s.lineAnchor;
				leftBare.add(s);
			}
			return;
		}
		for (const s of strokes) {
			if (this.lineAnchors.anchorNew(path, s)) waits = true;
			if (this.zoomedText && s.lineAnchor) Object.assign(s.lineAnchor, this.zoomedText);
		}
		if (waits) readLineBoxesAtFrame(this);
	}

	const textNamed = new WeakMap<InkOverlayPlugin, { doc: Text; file: object; path: string }>();

	export function textOfNoteBefore(p: InkOverlayPlugin, doc?: Text): boolean {
		const state = p.view?.state, text = doc ?? state?.doc;
		const file = typeof state?.field === "function" ? (p.currentFile?.() as { path: string } | null | undefined) : null;
		if (!text || !file) return false;
		const was = textNamed.get(p);
		if (was && was.doc === text && was.file !== file && was.path !== file.path) return true;
		if (was?.doc !== text || was.file !== file || was.path !== file.path) textNamed.set(p, { doc: text, file, path: file.path });
		return false;
	}
	setShownTexts((path) => [...instances].flatMap((p) => (p.container && p.view?.state && p.filePath() === path && !textOfNoteBefore(p) ? [p.view.state.doc] : [])),
		(path) => [...instances].some((p) => p.container && p.view?.composing && p.filePath() === path),
		(path, at) => {
			const panes = [...instances].filter((p) => p.container && p.view?.state && p.filePath() === path && !textOfNoteBefore(p));
			return panes.length > 0 && panes.every(({ view }) => at <= view.state.doc.length && !foldedAway(view, at));
		}, stillGrows);

	function foldedAway(view: EditorView, at: number): boolean {
		const { from } = view.state.doc.lineAt(at), block = view.lineBlockAt(at);
		return (typeof block.type === "number" ? [block] : block.type).some((b) => b.type === BlockType.Text && b.from < from && b.to >= from);
	}

	function resolveAttachedText(this: InkOverlayPlugin, path: string, doc?: Text): void {
		if (this.container === null) return;
		const follow = this.lineAnchors.follow;
		follow.paneText = () => this.view?.state.doc ?? null;
		const stored = inlineInk.attachments(path);
		if (stored.length === 0) {
			heldAtResolve.delete(this);
			if (follow.attachments.length > 0) follow.setList(stored, new Map());
			return;
		}
		const { list, status } = resolveAttachments(stored as AttachmentData[], textOfNoteBefore(this, doc) ? "" : (doc ?? this.view.state.doc).toString());
		inlineInk.setAttachments(path, list, false);
		follow.setList(list, status);
		rememberHeld(this, path, list, status);
		if (follow.any) this.requestFollowMeasure();
	}

	function armLineAnchorPass(this: InkOverlayPlugin, path: string, ms: number, own = false): void {
		if (this.container === null) return;
		if (!own) askedAlone.delete(this);
		this.lineAnchorPassWaits = false;
		this.lineAnchorPassTimer = this.winRef.setTimeout(() => {
			this.lineAnchorPassTimer = 0;
			if (this.filePath() !== path) {
				askedAlone.delete(this);
				return;
			}
			const wait = this.lineDrawnAt + LINE_ANCHOR_QUIET_MS - performance.now();
			if (wait > 1) {
				this.armLineAnchorPass(path, wait, askedAlone.has(this));
				return;
			}
			if (this.frame.locked || this.builder !== null || (this.router?.isStroking ?? false) || (this.router?.hasActiveNavigation ?? false) ||
				this.pinchRefScale !== null || (this.pinchScaleNow === 1 && (canGrow(this) || this.lineAnchors.justHome))) {
				this.armLineAnchorPass(path, LINE_ANCHOR_QUIET_MS, askedAlone.has(this));
				return;
			}
			if (!this.lineOnScreen() || this.zoomedText || this.signatureUnread || linesUntold(this.view)) {
				this.lineAnchorPassWaits = true;
				if (this.lineAnchors.turns > 0) askAtScroll(this, path);
				return;
			}
			const alone = askedAlone.get(this);
			askedAlone.delete(this);
			if (alone && (alone.at !== this.pinchScaleNow || alone.zooms !== this.lineAnchors.zooms)) return;
			if (!landingRead(this, path)) passOverOldInk(this, path);
		}, ms);
	}

	const asksAtScroll = new WeakSet<InkOverlayPlugin>();
	function askAtScroll(o: InkOverlayPlugin, path: string): void {
		const at = o.view.scrollDOM;
		if (asksAtScroll.has(o) || typeof at?.addEventListener !== "function") return;
		asksAtScroll.add(o);
		at.addEventListener("scroll", () => {
			asksAtScroll.delete(o);
			if (o.lineAnchorPassWaits && !o.destroyed) o.armLineAnchorPass(path, LINE_ANCHOR_QUIET_MS, askedAlone.has(o));
		}, { passive: true, once: true });
	}

	export function passOverOldInk(p: InkOverlayPlugin, path: string): void {
		const gen = p.lineAnchors.generation, seen = p.lineAnchors.forgotten;
		rowsStand(p, true);
		const src = inlineInk.strokes(path), follow = p.lineAnchors.follow;
		const wasAnchor = follow.any ? src.map((s) => (follow.offsetOf(s.id) ? s.lineAnchor : NOT_A_MEMBER)) : null;
		if (p.lineAnchors.anchorMeasured(path, src, p.pinchScaleNow === 1) > 0 || tiedSoon.has(p)) p.applyColumnHold();
		tiedSoon.delete(p);
		if (p.lineAnchors.generation !== gen) p.lineAnchorsMoved(path);
		if (p.lineAnchors.forgotten !== seen) {
			rowsAboveSoon(p, path);
			if (!(p.lineAnchorPassTimer > 0)) p.armLineAnchorPass(path, LINE_ANCHOR_QUIET_MS);
		} else if (p.pinchScaleNow !== 1) rowsAboveSoon(p, path);
		const zoom = zoomNow(p);
		if (p.lineAnchors.waitsForRest) p.winRef.setTimeout(() => {
			if (p.filePath() !== path || p.lineAnchorPassTimer > 0) return;
			if (!p.lineAnchorPassWaits && (zoom.at !== p.pinchScaleNow || zoom.zooms !== p.lineAnchors.zooms)) return;
			if (!p.lineAnchorPassWaits) askedAlone.set(p, zoom);
			p.armLineAnchorPass(path, 0, askedAlone.has(p));
		}, LATE_ROWS_MS);
		let membersTook = 0;
		if (wasAnchor) for (let i = 0; i < src.length; i++) if (wasAnchor[i] !== NOT_A_MEMBER && src[i]!.lineAnchor !== wasAnchor[i]) membersTook++;
		if (membersTook > 0) embedInkChanged(path);
		p.requestLineBoxes();
	}

	function lineAnchorsMoved(this: InkOverlayPlugin, path: string, read = true): void {
		this.shownMoves++;
		const bound = this.lineAnchors.takeStep();
		this.shownSteps[this.shownMoves & 15] = { step: this.shownMoves, bound: read ? bound : null };
		this.frontierCache.invalidate(path);
		this.scheduleRepaint();
	}

	function followMoved(this: InkOverlayPlugin, path: string, before: FollowSnapshot): void {
		const follow = this.lineAnchors.follow, layer = this.attachedLayer;
		if (this.lineAnchors.retakeMembers(path, inlineInk.strokes(path), before) > 0) askLineAnchorPass(this, path);
		if (this.lineAnchors.writesAttachments) {
			const stored = inlineInk.attachments(path), stamped = shownList(follow, stored);
			if (stamped !== stored) {
				inlineInk.setAttachments(path, stamped, false);
				follow.setList(stamped);
			}
		}
		if (!layer || before.members !== follow.memberMap) {
			this.lineAnchorsMoved(path, false);
			return;
		}
		const list = inlineInk.strokes(path);
		if (follow.onTime) follow.storedCounts[this.lineAnchors.freeHeld(path, list) ? "freeHeld" : "freeMiss"]++;
		const step = follow.movesAndFirsts(before, true, (id) => strokeById(list, id, follow.storedCounts));
		if (!step) {
			this.indexDirty = true;
			layer.invalidate("follow");
			this.scheduleRepaint("partial");
			this.scheduleRowsIdle();
			return;
		}
		const { moves, groups, firsts } = step;
		if (moves.length === 0 && groups.length === 0 && firsts.length === 0) return;
		const zoom = this.camera.snapshot.zoom, pad = zoom > 0 ? (SPRITE_PAD + 1) / zoom : 0;
		const swept: BBox[] = [];
		let editIndex = !this.indexDirty;
		const waitFirsts = !layer.stillAt(this.camera.snapshot);
		for (const g of groups) {
			const a = g.before, b = g.after, x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
			const x1 = Math.max(a.x + a.width, b.x + b.width), y1 = Math.max(a.y + a.height, b.y + b.height);
			swept.push({ x: x0 - pad, y: y0 - pad, width: x1 - x0 + 2 * pad, height: y1 - y0 + 2 * pad });
			if (!editIndex) continue;
			for (let i = 0; i < g.shown.length; i++) {
				if (this.strokeIndex.moveInPlace(g.shown[i]!, g.boxesBefore[i]!)) continue;
				this.indexDirty = true;
				editIndex = false;
				break;
			}
		}
		for (const group of moves) {
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
			for (const { old, now } of group) {
				for (const b of [old.bbox, now.bbox]) {
					x0 = Math.min(x0, b.x);
					y0 = Math.min(y0, b.y);
					x1 = Math.max(x1, b.x + b.width);
					y1 = Math.max(y1, b.y + b.height);
				}
				if (!editIndex) continue;
				this.strokeIndex.replaceMoved(old, now);
			}
			if (x1 >= x0 && y1 >= y0) swept.push({ x: x0 - pad, y: y0 - pad, width: x1 - x0 + 2 * pad, height: y1 - y0 + 2 * pad });
		}
		for (const group of firsts) {
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
			for (const { old, now } of group) {
				const b = now.bbox;
				x0 = Math.min(x0, b.x);
				y0 = Math.min(y0, b.y);
				x1 = Math.max(x1, b.x + b.width);
				y1 = Math.max(y1, b.y + b.height);
				if (editIndex && waitFirsts) (this.firstsWaiting ??= []).push({ old, now });
				else if (editIndex && this.strokeIndex.holds(old)) this.strokeIndex.replaceMoved(old, now);
				else if (editIndex && !this.strokeIndex.insertFirst(now, old)) {
					this.indexDirty = true;
					editIndex = false;
				}
			}
			if (x1 >= x0 && y1 >= y0) swept.push({ x: x0 - pad, y: y0 - pad, width: x1 - x0 + 2 * pad, height: y1 - y0 + 2 * pad });
		}
		layer.moved(swept);
		this.scheduleRepaint("partial");
		this.scheduleRowsIdle();
	}

	function placeFirstsWaiting(this: InkOverlayPlugin): void {
		const waiting = this.firstsWaiting;
		if (!waiting) return;
		this.firstsWaiting = null;
		if (this.indexDirty) return;
		for (const { old, now } of waiting) {
			if (this.strokeIndex.holds(old)) this.strokeIndex.replaceMoved(old, now);
			else if (!this.strokeIndex.holds(now) && !this.strokeIndex.insertFirst(now, old)) {
				this.indexDirty = true;
				return;
			}
		}
	}

	function scheduleRowsIdle(this: InkOverlayPlugin): void {
		if (!this.spaceRowsCache?.primed) return;
		const w = this.winRef as Omit<Window, "requestIdleCallback" | "cancelIdleCallback"> & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (h: number) => void };
		if (this.rowsIdle != null) {
			if (w.requestIdleCallback && w.cancelIdleCallback) w.cancelIdleCallback(this.rowsIdle);
			else w.clearTimeout(this.rowsIdle);
		}
		const run = () => {
			this.rowsIdle = null;
			this.rowsIdleRun();
		};
		this.rowsIdle = w.requestIdleCallback ? w.requestIdleCallback(run, { timeout: 500 }) : w.setTimeout(run, 50);
	}

	function rowsIdleRun(this: InkOverlayPlugin): void {
		if (!this.container || !this.spaceRowsCache?.primed) return;
		this.spaceRowsCache.get(this.strokesHere());
	}

	function lineOnScreen(this: InkOverlayPlugin): boolean {
		const view = this.view;
		return !!view && view.inView && view.dom.ownerDocument.visibilityState === "visible";
	}

	function lineBox(view: EditorView, pos: number): HTMLElement | null {
		const at = view.domAtPos(pos), content = view.contentDOM;
		let node: Node | null = at.node === content ? content.childNodes[at.offset] ?? null : at.node;
		while (node && node.parentNode !== content) node = node.parentNode;
		return node && node.nodeType === 1 && (node as HTMLElement).classList.contains("cm-line") ? node as HTMLElement : null;
	}

	function renderedScaleY(boxHeight: number, layoutHeight: number): number {
		if (!(layoutHeight > 0) || !(boxHeight > 0)) return NaN;
		const s = boxHeight / layoutHeight;
		return (s > 0.995 && s < 1.005) || !Number.isFinite(s) || Math.abs(boxHeight - layoutHeight) < 1 ? 1 : s;
	}

	function readLineBoxes(p: InkOverlayPlugin): BoxRead {
		const view = p.view, path = p.filePath();
		if (!view || !path || p.destroyed || view.dom.ownerDocument.visibilityState !== "visible" || !(view.contentDOM.offsetWidth > 0)) return null;
		const drawn = view.viewport;
		if (!(p.cssScale > 0) || !(p.fontZoom > 0)) return null;
		const doc = view.state.doc, src = inlineInk.strokes(path), tops = new Map<number, number>();
		const lines = p.lineAnchors.boxLines(path, src, doc.lineAt(drawn.from).number, doc.lineAt(drawn.to).number);
		if (lines.length === 0) return { path, tops, reads: 0, wait: false };
		const content = view.contentDOM, rect = content.getBoundingClientRect();
		const live = content.offsetWidth > 0 ? rect.width / content.offsetWidth : NaN;
		if (!(Math.abs(live - p.cssScale) <= p.cssScale * BOX_SCALE_SLACK)) return { path, tops, reads: 1, wait: true };
		const scale = renderedScaleY(rect.height, content.offsetHeight) * p.fontZoom;
		if (!(scale > 0) || !Number.isFinite(scale)) return { path, tops, reads: 1, wait: false };
		const origin = anchorTop(view, p.contentStyle?.paddingTop, p.cssScale);
		const layout = p.lineLayout(), lift = layout?.blockLift, mapPx = layout?.pxPerWorld ?? 0;
		let reads = 2;
		for (const n of lines) {
			const box = lineBox(view, doc.line(n).from);
			if (!box) continue;
			reads++;
			let top = (box.getBoundingClientRect().top - origin) / scale;
			if (lift && mapPx > 0) top -= lift(top * mapPx) / mapPx;
			if (Number.isFinite(top)) tops.set(n, top);
		}
		return { path, tops, reads, wait: false };
	}

	function lineBoxesRead(p: InkOverlayPlugin, m: BoxRead): void {
		if (!m || m.path !== p.filePath()) return;
		if (p.lineAnchors.boxesRead(m.path, inlineInk.strokes(m.path), m.tops, m.reads)) p.lineAnchorsMoved(m.path);
		if (p.lineAnchors.takeBoxTopMoved()) inlineInk.save(m.path);
		if (!m.wait) {
			boxWaits.delete(p);
			return;
		}
		const waits = (boxWaits.get(p) ?? 0) + 1;
		boxWaits.set(p, waits);
		if (waits <= BOX_WAIT_FRAMES && !boxRetries.get(p)) {
			boxRetries.set(p, p.winRef.requestAnimationFrame(() => {
				boxRetries.set(p, 0);
				if (!p.destroyed) p.requestLineBoxes();
			}));
		}
	}

	function requestLineBoxes(this: InkOverlayPlugin, fresh = false): void {
		if (fresh) boxWaits.delete(this);
		let req = boxRequests.get(this);
		if (!req) {
			req = { key: {}, read: () => readLineBoxes(this), write: (m) => lineBoxesRead(this, m) };
			boxRequests.set(this, req);
		}
		this.view?.requestMeasure?.(req);
	}

	function readLineBoxesAtFrame(p: InkOverlayPlugin): void {
		if (boxFrames.get(p)) return;
		boxFrames.set(p, p.winRef.requestAnimationFrame(() => {
			boxFrames.set(p, 0);
			if (!p.destroyed) lineBoxesRead(p, readLineBoxes(p));
		}));
	}

	type WidgetSpec = { block?: boolean; widget?: unknown };

	const placedPlaces = new WeakMap<EditorState, readonly number[]>();

	export function placedBlockPlaces(state: EditorState): readonly number[] {
		let out = placedPlaces.get(state);
		if (out) return out;
		const found: number[] = [];
		const sets = typeof state.facet === "function" ? state.facet(EditorView.decorations) : [];
		for (const set of sets) {
			if (typeof set === "function" || set.size === 0) continue;
			const first = set.iter();
			if (!isBlockWidget((first.value?.spec as WidgetSpec | undefined)?.widget)) continue;
			set.between(0, state.doc.length, (from, to, d) => {
				if (from === to && (d.spec as WidgetSpec).block === true && isBlockWidget((d.spec as WidgetSpec).widget) && found[found.length - 1] !== from) found.push(from);
			});
		}
		out = found;
		placedPlaces.set(state, out);
		return out;
	}

	export function placedBlockBoxes(view: EditorView): PlacedBlockBox[] {
		const places = placedBlockPlaces(view.state), boxes: PlacedBlockBox[] = [];
		for (const pos of places) {
			const parts = view.lineBlockAt(pos).type;
			if (typeof parts === "number") continue;
			for (const b of parts) {
				if ((b.type !== BlockType.WidgetBefore && b.type !== BlockType.WidgetAfter) || !(b.height > 0) || !isBlockWidget(b.widget)) continue;
				const { counted, pageId } = b.widget as unknown as { counted?: number; pageId: string };
				if (!boxes.some((o) => o.top === b.top)) boxes.push({ top: b.top, height: b.height, ...((counted ?? 0) > 0 ? { pageId } : {}) });
			}
		}
		return boxes.length > 1 ? boxes.sort((a, b) => a.top - b.top) : boxes;
	}

	function lineLayout(this: InkOverlayPlugin): LineLayout | null {
		const view = this.view;
		if (!view) return null;
		const px = view.scaleY * this.fontZoom;
		if (!(px > 0) || !Number.isFinite(px)) return null;
		const layout = editorLineLayout(view, px, placedBlockBoxes(view)), full = (this.cssScale * this.fontZoom) / this.pinchScaleNow;
		const selected = (a: number, b: number): boolean => view.state.selection.ranges.some((r) => r.to >= view.state.doc.line(a).from && r.from <= view.state.doc.line(b).to);
		return { ...layout, selected, ...(full > 0 && full < Infinity && { full }), ...(linesUntold(view) && { untold: true }), ...(canGrow(this) && { dressing: true }) };
	}

	function noteStrokes(this: InkOverlayPlugin, path: string): readonly InkStroke[] {
		this.lineAnchors.follow.setList(inlineInk.attachments(path));
		return this.lineAnchors.strokesFor(path, inlineInk.strokes(path));
	}

	function paintTake(p: InkOverlayPlugin, path: string): AttachFollow {
		const follow = p.lineAnchors.follow;
		follow.setList(inlineInk.attachments(path));
		const list = follow.attachments;
		if (p.view && checkedLists.get(p) !== list) {
			checkedLists.set(p, list);
			if (follow.unread) p.requestFollowMeasure();
		}
		return follow;
	}

	function freeStrokes(this: InkOverlayPlugin, path: string): readonly InkStroke[] {
		const follow = paintTake(this, path);
		return follow.memberMap.size === 0 ? this.noteStrokes(path) : this.lineAnchors.freeFor(path, inlineInk.strokes(path)).free;
	}

	function inkReach(this: InkOverlayPlugin, path: string): InkReach {
		const free = this.freeStrokes(path);
		const follow = this.lineAnchors.follow;
		if (follow.memberMap.size === 0) return this.frontierCache.reach(path, free, []);
		const { members } = this.lineAnchors.freeFor(path, inlineInk.strokes(path));
		return this.frontierCache.reach(path, free, follow.shownBoxes(members));
	}

	function attachedGroups(this: InkOverlayPlugin, path: string): AttachedGroup[] {
		const follow = paintTake(this, path);
		if (!follow.any) return [];
		const out: AttachedGroup[] = [];
		for (const [id, list] of groupsLying(this, path)) {
			const offset = follow.groupOffset(id);
			if (!offset || list.length === 0) continue;
			const live = this.spaceSnapshot?.images?.rides?.get(id) ?? offset;
			out.push({ id, members: list, offset: live, shown: () => list.map((s) => live === offset
				? follow.shown(s) ?? s : shiftedRider(s, live.dy, live.dx)) });
		}
		return out;
	}

	function groupsLying(p: InkOverlayPlugin, path: string): ReadonlyMap<string, readonly InkStroke[]> {
		const { members } = p.lineAnchors.freeFor(path, inlineInk.strokes(path)), lifted = p.spaceSnapshot?.ids;
		if (!lifted?.size) return members;
		return new Map([...members].map(([id, ms]) => [id, ms.some((s) => lifted.has(s.id)) ? ms.filter((s) => !lifted.has(s.id)) : ms]));
	}

	const groupIdsOfList = new WeakMap<readonly AttachmentData[], ReadonlySet<string>>();
	function groupIdsOf(list: readonly AttachmentData[]): ReadonlySet<string> {
		let ids = groupIdsOfList.get(list);
		if (!ids) {
			ids = new Set(list.flatMap(a => {
				if (!isOpaqueAttachment(a)) return [a.id];
				const t = tie(a);
				return t && isRide(t) ? [t.id] : [];
			}));
			groupIdsOfList.set(list, ids);
		}
		return ids;
	}

	function paintAttached(this: InkOverlayPlugin, cam: CameraState, all: boolean): void {
		askLaggedRead(this);
		const layer = this.attachedLayer;
		if (!layer) return;
		const path = this.filePath();
		const groups = path ? this.attachedGroups(path) : [];
		if (groups.length === 0 && !layer.live) return;
		const snap = this.spaceSnapshot ?? null;
		if (attachedSnaps.get(this) !== snap) {
			attachedSnaps.set(this, snap);
			layer.invalidate("lift");
		}
		const backing = this.committedBacking ?? 0;
		if (this.firstsWaiting && layer.stillAt(cam)) this.placeFirstsWaiting();
		layer.paint(cam, groups, all, committedFloorFor(this.committedBacking, this.dpr), {
			backingW: this.committedCanvas.width, backingH: this.committedCanvas.height, backing, cssW: this.cssWidth, cssH: this.cssHeight,
		}, layer.stillAt(cam), path ? groupIdsOf(inlineInk.attachments(path)) : null, path ? () => groupsLying(this, path) : null);
		if (layer.buildWaits) this.scheduleRepaint("partial");
	}

	function exportStrokes(this: InkOverlayPlugin, path: string): readonly InkStroke[] {
		const anchors = this.lineAnchors, follow = anchors.follow;
		follow.setList(inlineInk.attachments(path));
		const members = follow.memberMap;
		return inlineInk.strokes(path).map((s) => (members.has(s.id) ? follow.exported(s) : anchors.shownOf(s)));
	}

	function lineAnchorDy(this: InkOverlayPlugin, stroke: InkStroke): number {
		return this.lineAnchors.dyOf(stroke);
	}

	function retakeLineAnchors(this: InkOverlayPlugin, path: string, ids: readonly string[], dys?: readonly number[], was?: (s: InkStroke, i: number) => number): void {
		const src = inlineInk.strokes(path);
		if (!dys) {
			const wanted = new Set(ids), moved = src.filter((s) => wanted.has(s.id)), text = this.zoomedText;
			if (was) stepLines.set(ids, new Map());
			this.lineAnchors.retake(path, moved, undefined, src, stepLines.get(ids), was, this.signatureUnread);
			const later = text ? moved.filter((s) => s.lineAnchor?.width === text.width && s.lineAnchor.fontPx === text.fontPx) : [];
			if (later.length === 0) return;
			this.lineAnchors.retake(path, later, later.map(() => 0), src);
			for (const s of later) if (s.lineAnchor) Object.assign(s.lineAnchor, text);
			return;
		}
		const byId = new Map(src.map((s) => [s.id, s] as const)), list: InkStroke[] = [], at: number[] = [];
		ids.forEach((id, i) => {
			const s = byId.get(id);
			if (!s) return;
			list.push(s);
			at.push(dys[i]!);
		});
		this.lineAnchors.retake(path, list, at, src);
	}

	function applyAttachSettle(this: InkOverlayPlugin, op: AttachStep & { path: string }, docChanged = false, live = false): boolean {
		let gone: string | null = null;
		if (!docChanged && !live) {
			const view = this.view && this.filePath() === op.path ? this.view : null;
			const doc = view ? () => view.state.doc.toString() : undefined;
			const carried = this.lineAnchors.follow.carried(op, inlineInk.attachments(op.path).find((a) => a.id === op.id), doc);
			const step = view && carried === op ? refreshMappedPin(op, view.state.doc) : carried;
			if (step !== op) op = { ...op, ...step };
			if (view && !op.before && op.after && !isOpaqueAttachment(op.after)) {
				const found = this.lineAnchors.follow.putBack(op.after, view.state.doc.toString());
				if (!found) gone = op.after.id;
				else if (found !== op.after.target) op = { ...op, after: { ...op.after, target: found } };
			} else if (op.before && !op.after && !isOpaqueAttachment(op.before)) {
				const now = inlineInk.attachments(op.path).find((a) => a.id === op.id), t = op.before.target;
				if (now && !isOpaqueAttachment(now) && now.target !== t && now.target.kind === t.kind && now.target.text === t.text)
					op = { ...op, before: { ...op.before, target: now.target } };
			}
		}
		const path = op.path, list = attachStands(op, docChanged), st = op.settle;
		if (!list) return false;
		const byId = new Map(inlineInk.strokes(path).map((s) => [s.id, s] as const)), anchors = this.lineAnchors;
		const ids = st?.strokeIds ?? (op.after ?? op.before)?.strokeIds.filter((id) => byId.has(id)) ?? [];
		anchors.follow.setList(inlineInk.attachments(path));
		const shownBox = ids.map((id) => anchors.shownOf(byId.get(id)!).bbox), shownY = shownBox.map((b) => b.y);
		const shift = ids.map((id, i) => ({ dx: shownBox[i]!.x - byId.get(id)!.bbox.x, dy: shownBox[i]!.y - byId.get(id)!.bbox.y }));
		let o: { dx: number; dy: number } = { dx: 0, dy: 0 };
		const kept = new Set(op.after?.strokeIds ?? []);
		if (st && op.after) {
			const tally = new Map<string, { dx: number; dy: number; n: number }>();
			let g = { dx: 0, dy: 0, n: 0 };
			st.strokeIds.forEach((id, i) => {
				if (!kept.has(id)) return;
				const p = byId.get(id)!.points[0]!;
				const dx = p.x + shift[i]!.dx - (st.from[i]!.x + st.dx[i]!), dy = p.y + shift[i]!.dy - (st.from[i]!.y + st.dy[i]!);
				const key = `${Math.round(dx * 1e6)},${Math.round(dy * 1e6)}`;
				const t = tally.get(key) ?? tally.set(key, { dx, dy, n: 0 }).get(key)!;
				t.n++;
				if (t.n > g.n || (t.n === g.n && t !== g && Math.abs(t.dx) + Math.abs(t.dy) < Math.abs(g.dx) + Math.abs(g.dy))) g = t;
			});
			o = { dx: g.dx, dy: g.dy };
		}
		anchors.follow.setList(list, gone === null ? undefined : heldStatus(anchors.follow, list, gone));
		if (op.after && this.view && this.filePath() === path && movesWithText(this, op.after)) {
			const i = ids.findIndex((id) => byId.has(id));
			const carry = st ? o : i < 0 ? undefined : shift[i];
			if (anchors.follow.seeded(op.after, this.view.lineBlockAt(op.after.target.from).top, carry)) {
				if (!live) this.requestFollowMeasure();
			} else if (st) o = anchors.follow.groupOffset(op.after.id) ?? o;
		} else if (st && op.after) {
			o = live ? { dx: 0, dy: 0 } : anchors.follow.groupOffset(op.after.id) ?? o;
		}
		if (st) {
			const byMove = new Map<string, { dx: number; dy: number; ids: string[] }>(), holder = anchors.follow.memberMap;
			st.strokeIds.forEach((id, i) => {
				if (!kept.has(id) && holder.has(id)) return;
				const c = kept.has(id) ? o : { dx: 0, dy: 0 };
				const dx = shift[i]!.dx - c.dx, dy = shift[i]!.dy - c.dy, key = `${dx},${dy}`;
				const m = byMove.get(key) ?? byMove.set(key, { dx, dy, ids: [] }).get(key)!;
				m.ids.push(id);
			});
			for (const m of byMove.values()) inlineInk.moveStrokes(path, m.ids, m.dx, m.dy);
			for (const p of instances) if (p === this || p.filePath() === path) p.indexDirty = true;
		}
		inlineInk.setAttachments(path, list, false, true);
		this.retakeLineAnchors(path, ids, ids.map((id, i) => shownY[i]! - byId.get(id)!.bbox.y));
		inlineInk.save(path);
		return true;
	}

	function heldStatus(follow: AttachFollow, list: readonly AttachmentData[], gone: string | ReadonlySet<string>, found?: ReadonlySet<string>): Map<string, AttachmentStatus> {
		const status = new Map<string, AttachmentStatus>();
		for (const a of list) {
			if (found?.has(a.id) && !isOpaqueAttachment(a)) {
				status.set(a.id, "resolved");
				continue;
			}
			const out = typeof gone === "string" ? a.id === gone : gone.has(a.id);
			const record = textTie(a);
			const held = out || !record || (record.target.to > record.target.from && !follow.followsText(a.id));
			status.set(a.id, held ? "needs-reattachment" : "resolved");
		}
		return status;
	}

	function settleMembers(path: string, ids: readonly string[]): InkStroke[] {
		const byId = new Map(inlineInk.strokes(path).map((s) => [s.id, s] as const));
		return ids.flatMap((id) => {
			const s = byId.get(id);
			return s && s.points.length > 0 ? [s] : [];
		});
	}

	function detachAttachment(this: InkOverlayPlugin, path: string, id: string): boolean {
		const op = detachApplied(this, path, id);
		if (!op) return false;
		this.dispatchInk(op);
		this.lineAnchorsMoved(path, false);
		return true;
	}

	function detachStep(overlay: InkOverlayPlugin, path: string, list: readonly AttachmentData[], id: string): (AttachStep & { path: string }) | null {
		const { step } = detachGroup(list, id);
		if (!step?.before) return null;
		overlay.lineAnchors.follow.setList(list);
		const o = overlay.lineAnchors.follow.groupOffset(id) ?? { dx: 0, dy: 0 };
		const members = settleMembers(path, step.before.strokeIds), strokeIds = members.map((s) => s.id);
		const from = members.map((s) => ({ x: s.points[0]!.x, y: s.points[0]!.y }));
		return { ...step, path, settle: { strokeIds, dx: strokeIds.map(() => o.dx), dy: strokeIds.map(() => o.dy), from } };
	}

	function detachEffect(this: InkOverlayPlugin, path: string, id: string): StateEffect<InkOp> | null {
		const op = detachStep(this, path, inlineInk.attachments(path), id);
		return op && inkEffect.of(this.stampInkIdentity(op));
	}

	function detachApplied(overlay: InkOverlayPlugin, path: string, id: string): InkOp | null {
		const op = detachStep(overlay, path, inlineInk.attachments(path), id);
		return op && overlay.applyAttachSettle(op) ? op : null;
	}

	function pickImages(p: InkOverlayPlugin, path: string): boolean {
		const view = p.view, doc = view.state.doc, rev = p.selection.revision;
		const images = pageImages(p, inlineInk).filter(i => p.selection.hasImage(i.id));
		if (!images.length || images.length !== p.selection.imageIds.length) return false;
		const identity = inlineInk.captureHistoryIdentity(path), list = inlineInk.attachments(path);
		const valid = () => p.view === view && view.state.doc === doc && p.selection.revision === rev &&
			p.filePath() === path && inlineInk.pathForHistoryIdentity(identity) === path && inlineInk.attachments(path) === list &&
			images.every(i => pageImages(p, inlineInk).some(j => j.id === i.id && j.x === i.x && j.y === i.y && j.width === i.width && j.height === i.height));
		const read = () => {
			if (p.pinchHeld()) return "held" as const;
			if (!valid()) return null;
			const picks = new Map<string, { target: AttachmentTarget; ref: { x: number; y: number } }>();
			for (const i of images) {
				const px = view.scaleY * p.fontZoom, top = i.y * px, bottom = top + i.height * px;
				let block: BlockInfo | null | undefined = view.lineBlockAtHeight(top);
				if (block.to <= block.from || isWidgetBlock(block)) block = attachLineFor(p, i)?.block;
				if (block && isWidgetBlock(block)) block = overlappedTextLine(view, top, bottom, (top + bottom) / 2);
				if (!block || onBlockOver(block, top, bottom)) return "empty" as const;
				const target = targetAt(doc.toString(), block.from, block.to, "range");
				const ref = p.followRefAt(target.from);
				if (!ref) return null;
				picks.set(i.id, { target, ref: { x: ref.x, y: ref.y } });
			}
			return picks;
		};
		view.requestMeasure({ read, write(m) {
			if (!m || !valid()) return;
			if (m === "held") {
				keepHeldRead(p, "attach", () => { if (valid()) pickImages(p, path); });
			} else if (m === "empty") new Notice(ATTACH_STRINGS.noText);
			else queueMicrotask(() => { if (valid()) changeTies(p, inlineInk, path, m); });
		} });
		return true;
	}

	function attachSelected(this: InkOverlayPlugin): boolean {
		if (!this.filePath() || !this.view || !this.lineAnchors.sig) return false;
		forgetHeldRead(this, "attach");
		if (this.selection.imageIds?.length) return pickImages(this, this.filePath()!);
		return this.attachInBox(this.selection.strokeIds, this.selectionBounds());
	}

	function attachInBox(this: InkOverlayPlugin, ids: readonly string[], box: BBox | null, auto?: AutoAttachPick): boolean {
		return pickInBox(this, ids, box, auto, !auto);
	}

	function attachTargetNow(this: InkOverlayPlugin, ids: readonly string[], box: BBox): AttachmentTarget | null {
		const path = this.filePath(), view = this.view, line = path ? attachLineFor(this, box) : null, px = view.scaleY * this.fontZoom;
		if (!path || !line || onBlockOver(line.block, box.y * px, (box.y + box.height) * px)) return null;
		return targetOnLine(this, view.state.doc.toString(), path, ids, box, line);
	}

	function pickInBox(p: InkOverlayPlugin, ids: readonly string[], box: BBox | null, auto: AutoAttachPick | undefined, keep: boolean): boolean {
		const path = p.filePath(), view = p.view, sig = p.lineAnchors.sig;
		if (!path || !view || !sig) return false;
		const sel = attachmentSelection(inlineInk.attachments(path), ids);
		if (!sel.attach || !box) return false;
		const line = attachLineFor(p, box), px = view.scaleY * p.fontZoom;
		if (!line || onBlockOver(line.block, box.y * px, (box.y + box.height) * px)) return false;
		const doc = view.state.doc, text = doc.toString(), id = sel.groupIds[0] ?? newId("att"), tapped = [...ids];
		const read = () => {
			if (keep && p.pinchHeld()) return "held" as const;
			const target = targetOnLine(p, text, path, tapped, box, line);
			if (!target) return "empty" as const;
			const ref = p.followRefAt(target.from);
			return ref ? { target, ref } : null;
		};
		const write = (m: ReturnType<typeof read>) => {
			if (m === "held") {
				keepHeldRead(p, "attach", () => {
					const now = new Set(p.selection.strokeIds);
					const same = now.size === tapped.length && tapped.every((s) => now.has(s));
					if (p.view === view && view.state.doc === doc && p.filePath() === path && same) pickInBox(p, tapped, p.selectionBounds(), undefined, false);
				});
				return;
			}
			if (m === "empty") {
				if (!auto) new Notice(ATTACH_STRINGS.noText);
				return;
			}
			if (!m) return;
			const made = () => {
				if (view.state.doc !== doc || p.filePath() !== path) return;
				if (auto && hasOwner(inlineInk.attachments(path), tapped)) return;
				p.attachAt(path, id, sel.expandedIds, m.target, m.ref, !auto);
				if (auto && inlineInk.attachments(path).some((a) => a.id === id)) auto.attached(m.target);
			};
			if (auto?.now) made();
			else queueMicrotask(made);
		};
		if (auto?.now) write(read());
		else view.requestMeasure({ read, write });
		return true;
	}

	function attachLineFor(p: InkOverlayPlugin, box: BBox): { block: BlockInfo; above: { from: number; to: number } | null } | null {
		const view = p.view, px = view.scaleY * p.fontZoom;
		if (!(px > 0)) return null;
		const h = (box.y + box.height / 2) * px;
		let block = view.lineBlockAtHeight(h), above: { from: number; to: number } | null = null;
		const overlapped = () => {
			const top = box.y * px, bottom = (box.y + box.height) * px;
			return overlappedTextLine(view, top, bottom, h) ?? reachedTextLine(view, top, bottom, 2 * view.defaultLineHeight);
		};
		if (h < block.top) {
			const o = overlapped();
			if (!o) return null;
			block = o;
		} else if (block.to <= block.from || h >= block.bottom) {
			const prev = h >= block.bottom ? block : block.top > 0 ? view.lineBlockAtHeight(block.top - 1) : null;
			if (prev && prev.to > prev.from && prev.from <= block.from && !isWidgetBlock(prev) && h - prev.bottom <= view.defaultLineHeight / 4) block = prev;
			else {
				const o = overlapped();
				if (!o) return null;
				block = o;
			}
		} else {
			const up = block.top > 0 ? view.lineBlockAtHeight(block.top - 1) : null;
			above = up && up.from < block.from && up.to > up.from && !isWidgetBlock(up) ? up : null;
		}
		return { block, above };
	}

	function targetOnLine(p: InkOverlayPlugin, text: string, path: string, ids: readonly string[], box: BBox, line: NonNullable<ReturnType<typeof attachLineFor>>): AttachmentTarget | null {
		const target = attachTargetIn(p, text, path, ids, line.block, box, line.above);
		return target?.kind === "paragraph" ? lowUnderlineTarget(p, text, path, ids) ?? target : target;
	}

	type LinkAnswer = "linked" | "refused" | "cancelled";

	function linkSelected(this: InkOverlayPlugin): Promise<LinkAnswer> | null {
		const path = this.filePath(), view = this.view;
		if (!path || !view) return null;
		const ids = [...this.selection.strokeIds];
		if (!canLinkSelection(attachmentSelection(inlineInk.attachments(path), ids))) return null;
		const app = view.state.field(editorInfoField, false)?.app;
		if (!app) return null;
		return pickLinkTarget(app, path).then((file) => (file ? linkChosen(this, path, ids, app, file) : "cancelled"));
	}

	function linkChosen(p: InkOverlayPlugin, path: string, ids: readonly string[], app: App, file: TFile): Promise<LinkAnswer> {
		const refuse = (message: string): LinkAnswer => {
			new Notice(message);
			return "refused";
		};
		const view = p.view;
		if (!view || p.filePath() !== path) return Promise.resolve(refuse(LINK_STRINGS.gone));
		const byId = new Map(inlineInk.strokes(path).map((s) => [s.id, s] as const));
		if (!ids.every((id) => byId.has(id))) return Promise.resolve(refuse(LINK_STRINGS.gone));
		p.lineAnchors.follow.setList(inlineInk.attachments(path));
		let box: BBox | null = null;
		for (const id of ids) {
			const b = p.lineAnchors.shownOf(byId.get(id)!).bbox;
			box = box ? unionBox(box, b) : b;
		}
		const chosen = box ? attachLineFor(p, box) : null;
		if (!box || !chosen) return Promise.resolve(refuse(LINK_STRINGS.noLine));
		const doc = view.state.doc, target = targetOnLine(p, doc.toString(), path, ids, box, chosen);
		const line = doc.lineAt(target?.kind === "range" ? target.from : chosen.block.from);
		const refusal = lineLinkRefusal(view.state, line);
		if (refusal) return Promise.resolve(refuse(refusal));
		const { at: o, sep } = linkInsertPoint(line.text);
		const at = line.from + o, insert = sep + app.fileManager.generateMarkdownLink(file, path);
		return new Promise((resolve) => {
			view.requestMeasure({
				read: () => linkRoomRead(p, path, ids, line, at, insert),
				write: (m) => queueMicrotask(() => resolve(linkWrite(p, path, ids, doc, line, at, insert, m, refuse))),
			});
		});
	}

	const unionBox = (a: BBox, b: BBox): BBox => {
		const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
		return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
	};

	const linkCanvas = new WeakMap<Document, CanvasRenderingContext2D | null>();

	function lineElementAt(view: EditorView, pos: number): HTMLElement | null {
		try {
			const { node } = view.domAtPos(pos);
			const el = (node.nodeType === 1 ? node : node.parentElement) as HTMLElement | null;
			return (el?.closest(".cm-line") as HTMLElement | null) ?? null;
		} catch {
			return null;
		}
	}

	function lineFontMeasure(view: EditorView, pos: number): ((s: string) => number) | null {
		try {
			const el = lineElementAt(view, pos) ?? view.contentDOM;
			const doc = el?.ownerDocument, win = doc?.defaultView;
			if (!el || !doc || !win) return null;
			let ctx = linkCanvas.get(doc);
			if (ctx === undefined) {
				ctx = win.createEl("canvas").getContext("2d");
				linkCanvas.set(doc, ctx);
			}
			if (!ctx) return null;
			const cs = win.getComputedStyle(el), c = ctx;
			c.font = "1px serif";
			const known = c.font;
			c.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
			if (c.font === known) return null;
			return (s) => c.measureText(s).width;
		} catch {
			return null;
		}
	}

	function linkRoomRead(p: InkOverlayPlugin, path: string, ids: readonly string[], line: Line, at: number, insert: string): { fits: boolean; freeBelow: boolean; ref: { x: number; y: number } } | null {
		const view = p.view, sig = p.lineAnchors.sig, place = wordPlaceReader(p), px = view.scaleY * p.fontZoom;
		const ref = p.followRefAt(line.from);
		if (!sig || !place || !ref || !(px > 0)) return null;
		const start = place(line.from, 1), end = place(at, -1);
		if (!start || !end) return null;
		const fits = start.x + sig.width / px - end.x >= linkWidthPx(insert, lineFontMeasure(view, line.from), sig.charWidth, view.scaleX) / px;
		const top = view.lineBlockAt(line.from).top / px;
		const list = inlineInk.attachments(path);
		const grouped = new Set(list.flatMap((a) => (isOpaqueAttachment(a) ? [] : a.strokeIds)));
		const kept = new Set(hasOwner(list, ids) ? [] : ids);
		const freeBelow = inlineInk.strokes(path).some((s) => !kept.has(s.id) && !grouped.has(s.id) && s.bbox.y + s.bbox.height > top);
		return { fits, freeBelow, ref };
	}

	function linkWrite(
		p: InkOverlayPlugin, path: string, ids: readonly string[], doc: Text, line: Line, at: number, insert: string,
		m: { fits: boolean; freeBelow: boolean; ref: { x: number; y: number } } | null, refuse: (message: string) => LinkAnswer,
	): LinkAnswer {
		const view = p.view, sig = p.lineAnchors.sig;
		if (!view || view.state.doc !== doc || p.filePath() !== path) return refuse(LINK_STRINGS.gone);
		if (!m || !sig) return refuse(LINK_STRINGS.noLine);
		if (!m.fits && m.freeBelow) return refuse(LINK_STRINGS.noRoom);
		const live = new Set(inlineInk.strokes(path).map((s) => s.id));
		if (!ids.every((id) => live.has(id))) return refuse(LINK_STRINGS.gone);
		const list = inlineInk.attachments(path), sel = attachmentSelection(list, ids);
		if (!canLinkSelection(sel)) return refuse(LINK_STRINGS.gone);
		if (hasOwner(list, ids)) {
			try {
				view.dispatch({ changes: { from: at, insert }, annotations: isolateHistory.of("full") });
			} catch (err) {
				console.error("[handwriting] lasso link dispatch failed", err);
				return refuse(LINK_STRINGS.cantAttach);
			}
			return "linked";
		}
		const id = newId("att");
		const members = settleMembers(path, sel.expandedIds), strokeIds = members.map((s) => s.id);
		if (members.length === 0) return refuse(LINK_STRINGS.gone);
		p.lineAnchors.follow.setList(list);
		const shown = members.map((s) => p.lineAnchors.shownOf(s).points[0]!);
		const from = members.map((s) => ({ x: s.points[0]!.x, y: s.points[0]!.y }));
		const text = doc.sliceString(0, at) + insert + doc.sliceString(at);
		const target = targetAt(text, line.from, line.to + insert.length, "paragraph");
		const record: AttachmentRecord = {
			v: 1, id, strokeIds, target, ref: { x: m.ref.x, y: m.ref.y }, layout: { width: sig.width, font: sig.fontPx },
			probe: { id: strokeIds[0]!, x: shown[0]!.x, y: shown[0]!.y }, [NOTE_LINK]: 1,
		};
		const { step } = attachGroup(list, record);
		if (!step) return refuse(LINK_STRINGS.cantAttach);
		const settle = { strokeIds, dx: shown.map((q, i) => q.x - from[i]!.x), dy: shown.map((q, i) => q.y - from[i]!.y), from };
		const op = { ...step, path, settle };
		if (!attachStands({ ...op, settle: { ...settle, strokeIds: sel.expandedIds } })) return refuse(LINK_STRINGS.cantAttach);
		try {
			view.dispatch({
				changes: { from: at, insert },
				effects: inkEffect.of(p.stampInkIdentity(op)),
				annotations: [inkApplied.of(true), isolateHistory.of("full")],
			});
		} catch (err) {
			console.error("[handwriting] lasso link dispatch failed", err);
			return refuse(LINK_STRINGS.cantAttach);
		}
		if (!p.applyAttachSettle(op, false, true)) {
			view.dispatch({ changes: { from: at, to: at + insert.length }, annotations: Transaction.addToHistory.of(false) });
			return refuse(LINK_STRINGS.cantAttach);
		}
		p.lineAnchors.follow.attached(record, view.lineBlockAt(target.from).top);
		p.lineAnchorsMoved(path, false);
		return "linked";
	}

	function dropAttachPin(this: InkOverlayPlugin, id: string, w: Point2): boolean {
		forgetHeldRead(this, `pin ${id}`);
		return pinDrop(this, id, w, true, this.pinchHeld());
	}

	function pinDrop(p: InkOverlayPlugin, id: string, w: Point2, keep: boolean, held: boolean): boolean {
		let seen: AttachmentTarget | undefined;
		const told = (end: PinDropEnd) => tracePinDrop(held, !keep, end, seen);
		const path = p.filePath(), view = p.view;
		const a = path ? inlineInk.attachments(path).find((x) => x.id === id) : undefined;
		const px = view ? view.scaleY * p.fontZoom : 0;
		if (!path || !view || !a || isOpaqueAttachment(a) || !(px > 0)) {
			told("not asked");
			return false;
		}
		const { h, block } = pinBlockAt(view, w.y * px, () => (rowPitch(p) / 2) * px), doc = view.state.doc, text = doc.toString();
		if (h < block.top || h >= block.bottom || block.to <= block.from || isWidgetBlock(block) || sourceRowAt(text, block) !== null) {
			new Notice(ATTACH_STRINGS.noText);
			told("no text");
			return false;
		}
		const at = { from: block.from, to: block.to };
		view.requestMeasure({
			read: () => {
				if (keep && p.pinchHeld()) return "held" as const;
				const target = (seen = pinTargetAt(p, text, at, w));
				const ref = p.followRefAt(target.from);
				return ref ? { target, ref } : null;
			},
			write: (m) => {
				if (m === "held") {
					keepHeldRead(p, `pin ${id}`, () => {
						if (p.view === view && view.state.doc === doc && p.filePath() === path) pinDrop(p, id, w, false, held);
						else tracePinDrop(held, true, "note changed");
					}, () => tracePinDrop(held, true, "forgotten"));
					return;
				}
				if (!m) return told("no place read");
				queueMicrotask(() => {
					if (view.state.doc !== doc || p.filePath() !== path) return told("note changed");
					const cur = inlineInk.attachments(path).find((x) => x.id === id);
					if (!cur || isOpaqueAttachment(cur)) return told("note changed");
					const t = cur.target;
					if (t.kind === m.target.kind && t.from === m.target.from && t.to === m.target.to && p.lineAnchors.follow.followsText(id)) return told("same words");
					const signed = p.lineAnchors.sig !== null;
					p.attachAt(path, id, cur.strokeIds, m.target, m.ref);
					p.redrawSelectionUI();
					const now = inlineInk.attachments(path).find((x) => x.id === id);
					told(now && !isOpaqueAttachment(now) && now.target.from === m.target.from && now.target.to === m.target.to ? "hooked" : signed ? "not written" : "no signature");
				});
			},
		});
		return true;
	}

	function keepHeldRead(p: InkOverlayPlugin, key: string, again: () => void, lost?: () => void): void {
		if (p.retiring) return lost?.();
		forgetHeldRead(p, key);
		let kept = heldReads.get(p);
		if (!kept) heldReads.set(p, (kept = new Map<string, HeldRead>()));
		const map = kept;
		const timer = window.setTimeout(() => {
			if (map.get(key)?.timer !== timer) return;
			map.delete(key);
			lost?.();
		}, HELD_READ_LIFE_MS);
		map.set(key, { again, timer, lost });
	}

	function keepTillHoldEnds(this: InkOverlayPlugin, key: string, again: () => void): void {
		keepHeldRead(this, key, again);
	}

	function forgetHeldRead(p: InkOverlayPlugin, key: string): void {
		const kept = heldReads.get(p), k = kept?.get(key);
		if (!kept || !k) return;
		window.clearTimeout(k.timer);
		kept.delete(key);
		k.lost?.();
	}

	function askHeldReads(p: InkOverlayPlugin): void {
		const kept = heldReads.get(p);
		if (!kept || p.retiring || p.pinchHeld()) return;
		heldReads.delete(p);
		for (const k of kept.values()) {
			window.clearTimeout(k.timer);
			k.again();
		}
	}

	function forgetHeldReads(this: InkOverlayPlugin): void {
		const kept = heldReads.get(this);
		if (!kept) return;
		heldReads.delete(this);
		for (const k of kept.values()) window.clearTimeout(k.timer);
	}

	function pinTargetAt(p: InkOverlayPlugin, text: string, block: { from: number; to: number }, w: Point2): AttachmentTarget {
		const paragraph = (b: { from: number; to: number }) => targetAt(text, b.from, b.to, "paragraph");
		const at = wordPlaceReader(p);
		if (!at) return paragraph(block);
		const pitch = rowPitch(p), px = p.view.scaleY * p.fontZoom, blocks: { from: number; to: number }[] = [block];
		for (const y of [w.y - pitch / 2, w.y + pitch / 2]) {
			const b = p.view.lineBlockAtHeight(y * px);
			if (b.to > b.from && !isWidgetBlock(b) && sourceRowAt(text, b) === null && !blocks.some((x) => x.from === b.from)) blocks.push(b);
		}
		type Placed = { from: number; to: number; b: { from: number; to: number }; x0: number; x1: number; top: number; tall: number };
		const placed: Placed[] = [];
		for (const b of blocks) for (const word of wordsIn(text, b.from, b.to)) {
			const s = at(word.from, 1), e = s ? at(word.to, -1) : null;
			if (!s || !e || Math.abs(e.top - s.top) > (s.bottom - s.top) / 2) continue;
			placed.push({ from: word.from, to: word.to, b, x0: s.x, x1: e.x, top: s.top, tall: s.bottom - s.top });
		}
		let row: Placed | null = null;
		for (const q of placed) {
			const d = Math.abs(w.y - q.top);
			if (d <= Math.max(pitch, q.tall) && (!row || d < Math.abs(w.y - row.top))) row = q;
		}
		if (!row) return paragraph(block);
		const r = row;
		const word = placed.find((q) => q.b === r.b && Math.abs(q.top - r.top) <= r.tall / 2 && w.x >= q.x0 && w.x <= q.x1);
		return word ? targetAt(text, word.from, word.to, "range") : paragraph(r.b);
	}

	function rowPitch(p: InkOverlayPlugin): number {
		const zero = p.camera.screenToWorld(visualToNote(0, p.cssScale), visualToNote(0, p.cssScale));
		const pitch = p.camera.screenToWorld(visualToNote(0, p.cssScale), visualToNote(p.view.defaultLineHeight, p.cssScale)).y - zero.y;
		return pitch > 0 ? pitch : 0;
	}

	function pinBlockAt(view: EditorView, h: number, half: () => number): { h: number; block: BlockInfo } {
		const block = view.lineBlockAtHeight(h);
		const text = (b: BlockInfo, y: number) => y >= b.top && y < b.bottom && b.to > b.from && !isWidgetBlock(b);
		if (text(block, h) || isWidgetBlock(block)) return { h, block };
		const d = half();
		if (!(d > 0)) return { h, block };
		const below = view.lineBlockAtHeight(h + d);
		return text(below, h + d) ? { h: h + d, block: below } : { h, block };
	}

	function wordPlaceReader(p: InkOverlayPlugin): ((pos: number, side: -1 | 1) => { x: number; top: number; bottom: number } | null) | null {
		const view = p.view, container = p.container;
		if (!container || p.pinchHeld()) return null;
		const edge = container.getBoundingClientRect(), panX = p.inkInputPanX(), panY = p.inkInputPanY(), k = p.cssScale;
		return (pos, side) => {
			const r = view.coordsAtPos(pos, side);
			if (!r) return null;
			const a = p.camera.screenToWorld(visualToNote(r.left - edge.left - panX, k), visualToNote(r.top - edge.top - panY, k));
			const b = p.camera.screenToWorld(visualToNote(r.left - edge.left - panX, k), visualToNote(r.bottom - edge.top - panY, k));
			return { x: a.x, top: a.y, bottom: b.y };
		};
	}

	function isWidgetBlock(b: BlockInfo): boolean {
		return typeof b.type === "number" && b.type !== BlockType.Text;
	}

	function screenToWorldOf(p: InkOverlayPlugin): ((x: number, y: number) => { x: number; y: number }) | null {
		const container = p.container;
		if (!container || p.pinchHeld()) return null;
		const edge = container.getBoundingClientRect(), panX = p.inkInputPanX(), panY = p.inkInputPanY(), k = p.cssScale;
		return (x, y) => p.camera.screenToWorld(visualToNote(x - edge.left - panX, k), visualToNote(y - edge.top - panY, k));
	}

	function descendantWith(el: Element, cls: string): Element | null {
		for (const c of Array.from(el.children)) {
			if (c.classList.contains(cls)) return c;
			const d = descendantWith(c, cls);
			if (d) return d;
		}
		return null;
	}

	function textNodesOf(el: Node, shown: boolean, out: CharacterData[] = []): CharacterData[] {
		for (const c of Array.from(el.childNodes)) {
			if (c.nodeType === 3) out.push(c as CharacterData);
			else if (c.nodeType === 1 && !(shown && (c as HTMLElement).style?.display === "none")) textNodesOf(c, shown, out);
		}
		return out;
	}

	function tableReader(view: EditorView): TableReader {
		const seen = new Map<number, TableDom | null>();
		const read = (block: { from: number; to: number }): TableDom | null => {
			let el: Node | null;
			try {
				const at = view.domAtPos(block.from);
				el = at.node.nodeType === 1 ? at.node.childNodes[at.offset] ?? null : at.node;
			} catch {
				return null;
			}
			if (!el || el.nodeType !== 1 || !(el as Element).classList.contains("cm-table-widget")) return null;
			const src = tableRows(view.state.doc.sliceString(block.from, block.to), block.from);
			if (!src) return null;
			const trs = Array.from((el as Element).querySelectorAll("tr")), table = trs[0]?.closest("table") ?? null;
			const rows = trs.filter((tr) => tr.closest("table") === table);
			if (rows.length !== src.rows.length) return null;
			const cells = rows.map((tr) => Array.from(tr.children).filter((c) => c.tagName === "TD" || c.tagName === "TH"));
			if (cells.some((r) => r.length !== src.ncol)) return null;
			return { src, cells, texts: new Map() };
		};
		let text: string | null = null;
		return {
			table(block) {
				if (!seen.has(block.from)) seen.set(block.from, read(block));
				return seen.get(block.from)!;
			},
			text: () => (text ??= view.state.doc.toString()),
		};
	}

	function cellTextOf(view: EditorView, t: TableDom, row: number, col: number): CellText | null {
		const key = row * t.src.ncol + col;
		if (t.texts.has(key)) return t.texts.get(key)!;
		const cell = t.src.rows[row]?.[col], td = t.cells[row]?.[col];
		let out: CellText | null = null;
		if (cell && td && cell.to > cell.from) {
			const wraps = Array.from(td.children).filter((e) => e.classList.contains("table-cell-wrapper"));
			const resting = wraps.find((w) => !descendantWith(w, "cm-editor")) ?? null;
			const shownWrap = wraps.find((w) => (w as HTMLElement).style?.display !== "none") ?? null;
			const editor = shownWrap ? descendantWith(shownWrap, "cm-content") : null;
			const src = view.state.doc.sliceString(cell.from, cell.to);
			const shownNodes = editor ? textNodesOf(editor, true) : shownWrap ? textNodesOf(shownWrap, true) : [];
			const nodes: { node: CharacterData; start: number }[] = [];
			let at = 0;
			for (const n of shownNodes) {
				nodes.push({ node: n, start: at });
				at += n.data.length;
			}
			const shown = shownNodes.map((n) => n.data).join("");
			out = { cell, rest: resting ? alignShown(src, textNodesOf(resting, false).map((n) => n.data).join("")) : alignShown(src, shown), map: alignShown(src, shown), nodes };
		}
		t.texts.set(key, out);
		return out;
	}

	function cellCharBox(ct: CellText, i: number): { left: number; right: number; top: number; bottom: number } | null {
		let j = -1;
		for (let k = i; k < ct.map.length && j < 0; k++) j = ct.map[k]!;
		if (j < 0) return null;
		let n = ct.nodes[0];
		for (const x of ct.nodes) if (x.start <= j) n = x;
		if (!n || j - n.start >= n.node.data.length) return null;
		const r = n.node.ownerDocument.createRange();
		r.setStart(n.node, j - n.start);
		r.setEnd(n.node, j - n.start + 1);
		const b = r.getClientRects()[0];
		return b ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null;
	}

	function tableRefAt(p: InkOverlayPlugin, pos: number, reader: TableReader, legacy?: (t: TableRows, pos: number) => boolean): { x: number; y: number } | null | undefined {
		const view = p.view, block = view.lineBlockAt(pos);
		if (!isWidgetBlock(block) || pos <= block.from || pos > block.to) return undefined;
		const t = reader.table(block);
		if (!t || legacy?.(t.src, pos)) return undefined;
		let cell: TableCell | null = null;
		for (const row of t.src.rows) for (const c of row) if (pos >= c.from && pos < c.to) cell = c;
		const ct = cell && cellTextOf(view, t, cell.row, cell.col), box = ct && cellCharBox(ct, pos - cell!.from), w = box && screenToWorldOf(p);
		return box && w ? w(box.left, box.top) : null;
	}

	function tableTargetIn(p: InkOverlayPlugin, text: string, t: TableDom, box: BBox, pitch: number): AttachmentTarget | null {
		const w = screenToWorldOf(p);
		if (!w) return null;
		const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
		let best: { row: number; col: number } | null = null, bestD = Infinity;
		t.cells.forEach((r, row) => r.forEach((td, col) => {
			const b = td.getBoundingClientRect(), a = w(b.left, b.top), z = w(b.right, b.bottom);
			const d = Math.hypot(Math.max(a.x - cx, 0, cx - z.x), Math.max(a.y - cy, 0, cy - z.y));
			if (d < bestD - 1e-6) {
				bestD = d;
				best = { row, col };
			}
		}));
		const at = best as { row: number; col: number } | null, cell = at ? t.src.rows[at.row]?.[at.col] : undefined;
		if (!at || !cell || cell.to <= cell.from) return null;
		const whole = () => targetAt(text, cellStart(text, cell), cell.to, "range");
		const ct = cellTextOf(p.view, t, at.row, at.col);
		if (!ct) return whole();
		const placed: { from: number; to: number; left: number; right: number; top: number; bottom: number; plain: boolean; line: number }[] = [];
		const words = cellWords(text, cell);
		const lineOf = (pos: number) => text.slice(cell.from, pos).match(/<br\s*\/?>/gi)?.length ?? 0;
		for (const wd of words) {
			let i0 = -1, i1 = -1, plain = true;
			for (let i = wd.from - cell.from; i < wd.to - cell.from; i++) {
				if (ct.map[i]! >= 0) { if (i0 < 0) i0 = i; i1 = i; }
				if (ct.rest[i]! < 0) plain = false;
			}
			if (i0 < 0) continue;
			const s = cellCharBox(ct, i0), e = i1 === i0 ? s : cellCharBox(ct, i1);
			if (!s || !e || Math.abs(e.top - s.top) > (s.bottom - s.top) / 2) continue;
			const a = w(s.left, s.top), b = w(e.right, s.bottom);
			placed.push({ from: wd.from, to: wd.to, left: a.x, right: b.x, top: a.y, bottom: b.y, plain, line: lineOf(wd.from) });
		}
		if (placed.length === 0) return whole();
		const L = Math.max(pitch > 0 ? pitch : 0, ...placed.map((q) => q.bottom - q.top));
		if (box.height > 1.5 * L) return whole();
		const held = new Set(placed.map((q) => q.line));
		const every = words.every((wd) => held.has(lineOf(wd.from)));
		let row = NaN, rd = Infinity;
		for (const q of placed) {
			const c = (q.top + q.bottom) / 2;
			if (every ? cy < c - L / 2 || cy > c + L / 2 + L / 4 : Math.abs(cy - c) > (q.bottom - q.top) / 2) continue;
			if (Math.abs(cy - c) < rd) { rd = Math.abs(cy - c); row = c; }
		}
		if (!Number.isFinite(row)) return whole();
		const right = box.x + box.width;
		const taken = placed.filter((q) => {
			const mid = (q.left + q.right) / 2;
			return Math.abs((q.top + q.bottom) / 2 - row) < (q.bottom - q.top) / 2 && mid > box.x && mid < right;
		});
		if (taken.length === 0 || taken.some((q) => !q.plain)) return whole();
		return targetAt(text, taken[0]!.from, taken[taken.length - 1]!.to, "range");
	}

	function tableGroupTouched(view: EditorView, list: readonly AttachmentData[], changes: ChangeDesc): boolean {
		const ranges: number[] = [];
		changes.iterChangedRanges((_fa, _ta, fb, tb) => { ranges.push(fb, tb); });
		if (ranges.length === 0) return false;
		for (const a of list) {
			if (isOpaqueAttachment(a) || a.target.kind !== "range" || a.target.to <= a.target.from) continue;
			const b = view.lineBlockAt(a.target.from);
			if (!isWidgetBlock(b)) continue;
			for (let i = 0; i < ranges.length; i += 2) if (ranges[i + 1]! >= b.from && ranges[i]! <= b.to) return true;
		}
		return false;
	}

	function overlappedTextLine(view: EditorView, top: number, bottom: number, h: number): BlockInfo | null {
		const end = view.state.doc.length;
		let best: BlockInfo | null = null, bestD = Infinity;
		for (let b = view.lineBlockAtHeight(top); ; b = view.lineBlockAt(b.to + 1)) {
			const own = ownText(b);
			if (own.bottom > top && own.top < bottom && b.to > b.from && !isWidgetBlock(b)) {
				const d = h < own.top ? own.top - h : h >= own.bottom ? h - own.bottom : 0;
				if (d < bestD) {
					best = b;
					bestD = d;
				}
			}
			if (b.top >= bottom || b.to >= end) break;
		}
		return best;
	}

	function reachedTextLine(view: EditorView, top: number, bottom: number, reach: number): BlockInfo | null {
		if (!(reach > 0)) return null;
		const end = view.state.doc.length, start = view.lineBlockAtHeight(top);
		const inTheWay = (b: BlockInfo) => isWidgetBlock(b) && b.bottom > b.top;
		const isText = (b: BlockInfo) => b.to > b.from && !isWidgetBlock(b);
		const placed = placedBlockBoxes(view), past = (b: BlockInfo) => blockBetween(placed, (top + bottom) / 2, b);
		let below: BlockInfo | null = null, lastAbove: BlockInfo | null = start.from > 0 ? view.lineBlockAt(start.from - 1) : null;
		for (let b = start; ; b = view.lineBlockAt(b.to + 1)) {
			if (b.bottom <= top) lastAbove = b;
			else if (b.top >= bottom) {
				if (b.top - bottom > reach || inTheWay(b)) break;
				if (isText(b)) {
					if (!past(b)) below = b;
					break;
				}
			} else if (inTheWay(b)) return null;
			if (b.to >= end) break;
		}
		let above: BlockInfo | null = null;
		for (let b = lastAbove; b; b = b.from > 0 ? view.lineBlockAt(b.from - 1) : null) {
			if (top - b.bottom > reach || inTheWay(b)) break;
			if (isText(b)) {
				if (!past(b)) above = b;
				break;
			}
		}
		if (!above) return below;
		if (!below) return above;
		return top - above.bottom <= below.top - bottom ? above : below;
	}

	const MARKS_APART = 0.55;
	const HEADING = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*#{1,6}\s/;

	function drawnBox(p: InkOverlayPlugin, path: string, ids: readonly string[], row: number): BBox | null {
		const list = inlineInk.strokes(path), each: BBox[] = [];
		for (const id of ids) {
			const s = strokeById(list, id), shown = s ? p.lineAnchors.shownOne(s) : null;
			if (shown) each.push(computeBBox(shown.points, 0));
		}
		const mids = each.map((b) => b.y + b.height / 2);
		return Math.max(...mids) - Math.min(...mids) < MARKS_APART * row ? unionBounds(each) : null;
	}

	function wholeLinks(text: string, line: { from: number; to: number }, r: { from: number; to: number }): { from: number; to: number } {
		let { from, to } = r;
		for (const m of text.slice(line.from, line.to).matchAll(LINK_OR_EMBED)) {
			const a = line.from + m.index, b = a + m[0].length;
			if (a < to && b > from) { from = Math.min(from, a); to = Math.max(to, b); }
		}
		return { from, to };
	}

	function attachTargetIn(p: InkOverlayPlugin, text: string, path: string, ids: readonly string[], block: { from: number; to: number }, box: BBox, above: { from: number; to: number } | null): AttachmentTarget | null {
		const view = p.view, k = p.cssScale;
		const paragraph = () => targetAt(text, block.from, block.to, "paragraph");
		const at = wordPlaceReader(p);
		if (!at) return paragraph();
		const zero = p.camera.screenToWorld(visualToNote(0, k), visualToNote(0, k));
		const pitch = p.camera.screenToWorld(visualToNote(0, k), visualToNote(view.defaultLineHeight, k)).y - zero.y;
		const wb = view.lineBlockAt(block.from);
		if (isWidgetBlock(wb)) {
			const t = tableReader(view).table(wb);
			if (t) return tableTargetIn(p, text, t, box, pitch);
		}
		const aboveTo = above ? above.to : -1;
		const placeOf = (w: { from: number; to: number }) => {
			const s = at(w.from, 1), e = s ? at(w.to, -1) : null;
			if (!s || !e || Math.abs(e.top - s.top) > (s.bottom - s.top) / 2) return null;
			if (w.to <= aboveTo && pitch > 0 && s.bottom - s.top > 2.5 * pitch) return null;
			return { left: s.x, right: e.x, top: s.top, bottom: s.bottom };
		};
		const row = sourceRowAt(text, block);
		if (row === "separator") return null;
		if (row) return sourceRowTargetIn(text, row, block, box, at, placeOf, pitch, paragraph);
		const words = [...(above ? wordsIn(text, above.from, above.to) : []), ...wordsIn(text, block.from, block.to)];
		const stored = () => wordRangeUnder(words, box, placeOf, pitch);
		const asDrawn = () => {
			const drawn = drawnBox(p, path, ids, pitch), r = drawn && wordRangeUnder(words, drawn, placeOf, pitch, true);
			if (!drawn || !r) return null;
			const line = view.state.doc.lineAt(r.from), whole = wholeLinks(text, line, r), mid = drawn.y + drawn.height / 2;
			const pictured = words.some((w) => {
				if (w.from >= whole.to || !text.slice(w.from, w.to).includes("![")) return false;
				if (w.to > whole.from) return true;
				const s = placeOf(w);
				return !!s && s.top <= mid && mid <= s.bottom;
			});
			if (pictured || HEADING.test(line.text)) return null;
			if (whole.from === r.from && whole.to === r.to) return r;
			const piece = stored();
			if (piece) return piece;
			const start = at(whole.from, 1), own = at(r.from, 1);
			return start && own && Math.abs(start.top - own.top) <= (own.bottom - own.top) / 2 ? whole : r;
		};
		const range = asDrawn() ?? stored();
		return range ? targetAt(text, range.from, range.to, "range") : paragraph();
	}

	const LOW_UNDERLINE_LINES = 0.75;
	const NOTHING_WRITTEN = /^[\s>]*(?:(?:[-*+]|\d+[.)])(?:\s+\[.\])?)?\s*$/;

	const DRAWN_LINE_TURNS = 2, TURN_LINES = 0.15;

	function turnsOf(points: readonly Point2[], least: number): number {
		let low = Infinity, high = -Infinity, way = 0, turns = 0;
		for (const { y } of points) {
			low = Math.min(low, y);
			high = Math.max(high, y);
			if (way <= 0 && y - low >= least) {
				turns -= way;
				way = 1;
				high = y;
			} else if (way >= 0 && high - y >= least) {
				turns += way;
				way = -1;
				low = y;
			}
		}
		return turns;
	}

	function hungBetween(line: BlockInfo, top: number, bottom: number): boolean {
		return typeof line.type !== "number" && line.type.some((b) => isWidgetBlock(b) && b.top < bottom && b.bottom > top && b.bottom > b.top);
	}

	function otherInkIn(p: InkOverlayPlugin, path: string, ids: readonly string[], r: BBox, from: number, to: number): boolean {
		const not = new Set(ids);
		for (const a of inlineInk.attachments(path)) {
			if (!isOpaqueAttachment(a) && a.target.kind === "range" && a.target.from < to && a.target.to > from) for (const id of a.strokeIds) not.add(id);
		}
		return inlineInk.strokes(path).some((s) => {
			const by = not.has(s.id) ? null : p.lineAnchors.lastShown(s);
			if (!by) return false;
			const box = { ...r, x: r.x - by.dx, y: r.y - by.dy };
			return bboxOverlaps(s.bbox, box) && s.points.some((b, i) => {
				const a = s.points[i - 1] ?? b;
				return segmentIntersectsViewport(a.x, a.y, b.x, b.y, box.x, box.y, box.x + box.width, box.y + box.height);
			});
		});
	}

	function lowUnderlineTarget(p: InkOverlayPlugin, text: string, path: string, ids: readonly string[]): AttachmentTarget | null {
		const view = p.view, px = view.scaleY * p.fontZoom, line = view.defaultLineHeight / px, at = wordPlaceReader(p);
		const list = inlineInk.strokes(path), each: BBox[] = [];
		let half = 0, turns = 0;
		for (const id of ids) {
			const s = strokeById(list, id), shown = s ? p.lineAnchors.shownOne(s) : null;
			if (!shown) return null;
			each.push(computeBBox(shown.points, 0));
			half = Math.max(half, shown.width / 2);
			turns = Math.max(turns, turnsOf(shown.points, TURN_LINES * line));
		}
		const all = unionBounds(each);
		if (!at || !all || !(line > 0) || all.height > line / 2 || turns > DRAWN_LINE_TURNS) return null;
		if (!each.every((b) => b.width >= line / 4 && (b.width >= 4 * b.height || (b.height <= line / 4 && b.width >= 2 * b.height)))) return null;
		const mid = all.y + all.height / 2, right = all.x + all.width, under = view.lineBlockAtHeight(mid * px);
		const row = mid * px >= under.bottom ? under : under.from > 0 && NOTHING_WRITTEN.test(text.slice(under.from, under.to)) ? view.lineBlockAt(under.from - 1) : null;
		if (!row || isWidgetBlock(row) || sourceRowAt(text, row) !== null) return null;
		const words = wordsIn(text, row.from, row.to), last: { from: number; to: number; left: number; right: number }[] = [];
		let c = NaN, foot = NaN;
		for (let w = words.pop(); w; w = words.pop()) {
			const s = at(w.from, 1), e = at(w.to, -1);
			if (!s || !e) return null;
			const high = e.bottom - e.top;
			if (Number.isNaN(c)) {
				c = (e.top + e.bottom) / 2;
				foot = c + Math.max(line, high) / 2;
			}
			if (Math.abs((s.top + s.bottom) / 2 - c) > high / 2) break;
			last.unshift({ from: w.from, to: w.to, left: Math.min(s.x, e.x), right: Math.max(s.x, e.x) });
		}
		const doc = view.state.doc, shared = row !== under && !text.slice(under.from, under.to).trim() && under.to < doc.length && !NOTHING_WRITTEN.test(doc.lineAt(under.to + 1).text);
		if (!(mid - foot <= LOW_UNDERLINE_LINES * line) || (shared && mid * px > (under.top + under.bottom) / 2)) return null;
		if (hungBetween(row, foot * px, mid * px) || hungBetween(under, foot * px, mid * px)) return null;
		if (all.x < Math.min(...last.map((q) => q.left)) - line / 2 || right > Math.max(...last.map((q) => q.right)) + line / 2) return null;
		const over = last.filter((q) => (q.left + q.right) / 2 > all.x && (q.left + q.right) / 2 < right), first = over[0], end = over[over.length - 1];
		if (!first || !end || all.width < (end.right - first.left) / 2) return null;
		const top = Math.min(foot, all.y);
		if (otherInkIn(p, path, ids, { ...all, y: top, height: all.y + all.height + half - top }, last[0]!.from, last[last.length - 1]!.to)) return null;
		const whole = wholeLinks(text, row, { from: first.from, to: end.to });
		return targetAt(text, whole.from, whole.to, "range");
	}

	function sourceRowAt(text: string, line: { from: number; to: number }): readonly TableCell[] | "separator" | null {
		const t = tableAround(text, line.from);
		if (!t) return null;
		for (const r of t.rows) if (r.length > 0 && r.every((c) => c.from >= line.from && c.to <= line.to)) return r;
		const nl = text.indexOf("\n", t.from);
		return nl >= 0 && line.from === nl + 1 ? "separator" : null;
	}

	const SOURCE_MARKUP = /[*_~=`$^[\]()<>\\%&]/;

	function sourceRowTargetIn(
		text: string, row: readonly TableCell[], line: { from: number; to: number }, box: BBox,
		at: (pos: number, side: -1 | 1) => { x: number; top: number; bottom: number } | null,
		placeOf: (w: { from: number; to: number }) => WordPlace | null, pitch: number, paragraph: () => AttachmentTarget,
	): AttachmentTarget | null {
		const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
		let best: TableCell | null = null, bestD = Infinity;
		for (const c of row) {
			const lp = text.lastIndexOf("|", c.from - 1), rp = text.indexOf("|", c.to);
			const lo = lp + 1 >= line.from ? lp + 1 : line.from, hi = rp >= 0 && rp <= line.to ? rp : line.to;
			const a = at(lo, 1), z = at(hi, -1);
			if (!a || !z) continue;
			const x0 = Math.min(a.x, z.x), x1 = Math.max(a.x, z.x), y0 = Math.min(a.top, z.top), y1 = Math.max(a.bottom, z.bottom);
			const d = Math.hypot(Math.max(x0 - cx, 0, cx - x1), Math.max(y0 - cy, 0, cy - y1));
			if (d < bestD - 1e-6) {
				bestD = d;
				best = c;
			}
		}
		if (!best) return paragraph();
		const cell: TableCell = best;
		if (cell.to <= cell.from) return null;
		const range = wordRangeUnder(cellWords(text, cell), box, placeOf, pitch);
		if (!range || SOURCE_MARKUP.test(text.slice(range.from, range.to))) return targetAt(text, cellStart(text, cell), cell.to, "range");
		return targetAt(text, range.from, range.to, "range");
	}

	function attachAt(this: InkOverlayPlugin, path: string, id: string, ids: readonly string[], target: AttachmentTarget, ref: { x: number; y: number }, history = true): void {
		const sig = this.lineAnchors.sig, members = settleMembers(path, ids);
		if (!sig || members.length === 0) return;
		const list = inlineInk.attachments(path), strokeIds = members.map((s) => s.id), memberIds = new Set(strokeIds);
		this.lineAnchors.follow.setList(list);
		const shown = members.map((s) => this.lineAnchors.shownOf(s).points[0]!);
		const record: AttachmentRecord = {
			v: 1, id, strokeIds, target, ref: { x: ref.x, y: ref.y }, layout: { width: sig.width, font: sig.fontPx },
			probe: { id: strokeIds[0]!, x: shown[0]!.x, y: shown[0]!.y },
		};
		if (!history && hasOwner(list, strokeIds)) return;
		if (history && lineInstead(this, inlineInk, path, members, record)) return;
		let scratch: readonly AttachmentData[] = list;
		const drops: (AttachStep & { path: string })[] = [];
		for (const a of list) {
			if (isOpaqueAttachment(a) || a.id === id || !a.strokeIds.some((s) => memberIds.has(s))) continue;
			const drop = detachStep(this, path, list, a.id);
			if (!drop || !attachStands(drop)) return;
			drops.push(drop);
			scratch = detachGroup(scratch, a.id).list;
		}
		if (!attachGroup(scratch, record).step) return;
		const applied: InkOp[] = [];
		for (const drop of drops) {
			if (this.applyAttachSettle(drop)) applied.push(drop);
		}
		const byId = new Map(inlineInk.strokes(path).map((s) => [s.id, s] as const));
		const from = strokeIds.map((sid) => ({ x: byId.get(sid)!.points[0]!.x, y: byId.get(sid)!.points[0]!.y }));
		const { step } = applied.length === drops.length ? attachGroup(inlineInk.attachments(path), record) : { step: null };
		const settle = { strokeIds, dx: shown.map((p, i) => p.x - from[i]!.x), dy: shown.map((p, i) => p.y - from[i]!.y), from };
		const op = step ? { ...step, path, settle } : null;
		if (!op || !this.applyAttachSettle(op, false, true)) {
			if (applied.length > 0) {
				dispatchSteps(this, applied);
				this.lineAnchorsMoved(path, false);
			}
			return;
		}
		this.lineAnchors.follow.attached(record, this.view.lineBlockAt(target.from).top);
		if (applied.length > 0 || !history) dispatchSteps(this, [...applied, op], history);
		else this.dispatchInk(op);
		this.lineAnchorsMoved(path, false);
	}

	function dispatchSteps(overlay: InkOverlayPlugin, ops: readonly InkOp[], history = true): void {
		try {
			const effects = ops.map((op) => inkEffect.of(overlay.stampInkIdentity(op)));
			overlay.view.dispatch({ effects, annotations: [inkApplied.of(true), history ? isolateHistory.of("full") : Transaction.addToHistory.of(false)] });
		} catch (err) {
			console.error("[handwriting] ink history dispatch failed", err);
		}
	}

	function movesWithText(overlay: InkOverlayPlugin, a: AttachmentRecord): boolean {
		return overlay.lineAnchors.follow.followsText(a.id) && a.target.from <= overlay.view.state.doc.length;
	}

	function groupLineTops(overlay: InkOverlayPlugin, rows?: object): Map<string, number> | null {
		const path = overlay.filePath(), list = path ? inlineInk.attachments(path) : [], view = overlay.view;
		const px = view ? view.scaleY * overlay.fontZoom : 0;
		if (list.length === 0 || !(px > 0)) return null;
		const tops = new Map<string, number>(), held: AttachmentRecord[] = [];
		for (const a of list) {
			if (isOpaqueAttachment(a)) {
				const pin = tie(a);
				if (pin && !isRide(pin) && overlay.lineAnchors.follow.followsText(pin.id) && pin.target.from <= view.state.doc.length)
					tops.set(pin.id, view.lineBlockAt(pin.target.from).top / px);
				continue;
			}
			if (movesWithText(overlay, a)) tops.set(a.id, view.lineBlockAt(a.target.from).top / px);
			else held.push(a);
		}
		if (held.length) for (const [id, top] of heldTops(overlay, path!, list, held, rows)) tops.set(id, top);
		return tops;
	}

	const heldTopsOfRows = new WeakMap<InkOverlayPlugin, { rows: object; list: readonly AttachmentData[]; ids: string; tops: Map<string, number> }>();

	function heldTops(overlay: InkOverlayPlugin, path: string, list: readonly AttachmentData[], held: readonly AttachmentRecord[], rows?: object): Map<string, number> {
		const kept = heldTopsOfRows.get(overlay), ids = held.map((a) => a.id).join("\n");
		if (rows && kept && kept.rows === rows && kept.list === list && kept.ids === ids) return kept.tops;
		const least = new Map<string, number>(), follow = overlay.lineAnchors.follow;
		follow.setList(list);
		const { members } = overlay.lineAnchors.freeFor(path, inlineInk.strokes(path));
		for (const a of held) {
			const ms = members.get(a.id);
			if (!ms) continue;
			let y = Infinity;
			for (const s of ms) if (s.bbox.y < y) y = s.bbox.y;
			if (y < Infinity) least.set(a.id, y);
		}
		const tops = new Map<string, number>();
		for (const [id, top] of least) tops.set(id, top + (follow.groupOffset(id)?.dy ?? 0));
		if (rows) heldTopsOfRows.set(overlay, { rows, list, ids, tops });
		return tops;
	}

	function spaceGroups(this: InkOverlayPlugin, seam: number, rows?: object): { move: Set<string>; hold: Set<string> } | undefined {
		const tops = groupLineTops(this, rows);
		return tops ? insertSpaceMembers(inlineInk.attachments(this.filePath()!), seam, tops) : undefined;
	}

	function spaceGroupSides(this: InkOverlayPlugin, a: number, b: number, rows?: object): boolean {
		const tops = a === b ? null : groupLineTops(this, rows);
		if (tops) for (const y of tops.values()) if ((y >= a) !== (y >= b)) return false;
		return true;
	}

	function spaceStoreIds(this: InkOverlayPlugin, ids: string[]): string[] {
		const path = this.filePath(), list = path ? inlineInk.attachments(path) : [];
		if (list.length === 0) return ids;
		const withText = new Set<string>();
		for (const a of list) {
			if (!isOpaqueAttachment(a)) {
				if (movesWithText(this, a)) for (const id of a.strokeIds) withText.add(id);
				continue;
			}
			const ride = tie(a);
			if (ride && isRide(ride) && ride.target.image)
				for (const id of ride.strokeIds) withText.add(id);
		}
		return ids.filter((id) => !withText.has(id));
	}

	function spaceHeldShift(this: InkOverlayPlugin, path: string, ids: readonly string[], dy: number): InkOp[] {
		const list = inlineInk.attachments(path), moved = new Set(ids), steps: InkOp[] = [];
		let next = list;
		for (const a of list) {
			if (isOpaqueAttachment(a) || movesWithText(this, a) || !a.strokeIds.some((id) => moved.has(id))) continue;
			const { list: l, step } = attachGroup(next, { ...a, ref: { x: a.ref.x, y: a.ref.y + dy }, probe: { ...a.probe, y: a.probe.y + dy } });
			if (!step) continue;
			next = l;
			steps.push({ ...step, path });
			if (a.strokeIds.every((id) => moved.has(id))) this.attachedLayer?.translated(a.id, dy);
		}
		if (next !== list) inlineInk.setAttachments(path, next, true);
		return steps;
	}

	function expandToAttachedGroups(this: InkOverlayPlugin): void {
		const path = this.filePath(), list = path ? inlineInk.attachments(path) : [];
		if (list.length === 0 || this.selection.isEmpty) return;
		const ids = attachmentSelection(list, this.selection.strokeIds).expandedIds;
		if (ids.length !== this.selection.strokeIds.length) this.selection.selectExactly(ids, this.selection.imageIds);
	}

	function dispatchDrop(this: InkOverlayPlugin, path: string, ids: readonly string[], dx: number, dy: number, images?: ImageChange): void {
		const moved = new Set(ids), list = inlineInk.attachments(path), steps: InkOp[] = [{ type: "move", path, strokeIds: ids as string[], dx, dy, ...(images && { images }) }];
		let next = list;
		for (const a of list) {
			if (isOpaqueAttachment(a) || !moved.has(a.probe.id)) continue;
			const { list: l, step } = attachGroup(next, { ...a, probe: { ...a.probe, x: a.probe.x + dx, y: a.probe.y + dy } });
			if (!step) continue;
			next = l;
			steps.push({ ...step, path });
		}
		if (next !== list) inlineInk.setAttachments(path, next, true);
		if (steps.length === 1) this.dispatchInk(steps[0]!);
		else dispatchSteps(this, steps);
	}

	function detachSelected(this: InkOverlayPlugin): boolean {
		const path = this.filePath();
		if (!path) return false;
		if (imageChips(inlineInk.attachments(path), this.selection.imageIds ?? [], this.selection.strokeIds))
			return changeTies(this, inlineInk, path);
		const sel = attachmentSelection(inlineInk.attachments(path), [...this.selection.strokeIds]);
		if (!sel.detach) return false;
		if (sel.groupIds.length === 1) {
			if (!this.detachAttachment(path, sel.groupIds[0]!)) return false;
		} else {
			const ops = sel.groupIds.flatMap((id) => detachApplied(this, path, id) ?? []);
			if (ops.length === 0) return false;
			dispatchSteps(this, ops);
			this.lineAnchorsMoved(path, false);
		}
		this.redrawSelectionUI();
		return true;
	}

	function refreshTouched(list: readonly AttachmentData[], changes: ChangeDesc, doc: Text, follows: (id: string) => boolean): readonly AttachmentData[] {
		const changed: number[] = [];
		changes.iterChangedRanges((_fa, _ta, fb, tb) => changed.push(fb, tb));
		let out: AttachmentData[] | null = null;
		for (let i = 0; i < list.length; i++) {
			const a = textTie(list[i]!);
			if (!a) continue;
			const t = a.target, lo = t.from - ATTACHMENT_CONTEXT, hi = t.to + ATTACHMENT_CONTEXT;
			let touched = false;
			for (let k = 0; k < changed.length && !touched; k += 2) touched = changed[k + 1]! >= lo && changed[k]! <= hi;
			if (!touched || !follows(a.id)) continue;
			const base = Math.max(0, lo), shifted = { ...t, from: t.from - base, to: t.to - base };
			const next = refreshTarget(shifted, doc.sliceString(base, Math.min(doc.length, hi)));
			if (next !== shifted) {
				const target = { ...next, from: t.from, to: t.to };
				(out ??= list.slice())[i] = a.v === 3 ? packed({ ...a, target }) : { ...a, target };
			}
		}
		return out ?? list;
	}

	function standsIn(list: readonly AttachmentData[], doc: Text): boolean {
		for (const a of list) {
			const t = textTie(a)?.target;
			if (!t || t.from >= t.to) continue;
			if (t.to > doc.length) return false;
			const lo = Math.max(0, t.from - ATTACHMENT_CONTEXT), near = { ...t, from: t.from - lo, to: t.to - lo };
			if (resolveTarget(near, doc.sliceString(lo, Math.min(doc.length, t.to + ATTACHMENT_CONTEXT)), () => NO_SEARCH) !== near) return false;
		}
		return true;
	}

	function droppedMove(prior: readonly AttachmentData[], mapped: readonly AttachmentData[], changes: ChangeSet, was: Text, doc: Text): readonly AttachmentData[] {
		const cut: number[] = [], put: { at: number; text: string }[] = [];
		let n = 0;
		changes.iterChanges((fa, ta, fb, _tb, text) => {
			n++;
			if (ta > fa && text.length === 0) cut.push(fa, ta);
			else if (ta === fa && text.length > 0) put.push({ at: fb, text: text.toString() });
		});
		if (n !== 2 || cut.length !== 2 || put.length !== 1) return mapped;
		const lo = cut[0]!, hi = cut[1]!, ins = put[0]!;
		if (was.sliceString(lo, hi) !== ins.text) return mapped;
		const before = new Map(prior.map((a) => [a.id, a]));
		let out: AttachmentData[] | null = null;
		for (let i = 0; i < mapped.length; i++) {
			const a = textTie(mapped[i]!);
			if (!a) continue;
			const p = before.get(a.id), old = p && textTie(p);
			if (!p || !old) continue;
			const t = old.target;
			if (t.from >= t.to || t.from < lo || t.to > hi || !standsIn([p], was)) continue;
			const from = ins.at + (t.from - lo), to = from + (t.to - t.from);
			const base = Math.max(0, from - ATTACHMENT_CONTEXT), next = refreshTarget({ ...t, from: from - base, to: to - base }, doc.sliceString(base, Math.min(doc.length, to + ATTACHMENT_CONTEXT)));
			const target = { ...t, ...next, from, to };
			(out ??= mapped.slice())[i] = a.v === 3 ? packed({ ...a, target }) : { ...a, target };
		}
		return out ?? mapped;
	}

	function putInWithText(o: InkOverlayPlugin, u: ViewUpdate, path: string, list: readonly AttachmentData[]): Map<string, AttachmentTarget> | null {
		let out: Map<string, AttachmentTarget> | null = null;
		for (const tr of u.transactions ?? []) {
			if (!tr.docChanged) continue;
			if (out) for (const [id, t] of out) out.set(id, mapTarget(t, tr.changes));
			for (const e of tr.effects) {
				if (!e.is(inkEffect)) continue;
				const op = e.value;
				if (op.type !== "attach" || op.before || !op.after || isOpaqueAttachment(op.after) || o.opPath(op) !== path) continue;
				const now = list.find((a) => a.id === op.id), t = op.after.target;
				if (!now || isOpaqueAttachment(now) || now.target.from !== t.from || now.target.to !== t.to || now.target.text !== t.text) continue;
				(out ??= new Map()).set(op.id, now.target);
			}
		}
		return out;
	}

	function keptOnThisText(follow: AttachFollow, mapped: readonly AttachmentData[], fresh: ReadonlyMap<string, AttachmentTarget>, doc: Text | null): readonly AttachmentData[] {
		let out: AttachmentData[] | null = null, gone: Set<string> | null = null, found: Set<string> | null = null, text: string | null = null;
		mapped.forEach((a, i) => {
			const t = fresh.get(a.id);
			if (!t || isOpaqueAttachment(a)) return;
			let at = t;
			if (doc && !standsIn([{ ...a, target: t }], doc)) {
				const p = follow.putBack({ ...a, target: t }, text ??= doc.toString());
				if (p) {
					at = p;
					(found ??= new Set()).add(a.id);
				} else (gone ??= new Set()).add(a.id);
			}
			if (a.target !== at) (out ??= mapped.slice())[i] = { ...a, target: at };
		});
		const list = out ?? mapped;
		if (gone || found) follow.setList(list, heldStatus(follow, list, gone ?? new Set(), found ?? undefined));
		else if (out) follow.setList(out);
		return list;
	}

	function standingAfter(list: readonly AttachmentData[], changes: ChangeDesc, before: Text, after: Text, held: ReadonlySet<string>): Set<string> | undefined {
		const ranges: number[] = [];
		changes.iterChangedRanges((_fa, _ta, fb, tb) => void ranges.push(fb, tb));
		let keep: Set<string> | undefined;
		for (const a of list) {
			if (isOpaqueAttachment(a)) continue;
			if (held.has(a.id)) {
				if (standsAt(a.target, after) && !standsAt(a.target, before)) (keep ??= new Set()).add(a.id);
				continue;
			}
			const { from, to, text } = a.target;
			if (!(to > from) || to > after.length) continue;
			let meets = false;
			for (let i = 0; i < ranges.length && !meets; i += 2) meets = ranges[i]! <= to && ranges[i + 1]! >= from;
			if (!meets || normalizeText(after.sliceString(from, to)) !== text) continue;
			if (to <= before.length && normalizeText(before.sliceString(from, to)) === text) continue;
			(keep ??= new Set()).add(a.id);
		}
		return keep;
	}

	const heldAtResolve = new WeakMap<InkOverlayPlugin, { path: string; ids: Set<string> }>();

	function rememberHeld(o: InkOverlayPlugin, path: string, list: readonly AttachmentData[], status: ReadonlyMap<string, AttachmentStatus>): void {
		const ids = new Set<string>();
		for (const a of list) {
			const r = textTie(a);
			if (r && r.target.to > r.target.from && status.get(r.id) === "needs-reattachment") ids.add(r.id);
		}
		if (ids.size > 0) heldAtResolve.set(o, { path, ids });
		else heldAtResolve.delete(o);
	}

	function fromFile(u: ViewUpdate): boolean {
		let any = false;
		for (const tr of u.transactions ?? []) {
			if (!tr.docChanged) continue;
			if (!(tr instanceof Transaction) || !tr.isUserEvent("set")) return false;
			any = true;
		}
		return any;
	}

	function keptTextChanged(prior: readonly AttachmentData[], list: readonly AttachmentData[]): boolean {
		const was = new Map(prior.map((a) => [a.id, textTie(a)?.target]));
		return list.some((a) => {
			const now = textTie(a)?.target, old = was.get(a.id);
			return !!now && !!old && (now.text !== old.text || now.before !== old.before || now.after !== old.after);
		});
	}

	const movedUnwritten = new WeakMap<object, { edits: number; page: object | null; saved: Map<string, AttachmentTarget> }>();

	function reopenMisses(path: string, prior: readonly AttachmentData[], list: readonly AttachmentData[], doc: Text, follows: (id: string) => boolean): boolean {
		const rec = inlineInk.record(path), before = new Map(prior.map((a) => [a.id, textTie(a)?.target]));
		let moves = movedUnwritten.get(rec);
		if (!moves || moves.edits !== rec.mutationGeneration || moves.page !== rec.basePage)
			movedUnwritten.set(rec, moves = { edits: rec.mutationGeneration, page: rec.basePage, saved: new Map() });
		let text: string | null = null, flat: FlatText | null = null;
		const whole = () => (text ??= doc.toString()), search = () => (flat ??= flatText(whole()));
		for (const a of list) {
			const now = textTie(a)?.target, saved = moves.saved.get(a.id) ?? before.get(a.id);
			if (!now || !saved || !follows(a.id) || (saved.from === now.from && saved.to === now.to)) continue;
			const at = resolveTarget(saved, whole(), search);
			if (!at || at.from !== now.from || at.to !== now.to) return true;
			moves.saved.set(a.id, saved);
		}
		return false;
	}

	function lookAgainHeld(o: InkOverlayPlugin, path: string, list: readonly AttachmentData[], doc: Text, elsewhere: boolean): readonly AttachmentData[] {
		const mark = heldAtResolve.get(o), follow = o.lineAnchors.follow;
		if (!mark || mark.path !== path) return list;
		let out: AttachmentData[] | null = null, text: string | null = null;
		const found = new Set<string>();
		for (let i = 0; i < list.length; i++) {
			const a = textTie(list[i]!);
			if (!a || !mark.ids.has(a.id)) continue;
			if (follow.followsText(a.id) || a.target.to <= a.target.from) {
				mark.ids.delete(a.id);
				continue;
			}
			const at = standsIn([list[i]!], doc) ? a.target : elsewhere ? resolveTarget(a.target, text ??= doc.toString()) : null;
			if (!at) continue;
			mark.ids.delete(a.id);
			found.add(a.id);
			if (at !== a.target) (out ??= list.slice())[i] = a.v === 3 ? packed({ ...a, target: at }) : { ...a, target: at };
		}
		if (mark.ids.size === 0) heldAtResolve.delete(o);
		if (found.size === 0) return list;
		follow.endHolds(found);
		if (out) follow.setList(out);
		return out ?? list;
	}

	function followDocChanged(this: InkOverlayPlugin, path: string, u: ViewUpdate): void {
		const anchors = this.lineAnchors, follow = anchors.follow;
		const heldWhenChanged = follow.heldByStatus();
		const file = fromFile(u);
		const swaps = u.startState && u.state ? sameFileLinkSwaps(u.changes, u.startState.doc, u.state.doc) : null;
		follow.carryLifted(u.changes, swaps);
		follow.recheckNew();
		const stored = inlineInk.attachments(path), adoption = inlineInk.adoptionPending(path);
		if (adoption !== 0 && adoptedMet.get(this) !== adoption) {
			adoptedMet.set(this, adoption);
			if (u.startState && u.state && anchors.writesAttachments) {
				inlineInk.adoptionFound(path);
				if (stored.length > 0 && !standsIn(stored, u.startState.doc)) {
					this.resolveAttachedText(path, u.state.doc);
					anchors.shareAttachments(inlineInk.attachments(path));
					return;
				}
			}
		}
		follow.setList(inlineInk.attachments(path));
		if (follow.attachments.length === 0) return;
		const was = mappedInto.get(inlineInk.attachments(path));
		if ((was && u.state && was.length === u.state.doc.length && was.eq(u.state.doc)) || !anchors.writesAttachments) {
			if (file && u.state) lookAgainHeld(this, path, follow.attachments, u.state.doc, false);
			return;
		}
		const before = follow.snapshot(), prior = follow.attachments;
		let below: number | undefined;
		if (u.startState && u.state && u.startState.doc.lines === u.state.doc.lines) {
			let last = -1;
			u.changes.iterChangedRanges((_fa, _ta, _fb, tb) => { if (tb > last) last = tb; });
			if (last >= 0) below = u.state.doc.lineAt(last).to;
		}
		const keep = u.startState && u.state ? standingAfter(follow.attachments, u.changes, u.startState.doc, u.state.doc, heldWhenChanged) : undefined;
		const fresh = putInWithText(this, u, path, prior);
		const view = this.view;
		let mapped = follow.docChanged(u.changes, (pos) => view.lineBlockAt(pos).top, view.scaleY * this.fontZoom, below, swaps, keep);
		if (fresh) mapped = keptOnThisText(follow, mapped, fresh, u.state?.doc ?? null);
		const edit = follow.takeEdited();
		const moved = u.startState && u.state ? droppedMove(prior, mapped, u.changes, u.startState.doc, u.state.doc) : mapped;
		let found = moved;
		const collapsed = moved.some(entry => {
			const a = textTie(entry);
			return a && a.target.from === a.target.to;
		});
		const edged = !collapsed && !!u.startState && cellEdgeReached(prior, u.changes, (pos) => u.startState.doc.lineAt(pos));
		if (u.state && (collapsed || edged)) {
			if (u.startState) found = refindInTables(prior, moved, () => u.startState.doc.toString(), () => u.state.doc.toString(), u.changes);
			if (collapsed && u.startState) keepCutLines(path, prior, found, u.startState.doc);
			const inserted: { from: number; to: number; text: string }[] = [];
			if (collapsed) u.changes.iterChanges((_fa, _ta, fb, tb, text) => { if (text.length > 0) inserted.push({ from: fb, to: tb, text: text.toString() }); });
			if (inserted.length > 0) found = refindCollapsed(found, inserted, () => u.state.doc.toString(), cutLineOf(path));
		}
		dropCutLines(path, found);
		if (found !== mapped) follow.setList(found);
		if (u.state && tableGroupTouched(view, found, u.changes)) follow.layoutChanged();
		const onTime = follow.onTime, t0 = onTime ? performance.now() : 0;
		const list = u.state ? refreshTouched(found, u.changes, u.state.doc, (id) => follow.followsText(id)) : found;
		rememberPinText(prior, list);
		if (onTime) onTime("refreshTouched", performance.now() - t0);
		const refreshed = list !== mapped;
		if (refreshed) follow.setList(list);
		let after = file && u.state ? lookAgainHeld(this, path, list, u.state.doc, true) : list;
		const write = file ? keptTextChanged(prior, list) || reopenMisses(path, prior, after, u.state.doc, (id) => follow.followsText(id)) : edit || refreshed;
		if (file && write && after === inlineInk.attachments(path)) after = after.slice();
		if (after !== inlineInk.attachments(path)) {
			inlineInk.setAttachments(path, after, write, false);
			if (u.state) mappedInto.set(after, u.state.doc);
		}
		anchors.shareAttachments(after);
		if (edit) this.followMoved(path, before);
	}

	function followRefAt(this: InkOverlayPlugin, pos: number, reader?: TableReader, legacy?: (t: TableRows, pos: number) => boolean): { x: number; y: number } | null {
		if (!this.container || this.pinchHeld()) return null;
		const inTable = tableRefAt(this, pos, reader ?? tableReader(this.view), legacy);
		if (inTable !== undefined) return inTable;
		const rect = this.view.coordsAtPos(pos, 1);
		if (!rect) return null;
		const box = this.container.getBoundingClientRect();
		return this.camera.screenToWorld(
			visualToNote(rect.left - box.left - this.inkInputPanX(), this.cssScale),
			visualToNote(rect.top - box.top - this.inkInputPanY(), this.cssScale)
		);
	}

	const TEXT_STILL_PX = 1 / 16;

	function textMoved(p: InkOverlayPlugin): boolean {
		const line = p.originLine?.isConnected ? p.originLine : null;
		const left = line ? p.unpanX(line.getBoundingClientRect().left)! : p.columnLeft();
		const edge = p.container!.getBoundingClientRect();
		return [left - p.lastSyncContentLeft, p.documentTopUnpanned() - p.lastSyncDocumentTop, edge.left - p.lastSyncRectLeft, edge.top - p.lastSyncRectTop].some((d) => Math.abs(d) > TEXT_STILL_PX);
	}

	function syncedNow(p: InkOverlayPlugin): boolean {
		const top = p.lastSyncDocumentTop;
		p.lastSyncDocumentTop = NaN;
		p.syncCamera();
		if (!Number.isNaN(p.lastSyncDocumentTop)) return true;
		p.lastSyncDocumentTop = top;
		return false;
	}

	function sizeSynced(p: InkOverlayPlugin): boolean {
		const font = p.contentStyle?.fontSize, held = p.heldFontRef ? inlineInk.fontRefPx(p.heldFontRef) : null;
		if (font === undefined || (held === null && font === p.lastSyncFontStr)) return true;
		return fontZoomFactor(Number.parseFloat(font), held ?? p.refFontPx) === p.camera.zoom;
	}

	export function followRead(p: InkOverlayPlugin, cap: number, follow = p.lineAnchors.follow): FollowRead {
		const before = follow.snapshot();
		if (textOfNoteBefore(p)) return { changed: false, more: false, before, held: p.pinchHeld(), lagged: false };
		const view = p.view, vp = view.viewport, reader = tableReader(view), list = follow.attachments;
		const legacy = (t: TableRows, pos: number) => {
			let any = false;
			for (const a of list) {
				if (isOpaqueAttachment(a) || a.target.from !== pos) continue;
				const cell = a.target.kind === "range" && a.target.to > a.target.from ? tableCellIn(t, a.target.from, a.target.to) : null;
				if (cell && !startsUndrawn(reader.text(), cell, a.target.from)) return false;
				any = true;
			}
			return any;
		};
		const held = p.pinchHeld();
		const sd = held || typeof p.lastSyncScrollTop !== "number" ? null : view.scrollDOM;
		const top = sd ? sd.scrollTop : 0, left = sd ? sd.scrollLeft : 0;
		const off = () => !!sd && (top !== p.lastSyncScrollTop || left !== p.lastSyncScrollLeft);
		const font = p.contentStyle?.fontSize;
		const behind = off(), fontSynced = font === undefined || font === p.lastSyncFontStr;
		if (behind && fontSynced) p.syncCamera();
		const lags = off() || (!!sd && !sizeSynced(p));
		let known = !sd || behind, refused = false;
		const refAt = (pos: number) => {
			if (refused) return null;
			const at = p.followRefAt(pos, reader, legacy);
			if (known || !at) return at;
			known = true;
			if (!textMoved(p)) return at;
			refused = !fontSynced || !syncedNow(p);
			return refused ? null : p.followRefAt(pos, reader, legacy);
		};
		const m = follow.measure({
			length: view.state.doc.length,
			inView: (pos) => pos >= vp.from && pos <= vp.to,
			refAt,
			blockTop: (pos) => view.lineBlockAt(pos).top,
			px: view.scaleY * p.fontZoom,
			unsearched: p.container && !follow.paneText ? view.state.doc : null,
		}, lags ? 0 : cap);
		const lagged = refused || (lags && m.more);
		if (lagged) laggedReads.add(p);
		else if (!held) laggedReads.delete(p);
		return { ...m, before, held, lagged };
	}

	function askLaggedRead(p: InkOverlayPlugin): void {
		if (!laggedReads.has(p) || p.pinchHeld() || !sizeSynced(p)) return;
		laggedReads.delete(p);
		p.requestFollowMeasure();
	}

	function followPinchEnded(this: InkOverlayPlugin): void {
		askHeldReads(this);
		const follow = this.lineAnchors?.follow, path = follow?.any ? this.filePath() : null;
		if (!path || !this.container || this.pinchHeld()) return;
		follow.layoutChanged();
		if (this.inUpdate) {
			this.requestFollowMeasure();
			return;
		}
		const paintsNow = () => this.builder === null && this.mode === "ink" && !this.inkPaintAwaitsMeasure &&
			!this.frame.locked && this.repaintQueued && !this.inQueuedFrame;
		let m = followRead(this, Infinity);
		if (m.lagged && paintsNow()) {
			laggedReads.delete(this);
			paintQueuedNow(this);
			m = followRead(this, Infinity);
		}
		if (!m.changed) return;
		this.followMoved(path, m.before);
		if (paintsNow()) paintQueuedNow(this);
	}

	function followMeasureNow(this: InkOverlayPlugin): void {
		const path = this.filePath(), follow = this.lineAnchors.follow;
		if (!path || !follow.any || !this.container || this.frame.locked || this.pinchScaleNow !== 1) return;
		follow.setList(inlineInk.attachments(path));
		follow.layoutChanged();
		let m = followRead(this, Infinity);
		if (m.lagged && this.repaintQueued && !this.inQueuedFrame) {
			laggedReads.delete(this);
			paintQueuedNow(this);
			m = followRead(this, Infinity);
		}
		if (!m.changed) return;
		this.followMoved(path, m.before);
		if (!this.repaintQueued || this.inQueuedFrame) return;
		paintQueuedNow(this);
	}

	function paintQueuedNow(p: InkOverlayPlugin): void {
		p.inQueuedFrame = true;
		try {
			p.repaint();
		} finally {
			p.inQueuedFrame = false;
		}
	}

	function requestFollowMeasure(this: InkOverlayPlugin): void {
		let req = followRequests.get(this);
		if (!req) {
			const key = {};
			req = {
				key,
				read: () => followRead(this, GROUP_READS_PER_MEASURE),
				write: (m) => {
					const path = this.filePath();
					if (m.changed && path) this.followMoved(path, m.before);
					if (m.more && !m.held && !m.lagged) this.requestFollowMeasure();
				},
			};
			followRequests.set(this, req);
		}
		this.view.requestMeasure?.(req);
	}

export function installLineAnchors(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		lineWindowMeasured,
		readLineSignature,
		lineSignatureMeasured,
		requestLineSignature,
		requestLineBoxes,
		updateLineAnchors,
		lineAnchorsDrawn,
		lineAnchorInkLoaded,
		anchorNewInk,
		resolveAttachedText,
		armLineAnchorPass,
		lineAnchorsMoved,
		freeStrokes,
		inkReach,
		attachedGroups,
		paintAttached,
		followMoved,
		placeFirstsWaiting,
		followMeasureNow,
		followPinchEnded,
		scheduleRowsIdle,
		rowsIdleRun,
		lineOnScreen,
		lineLayout,
		noteStrokes,
		exportStrokes,
		lineAnchorDy,
		retakeLineAnchors,
		applyAttachSettle,
		detachAttachment,
		detachEffect,
		detachSelected,
		dropAttachPin,
		attachSelected,
		attachInBox,
		attachTargetNow,
		keepTillHoldEnds,
		forgetHeldReads,
		linkSelected,
		attachAt,
		expandToAttachedGroups,
		dispatchDrop,
		spaceGroups,
		spaceGroupSides,
		spaceStoreIds,
		spaceHeldShift,
		followDocChanged,
		followRefAt,
		requestFollowMeasure,
	});
}
