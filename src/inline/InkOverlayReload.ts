import { redoDepth, undoDepth } from "@codemirror/commands";
import { Annotation, EditorSelection, Transaction, type ChangeSet, type SelectionRange, type Text } from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import type { Editor, TFile } from "obsidian";
import { stripPenUp } from "./StripPenChrome";
import { noteTyping } from "../images/NoteImageInput";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { historyKind, traceHistoryStep } from "../diag/InkActionRows";
import { traceInkReload, traceNoteOpen } from "../diag/NoteTraceRows";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { isBlockInkOp } from "../blocks/BlockIdentity";
import { inkApplied, inkEffect, reportParkedStep, reportSpentStep } from "./InkHistory";
import { discardUndoTrace, unregisterUndoTraceView } from "../diag/UndoHistoryTrace";
import { MIN_PINCH_SCALE } from "./PinchScale";
import { canvasForNote } from "./CanvasNoteOverride";
import { installMethods } from "./InstallMethods";
import { onPageIdClaim } from "./InlineInkStorePersist";
import { bodyFromOf } from "./LineAnchor";
import { anchorTop } from "./DocumentTop";
import { isOpaqueAttachment } from "./InkAttachments";
import { carryLeftAs, takesHeldInk } from "./InkOverlayOps";
import { enabled, inlineInk, instances, scrollExpansionEnabled, type InkOverlayPlugin, type InlineReloadBinding } from "./InkOverlay";
import { refreshPenOnlyGate } from "./PenOnlyTouch";
import { heightsChanged, inkWentAhead, rowToCome } from "./PageUnderPen";
import { noteLeft } from "./MovedLines";
import { linesTold } from "./ToldLines";
import { linesGrewLate } from "./InkOverlayPenSupport";
import { scheduleRoomCheck } from "./InkOverlayZoomApi";
import { heldPlaceFollows, zoomLanded } from "./InkOverlayPinch";
import { surfaceExtents } from "./SurfaceExtent";
import { noteCameras } from "./NoteCamera";
import { isMarkdownPath } from "../util/MarkdownPath";
import { acknowledgeDeparture, moveBeforeVault, rememberDeparture } from "./NoteRename";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		showsPath(path: string): boolean;
		ownsActiveEditor(editor: Editor, file: TFile): boolean;
		filePath(): string | null;
		ownsMarkdownEditorRoot(): boolean;
		update(u: ViewUpdate): void;
		updateInner(u: ViewUpdate): void;
		noteExternallyReloaded(path: string, strokesChanged?: boolean): void;
		renamedFrom(lastPath: string | null, path: string | null, file: unknown): boolean;
		followNoteRename(path: string | null): void;
		invalidateReloadBindings(...paths: (string | null)[]): void;
		reloadBinding(): InlineReloadBinding | null;
		reloadCandidatePath(): string | null;
		setCanvasMomentumDisabled(on: boolean): void;
		oweNoteMoveAtLift(): void;
	}
}

	function showsPath(this: InkOverlayPlugin, path: string): boolean {
		return this.container !== null && this.filePath() === path;
	}

	function ownsActiveEditor(this: InkOverlayPlugin, editor: Editor, file: TFile): boolean {
		if (this.container === null) return false;
		const info = this.view.state.field(editorInfoField, false);
		if (!info) return false;
		return info.editor === editor && info.file === file;
	}

	function filePath(this: InkOverlayPlugin): string | null {
		const info = this.view.state.field(editorInfoField, false);
		return info?.file?.path ?? null;
	}

	function ownsMarkdownEditorRoot(this: InkOverlayPlugin): boolean {
		const dom = this.view.dom;
		const root = dom.closest(".markdown-source-view");
		return root !== null && root.ownerDocument === dom.ownerDocument
			&& (root === dom || root.querySelector(".cm-editor") === dom)
			&& !dom.parentElement?.closest(".cm-editor")
			&& !dom.closest(".table-cell-wrapper, .cm-table-widget")
			&& !dom.closest(".markdown-embed, .hover-popover")
			&& !dom.closest(".mod-inside-iframe");
	}

	interface ClaimAnchor { path: string; pageId: string; doc: Text; pos: number; fromBody: number; offset: number; scrollTop: number; at: number }

	const claimAnchors = new WeakMap<InkOverlayPlugin, ClaimAnchor>();

	const claimScrollKept = Annotation.define<true>();

	const CLAIM_KEEP_MS = 3000;

	const CLAIM_TEXT_CHECK = 32;

	const PARTS_WRAP = 20000, PARTS_NO_WRAP = 4000;

	function bodyStart(doc: Text): number {
		return doc.line(bodyFromOf(doc)).from;
	}

	function drawnInParts(view: EditorView, doc: Text, pos: number): boolean {
		return doc.lineAt(pos).length >= (view.lineWrapping ? PARTS_WRAP : PARTS_NO_WRAP);
	}

	function editorUpdating(pane: InkOverlayPlugin): boolean {
		return pane.inUpdate || (pane.view as unknown as { updateState?: number }).updateState === 2;
	}

	function screenScale(onScreen: number, layout: number): number {
		const k = onScreen / layout;
		return !Number.isFinite(k) || (k > 0.995 && k < 1.005) || Math.abs(onScreen - layout) < 1 ? 1 : k;
	}

	function textTop(view: EditorView, pos: number): number | null {
		const at = view.domAtPos(pos);
		let node: Node = at.node, i = at.offset;
		if (!view.contentDOM.contains(node)) return null;
		if (node.nodeType !== 3) {
			const next = node.childNodes[i], prev = node.childNodes[i - 1];
			if (next) { node = next; i = 0; } else if (prev) { node = prev; i = prev.nodeType === 3 ? (prev as CharacterData).length : 0; }
		}
		let rect: { top: number; width: number; height: number } | undefined;
		if (node.nodeType === 3) {
			const len = (node as CharacterData).length, doc = node.ownerDocument;
			if (len === 0 || !doc) return null;
			const range = doc.createRange(), from = Math.min(i, len - 1);
			range.setStart(node, from);
			range.setEnd(node, from + 1);
			rect = range.getClientRects()[0];
		} else if (node.nodeType === 1) rect = (node as Element).getBoundingClientRect();
		return !rect || (rect.width === 0 && rect.height === 0) ? null : rect.top;
	}

	function topAnchor(view: EditorView): { pos: number; offset: number } | null {
		const scroller = view.scrollDOM;
		if (scroller.clientHeight === 0) return null;
		const box = scroller.getBoundingClientRect();
		const { top, left } = box;
		const bottom = top + scroller.clientHeight * Math.min(screenScale(box.height, scroller.offsetHeight), 1);
		const right = left + scroller.clientWidth * screenScale(box.width, scroller.offsetWidth);
		const pos = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 1, y: top + 1 }, false);
		const at = view.coordsAtPos(pos, 1);
		if (!at || at.bottom <= top || at.top >= bottom || at.left < left || at.right > right) return null;
		const textAt = textTop(view, pos);
		return textAt === null ? null : { pos, offset: textAt - top };
	}

	interface ClaimWrite {
		dy: number | null;
		reachedWith: WeakMap<InkOverlayPlugin, object | null>;
		owed: WeakSet<object>;
		pageId: string;
		handed: Set<string>;
	}

	interface ClaimReach { claim: ClaimWrite; path: string; pageId: string; at: number; asked: boolean; atUpdate: object | null }

	const claimReach = new WeakMap<InkOverlayPlugin, ClaimReach>();

	function waitingReach(pane: InkOverlayPlugin): ClaimReach | undefined {
		const reach = claimReach.get(pane);
		if (reach && !reach.asked && performance.now() - reach.at > CLAIM_KEEP_MS) {
			claimReach.delete(pane);
			return undefined;
		}
		return reach;
	}

	const openWrites = new Map<string, ClaimWrite>();

	export function handOverInk(pageId: string, ids: Iterable<string>): void {
		const write = openWrites.get(pageId);
		if (write) for (const id of ids) write.handed.add(id);
	}

	interface ClaimInk { claim: ClaimWrite; layerTop: number; zoom: number; pan: number; above: number }

	const claimInk = new WeakMap<InkOverlayPlugin, ClaimInk>();

	const LAYER_MOVED_PX = 0.5;

	function rowsAbove(pane: InkOverlayPlugin): number {
		const view = pane.view, from = bodyStart(view.state.doc);
		return from === 0 ? 0 : view.lineBlockAt(from).top / (view.scaleY * pane.fontZoom);
	}

	function inkLayerTop(pane: InkOverlayPlugin): number | null {
		try {
			if (!pane.container) return null;
			const anchor = pane.anchorCameraY(pane.container.getBoundingClientRect().top);
			const top = anchor ? anchor.impliedTop : anchorTop(pane.view, pane.contentStyle?.paddingTop, pane.cssScale);
			return Number.isFinite(top) ? top : null;
		} catch {
			return null;
		}
	}

	function armClaimAnchor(pane: InkOverlayPlugin, path: string, pageId: string, write: ClaimWrite, at: number): void {
		claimAnchors.delete(pane);
		claimInk.delete(pane);
		if (!pane.showsPath(path) || !pane.ownsMarkdownEditorRoot()) return;
		try {
			const anchor = topAnchor(pane.view);
			const doc = pane.view.state.doc;
			const from = bodyStart(doc);
			if (anchor && anchor.pos >= from) {
				claimAnchors.set(pane, { path, pageId, doc, ...anchor, fromBody: anchor.pos - from, scrollTop: pane.view.scrollDOM.scrollTop, at });
				const layerTop = inkLayerTop(pane);
				if (layerTop !== null) claimInk.set(pane, { claim: write, layerTop: layerTop - pane.view.scrollDOM.getBoundingClientRect().top, zoom: pane.pinchScaleNow, pan: pane.panY(), above: rowsAbove(pane) });
			}
		} catch (err) {
			console.error("[handwriting] reading the text at the top before the page id write failed", err);
		}
	}

	function anchorTextForClaim(path: string, pageId: string): void {
		const write: ClaimWrite = { dy: null, reachedWith: new WeakMap(), owed: new WeakSet(), pageId, handed: new Set() };
		openWrites.set(pageId, write);
		const at = performance.now();
		for (const pane of instances) {
			if (!pane.showsPath(path)) continue;
			claimReach.set(pane, { claim: write, path, pageId, at, asked: false, atUpdate: null });
			if (editorUpdating(pane)) queueMicrotask(() => armClaimAnchor(pane, path, pageId, write, at));
			else armClaimAnchor(pane, path, pageId, write, at);
		}
	}

	function settleClaimAnchors(path: string, pageId: string, written: boolean): void {
		if (written) return;
		openWrites.delete(pageId);
		for (const pane of instances) {
			const reach = claimReach.get(pane);
			if (reach && reach.path === path && reach.pageId === pageId) claimReach.delete(pane);
			const anchor = claimAnchors.get(pane);
			if (anchor && anchor.path === path && anchor.pageId === pageId) {
				claimAnchors.delete(pane);
				claimInk.delete(pane);
			}
		}
	}

	function insertsHolding(changes: ChangeSet, text: string): boolean {
		let holds = false;
		changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
			if (!holds && inserted.toString().includes(text)) holds = true;
		});
		return holds;
	}

	function restoreAfterClaim(pane: InkOverlayPlugin, u: ViewUpdate): void {
		const toCome = u.docChanged ? rowToCome(pane) : undefined;
		if (toCome !== undefined && insertsHolding(u.changes, toCome)) rowToCome(pane, true);
		const reach = waitingReach(pane);
		const reached = reach !== undefined && u.docChanged && pane.filePath() === reach.path && insertsHolding(u.changes, reach.pageId);
		const asked = claimTextAsked(pane, u);
		if (!reach || !reached) return;
		if (asked) { reach.asked = true; reach.atUpdate = pane.builder; }
		else settleReach(pane);
	}

	function claimTextAsked(pane: InkOverlayPlugin, u: ViewUpdate): boolean {
		const anchor = claimAnchors.get(pane);
		if (!anchor || !u.docChanged) return false;
		claimAnchors.delete(pane);
		const ink = claimInk.get(pane);
		claimInk.delete(pane);
		if (performance.now() - anchor.at > CLAIM_KEEP_MS || pane.filePath() !== anchor.path || u.startState.doc !== anchor.doc) return false;
		if (!insertsHolding(u.changes, anchor.pageId)) return false;
		if (Math.abs(pane.view.scrollDOM.scrollTop - anchor.scrollTop) > 1) return false;
		const doc = u.state.doc;
		const from = bodyStart(doc);
		const pos = from + anchor.fromBody;
		const len = Math.min(CLAIM_TEXT_CHECK, anchor.doc.length - anchor.pos);
		if (pos + len > doc.length || doc.sliceString(pos, pos + len) !== anchor.doc.sliceString(anchor.pos, anchor.pos + len)) return false;
		if (drawnInParts(pane.view, doc, from) || drawnInParts(pane.view, doc, pos)) return false;
		queueMicrotask(() => askClaimText(pane, anchor.path, doc, pos, anchor.offset, ink));
		return true;
	}

	interface ClaimRequest { offset: number; pane: InkOverlayPlugin; path: string; ink: ClaimInk | undefined }

	const claimRequests = new WeakMap<object, ClaimRequest>();

	export function scrollClaimText(view: EditorView, range: SelectionRange, request: object | undefined): boolean {
		const asked = request === undefined ? undefined : claimRequests.get(request);
		if (asked === undefined) return false;
		const ink = asked.ink, zoomed = ink !== undefined && (asked.pane.pinchScaleNow !== ink.zoom || asked.pane.panY() !== ink.pan);
		let held = false, boxTop = 0, put: number | null = null;
		try {
			const scroller = view.scrollDOM;
			const at = scroller.clientHeight === 0 ? null : textTop(view, range.head);
			if (at !== null) {
				const box = scroller.getBoundingClientRect();
				boxTop = box.top;
				if (zoomed) put = rowsAbove(asked.pane) - ink.above;
				const move = put === null ? (at - boxTop - asked.offset) / screenScale(box.height, scroller.offsetHeight) : put * asked.pane.fontZoom;
				if (move !== 0) scroller.scrollTop += move;
				held = true;
			}
		} catch (err) {
			console.error("[handwriting] keeping the text after the page id write failed", err);
		}
		settleReach(asked.pane);
		if (held) keepInkOnScreen(asked, boxTop, put);
		return true;
	}

	function keepInkOnScreen(asked: ClaimRequest, boxTop: number, put: number | null): void {
		const ink = asked.ink;
		if (!ink) return;
		try {
			if (ink.claim.dy === null) {
				const now = inkLayerTop(asked.pane);
				if (now === null) return;
				const scale = asked.pane.scale, moved = put === null ? ink.layerTop - (now - boxTop) : put * scale;
				ink.claim.dy = Math.abs(moved) >= LAYER_MOVED_PX && scale > 0 ? moved / scale : 0;
				if (openWrites.get(ink.claim.pageId) === ink.claim) openWrites.delete(ink.claim.pageId);
				if (ink.claim.dy !== 0) {
					moveNoteInk(asked.path, ink.claim.dy, ink.claim.handed);
					for (const p of instances) if (p.filePath() === asked.path) oweIfFrozenBefore(p, ink.claim);
				}
			}
			if (ink.claim.dy !== 0) paintBeforeFrame(asked.pane);
		} catch (err) {
			console.error("[handwriting] keeping the ink after the page id write failed", err);
		}
	}

	function moveNoteInk(path: string, dy: number, handed: ReadonlySet<string>): void {
		const members = new Set<string>();
		for (const a of inlineInk.attachments(path)) if (!isOpaqueAttachment(a)) for (const id of a.strokeIds) members.add(id);
		const ids = inlineInk.strokes(path).filter((s) => !members.has(s.id) && !handed.has(s.id)).map((s) => s.id);
		if (ids.length === 0) return;
		inlineInk.moveStrokes(path, ids, 0, dy);
		carryLeftAs(path, ids, 0, dy);
		for (const p of instances) {
			if (p.filePath() !== path) continue;
			p.indexDirty = true;
			p.scheduleRepaint();
		}
		inlineInk.save(path);
	}

	function settleReach(pane: InkOverlayPlugin): void {
		const reach = waitingReach(pane);
		if (!reach) return;
		claimReach.delete(pane);
		if (pane.filePath() !== reach.path) return;
		reach.claim.reachedWith.set(pane, pane.builder);
		oweIfFrozenBefore(pane, reach.claim);
	}

	function settleUnheld(pane: InkOverlayPlugin, reach: ClaimReach): void {
		if (claimReach.get(pane) !== reach) return;
		claimReach.delete(pane);
		if (pane.filePath() !== reach.path) return;
		reach.claim.reachedWith.set(pane, pane.builder === reach.atUpdate ? pane.builder : null);
		oweIfFrozenBefore(pane, reach.claim);
	}

	function oweIfFrozenBefore(p: InkOverlayPlugin, claim: ClaimWrite): void {
		const live = p.builder, dy = claim.dy;
		if (!live || dy === null || dy === 0 || claim.owed.has(live)) return;
		const reach = waitingReach(p), waits = reach?.claim === claim;
		if (!waits && claim.reachedWith.get(p) !== live) return;
		claim.owed.add(live);
		if (waits && !reach.asked) inkWentAhead(p, dy, claim.pageId);
		p.owedNoteMove = (Number.isFinite(p.owedNoteMove) ? p.owedNoteMove : 0) + dy;
	}

	function oweNoteMoveAtLift(this: InkOverlayPlugin): void {
		const reach = waitingReach(this);
		if (reach && this.filePath() === reach.path) oweIfFrozenBefore(this, reach.claim);
	}

	export function paintBeforeFrame(pane: InkOverlayPlugin): void {
		if (!pane.container || pane.builder !== null || pane.mode !== "ink" || pane.inkPaintAwaitsMeasure) return;
		if (pane.frame.locked || !pane.repaintQueued || pane.inQueuedFrame) return;
		pane.inQueuedFrame = true;
		try {
			pane.repaint();
		} finally {
			pane.inQueuedFrame = false;
		}
	}

	function askClaimText(pane: InkOverlayPlugin, path: string, doc: Text, pos: number, offset: number, ink: ClaimInk | undefined): void {
		const view = pane.view;
		if (!pane.showsPath(path) || view.state.doc !== doc || view.scrollDOM.clientHeight === 0) {
			settleReach(pane);
			return;
		}
		try {
			const ask = EditorView.scrollIntoView(EditorSelection.cursor(pos, 1), { y: "start", yMargin: offset });
			claimRequests.set(ask.value as object, { offset, pane, path, ink });
			const reach = claimReach.get(pane);
			view.requestMeasure({ read: () => { if (reach) queueMicrotask(() => settleUnheld(pane, reach)); } });
			view.dispatch({
				effects: ask,
				annotations: [claimScrollKept.of(true), Transaction.addToHistory.of(false)],
			});
		} catch (err) {
			console.error("[handwriting] keeping the text after the page id write failed", err);
			settleReach(pane);
		}
	}

	export function claimAnchorHeldForTest(pane: InkOverlayPlugin): boolean {
		return claimAnchors.has(pane);
	}

	function typedTextEdit(tr: Transaction): boolean {
		return tr.docChanged && (tr.isUserEvent("input.type") || tr.isUserEvent("input.paste") || tr.isUserEvent("delete"));
	}

	function typedByUser(tr: Transaction): boolean {
		return tr.docChanged && !tr.annotation(Transaction.remote) && (tr.isUserEvent("input.type") || tr.isUserEvent("delete"));
	}

	function historyAnswerChanged(u: ViewUpdate): boolean {
		return (undoDepth(u.startState) > 0) !== (undoDepth(u.state) > 0) || (redoDepth(u.startState) > 0) !== (redoDepth(u.state) > 0);
	}

	function update(this: InkOverlayPlugin, u: ViewUpdate): void {
		this.inUpdate = true;
		linesTold(this.view, u);
		if (this.container) linesGrewLate(this, u);
		try { this.updateInner(u); } finally { this.inUpdate = false; }
	}

	function updateInner(this: InkOverlayPlugin, u: ViewUpdate): void {
		for (const tr of u.transactions) {
			if (tr.annotation(inkApplied)) continue;
			const ops = tr.effects.filter((effect) => effect.is(inkEffect)).map((effect) => effect.value);
			if (ops.some((op) => this.inkOpParked(op))) {
				reportParkedStep(tr);
				continue;
			}
			const own = ops.filter((op) => !isBlockInkOp(op));
			if (own.length > 1 || own.some((op) => op.type === "attach")) {
				this.endLiveGestureForHistory();
				if (takesHeldInk(this, own) || (own.length > 1 && !own.every((op) => this.inkOpStands(op, tr.docChanged)))) {
					if (diagnosticsEnabled()) traceHistoryStep(this, inlineInk, historyKind(tr), ops, true);
					reportSpentStep(tr);
					continue;
				}
			}
			let changed = false;
			for (const op of ops) changed = this.applyInkOp(op, tr.docChanged) || changed;
			if (ops.length > 0 && !changed) reportSpentStep(tr);
			if (ops.length > 0 && diagnosticsEnabled()) traceHistoryStep(this, inlineInk, historyKind(tr), ops);
		}
		if (u.docChanged && u.transactions.some(typedTextEdit) && !this.selection.isEmpty) this.dissolveSelection();
		if (u.docChanged && u.transactions.some(typedByUser)) noteTyping(this.container);
		if (!this.ownsMarkdownEditorRoot()) {
			if (this.container) this.unmount();
			return;
		}
		if (u.docChanged) heldPlaceFollows(this, u);
		const hold = this.panAnchorHold;
		if (hold && u.transactions.some(tr => !tr.annotation(claimScrollKept) && (tr.docChanged || tr.selection || tr.scrollIntoView || tr.effects.some(effect => !hold.issuance.includes(effect))))) this.retirePanSettle("a transaction the settle did not issue");
		restoreAfterClaim(this, u);
		if(u.docChanged)this.clearSpaceFeedback();
		heightsChanged(this, u);
		if (!this.container) {
			if (enabled) this.mount();
			return;
		}
		if (u.transactions.length > 0 && historyAnswerChanged(u)) this.mobileTools?.refresh();

		if (updateNoteBinding.call(this)) return;
		if (u.geometryChanged || u.viewportChanged || u.docChanged) {
			this.blockLeftDirty = true;
			if (
				u.geometryChanged &&
				this.contentStyle &&
				(this.contentStyle.fontSize !== this.lastFontStr || this.contentStyle.lineHeight !== this.lastLineHeightStr)
			) {
				if (this.measureHold) this.resizeOutOfUpdate(); else this.handleResize();
			}
			const asked = this.lastScrollAskAt;
			this.scheduleRepaint("scroll");
			if (!u.docChanged && !u.viewportChanged && zoomLanded(this)) this.lastScrollAskAt = asked;
		}
		this.updateLineAnchors(u);
	}

	function updateNoteBinding(this: InkOverlayPlugin): boolean {
		const path = this.filePath();
		const file = this.currentFile();
		const opening = this.inkOpening;
		const initiating = opening?.file as TFile | null | undefined;
		const different = initiating != null && file !== initiating;
		if (different && path && path === this.lastPath) opening?.holdPaint();
		const previous = this.lastFile as TFile | null;
		const original = initiating?.path && initiating.path !== path ? initiating : previous;
		const owner = original?.path && original.path !== path ? original : this.lastFile;
		if (path && path === this.lastPath && opening && file != null && owner != null && file !== owner) {
			let moved = inlineInk.pathForHistoryIdentity(opening.identity);
			if (original?.path && original.path !== path && !isMarkdownPath(original.path)) {
				if (original !== initiating || (moved && moved !== path)) return true;
				if (moved === path && !retireMarkdown(original, path, opening.identity)) return true;
				this.lastFile = original;
				moveOpenNotePaths(this, null);
			} else if (moved === path && this.lastFile !== file && original?.path && original.path !== path) {
				if (inlineInk.byPath.has(original.path)) return true;
				moved = original.path;
				moveBeforeVault(path, moved, inlineInk, surfaceExtents, noteCameras);
			}
			if (moved && moved !== path) {
				this.lastFile = owner;
				moveOpenNotePaths(this, moved);
			}
		}
		if (path === this.lastPath) {
			this.lastFile = file;
			if (different) return true;
			if (this.hiddenInkLayers && opening && path &&
				inlineInk.pathForHistoryIdentity(opening.identity) === path) opening.renamed();
		} else if (this.renamedFrom(this.lastPath, path, file)) {
			this.followNoteRename(path);
		} else {
			if (this.blockContact && !this.erased?.length) this.router?.settleHeldLift("note switch");
			if (this.blockContact && !this.erased?.length) this.router?.finishActiveStroke();
			noteLeft(inlineInk, this.lastPath);
			this.saveNoteCamera();
			this.leaveNoteZoom();
			this.lastFile = file;
			this.endPreviewPaper("note-switch");
			this.cancelOverscrollBounce();
			this.cameraOriginY = null;
			this.invalidateReloadBindings(this.lastPath, path);
			this.reloadCameraSettlement = null;
			if (diagnosticsEnabled() && this.undoIdentity) {
				discardUndoTrace(this.undoIdentity);
				unregisterUndoTraceView(this.view.dom);
				this.undoIdentity = null;
				this.undoIdentityStale = false;
			} else if (this.undoIdentity) {
				this.undoIdentity = null;
				this.undoIdentityStale = true;
			}
   this.restoreViewportLayout();
   this.updatePaperSpacing();
   this.pinchScaleNow=1; this.zoomFloor=MIN_PINCH_SCALE; this.pinchRasterScale=1; this.rasterColumnLocal=null; this.previewAnchorStale=false;
   this.restingColumnMargin=null; this.columnMarginDebt=0;
   this.pinchPending=null; this.pinchAnchor=null; this.pinchRefScale=null;
   this.view.scrollDOM.scrollLeft=0; this.view.scrollDOM.scrollTop=0;
   this.scrollExpansion?.rebase(0,0);
			this.lastPath = path;
			if (this.regularPage) this.syncRegularPage();
			this.armNoteCameraRestore(path);
			if (diagnosticsEnabled()) traceNoteOpen("switch", this.noteCameraRestore !== null, this.view.hasFocus);
			this.canvasMode = canvasForNote(path, scrollExpansionEnabled);
			refreshPenOnlyGate(this);
			this.router?.setCanvasMomentumDisabled(this.canvasMode);
			this.noteZoomControls?.refresh();
			this.updateHandwritingPageClass();
			this.mobileTools?.closeInkSliders();
			this.mobileTools?.setCollapsed(true);
			noteTyping(this.container);
			this.builder = null;
			this.resetGestureState();
			this.stopFrameTicker();
			this.emptyNotice.forgetAll();
			if (this.router?.abandonActiveStroke()) {
				stripPenUp(this.mobileTools, this.noteZoomControls);
			}
			this.router?.dropPressedRun();
			this.wet.clear(this.cssWidth, this.cssHeight);
			this.highlightWet.clear(this.cssWidth, this.cssHeight);
			this.highlightWetCanvas.setCssStyles({ opacity: String(HIGHLIGHTER_ALPHA) });
			this.tail.clearAll(this.cssWidth, this.cssHeight);
			this.tail.prepareLive(null, null);
			this.spaceFeedbackKey = null;
			this.scheduleRepaint();
			this.loadInk(path);
			return true;
		}
		return false;
	}

	function noteExternallyReloaded(this: InkOverlayPlugin, path: string, strokesChanged = true): void {
		if (this.filePath() !== path) return;
		traceInkReload(strokesChanged);
		this.adoptStoredFontRef(path, "reread");
		this.resolveAttachedText(path);
		if (strokesChanged && this.selection.clear()) this.redrawSelectionUI();
		if (this.inkOpening) this.inkOpening.fileInk = this.inkReach(path).frontier.y;
		this.scheduleRepaint("external-reload");
	}

	function renamedFrom(this: InkOverlayPlugin, lastPath: string | null, path: string | null, file: unknown): boolean {
		const history = lastPath !== null && path !== null;
		if (file !== null && this.lastFile !== null) {
			if (file !== this.lastFile) return false;
			if (history) inlineInk.consumeRename(lastPath, path);
			return true;
		}
		return history && inlineInk.consumeRename(lastPath, path);
	}

	function invalidateReloadBindings(this: InkOverlayPlugin, ...paths: (string | null)[]): void {
		for (const pane of instances) {
			if (pane === this || (pane.container && paths.includes(pane.filePath()))) pane.reloadBindingEpoch++;
		}
	}

	function reloadBinding(this: InkOverlayPlugin): InlineReloadBinding | null {
		if (!this.container?.isConnected || !this.view.dom.isConnected) return null;
		const info = this.view.state.field(editorInfoField, false);
		if (!info?.file?.path) return null;
		return { pane: this, attachment: this.container, epoch: this.reloadBindingEpoch, file: info.file,
			editor: info.editor, path: info.file.path,
			quiet: this.builder === null && this.mode === "ink" && this.selection.isEmpty &&
				!this.router?.isStroking && !this.router?.hasActiveNavigation && this.pinchRefScale === null &&
				!this.pinchPreview && this.pinchPending === null && this.pinchRaf === 0 && this.reloadCameraSettlement === null };
	}

	function reloadCandidatePath(this: InkOverlayPlugin): string | null {
		const binding = this.reloadBinding();
		return binding?.quiet ? binding.path : null;
	}

	function setCanvasMomentumDisabled(this: InkOverlayPlugin, on: boolean): void {
		if (this.panAnchorHold) this.panAnchorHold.expansion = null;
		this.scrollExpansion?.rebase(this.view.scrollDOM.scrollLeft, this.view.scrollDOM.scrollTop);
		this.router?.setCanvasMomentumDisabled(on);
	}

	function followNoteRename(this: InkOverlayPlugin, path: string | null): void {
		this.invalidateReloadBindings(this.lastPath, path);
		const opening = this.inkOpening;
		if (path && this.lastPath && this.heldFontRef === this.lastPath && opening &&
			opening.file === this.currentFile() && this.filePath() === path) {
			const prior = inlineInk.pathForHistoryIdentity(opening.identity);
			const file = opening.file as TFile | null;
			if (prior === this.lastPath && file?.path === path && file === this.lastFile &&
				isMarkdownPath(path) && !inlineInk.byPath.has(path)) {
				moveBeforeVault(prior, path, inlineInk, surfaceExtents, noteCameras);
			}
			if (inlineInk.pathForHistoryIdentity(opening.identity) === path) this.heldFontRef = path;
		}
		moveOpenNotePaths(this, path);
		this.updateHandwritingPageClass();
		this.inkOpening?.renamed();
	}

	function moveOpenNotePaths(pane: InkOverlayPlugin, path: string | null): void {
		if (pane.paintedPath === pane.lastPath) pane.paintedPath = path;
		if (pane.lastPath && path) {
			pane.renameZoomRoom(pane.lastPath, path);
			if (pane.regularPage?.path === pane.lastPath) pane.regularPage.path = path;
		}
		pane.lastPath = path;
	}

function retireMarkdown(file: TFile, from: string, early?: symbol): boolean {
	const record = inlineInk.byPath.get(from);
	if (!early && acknowledgeDeparture(file, from, record?.historyIdentity)) return true;
	if (early && record?.historyIdentity !== early) return false;
	if (record) {
		if (record.loadInFlight || record.claimInFlight || record.reloading || record.claimRefused ||
			record.localStrokeIds.size || record.mutationGeneration || record.duplicateLocked ||
			(!record.basePage && record.strokes.length)) return false;
		for (const pane of instances) {
			if (pane.inkOpening?.identity !== record.historyIdentity) continue;
			if (pane.inkOpening.file !== file || pane.builder || pane.frame?.locked) return false;
		}
	}
	if (early) rememberDeparture(file, from, early);
	inlineInk.handleDelete(from);
	surfaceExtents.handleDelete(from);
	noteCameras.handleDelete(from);
	return true;
}

export function renameOpenNote(before: string, after: string, leavingMarkdown?: TFile): void {
	if (leavingMarkdown) {
		if (leavingMarkdown.path === after && !isMarkdownPath(after)) retireMarkdown(leavingMarkdown, before);
		return;
	}
	for (const pane of instances) {
		if (pane.lastPath === before && pane.filePath() === before && pane.container && !pane.retiring &&
			pane.inkOpening && (pane.lastFile !== pane.currentFile() || (pane.inkOpening.file as TFile | null)?.path === after) &&
			inlineInk.pathForHistoryIdentity(pane.inkOpening.identity) === after && pane.ownsMarkdownEditorRoot()) {
			updateNoteBinding.call(pane);
		} else if (pane.lastPath === before && pane.filePath() === after && pane.renamedFrom(before, after, pane.currentFile())) {
			pane.followNoteRename(after);
		} else if (pane.lastPath === after && pane.filePath() === after && pane.lastFile === pane.currentFile() &&
			pane.container && !pane.retiring) {
			if (!pane.canvasMode && surfaceExtents.owesShrinkX(after)) scheduleRoomCheck(pane, after);
			pane.inkOpening?.renamed();
		}
	}
}

export function installReload(proto: InkOverlayPlugin): void {
	onPageIdClaim({ before: anchorTextForClaim, after: settleClaimAnchors });
	installMethods(proto, {
		showsPath,
		ownsActiveEditor,
		filePath,
		ownsMarkdownEditorRoot,
		update,
		updateInner,
		noteExternallyReloaded,
		renamedFrom,
		followNoteRename,
		invalidateReloadBindings,
		reloadBinding,
		reloadCandidatePath,
		setCanvasMomentumDisabled,
		oweNoteMoveAtLift,
	});
}
