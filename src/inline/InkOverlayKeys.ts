import { Notice } from "obsidian";
import { EditorState } from "@codemirror/state";
import { EditorView, type Rect } from "@codemirror/view";
import { markerIsCurrent, markerToken } from "./InkClipboard";
import { carriesImage, carriesOtherFile, carriesText, keyTurnsTyping, noteInput, noteTyping } from "../images/NoteImageInput";
import { copyPicture } from "../images/NoteImageCopy";
import { pasteNoteImages, pastePictureOnItsWay, pasteVaultPictures } from "../images/NoteImageInsert";
import { runDetached } from "../util/Detached";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { routineNoticesVisible } from "../diag/RoutineNotices";
import { InkStroke } from "../ink/Stroke";
import { undo, redo } from "@codemirror/commands";
import { changedTies } from "../images/NoteImageAttach";
import { isRide, packed, tie } from "../images/NoteImageFollow";
import { runBlockHistory } from "../blocks/BlockOwnership";
import { inkEffect, snapReplaceOp } from "./InkHistory";
import { surfaceExtents } from "./SurfaceExtent";
import { beginUndoWindow, isUndoRedoKey, registerUndoTraceView, unregisterUndoTraceView } from "../diag/UndoHistoryTrace";
import { installMethods } from "./InstallMethods";
import { cutSelectionNotice, cutSelectionNoticeIsRoutine, inlineInk, peelInkEscapeFloor, type InkOverlayPlugin } from "./InkOverlay";
import { tl } from "../i18n/tl";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		handleKeyDown(event: KeyboardEvent): boolean;
		handlePaste(event: ClipboardEvent): boolean;
		handleKeyUp(event: KeyboardEvent): boolean;
		offerSnapChip(path: string, freehand: InkStroke, snapped: InkStroke): void;
		takeSnapOffer(path: string, freehand: InkStroke, snapped: InkStroke): void;
	}
}

const away = new WeakSet<EditorState>();
const shows = (pane: Rect, at: Rect | null): boolean => !!at && at.top >= pane.top && at.bottom <= pane.bottom && at.left >= pane.left && at.left <= pane.right;
export const pasteInView = EditorState.transactionExtender.of((tr) => away.has(tr.startState) && tr.isUserEvent("input.paste") && !tr.scrollIntoView
	? { effects: EditorView.scrollIntoView(tr.startState.selection.main.from, { y: "start", yMargin: 60 }) } : null);

	function handleKeyDown(this: InkOverlayPlugin, event: KeyboardEvent): boolean {
		if (event.key === "Escape" && event.defaultPrevented) return false;
		this.retirePanSettle("keyboard");
		const undoKind = diagnosticsEnabled() ? isUndoRedoKey(event) : null;
		if (undoKind) {
			if (this.undoIdentityStale) {
				unregisterUndoTraceView(this.view.dom);
				this.undoIdentityStale = false;
			}
			this.undoIdentity ??= registerUndoTraceView(this.view.dom, {});
			const selection = this.view.state.selection.main;
			const target = event.target instanceof Element && this.view.dom.contains(event.target) ? "editor" : "other";
			beginUndoWindow(this.undoIdentity, {
				kind: undoKind,
				key: {
					key: event.key.toLowerCase() as "z" | "y",
					ctrl: event.ctrlKey,
					meta: event.metaKey,
					shift: event.shiftKey,
					alt: event.altKey,
					defaultPrevented: event.defaultPrevented,
					target,
				},
				selection: {
					from: selection.from,
					to: selection.to,
					anchor: selection.anchor,
					head: selection.head,
					empty: selection.empty,
				},
				scroll: { x: this.view.scrollDOM.scrollLeft, y: this.view.scrollDOM.scrollTop, phase: "before", axes: "" },
			});
		}
		if (!event.defaultPrevented && !event.isComposing && (event.ctrlKey || event.metaKey)) {
			const action = isUndoRedoKey({ key: event.key, shiftKey: event.shiftKey, altKey: event.altKey,
				ctrlKey: event.ctrlKey, metaKey: event.metaKey, repeat: false });
			if (action && runBlockHistory(this.view, action === "undo" ? undo : redo, inkEffect, true)) {
				event.preventDefault();
				return true;
			}
		}
		if (event.key === "Escape" && !this.selection.isEmpty) {
			this.selection.clear();
			this.redrawSelectionUI();
			this.mobileTools?.refresh();
			event.preventDefault();
			return true;
		}
		if (peelInkEscapeFloor(event)) return true;
		if (
			(event.ctrlKey || event.metaKey) &&
			!event.altKey &&
			!this.selection.isEmpty &&
			this.view.state.selection.main.empty
		) {
			const typed = event.key.toLowerCase();
			const k = /^[a-z]$/.test(typed) ? typed : /^Key[A-Z]$/.test(event.code ?? "") ? event.code.slice(3).toLowerCase() : typed;
			if (k === "c" || k === "x") {
				const picture = !!this.selection.imageIds?.length;
				if (picture && (k === "x" || event.shiftKey || !this.selection.strokeIds.length)) {
					if (k === "c" && !event.shiftKey && !event.repeat) copyPicture(this, inlineInk);
					event.preventDefault();
					return true;
				}
				if (k === "c") {
					const n = this.copySelectedInk();
					if (n > 0 || picture) {
						event.preventDefault();
						if (n > 0 && routineNoticesVisible()) new Notice(`Handwriting: copied ${n} stroke(s)`);
						this.mobileTools?.refresh();
						return true;
					}
				} else {
					const outcome = this.cutSelectedInk();
					if (outcome.kind !== "empty") {
						event.preventDefault();
						if (routineNoticesVisible() || !cutSelectionNoticeIsRoutine(outcome))
							new Notice(cutSelectionNotice(outcome));
						this.mobileTools?.refresh();
						return true;
					}
				}
			}
		}
		const taken = this.selectionDeleteKeys.keydown(event, () => this.view.state.selection.main.empty);
		if (!taken && keyTurnsTyping(event)) noteTyping(this.container);
		return taken;
	}

	function handlePaste(this: InkOverlayPlugin, event: ClipboardEvent): boolean {
		if (!event.defaultPrevented && pastePictureOnItsWay(this, inlineInk)) {
			event.preventDefault();
			event.stopPropagation();
			return true;
		}
		const text = event.clipboardData?.getData("text/plain") ?? "";
		if (text === "" || markerToken(text) === null) {
			const data = event.clipboardData;
			if (!data || !carriesImage(data) || carriesText(data) || carriesOtherFile(data)) {
				if (data && !event.defaultPrevented && pasteVaultPictures(this, inlineInk, data)) {
					event.preventDefault();
					event.stopPropagation();
					return true;
				}
				if (data?.getData("text/html") && noteInput(this.container) === "writing" && !shows(this.view.scrollDOM.getBoundingClientRect(), this.view.coordsAtPos(this.view.state.selection.main.from))) away.add(this.view.state);
				noteTyping(this.container);
				return false;
			}
			if (event.defaultPrevented || noteInput(this.container) !== "writing" || !this.ownsMarkdownEditorRoot() ||
				this.penBlock || this.blockSelectionTag) return false;
			event.preventDefault();
			event.stopPropagation();
			runDetached(pasteNoteImages(this, inlineInk, data), "paste note images");
			return true;
		}
		event.preventDefault();
		event.stopPropagation();
		if (!markerIsCurrent(text)) {
			new Notice(tl("Handwriting: that ink was copied before the app restarted"));
			return true;
		}
		const n = this.pasteInkHere();
		if (n > 0 && routineNoticesVisible()) new Notice(`Handwriting: pasted ${n} stroke(s)`);
		return true;
	}

	function handleKeyUp(this: InkOverlayPlugin, event: KeyboardEvent): boolean {
		return this.selectionDeleteKeys.keyup(event);
	}

	function offerSnapChip(this: InkOverlayPlugin, path: string, freehand: InkStroke, snapped: InkStroke): void {
		const parent = this.container;
		if (!parent) return;
		this.snapChip.offer(
			{
				parent,
				guardRoot: this.view.dom,
				scroller: this.view.scrollDOM,
				keyRoot: this.view.dom.ownerDocument,
				pane: this.visibleBandArea(parent),
				clock: this.winRef,
			},
			this.rawLastMoveX,
			this.rawLastMoveY,
			() => this.takeSnapOffer(path, freehand, snapped)
		);
	}

	function takeSnapOffer(this: InkOverlayPlugin, path: string, freehand: InkStroke, snapped: InkStroke): void {
		const at = inlineInk.strokes(path).findIndex((s) => s.id === freehand.id);
		if (at < 0) return;
		if (freehand.lineAnchor && !snapped.lineAnchor) this.lineAnchors.inherit(snapped, freehand);
		const list = inlineInk.attachments(path);
		const next = list.map(entry => {
			const ride = tie(entry);
			if (!ride || !isRide(ride) || !ride.strokeIds.includes(freehand.id)) return entry;
			return packed({ ...ride, strokeIds: ride.strokeIds.map(id => id === freehand.id ? snapped.id : id) });
		});
		const ties = changedTies(list, next, inlineInk.images(path));
		inlineInk.takeLive(path, [freehand.id]);
		inlineInk.applyAddLive(path, [snapped], [at]);
		surfaceExtents.replacedInk(path, freehand, [snapped]);
		if (ties) inlineInk.setAttachments(path, next, false, true);
		inlineInk.save(path);
		this.indexDirty = true;
		const step = snapReplaceOp(path, freehand, [snapped], at);
		if (ties && step.type === "replace") step.images = { before: [], after: [], ties, restoring: [snapped.id] };
		this.dispatchInk(step);
		this.scheduleRepaint();
		this.repaintPath(path);
		this.updateExtent(true);
	}

export function installKeys(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		handleKeyDown,
		handlePaste,
		handleKeyUp,
		offerSnapChip,
		takeSnapOffer,
	});
}
