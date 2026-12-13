/**
 * The note surface's ink clipboard and snip commands: snip the selection to a PNG, copy, cut, paste and delete the
 * lasso selection. They are methods of InkOverlayPlugin, installed on its prototype when InkOverlay.ts loads.
 * The lasso, the insert-space drag and the selection chrome stay in InkOverlayLassoSpace.ts.
 */
import { installMethods } from "./InstallMethods";
import { Notice } from "obsidian";
import { CameraState } from "../camera/coordinates";
import { clipboardSize, copyInk, inkClipboardMarker, keepCutOnDevice, pasteInk } from "./InkClipboard";
import { withInkDestination } from "../ink/InkTheme";
import { EXPORT_PAGE_DARK, exportPageNow } from "../ink/InkPdf";
import { noticeUnseenInk } from "./EmbedInkPrint";
import { InkStroke, newStrokeId } from "../ink/Stroke";
import { scaleStroke } from "../objects/Selection";
import { drawStroke } from "../ink/StrokeRenderer";
import { noteSnipViewport } from "../pdf/PageMap";
import { type DeleteSelectionOutcome, removeSelectedInlineStrokes } from "./InlineSelectionDelete";
import { visualToNote } from "./ZoomScale";
import { inlineInk, type CutSelectionOutcome, type InkOverlayPlugin } from "./InkOverlay";
import { tl } from "../i18n/tl";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { boxNote, traceLasso } from "../diag/InkActionRows";
import { isolateHistory } from "@codemirror/commands";
import { inkEffect, type InkOp } from "./InkHistory";
import { isOpaqueAttachment, targetAt, type AttachmentRecord } from "./InkAttachments";
import { keepWordCut, tintOf, tintStillOn, wordCutFor } from "./AttachSelection";
import { newId } from "../model/PageData";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		snipSelection(): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: string }>;
		copySelectedInk(): number;
		cutSelectedInk(): CutSelectionOutcome;
		pasteInkHere(): number;
		deleteSelectedInk(): DeleteSelectionOutcome;
		deleteTintedWord(forward: boolean): boolean;
		cutTintedWord(data: DataTransfer | null): boolean;
		pasteCutWord(data: DataTransfer | null): boolean;
	}
}

/** The clipboard type a word cut leaves beside its text: the cut's own id. */
const WORD_CUT_TYPE = "application/x-handwriting-word-cut";

/** Whether one centerline segment crosses a screen-space viewport rectangle. */
function segmentIntersectsViewport(
	ax: number,
	ay: number,
	bx: number,
	by: number,
	left: number,
	top: number,
	right: number,
	bottom: number,
): boolean {
	if (![ax, ay, bx, by].every(Number.isFinite)) return false;
	let enter = 0;
	let leave = 1;
	const dx = bx - ax;
	const dy = by - ay;
	for (const [p, q] of [
		[-dx, ax - left],
		[dx, right - ax],
		[-dy, ay - top],
		[dy, bottom - ay],
	] as const) {
		if (p === 0) {
			if (q < 0) return false;
			continue;
		}
		const ratio = q / p;
		if (p < 0) {
			if (ratio > leave) return false;
			if (ratio > enter) enter = ratio;
		} else {
			if (ratio < enter) return false;
			if (ratio < leave) leave = ratio;
		}
	}
	return true;
}

/** Actual stroke geometry, not its possibly-empty bounding-box interior. */
function strokeIntersectsViewport(
	stroke: InkStroke,
	cam: Readonly<CameraState>,
	viewW: number,
	viewH: number,
	offsetX: number,
	offsetY: number,
): boolean {
	if (stroke.points.length === 0 || viewW <= 0 || viewH <= 0) return false;
	const pad = Math.max(1, (stroke.width * cam.zoom) / 2);
	const screen = (point: InkStroke["points"][number]): { x: number; y: number } => ({
		x: (point.x - cam.x) * cam.zoom + offsetX,
		y: (point.y - cam.y) * cam.zoom + offsetY,
	});
	if (stroke.points.length === 1) {
		const point = screen(stroke.points[0]!);
		return point.x >= -pad && point.y >= -pad && point.x <= viewW + pad && point.y <= viewH + pad;
	}
	let from = screen(stroke.points[0]!);
	for (let i = 1; i < stroke.points.length; i++) {
		const to = screen(stroke.points[i]!);
		if (segmentIntersectsViewport(from.x, from.y, to.x, to.y, -pad, -pad, viewW + pad, viewH + pad)) {
			return true;
		}
		from = to;
	}
	return false;
}

/**
 * Put the ink marker on the system clipboard so ctrl+v can recognize it.
 * Best-effort by design: a denied clipboard (no user gesture, locked-down
 * platform) costs the keyboard paste and nothing else - the command and
 * the strip's paste button read module state and still work.
 *
 * Through the editor's own window: Chromium refuses a clipboard write from a
 * document that is not focused, and in a popout the main window's is not
 * (audit 60).
 */
function publishInkMarker(win: Window): void {
	const marker = inkClipboardMarker();
	if (marker === null) return;
	try {
		void win.navigator.clipboard?.writeText(marker).catch(() => {
			/* denied: keyboard paste falls back to the command */
		});
	} catch {
		/* no clipboard api at all */
	}
}

/** Same area cap as the pdf snip (MAX_OVERLAY_PX there): one budget for
 * every raster this plugin produces. */
const NOTE_SNIP_CAP_PX = 4_000_000;

/**
 * The pages a note snip paints for itself, white or dark as the export page
 * setting says, and therefore the destination its ink has to be readable on.
 * One constant per page so the fill and the readability rule cannot be
 * changed apart. Dark is the PDF export's dark page: one dark for both.
 */
const SNIP_PAGE = { white: "#ffffff", dark: EXPORT_PAGE_DARK } as const;

/**
 * Where a snip reads the export page setting. The overlay has no route to the
 * plugin's settings, so the plugin hands it this when it registers its
 * commands. Until then, and for an overlay no plugin set up, it reads nothing,
 * which is white.
 */
let snipPageSetting: () => unknown = () => undefined;

export function setSnipPageSetting(read: () => unknown): void {
	snipPageSetting = read;
}

	/**
	 * The lassoed region as a PNG: ink on the export page, white unless the
	 * settings say dark, or say Match theme in a dark theme, cropped to the selection
	 * plus a little air. The pdf surface composites the page under its
	 * strokes; a note's ground is live editor DOM, which is not honestly
	 * rasterizable, so this is the drawing alone - the same bargain the SVG
	 * export states. Same crop math and area cap as the pdf snip, so the
	 * two commands cannot drift apart in kind.
	 */
	async function snipSelection(this: InkOverlayPlugin): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: string }> {
		if (this.selection.isEmpty) return { ok: false, reason: tl("nothing is selected to snip") };
		const bounds = this.selectionBounds();
		if (!bounds) return { ok: false, reason: tl("nothing is selected to snip") };
		const strokes = this.strokesHere();
		const pxPerWorld = this.winRef.devicePixelRatio || 1;
		// No page to clamp to: a note's canvas is as big as its ink, on every side, ink left of or above the origin too.
		const vp = noteSnipViewport(bounds, 8, pxPerWorld, NOTE_SNIP_CAP_PX);
		if (!vp) return { ok: false, reason: tl("the selection could not be framed") };
		// Read once, Match theme's look at the theme included: the fill and the
		// destination below are this one value.
		const page = SNIP_PAGE[exportPageNow(snipPageSetting())];
		const out = createEl("canvas");
		try {
			out.width = Math.max(1, Math.round((vp.x1 - vp.x0) * vp.scale));
			out.height = Math.max(1, Math.round((vp.y1 - vp.y0) * vp.scale));
			const ctx = out.getContext("2d");
			if (!ctx) return { ok: false, reason: tl("the image could not be drawn") };
			// ONE value for the page and the destination, because the two
			// must not drift: the ink is made readable against exactly the
			// rectangle that was just painted under it.
			ctx.fillStyle = page;
			ctx.fillRect(0, 0, out.width, out.height);
			ctx.setTransform(1, 0, 0, 1, -vp.x0 * vp.scale, -vp.y0 * vp.scale);
			const cam = { x: 0, y: 0, zoom: vp.scale };
			// A snip PNG is NOT transparent and does not inherit the note's
			// theme - it lands on the rectangle above whatever theme it was
			// taken under - so its destination is known here and the ink
			// adapts to it, as the PDF's does and for the same reason.
			//
			// The scope, rather than an argument: these strokes are drawn by
			// the shared committed renderer, whose colour accessor is the hot
			// path and may not grow a per-stroke parameter.
			withInkDestination(page, () => {
				// The pdf snip's layering exactly: highlighter as a wash under
				// the pen, both from committed geometry.
				ctx.globalAlpha = 0.35;
				for (const st of strokes) if (st.tool === "highlighter") drawStroke(ctx, cam, st, undefined, true);
				ctx.globalAlpha = 1;
				for (const st of strokes) if (st.tool !== "highlighter") drawStroke(ctx, cam, st, undefined, true);
			});
			const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
			if (!blob) return { ok: false, reason: tl("the image could not be encoded") };
			// The unseen ink notice reads only the strokes inside the snip.
			noticeUnseenInk(strokes.filter((st) => strokeIntersectsViewport(st, cam, out.width, out.height, -vp.x0 * vp.scale, -vp.y0 * vp.scale)), page, "snip");
			return { ok: true, bytes: new Uint8Array(await blob.arrayBuffer()) };
		} finally {
			out.width = 0;
			out.height = 0;
		}
	}

	/**
	 * Copy the lasso selection to the session ink clipboard (roadmap:
	 * copy/paste ink). Returns how many strokes were copied; 0 = no selection.
	 */
	function copySelectedInk(this: InkOverlayPlugin): number {
		const path = this.filePath();
		if (!path || this.selection.isEmpty) return 0;
		const ids = new Set(this.selection.strokeIds);
		const strokes = this.strokesHere().filter((s) => ids.has(s.id));
		const n = copyInk(strokes, path, inlineInk.fontRefPx(path));
		if (n > 0) publishInkMarker(this.winRef);
		if (diagnosticsEnabled()) traceLasso(this, inlineInk, `write copy: ${n} strokes, ${boxNote(this.selectionBounds())}`);
		return n;
	}

	/** Copy, then delete as one normal history step. */
	function cutSelectedInk(this: InkOverlayPlugin): CutSelectionOutcome {
		const n = this.copySelectedInk();
		if (n === 0) return { kind: "empty" };
		// Kept on this device before the delete, so the ink outlives a restart between the cut and the paste.
		keepCutOnDevice();
		// A cut is a copy AND a delete. When the delete removes nothing the
		// ink is still on the page, so answering "cut" here would report a
		// cut that did not happen - the clipboard holds the strokes and so
		// does the note. `cutSelectionNotice` owns the honest sentence for
		// that case, the same way `lassoDeleteNotice` owns the delete one.
		const outcome = this.deleteSelectedInk();
		return outcome.kind === "deleted" ? { kind: "cut", count: n } : { kind: "unmatched", count: n };
	}

	/**
	 * Paste the clipboard into this note as one history step. Coordinates
	 * are kept (fixed grid); pastes into the source note stagger. Returns
	 * how many strokes landed.
	 */
	function pasteInkHere(this: InkOverlayPlugin): number {
		const path = this.filePath();
		if (clipboardSize() === 0) return 0;
		// A cell editor inherits the note's file identity and this extension, but
		// its effects-only ink history never reaches the note editor. Refuse
		// before pasteInk advances the source stagger or mints stroke IDs.
		if (!path || !this.container || !this.ownsMarkdownEditorRoot()) {
			const inTable = this.view.dom.closest(".table-cell-wrapper, .cm-table-widget") !== null;
			new Notice(inTable
				? tl("Handwriting: click outside the table to paste ink.")
				: tl("Handwriting: click in the note to paste ink."));
			return 0;
		}
		const strokes = pasteInk(path, inlineInk.fontRefPx(path));
		if (strokes.length === 0) return 0;
		// The copy left its line behind; the pasted ink remembers the line it lands on, as a new stroke does.
		this.anchorNewInk(path, strokes);
		inlineInk.applyAdd(path, strokes);
		inlineInk.save(path);
		this.dispatchInk({ type: "add", path, strokes });
		this.scheduleRepaint();
		this.repaintPath(path);
		// Seamlessness: what was pasted is SELECTED, so it is visible and
		// movable at once - and if the fixed-grid coordinates put it outside
		// the viewport, scroll to it rather than pasting into the void.
		this.selection.selectExactly(strokes.map((st) => st.id));
		this.redrawSelectionUI();
		if (diagnosticsEnabled()) traceLasso(this, inlineInk, `write paste: ${strokes.length} strokes, ${boxNote(this.selectionBounds())}`);
		// A blank note has no extent spacer yet. Grow it synchronously before
		// writing either scroll offset: browsers clamp an early write to the
		// old zero range, and the repaint that later creates the spacer does
		// not retry it. Fixed-grid ink can be offscreen on either axis.
		this.updateExtent(true);
		// Re-read the camera AFTER that layout change. The viewport mapping
		// below also reads fresh element rects, and a cached pre-extent camera
		// combined with post-extent rects would mix two coordinate frames.
		// syncCamera itself respects the active-stroke frame lock.
		this.syncCamera();
		const cam = this.camera.snapshot;
		const scroller = this.view.scrollDOM;
		const viewW = scroller.clientWidth;
		const viewH = scroller.clientHeight;
		// Camera screen coordinates are relative to the moving canvas BAND,
		// while scroll offsets and client sizes describe the scroller viewport.
		// Carry the band's current visual offset into the same layout-px space.
		const overlayRect = this.container?.getBoundingClientRect();
		const viewportRect = overlayRect ? scroller.getBoundingClientRect() : null;
		const offsetX = overlayRect && viewportRect
			? visualToNote(overlayRect.left - viewportRect.left, this.cssScale) - scroller.clientLeft
			: 0;
		const offsetY = overlayRect && viewportRect
			? visualToNote(overlayRect.top - viewportRect.top, this.cssScale) - scroller.clientTop
			: 0;
		const pastedInkIsVisible = strokes.some((stroke) =>
			strokeIntersectsViewport(stroke, cam, viewW, viewH, offsetX, offsetY)
		);
		if (!pastedInkIsVisible) {
			// A sparse selection can span the pane while its union bbox starts
			// in an EMPTY in-view corner (one stroke far right, one far below).
			// One bent stroke's bbox can do the same. Reveal a real centerline
			// point, not either kind of empty bounding-box corner.
			const target = strokes.find((stroke) => stroke.points.length > 0)?.points[0];
			if (target) {
				const leftX = (target.x - cam.x) * cam.zoom + offsetX;
				const topY = (target.y - cam.y) * cam.zoom + offsetY;
				if (leftX < 0 || leftX > viewW - 40) {
					scroller.scrollLeft += leftX - Math.min(120, viewW / 4);
				}
				if (topY < 0 || topY > viewH - 40) {
					scroller.scrollTop += topY - Math.min(120, viewH / 4);
				}
			}
		}
		this.mobileTools?.refresh();
		return strokes.length;
	}

	/**
	 * Delete the current lasso selection as one normal editor-history step.
	 * Returns how many strokes went, so callers can say "nothing selected".
	 */
	function deleteSelectedInk(this: InkOverlayPlugin): DeleteSelectionOutcome {
		// Mid-drag, the move so far is its own step, before the delete's.
		this.commitLiveDrag();
		const path = this.filePath();
		// Copied before the store is asked: the ids are the evidence the
		// unresolved root-cause question needs, and on both failure paths
		// below the selection must survive to be logged AND to stay on
		// screen.
		const ids = [...this.selection.strokeIds];
		const n = ids.length;
		const box = diagnosticsEnabled() && n > 0 ? this.selectionBounds() : null;
		if (!path) {
			// A live selection with no resolvable path is not "nothing
			// selected" either - the user did lasso something, there is just
			// nowhere to look it up. Reuses "unmatched" rather than a third
			// kind: from the caller's side this and a selection the store
			// matched nothing in are the same fact, a real selection that
			// could not be removed, so they earn the same honest sentence and
			// the same kept lasso.
			if (n === 0) return { kind: "empty" };
			console.error("[handwriting] lasso delete with no resolvable path", { path: null, strokeIds: ids });
			return { kind: "unmatched", count: n };
		}
		const op = removeSelectedInlineStrokes(inlineInk, path, ids);
		// THE CHECK COMES BEFORE THE CLEAR. It used to come after, so a delete
		// that removed nothing still destroyed the lasso, and the user was told
		// to "lasso some ink first" with their selection already wiped -
		// re-lassoing the same strokes then failed identically.
		if (!op && n > 0) {
			// The one thing nobody was collecting. Which of the two candidate
			// causes this is - a selection holding ids an external sidecar
			// reload replaced, or `filePath()` resolving somewhere the strokes
			// are not stored - is not decided here, and these two values are
			// what decides it.
			console.error("[handwriting] lasso delete matched no strokes", { path, strokeIds: ids });
			if (diagnosticsEnabled()) traceLasso(this, inlineInk, `write delete: matched none of ${n} strokes, ${boxNote(box)}`);
			return { kind: "unmatched", count: n };
		}
		this.selection.clear();
		this.redrawSelectionUI();
		if (!op) return { kind: "empty" };
		this.dispatchInk(op);
		this.scheduleRepaint();
		this.repaintPath(path);
		if (diagnosticsEnabled()) traceLasso(this, inlineInk, `write delete: ${n} strokes, ${boxNote(box)}`);
		return { kind: "deleted", count: n };
	}

	/** The double-clicked word and its tinted groups as the store holds them now; null when the tint is not this selection. */
	function tintedWordNow(o: InkOverlayPlugin): { path: string; from: number; to: number; records: AttachmentRecord[]; strokes: InkStroke[] } | null {
		const t = tintOf(o), path = o.filePath(), sel = o.view.state.selection;
		if (!t || !path || t.path !== path || sel.ranges.length !== 1 || sel.main.from !== t.from || sel.main.to !== t.to) return null;
		const list = inlineInk.attachments(path), records: AttachmentRecord[] = [], follow = o.lineAnchors.follow;
		// Takes only the tinted groups still on the word.
		for (const id of tintStillOn(t, list, (id) => follow.followsText(id))) {
			const a = list.find((r) => r.id === id);
			if (!a || isOpaqueAttachment(a)) return null;
			records.push(a);
		}
		const want = new Set(records.flatMap((r) => r.strokeIds));
		const strokes = inlineInk.strokes(path).filter((s) => want.has(s.id));
		return strokes.length > 0 ? { path, from: t.from, to: t.to, records, strokes } : null;
	}

	/** The word, its strokes and its groups out in one undo step. */
	function takeTintedWord(o: InkOverlayPlugin, w: NonNullable<ReturnType<typeof tintedWordNow>>, userEvent: string): boolean {
		const order = inlineInk.recordIds(w.path), at = new Map(order.map((id, i) => [id, i] as const));
		const gone = w.strokes.map((s) => ({ s, i: at.get(s.id)! })).sort((a, b) => a.i - b.i);
		const remove: InkOp = {
			type: "remove", path: w.path, strokes: gone.map((g) => g.s), indices: gone.map((g) => g.i),
			next: gone.map((g) => order[g.i + 1] ?? null), prev: gone.map((g) => order[g.i - 1] ?? null),
		};
		const steps: InkOp[] = w.records.map((r) => ({ type: "attach", path: w.path, id: r.id, before: r, after: null }));
		try {
			o.view.dispatch({
				changes: { from: w.from, to: w.to },
				effects: [remove, ...steps].map((op) => inkEffect.of(o.stampInkIdentity(op))),
				annotations: isolateHistory.of("full"),
				userEvent,
				scrollIntoView: true,
			});
		} catch (err) {
			console.error("[handwriting] word delete dispatch failed", err);
			return false;
		}
		return true;
	}

	/** Backspace or Delete on the double-clicked word: the word and its ink go in one step. */
	function deleteTintedWord(this: InkOverlayPlugin, forward: boolean): boolean {
		const w = takesWordEdits(this) ? tintedWordNow(this) : null;
		return !!w && takeTintedWord(this, w, forward ? "delete.forward" : "delete.backward");
	}

	/** True when this overlay is mounted and owns its editor's root: only then does a word edit take or bring ink. */
	function takesWordEdits(o: InkOverlayPlugin): boolean {
		return !!o.container && o.ownsMarkdownEditorRoot();
	}

	/** Cut of the double-clicked word: the text to the clipboard, the ink to the ink clipboard, both out in one step. */
	function cutTintedWord(this: InkOverlayPlugin, data: DataTransfer | null): boolean {
		const w = data && takesWordEdits(this) ? tintedWordNow(this) : null;
		if (!w || !data) return false;
		const text = this.view.state.sliceDoc(w.from, w.to), fontRefPx = inlineInk.fontRefPx(w.path);
		copyInk(w.strokes, w.path, fontRefPx);
		keepCutOnDevice();
		if (!takeTintedWord(this, w, "delete.cut")) return false;
		const tie = newId("cut");
		data.clearData();
		data.setData("text/plain", text);
		data.setData(WORD_CUT_TYPE, tie);
		keepWordCut({ text, tie, marker: inkClipboardMarker(), from: w.from, records: w.records, strokes: w.strokes, fontRefPx, minted: [] });
		return true;
	}

	/** A paste of the cut word's own clipboard in any note: the text, copies of its strokes and its groups on the pasted word, one step. */
	function pasteCutWord(this: InkOverlayPlugin, data: DataTransfer | null): boolean {
		const text = data?.getData("text/plain") ?? "", tie = data?.getData(WORD_CUT_TYPE) ?? "";
		const path = this.filePath(), sel = this.view.state.selection;
		if (!text || !path || sel.ranges.length !== 1 || !takesWordEdits(this)) return false;
		const c = wordCutFor(text, tie, inkClipboardMarker(), new Set(inlineInk.recordIds(path)));
		if (!c) return false;
		const { from, to } = sel.main, doc = this.view.state.doc;
		const after = doc.sliceString(0, from) + text + doc.sliceString(to);
		const ids = new Map(c.strokes.map((s) => [s.id, newStrokeId()] as const));
		// The ink paste's scale (pasteInk): into a note whose ink is held at another font size, the strokes scale about the
		// note origin by this note's size over the cut note's, so at the same editor font size they show the size they were.
		// Either size unknown: 1. The records' note-space points (ref, probe) scale with them, so the ink keeps its offset
		// from its word; layout is the editor's px, not note space, and stays.
		const into = inlineInk.fontRefPx(path);
		const k = c.fontRefPx !== null && into !== null && c.fontRefPx !== into ? into / c.fontRefPx : 1;
		const byK = <P extends { x: number; y: number }>(p: P): P => (k === 1 ? p : { ...p, x: p.x * k, y: p.y * k });
		const strokes = c.strokes.map((s) => {
			const copy: InkStroke = { ...s, id: ids.get(s.id)!, points: s.points.map((p) => ({ ...p })), bbox: { ...s.bbox } };
			delete copy.lineAnchor;
			if (k !== 1) scaleStroke(copy, k);
			return copy;
		});
		const steps: InkOp[] = c.records.map((r) => {
			const kept: AttachmentRecord = { ...r };
			delete kept.shown;
			const record: AttachmentRecord = {
				...kept, id: newId("att"), strokeIds: r.strokeIds.map((id) => ids.get(id) ?? id),
				target: targetAt(after, from + r.target.from - c.from, from + r.target.to - c.from, r.target.kind),
				ref: byK(r.ref),
				probe: byK({ ...r.probe, id: ids.get(r.probe.id) ?? r.probe.id }),
			};
			return { type: "attach", path, id: record.id, before: null, after: record };
		});
		const add: InkOp = { type: "add", path, strokes };
		try {
			this.view.dispatch({
				changes: { from, to, insert: text },
				selection: { anchor: from + text.length },
				effects: [add, ...steps].map((op) => inkEffect.of(this.stampInkIdentity(op))),
				annotations: isolateHistory.of("full"),
				userEvent: "input.paste",
				scrollIntoView: true,
			});
		} catch (err) {
			console.error("[handwriting] word paste dispatch failed", err);
			return false;
		}
		keepWordCut({ ...c, minted: [...c.minted, ...strokes.map((s) => s.id)] });
		return true;
	}

export function installInkOverlayClipboard(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		snipSelection,
		copySelectedInk,
		cutSelectedInk,
		pasteInkHere,
		deleteSelectedInk,
		deleteTintedWord,
		cutTintedWord,
		pasteCutWord,
	});
}
