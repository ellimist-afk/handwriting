import { installMethods } from "./InstallMethods";
import { Notice } from "obsidian";
import { CameraState } from "../camera/coordinates";
import { takeReleasedTarget } from "../blocks/BlockPasteOrigin";
import { canTakeNoteInk } from "../blocks/BlockOwnership";
import { clipboardSize, copyInk, inkClipboardMarker, keepCutOnDevice, pasteInk } from "./InkClipboard";
import { inkWritten } from "./EarlyInk";
import { withInkDestination } from "../ink/InkTheme";
import { EXPORT_PAGE_DARK, exportPageNow } from "../ink/InkPdf";
import { noticeUnseenInk } from "./EmbedInkPrint";
import { InkStroke, newStrokeId } from "../ink/Stroke";
import { scaleStroke } from "../objects/Selection";
import { drawStroke } from "../ink/StrokeRenderer";
import { noteSnipViewport } from "../pdf/PageMap";
import { snipImages } from "../images/NoteImageExport";
import { pageImages } from "../images/NoteImageSelection";
import { carryRides, changedTies } from "../images/NoteImageAttach";
import { isRide, stampTie, ties, withTies, withoutRiders } from "../images/NoteImageFollow";
import { applyImageChange, imageOp, type ImageChange } from "../images/NoteImageStore";
import { type DeleteSelectionOutcome, removeSelectedInlineStrokes } from "./InlineSelectionDelete";
import { visualToNote } from "./ZoomScale";
import { blockSelectionInNote, deleteBlockSelection, inlineInk, pasteIntoBlock, type CutSelectionOutcome, type InkOverlayPlugin } from "./InkOverlay";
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

const WORD_CUT_TYPE = "application/x-handwriting-word-cut";

export function segmentIntersectsViewport(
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

function publishInkMarker(win: Window): void {
	const marker = inkClipboardMarker();
	if (marker === null) return;
	try {
		void win.navigator.clipboard?.writeText(marker).catch(() => {
		});
	} catch {
		/* empty */
	}
}

const NOTE_SNIP_CAP_PX = 4_000_000;

const SNIP_PAGE = { white: "#ffffff", dark: EXPORT_PAGE_DARK } as const;

let snipPageSetting: () => unknown = () => undefined;

export function setSnipPageSetting(read: () => unknown): void {
	snipPageSetting = read;
}

	async function snipSelection(this: InkOverlayPlugin): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: string }> {
		if (this.selection.isEmpty) return { ok: false, reason: tl("nothing is selected to snip") };
		const bounds = this.selectionBounds();
		if (!bounds) return { ok: false, reason: tl("nothing is selected to snip") };
		const strokes = this.strokesHere();
		const pxPerWorld = this.winRef.devicePixelRatio || 1;
		const vp = noteSnipViewport(bounds, 8, pxPerWorld, NOTE_SNIP_CAP_PX);
		if (!vp) return { ok: false, reason: tl("the selection could not be framed") };
		const page = SNIP_PAGE[exportPageNow(snipPageSetting())];
		const out = createEl("canvas");
		try {
			out.width = Math.max(1, Math.round((vp.x1 - vp.x0) * vp.scale));
			out.height = Math.max(1, Math.round((vp.y1 - vp.y0) * vp.scale));
			const ctx = out.getContext("2d");
			if (!ctx) return { ok: false, reason: tl("the image could not be drawn") };
			ctx.fillStyle = page;
			ctx.fillRect(0, 0, out.width, out.height);
			ctx.setTransform(1, 0, 0, 1, -vp.x0 * vp.scale, -vp.y0 * vp.scale);
			const cam = { x: 0, y: 0, zoom: vp.scale };
			const path = inlineInk.byPath?.size ? this.filePath?.() : null;
			const rec = path && inlineInk.byPath.get(path);
			if (rec && inlineInk.images(path).length) await snipImages(ctx, rec, pageImages(this, inlineInk), vp);
			withInkDestination(page, () => {
				ctx.globalAlpha = 0.35;
				for (const st of strokes) if (st.tool === "highlighter") drawStroke(ctx, cam, st, undefined, true);
				ctx.globalAlpha = 1;
				for (const st of strokes) if (st.tool !== "highlighter") drawStroke(ctx, cam, st, undefined, true);
			});
			const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
			if (!blob) return { ok: false, reason: tl("the image could not be encoded") };
			noticeUnseenInk(strokes.filter((st) => strokeIntersectsViewport(st, cam, out.width, out.height, -vp.x0 * vp.scale, -vp.y0 * vp.scale)), page, "snip");
			return { ok: true, bytes: new Uint8Array(await blob.arrayBuffer()) };
		} finally {
			out.width = 0;
			out.height = 0;
		}
	}

	function copySelectedInk(this: InkOverlayPlugin): number {
		const path = this.filePath();
		if (!path || this.selection.isEmpty) return 0;
		const inBlock = blockSelectionInNote(this);
		const ids = new Set(this.selection.strokeIds);
		const strokes = inBlock ? inBlock.strokes : this.strokesHere().filter((s) => ids.has(s.id));
		const n = copyInk(strokes, path, inlineInk.fontRefPx(path), "note", inBlock?.pageId ?? null);
		if (n > 0) publishInkMarker(this.winRef);
		if (diagnosticsEnabled()) traceLasso(this, inlineInk, `write copy: ${n} strokes, ${boxNote(this.selectionBounds())}`);
		return n;
	}

	function cutSelectedInk(this: InkOverlayPlugin): CutSelectionOutcome {
		const n = this.copySelectedInk();
		if (n === 0) return { kind: "empty" };
		if (!keepCutOnDevice()) return { kind: "unmatched", count: n };
		const outcome = this.deleteSelectedInk();
		return outcome.kind === "deleted" ? { kind: "cut", count: n } : { kind: "unmatched", count: n };
	}

	function pasteInkHere(this: InkOverlayPlugin): number {
		const origin = takeReleasedTarget(this);
		const path = this.filePath();
		if (clipboardSize() === 0) return 0;
		if (!path || !this.container || !this.ownsMarkdownEditorRoot()) {
			const inTable = this.view.dom.closest(".table-cell-wrapper, .cm-table-widget") !== null;
			new Notice(inTable
				? tl("Handwriting: click outside the table to paste ink.")
				: tl("Handwriting: click in the note to paste ink."));
			return 0;
		}
		if (!canTakeNoteInk(path) || inlineInk.isDuplicateLocked(path)) return 0;
		const fresh = origin && !inlineInk.byPath.has(path);
		const inBlock = pasteIntoBlock(this, (pageId) => pasteInk(pageId, inlineInk.fontRefPx(path), pageId));
		if (inBlock !== null) return inBlock;
		const strokes = pasteInk(path, inlineInk.fontRefPx(path));
		if (strokes.length === 0) return 0;
		this.anchorNewInk(path, strokes);
		if (fresh && origin && !this.penBlock && !this.blockSelectionTag && !inlineInk.byPath.has(path)) {
			inlineInk.applyAddLive(path, strokes);
			const rec = inlineInk.byPath.get(path)!;
			const history = rec.historyIdentity, generation = rec.mutationGeneration;
			const accepted = strokes.slice();
			let used = false;
			inlineInk.save(path, {
				take(at) {
					if (used || at !== path) return;
					used = true;
					return { former: origin.former, file: origin.file, current: () => inlineInk.byPath.get(path) === rec &&
						rec.historyIdentity === history && rec.mutationGeneration === generation &&
						rec.strokes.length === accepted.length && rec.localStrokeIds.size === accepted.length &&
						accepted.every((s, i) => rec.strokes[i] === s && rec.localStrokeIds.has(s.id)) };
				},
			});
		} else {
			inlineInk.applyAdd(path, strokes);
			inlineInk.save(path);
		}
		inkWritten(this, path, strokes);
		this.dispatchInk({ type: "add", path, strokes });
		this.scheduleRepaint();
		this.repaintPath(path);
		this.selection.selectExactly(strokes.map((st) => st.id));
		this.redrawSelectionUI();
		if (diagnosticsEnabled()) traceLasso(this, inlineInk, `write paste: ${strokes.length} strokes, ${boxNote(this.selectionBounds())}`);
		this.updateExtent(true);
		this.syncCamera();
		const cam = this.camera.snapshot;
		const scroller = this.view.scrollDOM;
		const viewW = scroller.clientWidth;
		const viewH = scroller.clientHeight;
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

	function deleteSelectedInk(this: InkOverlayPlugin): DeleteSelectionOutcome {
		const inBlock = deleteBlockSelection(this);
		if (inBlock) return inBlock;
		this.commitLiveDrag();
		const path = this.filePath();
		const ids = [...this.selection.strokeIds];
		const selectedImages = this.selection.imageIds ?? [];
		const n = ids.length + selectedImages.length;
		const box = diagnosticsEnabled() && n > 0 ? this.selectionBounds() : null;
		if (!path) {
			if (n === 0) return { kind: "empty" };
			console.error("[handwriting] lasso delete with no resolvable path", { path: null, strokeIds: ids });
			return { kind: "unmatched", count: n };
		}
		const list = inlineInk.attachments(path);
		if (selectedImages.length || (ids.length && ties(list).some(t => isRide(t) && t.strokeIds.some(id => ids.includes(id))))) {
			const before = inlineInk.images(path).filter(i => this.selection.hasImage(i.id));
			if (before.length !== selectedImages.length || (ids.length && !inlineInk.holdsAll(path, ids))) {
				return { kind: "unmatched", count: n };
			}
			const change: ImageChange = { before, after: [] };
			if (before.length && list.length) {
				this.lineAnchors.follow.setList(list);
				carryRides(list, change, ids, this.lineAnchors.follow);
			}
			if (ids.length) {
				const next = change.ties ? withTies(list, change.ties) : list;
				if (!next) return { kind: "unmatched", count: n };
				change.ties = changedTies(list, withoutRiders(next, ids), inlineInk.images(path));
			}
			if (!applyImageChange(inlineInk.record(path), change)) return { kind: "unmatched", count: n };
			if (change.ties && before.length) {
				const follow = this.lineAnchors.follow;
				change.ties.before = change.ties.before.map(a => stampTie(a, follow.groupOffset(a.id)));
				follow.setList(inlineInk.attachments(path));
			}
			const step = imageOp(path, change);
			if (ids.length) {
				const removed = inlineInk.takeLive(path, ids);
				step.removed = removed.map(r => r.stroke);
				step.removedAt = removed.map(r => r.index);
			}
			inlineInk.save(path);
			this.selection.clear();
			this.redrawSelectionUI();
			this.dispatchInk(step);
			this.scheduleRepaint();
			this.repaintPath(path);
			return { kind: "deleted", count: n };
		}
		const op = removeSelectedInlineStrokes(inlineInk, path, ids);
		if (!op && n > 0) {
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

	function tintedWordNow(o: InkOverlayPlugin): { path: string; from: number; to: number; records: AttachmentRecord[]; strokes: InkStroke[] } | null {
		const t = tintOf(o), path = o.filePath(), sel = o.view.state.selection;
		if (!t || !path || t.path !== path || sel.ranges.length !== 1 || sel.main.from !== t.from || sel.main.to !== t.to) return null;
		const list = inlineInk.attachments(path), records: AttachmentRecord[] = [], follow = o.lineAnchors.follow;
		for (const id of tintStillOn(t, list, (id) => follow.followsText(id))) {
			const a = list.find((r) => r.id === id);
			if (!a || isOpaqueAttachment(a)) return null;
			records.push(a);
		}
		const want = new Set(records.flatMap((r) => r.strokeIds));
		const strokes = inlineInk.strokes(path).filter((s) => want.has(s.id));
		return strokes.length > 0 ? { path, from: t.from, to: t.to, records, strokes } : null;
	}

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

	function deleteTintedWord(this: InkOverlayPlugin, forward: boolean): boolean {
		const w = takesWordEdits(this) ? tintedWordNow(this) : null;
		return !!w && takeTintedWord(this, w, forward ? "delete.forward" : "delete.backward");
	}

	function takesWordEdits(o: InkOverlayPlugin): boolean {
		return !!o.container && o.ownsMarkdownEditorRoot();
	}

	function cutTintedWord(this: InkOverlayPlugin, data: DataTransfer | null): boolean {
		const w = data && takesWordEdits(this) ? tintedWordNow(this) : null;
		if (!w || !data) return false;
		const text = this.view.state.sliceDoc(w.from, w.to), fontRefPx = inlineInk.fontRefPx(w.path);
		copyInk(w.strokes, w.path, fontRefPx);
		if (!keepCutOnDevice()) {
			data.clearData();
			data.setData("text/plain", text);
			return true;
		}
		if (!takeTintedWord(this, w, "delete.cut")) return false;
		const tie = newId("cut");
		data.clearData();
		data.setData("text/plain", text);
		data.setData(WORD_CUT_TYPE, tie);
		keepWordCut({ text, tie, marker: inkClipboardMarker(), from: w.from, records: w.records, strokes: w.strokes, fontRefPx, minted: [] });
		return true;
	}

	function pasteCutWord(this: InkOverlayPlugin, data: DataTransfer | null): boolean {
		const text = data?.getData("text/plain") ?? "", tie = data?.getData(WORD_CUT_TYPE) ?? "";
		const path = this.filePath(), sel = this.view.state.selection;
		if (!text || !path || sel.ranges.length !== 1 || !takesWordEdits(this)) return false;
		const c = wordCutFor(text, tie, inkClipboardMarker(), new Set(inlineInk.recordIds(path)));
		if (!c) return false;
		const { from, to } = sel.main, doc = this.view.state.doc;
		const after = doc.sliceString(0, from) + text + doc.sliceString(to);
		const ids = new Map(c.strokes.map((s) => [s.id, newStrokeId()] as const));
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
