import { Prec, StateEffect, StateField, type EditorSelection, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { armWordPick, keepTintShown, setTint, takeWordPick, tintOf, tintStillOn, tintedIds, wordGroups, type WordTint } from "./AttachSelection";
import type { BBox, InkStroke } from "../ink/Stroke";
import type { CameraState } from "../camera/coordinates";
import { drawNoteLink } from "./LinkSymbol";
import { isOpaqueAttachment, targetsNote, type AttachmentData } from "./InkAttachments";
import { Notice, editorInfoField } from "obsidian";
import { drawPin, drawTagPill, PIN_HEAD_PX, PIN_LIFT_PX } from "../ink/TailRenderer";

export { PIN_HEAD_PX, PIN_LIFT_PX };
import type { Point2 } from "../ink/Smoothing";
import { HANDLE_TOUCH_PX, type HandleInput } from "./LassoTransform";
import { tl } from "../i18n/tl";
import { themeRepaints } from "./AttachThemeEpoch";
import { autoAttachHidesIcons } from "./AutoAttach";
import { inlineInk, instances } from "./InkOverlayRegistry";
import { pinsOf, shownImages, textTie, tie } from "../images/NoteImageFollow";

export const ATTACH_STRINGS = {
	button: tl("Attach"),
	detach: tl("Detach"),
	attached: tl("Attached"),
	needs: tl("Drag the pin to the text"),
	noText: tl("No text under the ink"),
} as const;

export interface ChipState {
	attach: boolean;
	detach: boolean;
	groupIds: string[];
}

export function chipState(memberMap: ReadonlyMap<string, string>, ids: readonly string[]): ChipState {
	const groupIds: string[] = [];
	let allMembers = true;
	for (const id of ids) {
		const g = memberMap.get(id);
		if (g === undefined) { allMembers = false; continue; }
		if (!groupIds.includes(g)) groupIds.push(g);
	}
	return {
		attach: ids.length > 0,
		detach: groupIds.length > 1 || (groupIds.length === 1 && allMembers),
		groupIds,
	};
}

export function attachButtonAttached(chips: ChipState): boolean {
	return chips.detach && chips.groupIds.length < 2;
}

export interface GroupBox {
	noteLink?: true;
	id: string;
	box: BBox;
	needs: boolean;
	opaque?: true;
}

type Offset = { dx: number; dy: number } | null;

const storedUnions = new WeakMap<object, Map<string, BBox | null>>();

function unionOf(strokes: readonly InkStroke[]): BBox | null {
	let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
	for (const s of strokes) {
		const b = s.bbox;
		if (b.x < x) x = b.x;
		if (b.y < y) y = b.y;
		if (b.x + b.width > right) right = b.x + b.width;
		if (b.y + b.height > bottom) bottom = b.y + b.height;
	}
	return right >= x && bottom >= y ? { x, y, width: right - x, height: bottom - y } : null;
}

function pictureTie(a: AttachmentData): boolean {
	return isOpaqueAttachment(a) && tie(a) !== undefined;
}

export function groupBoxes(
	list: readonly AttachmentData[],
	members: ReadonlyMap<string, readonly InkStroke[]>,
	offsetOf: (id: string) => Offset,
	followsText: (id: string) => boolean,
	strokeById: (id: string) => InkStroke | undefined,
): GroupBox[] {
	if (list.length === 0) return [];
	let stored = storedUnions.get(members);
	if (!stored) storedUnions.set(members, (stored = new Map<string, BBox | null>()));
	const kept = stored;
	const storedOf = (id: string): BBox | null | undefined => {
		if (kept.has(id)) return kept.get(id);
		const ms = members.get(id), u = ms ? unionOf(ms) : null;
		kept.set(id, u);
		return u;
	};
	const out: GroupBox[] = [];
	for (const a of list) {
		if (isOpaqueAttachment(a)) {
			if (pictureTie(a)) continue;
			const raw = a.raw["strokeIds"];
			if (!Array.isArray(raw)) continue;
			const ms = raw.flatMap((id) => {
				const s = typeof id === "string" ? strokeById(id) : undefined;
				return s ? [s] : [];
			});
			const u = unionOf(ms);
			if (u) out.push({ id: a.id, box: u, needs: true, opaque: true });
			continue;
		}
		const b = storedOf(a.id), o = offsetOf(a.id);
		if (!b || !o) continue;
		const box = o.dx === 0 && o.dy === 0 ? b : { x: b.x + o.dx, y: b.y + o.dy, width: b.width, height: b.height };
		out.push({ id: a.id, box, needs: !followsText(a.id), ...(targetsNote(a) ? { noteLink: true as const } : {}) });
	}
	return out;
}

export interface AttachMark {
	noteLink?: true;
	id: string;
	box: BBox;
	kind: "needs" | "icon" | "tint";
	opaque?: true;
}

export function attachMarks(boxes: readonly GroupBox[], selectedGroupIds: readonly string[], tinted: readonly string[] = []): AttachMark[] {
	const out: AttachMark[] = [];
	for (const g of boxes) {
		if (g.needs) out.push({ id: g.id, box: g.box, kind: "needs", ...(g.opaque ? { opaque: true as const } : {}) });
		else {
			if (tinted.includes(g.id)) out.push({ id: g.id, box: g.box, kind: "tint" });
			if (!selectedGroupIds.includes(g.id)) out.push({ id: g.id, box: g.box, kind: "icon", ...(g.noteLink ? { noteLink: true as const } : {}) });
		}
	}
	return out;
}

function shownMarks(marks: AttachMark[]): AttachMark[] {
	return autoAttachHidesIcons() ? marks.filter((m) => m.kind !== "icon") : marks;
}

const TINT_PAD_PX = 2;

function tintRect(box: BBox, zoom: number, cssScale: number): BBox {
	const k = TINT_PAD_PX / (zoom * cssScale);
	return { x: box.x - k, y: box.y - k, width: box.width + 2 * k, height: box.height + 2 * k };
}

function drawTint(ctx: CanvasRenderingContext2D, cam: CameraState, box: BBox, color: string, cssScale: number): void {
	const r = tintRect(box, cam.zoom, cssScale);
	ctx.save();
	ctx.fillStyle = color;
	if (String(ctx.fillStyle).startsWith("#")) ctx.globalAlpha = 0.33;
	ctx.fillRect((r.x - cam.x) * cam.zoom, (r.y - cam.y) * cam.zoom, r.width * cam.zoom, r.height * cam.zoom);
	ctx.restore();
}

export const LINK_ICON_PX = 12;
export const LINK_ICON_DRAW_PX = 9;
export const LINK_ICON_GAP_PX = 3;
export const LINK_ICON_TOUCH_PAD_PX = 8;

export function linkIconRect(box: BBox, zoom: number, cssScale: number): BBox {
	const k = 1 / (zoom * cssScale), off = (LINK_ICON_GAP_PX + LINK_ICON_PX) * k;
	return { x: box.x - off, y: box.y - off, width: LINK_ICON_PX * k, height: LINK_ICON_PX * k };
}

export function drawLinkIcon(ctx: CanvasRenderingContext2D, cam: CameraState, box: BBox, color: string, cssScale: number, noteLink = false): void {
	const c = -(LINK_ICON_GAP_PX + LINK_ICON_PX / 2), s = LINK_ICON_DRAW_PX / 12;
	ctx.save();
	ctx.translate((box.x - cam.x) * cam.zoom, (box.y - cam.y) * cam.zoom);
	ctx.scale(1 / cssScale, 1 / cssScale);
	ctx.setLineDash([]);
	ctx.strokeStyle = color;
	if (!noteLink || !drawNoteLink(ctx, c, c, LINK_ICON_DRAW_PX, 24 / LINK_ICON_DRAW_PX)) {
		ctx.lineWidth = 1.5;
		for (const dx of [-2.5 * s, 2.5 * s]) {
			ctx.beginPath();
			ctx.arc(c + dx, c, 3.25 * s, 0, Math.PI * 2);
			ctx.stroke();
		}
	}
	ctx.restore();
}

export interface ChromeLabel {
	box: BBox;
	text: string;
	needs: boolean;
}

export interface AttachChrome {
	outlines: BBox[];
	labels: ChromeLabel[];
	pins?: AttachPin[];
}

export interface AttachPin {
	id: string;
	at: Point2;
	held: boolean;
}

export const PIN_POINTER_PX = 20;
const PIN_HELD_DX_PX = 14, PIN_HELD_DY_PX = 8;

export function pinHead(at: Point2, zoom: number, cssScale: number): Point2 {
	return { x: at.x, y: at.y - PIN_LIFT_PX / (zoom * cssScale) };
}

export function draggedPinPoint(press: { at: Point2; from: Point2; last: Point2 }): Point2 {
	return { x: press.at.x + (press.last.x - press.from.x), y: press.at.y + (press.last.y - press.from.y) };
}

export function hitPin(at: Point2, zoom: number, w: Point2, input: HandleInput, cssScale: number): boolean {
	const half = (input === "touch" ? HANDLE_TOUCH_PX : PIN_POINTER_PX) / 2 / (zoom * cssScale), h = pinHead(at, zoom, cssScale);
	return Math.abs(w.x - h.x) <= half && Math.abs(w.y - h.y) <= half;
}

function heldPinPoint(box: BBox, zoom: number, cssScale: number): Point2 {
	const k = 1 / (zoom * cssScale);
	return { x: box.x - PIN_HELD_DX_PX * k, y: box.y - PIN_HELD_DY_PX * k };
}

function pinRect(at: Point2, zoom: number, cssScale: number): BBox {
	const k = 1 / (zoom * cssScale), r = PIN_HEAD_PX / 2 + 1;
	return { x: at.x - r * k, y: at.y - (PIN_LIFT_PX + r) * k, width: 2 * r * k, height: (PIN_LIFT_PX + r + 1) * k };
}

export const NO_CHROME: AttachChrome = { outlines: [], labels: [] };

export function attachChrome(boxes: readonly GroupBox[], selectedGroupIds: readonly string[]): AttachChrome {
	if (boxes.length === 0) return NO_CHROME;
	const outlines: BBox[] = [], labels: ChromeLabel[] = [];
	const selected = boxes.filter((g) => selectedGroupIds.includes(g.id));
	for (const g of selected) outlines.push(g.box);
	if (selected.length === 1 && !selected[0]!.needs) {
		const g = selected[0]!;
		labels.push({ box: g.box, text: ATTACH_STRINGS.attached, needs: false });
	}
	for (const g of boxes) if (g.needs) labels.push({ box: g.box, text: ATTACH_STRINGS.needs, needs: true });
	if (outlines.length === 0 && labels.length === 0) return NO_CHROME;
	return { outlines, labels };
}

export function groupAt(boxes: readonly GroupBox[], ids: readonly string[], x: number, y: number, pad: number): string | null {
	let best: GroupBox | null = null, bestArea = Infinity;
	for (const g of boxes) {
		if (!ids.includes(g.id)) continue;
		const b = g.box;
		if (x < b.x - pad || x > b.x + b.width + pad || y < b.y - pad || y > b.y + b.height + pad) continue;
		const area = b.width * b.height;
		if (area < bestArea) { best = g; bestArea = area; }
	}
	return best?.id ?? null;
}

export interface ChromeTail {
	drawSelectionBox(cam: CameraState, box: BBox, color: string): void;
	drawGroupTag(cam: CameraState, box: BBox, label: string, color: string, background: string, cssScale: number): void;
	drawAttachPin(cam: CameraState, at: Point2, color: string, background: string, cssScale: number): void;
}

export interface ChromeColours {
	text: string;
	needs: string;
	background: string;
	muted: string;
	selection?: string;
}

const TINT_FALLBACK = "#409fff40";

export function themeColours(el: Element | null): ChromeColours {
	const fallback = { text: "#dcddde", needs: "#fb464c", background: "#1e1e1e", muted: "#999999", selection: TINT_FALLBACK };
	if (!el || typeof getComputedStyle !== "function") return fallback;
	const css = getComputedStyle(el), v = (name: string, or: string) => css.getPropertyValue(name).trim() || or;
	return {
		text: v("--text-normal", fallback.text),
		needs: v("--text-error", fallback.needs),
		background: v("--background-primary", fallback.background),
		muted: v("--text-muted", fallback.muted),
		selection: v("--text-selection", fallback.selection),
	};
}

export function drawAttachChrome(tail: ChromeTail, cam: CameraState, chrome: AttachChrome, outline: string, colours: ChromeColours, cssScale: number): void {
	for (const box of chrome.outlines) tail.drawSelectionBox(cam, box, outline);
	for (const l of chrome.labels) tail.drawGroupTag(cam, l.box, l.text, l.needs ? colours.needs : colours.text, colours.background, cssScale);
	for (const p of chrome.pins ?? []) tail.drawAttachPin(cam, p.at, outline, colours.background, cssScale);
}

type TargetSpan = { from: number; to: number };

const mapSpan = (v: TargetSpan, changes: { mapPos(pos: number, assoc?: number): number }): TargetSpan => ({ from: changes.mapPos(v.from, 1), to: changes.mapPos(v.to, -1) });

const isSpanList = (v: TargetSpan | readonly TargetSpan[]): v is readonly TargetSpan[] => Array.isArray(v);

export const setAttachTarget = StateEffect.define<TargetSpan | readonly TargetSpan[] | null>({
	map: (v, changes) => (v === null ? null : isSpanList(v) ? v.map((s) => mapSpan(s, changes)) : mapSpan(v, changes)),
});

const targetMark = Decoration.mark({ class: "hw-attach-target" });

export const attachTargetField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(deco, tr) {
		deco = deco.map(tr.changes);
		for (const e of tr.effects) {
			if (!e.is(setAttachTarget)) continue;
			const v = e.value, len = tr.state.doc.length;
			const spans: readonly TargetSpan[] = v === null ? [] : isSpanList(v) ? v : [v];
			const ranges = spans.filter((s) => s.to > s.from && s.from >= 0 && s.to <= len).map((s) => targetMark.range(s.from, s.to));
			deco = ranges.length > 0 ? Decoration.set(ranges, true) : Decoration.none;
		}
		return deco;
	},
	provide: (f) => EditorView.decorations.from(f),
});

interface WordEdits {
	deleteTintedWord?(forward: boolean): boolean;
	cutTintedWord?(data: DataTransfer | null): boolean;
	pasteCutWord?(data: DataTransfer | null): boolean;
}

function overlayOf(view: EditorView): (ChromeOverlay & WordEdits) | null {
	let held: (ChromeOverlay & WordEdits) | null = null;
	for (const o of instances) if (o.view === view) held = o;
	return held;
}

export function armWordTint(o: ChromeOverlay & WordEdits, on: boolean): void {
	armWordPick(o, on);
}

function tintChanged(o: ChromeOverlay): void {
	const k = overlayKept.get(o) ?? (overlayKept.set(o, {}), overlayKept.get(o)!);
	k.tagsStale = true;
	o.scheduleRepaint("partial");
}

function pickTint(o: ChromeOverlay, sel: EditorSelection): WordTint | null {
	const path = o.filePath(), main = sel.main, follow = o.lineAnchors.follow;
	if (!path || sel.ranges.length !== 1 || main.empty) return null;
	const ids = wordGroups(follow.attachments ?? [], main.from, main.to, (id) => follow.followsText(id));
	return ids.length > 0 ? { path, from: main.from, to: main.to, ids } : null;
}

const wordTintPlugin = ViewPlugin.fromClass(
	class {
		constructor(readonly view: EditorView) {}
		update(u: ViewUpdate): void {
			const o = overlayOf(u.view);
			if (!o) return;
			const t = tintOf(o);
			let next = t && (u.docChanged || o.filePath() !== t.path) ? null : t;
			if (u.selectionSet) {
				const sel = u.state.selection, main = sel.main;
				if (takeWordPick(o)) next = pickTint(o, sel);
				else if (next && (sel.ranges.length !== 1 || main.from !== next.from || main.to !== next.to)) next = null;
			}
			if (next !== t && setTint(o, next)) tintChanged(o);
			const f = o.lineAnchors.follow;
			if (next && keepTintShown(o, tintStillOn(next, f.attachments ?? [], (id) => f.followsText(id)))) tintChanged(o);
		}
	},
	{
		eventObservers: {
			keydown(event, view) {
				if (event.key !== "Escape") return;
				const o = overlayOf(view);
				if (o && setTint(o, null)) tintChanged(o);
			},
			mouseup(_event, view) {
				const o = overlayOf(view);
				if (o) takeWordPick(o);
			},
		},
	},
);

function vimOn(view: EditorView): boolean {
	const app = view.state.field(editorInfoField, false)?.app as { vault?: { getConfig?(key: string): unknown } } | undefined;
	return app?.vault?.getConfig?.("vimMode") === true;
}

const wordEditHandlers = Prec.highest(EditorView.domEventHandlers({
	keydown(event, view) {
		if ((event.key !== "Backspace" && event.key !== "Delete") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
		if (vimOn(view)) return false;
		if (!overlayOf(view)?.deleteTintedWord?.(event.key === "Delete")) return false;
		event.preventDefault();
		return true;
	},
	cut(event, view) {
		if (!overlayOf(view)?.cutTintedWord?.(event.clipboardData)) return false;
		event.preventDefault();
		return true;
	},
	paste(event, view) {
		if (!overlayOf(view)?.pasteCutWord?.(event.clipboardData)) return false;
		event.preventDefault();
		return true;
	},
}));

export function attachTargetExtension(): Extension {
	return [attachTargetField, wordTintPlugin, wordEditHandlers];
}

import { imageChips } from "../images/NoteImageAttach";

export interface AttachSurface {
	filePath(): string | null;
	readonly lineAnchors: {
		readonly follow: { setList(list: readonly AttachmentData[]): void; readonly memberMap: ReadonlyMap<string, string>; groupOffset?(id: string): Offset };
		shownOne?(stroke: InkStroke): InkStroke | null | undefined;
	};
	readonly selection: { readonly imageIds?: readonly string[]; readonly strokeIds: string[]; readonly revision: number; readonly isEmpty: boolean };
}

const keptChips = new WeakMap<object, { rev: number; map: ReadonlyMap<string, string>; state: ChipState }>();
const NO_CHIPS: ChipState = { attach: false, detach: false, groupIds: [] };

export function selectionChips(surface: AttachSurface, list: readonly AttachmentData[]): ChipState {
	const sel = surface.selection;
	const path = surface.filePath();
	if (sel.isEmpty || !path) return NO_CHIPS;
	const follow = surface.lineAnchors.follow;
	follow.setList(list);
	if (sel.imageIds?.length) {
		const reader = follow.groupOffset ? { groupOffset: (id: string) => follow.groupOffset!(id) } : undefined;
		const selected = shownImages(inlineInk.images(path), list, reader).filter(i => i.id && sel.imageIds!.includes(i.id));
		const byId = strokeByIdIn(inlineInk.strokes(path), inlineInk.generation(path));
		return imageChips(list, sel.imageIds, sel.strokeIds, { selected, shown: id => {
			const s = byId(id);
			return s && (surface.lineAnchors.shownOne?.(s) ?? s);
		} }) ?? NO_CHIPS;
	}
	const map = follow.memberMap, kept = keptChips.get(surface);
	if (kept && kept.rev === sel.revision && kept.map === map) return kept.state;
	const state = imageChips(list, sel.imageIds ?? [], sel.strokeIds) ?? chipState(map, sel.strokeIds);
	keptChips.set(surface, { rev: sel.revision, map, state });
	return state;
}

export interface ChromeOverlay extends AttachSurface {
	readonly lineAnchors: AttachSurface["lineAnchors"] & {
		readonly follow: AttachSurface["lineAnchors"]["follow"] & {
			groupOffset(id: string): Offset;
			followsText(id: string): boolean;
			readonly generation?: number;
			readonly attachments?: readonly AttachmentData[];
		};
		freeFor(path: string, src: readonly InkStroke[]): { members: ReadonlyMap<string, readonly InkStroke[]> };
	};
	readonly view: EditorView;
	readonly camera: { readonly snapshot: CameraState };
	readonly cssScale: number;
	readonly damage: { addRect(r: BBox): void };
	refreshStrip(): void;
	scheduleRepaint(kind: "partial"): void;
}

const overlayKept = new WeakMap<object, OverlayKept>();
interface OverlayKept {
	colours?: ChromeColours;
	coloursAt?: number;
	chips?: ChipState;
	target?: string;
	tags?: readonly AttachMark[];
	tagKey?: string;
	tagsStale?: boolean;
	held?: { ids: string; icons: string; list: readonly AttachmentData[]; strokes: readonly InkStroke[]; gen: number; fgen: number; rev: number; hide: boolean };
	painted?: { list: readonly AttachmentData[]; strokes: readonly InkStroke[]; gen: number; fgen: number; rev: number; hide: boolean; shows: readonly Show[] | null };
}
function keptColours(o: ChromeOverlay, kept: OverlayKept): ChromeColours {
	const at = themeRepaints();
	if (!kept.colours || kept.coloursAt !== at) {
		kept.colours = themeColours(o.view.dom);
		kept.coloursAt = at;
	}
	return kept.colours;
}
const idsOf = new WeakMap<readonly InkStroke[], { gen: number; map: Map<string, InkStroke> }>();

export function attachChromeOf(o: ChromeOverlay, list: readonly AttachmentData[], strokes: readonly InkStroke[], gen: number): AttachChrome {
	const path = o.filePath();
	if (!path) return NO_CHROME;
	if (list.length === 0) {
		if (overlayKept.get(o)?.chips) syncAfterRedraw(o, list, selectionChips(o, list));
		keepTags(o, []);
		return NO_CHROME;
	}
	const anchors = o.lineAnchors, follow = anchors.follow;
	follow.setList(list);
	const byId = strokeByIdIn(strokes, gen);
	const chips = selectionChips(o, list);
	const boxes = groupBoxes(list, anchors.freeFor(path, strokes).members, (id) => follow.groupOffset(id), (id) => follow.followsText(id), byId);
	syncAfterRedraw(o, list, chips);
	keepTags(o, shownMarks(attachMarks(boxes, chips.groupIds, tintedIds(o))));
	const chrome = attachChrome(boxes, chips.groupIds), pin = selectedPin(o, list, boxes, chips);
	return pin ? { ...chrome, pins: [pin] } : chrome;
}

function selectedPin(o: ChromeOverlay, list: readonly AttachmentData[], boxes: readonly GroupBox[], chips: ChipState): AttachPin | null {
	if (chips.groupIds.length !== 1) return null;
	const id = chips.groupIds[0]!, g = boxes.find((b) => b.id === id);
	if (!g || g.needs) return null;
	const a = list.find((x) => x.id === id), off = o.lineAnchors.follow.groupOffset(id);
	if (!a || isOpaqueAttachment(a) || !off) return null;
	return { id, at: { x: a.ref.x + off.dx, y: a.ref.y + off.dy }, held: false };
}

export function attachPinsOf(o: ChromeOverlay, list: readonly AttachmentData[], strokes: readonly InkStroke[], gen: number): AttachPin[] {
	const path = o.filePath();
	if (!path || list.length === 0) return [];
	const follow = o.lineAnchors.follow;
	follow.setList(list);
	const chips = selectionChips(o, list), zoom = o.camera.snapshot.zoom;
	const boxes = groupBoxes(list, o.lineAnchors.freeFor(path, strokes).members, (id) => follow.groupOffset(id), (id) => follow.followsText(id), strokeByIdIn(strokes, gen));
	const out: AttachPin[] = [];
	const sel = selectedPin(o, list, boxes, chips);
	if (sel) out.push(sel);
	for (const g of boxes) if (g.needs && !g.opaque) out.push({ id: g.id, at: heldPinPoint(g.box, zoom, o.cssScale), held: true });
	return out;
}

function strokeByIdIn(strokes: readonly InkStroke[], gen: number): (id: string) => InkStroke | undefined {
	return (id) => {
		let k = idsOf.get(strokes);
		if (!k || k.gen !== gen) idsOf.set(strokes, (k = { gen, map: new Map(strokes.map((s) => [s.id, s] as const)) }));
		return k.map.get(id);
	};
}

function isHeld(follow: ChromeOverlay["lineAnchors"]["follow"], a: AttachmentData): boolean {
	return isOpaqueAttachment(a) || !follow.followsText(a.id);
}

export function syncWithoutChrome(o: ChromeOverlay, list: readonly AttachmentData[], strokes: readonly InkStroke[], gen: number): void {
	if (!o.filePath()) return;
	const kept = overlayKept.get(o);
	if (list.length === 0 && !kept) return;
	if (list.length > 0 || kept?.chips) syncAfterRedraw(o, list, selectionChips(o, list));
	const k = overlayKept.get(o) ?? (overlayKept.set(o, {}), overlayKept.get(o)!);
	const follow = o.lineAnchors.follow;
	follow.setList(list);
	let ids = "", icons = "";
	for (const a of list) {
		if (pictureTie(a)) continue;
		if (isHeld(follow, a)) ids += a.id + ";";
		else icons += a.id + ";";
	}
	const h = k.held, fgen = follow.generation ?? 0, rev = o.selection.revision, hide = autoAttachHidesIcons();
	const sameMarks = !!h && h.ids === ids && h.icons === icons && h.list === list && h.fgen === fgen && h.rev === rev && h.hide === hide;
	if (sameMarks && h.strokes === strokes && h.gen === gen) return;
	k.held = { ids, icons, list, strokes, gen, fgen, rev, hide };
	if (ids === "" && icons === "" && !(k.tags && k.tags.length > 0)) return;
	k.tagsStale = true;
	if (!sameMarks || ids !== "") o.scheduleRepaint("partial");
}

export function staleTagsOnPaint(o: ChromeOverlay, list: readonly AttachmentData[], strokes: readonly InkStroke[], gen: number): void {
	const kept = overlayKept.get(o);
	if (list.length === 0 && !(kept?.tags && kept.tags.length > 0)) return;
	markCounts.checks++;
	const follow = o.lineAnchors.follow, fgen = follow.generation ?? 0, rev = o.selection.revision, seen = kept?.painted, hide = autoAttachHidesIcons();
	if (seen && seen.strokes === strokes && seen.gen === gen && seen.fgen === fgen && seen.rev === rev && seen.hide === hide) {
		if (seen.list === list) {
			markCounts.same++;
			return;
		}
		if (seen.shows && follow.attachments === list && sameShows(follow, list, seen.shows)) {
			seen.list = list;
			markCounts.listOnly++;
			return;
		}
	}
	const k = kept ?? (overlayKept.set(o, {}), overlayKept.get(o)!);
	k.painted = { list, strokes, gen, fgen, rev, hide, shows: follow.attachments === list ? showsOf(follow, list) : null };
	k.tagsStale = true;
	markCounts.stale++;
}

export const markCounts = { checks: 0, same: 0, listOnly: 0, stale: 0 };

type Show = string | boolean | number | AttachmentData | null;

function showsOf(follow: ChromeOverlay["lineAnchors"]["follow"], list: readonly AttachmentData[]): Show[] {
	const out: Show[] = [];
	for (const a of list) {
		if (pictureTie(a)) out.push(a.id, null, null, null);
		else if (isOpaqueAttachment(a)) out.push(a, null, null, null);
		else if (follow.followsText(a.id)) out.push(a.id, true, targetsNote(a), null);
		else out.push(a.id, false, a.shown?.dx ?? 0, a.shown?.dy ?? 0);
	}
	return out;
}

function sameShows(follow: ChromeOverlay["lineAnchors"]["follow"], list: readonly AttachmentData[], shows: readonly Show[]): boolean {
	if (shows.length !== 4 * list.length) return false;
	for (let i = 0; i < list.length; i++) {
		const a = list[i]!, j = 4 * i;
		if (isOpaqueAttachment(a)) {
			if (shows[j] !== (pictureTie(a) ? a.id : a) || shows[j + 1] !== null) return false;
			continue;
		}
		const follows = follow.followsText(a.id);
		if (shows[j] !== a.id || shows[j + 1] !== follows) return false;
		if (follows && shows[j + 2] !== targetsNote(a)) return false;
		if (!follows && (shows[j + 2] !== (a.shown?.dx ?? 0) || shows[j + 3] !== (a.shown?.dy ?? 0))) return false;
	}
	return true;
}

export function heldTagsStale(o: object): boolean {
	return overlayKept.get(o)?.tagsStale === true;
}

export function refreshHeldTags(o: ChromeOverlay, list: readonly AttachmentData[], strokes: readonly InkStroke[], gen: number, zoom: number, work: "all" | BBox[]): "all" | BBox[] {
	const kept = overlayKept.get(o), path = o.filePath();
	if (!kept?.tagsStale || !path) return work;
	kept.tagsStale = false;
	const follow = o.lineAnchors.follow;
	follow.setList(list);
	const tags = list.length === 0 ? [] : shownMarks(attachMarks(
		groupBoxes(list, o.lineAnchors.freeFor(path, strokes).members, (id) => follow.groupOffset(id), (id) => follow.followsText(id), strokeByIdIn(strokes, gen)),
		selectionChips(o, list).groupIds,
		tintedIds(o),
	));
	const key = marksKey(tags);
	if (key === (kept.tagKey ?? "")) return work;
	const old = kept.tags ?? [];
	kept.tags = tags;
	kept.tagKey = key;
	return work === "all" ? work : [...work, ...[...old, ...tags].map((m) => markRect(m, zoom, o.cssScale))];
}

function marksKey(marks: readonly AttachMark[]): string {
	return marks.map((m) => `${m.noteLink ? "link" : m.kind} ${m.id} ${m.box.x},${m.box.y}`).join(";");
}

function markRect(m: AttachMark, zoom: number, cssScale: number): BBox {
	if (m.kind === "tint") return tintRect(m.box, zoom, cssScale);
	if (m.kind === "needs") {
		const t = tagRect(m.box, zoom, cssScale);
		if (m.opaque) return t;
		const p = pinRect(heldPinPoint(m.box, zoom, cssScale), zoom, cssScale), x = Math.min(t.x, p.x), y = Math.min(t.y, p.y);
		return { x, y, width: Math.max(t.x + t.width, p.x + p.width) - x, height: Math.max(t.y + t.height, p.y + p.height) - y };
	}
	const r = linkIconRect(m.box, zoom, cssScale), k = 1 / (zoom * cssScale);
	return { x: r.x - k, y: r.y - k, width: r.width + 2 * k, height: r.height + 2 * k };
}

function tagRect(box: BBox, zoom: number, cssScale: number): BBox {
	const k = 1 / (zoom * cssScale);
	return { x: box.x - 7 * k, y: box.y - 25 * k, width: (ATTACH_STRINGS.needs.length * 9 + 16) * k, height: 20 * k };
}

function keepTags(o: ChromeOverlay, tags: readonly AttachMark[]): void {
	let kept = overlayKept.get(o);
	if (!kept) overlayKept.set(o, (kept = {}));
	const key = marksKey(tags);
	if (key === (kept.tagKey ?? "")) return;
	const zoom = o.camera.snapshot.zoom;
	for (const m of [...(kept.tags ?? []), ...tags]) o.damage.addRect(markRect(m, zoom, o.cssScale));
	kept.tags = tags;
	kept.tagKey = key;
	o.scheduleRepaint("partial");
}

export function paintHeldTags(o: ChromeOverlay, ctx: CanvasRenderingContext2D, cam: CameraState, work: "all" | readonly BBox[], viewW: number, viewH: number): void {
	const kept = overlayKept.get(o), tags = kept?.tags;
	if (!kept || !tags || tags.length === 0) return;
	const view = { x: cam.x, y: cam.y, width: viewW / cam.zoom, height: viewH / cam.zoom };
	const meets = (a: BBox, b: BBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
	const colours = keptColours(o, kept);
	for (const m of tags) {
		const r = markRect(m, cam.zoom, o.cssScale);
		if (!meets(r, view) || (work !== "all" && !work.some((w) => meets(r, w)))) continue;
		if (m.kind === "needs") {
			drawTagPill(ctx, cam, m.box, ATTACH_STRINGS.needs, colours.needs, colours.background, o.cssScale);
			if (!m.opaque) drawPin(ctx, cam, heldPinPoint(m.box, cam.zoom, o.cssScale), colours.needs, colours.background, o.cssScale);
		} else if (m.kind === "tint") drawTint(ctx, cam, m.box, colours.selection ?? TINT_FALLBACK, o.cssScale);
		else drawLinkIcon(ctx, cam, m.box, colours.muted, o.cssScale, m.noteLink);
	}
}

export const attachTapCounts = { scans: 0 };

function lineDistSq(s: InkStroke, x: number, y: number, r: number): number {
	const b = s.bbox;
	if (x < b.x - r || x > b.x + b.width + r || y < b.y - r || y > b.y + b.height + r) return Infinity;
	const pts = s.points;
	let best = Infinity;
	if (pts.length === 1) best = (pts[0]!.x - x) ** 2 + (pts[0]!.y - y) ** 2;
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!, c = pts[i]!, dx = c.x - a.x, dy = c.y - a.y, len = dx * dx + dy * dy;
		const t = len > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len)) : 0;
		const d = (a.x + dx * t - x) ** 2 + (a.y + dy * t - y) ** 2;
		if (d < best) best = d;
	}
	return best <= r * r ? best : Infinity;
}

export function iconAt(o: Pick<ChromeOverlay, "camera" | "cssScale">, x: number, y: number, pad: number): AttachMark | null {
	const marks = overlayKept.get(o)?.tags;
	if (!marks || marks.length === 0) return null;
	const zoom = o.camera.snapshot.zoom, k = pad / (zoom * o.cssScale);
	let icon: AttachMark | null = null, area = Infinity;
	for (const m of marks) {
		if (m.kind !== "icon") continue;
		const r = linkIconRect(m.box, zoom, o.cssScale);
		if (x < r.x - k || x > r.x + r.width + k || y < r.y - k || y > r.y + r.height + k) continue;
		const a = m.box.width * m.box.height;
		if (a < area) {
			icon = m;
			area = a;
		}
	}
	return icon;
}

export function attachedStrokeAtTap(o: ChromeOverlay, list: readonly AttachmentData[], strokes: readonly InkStroke[], x: number, y: number, reach: number): { id: string; link?: string } | null {
	const path = o.filePath();
	if (!path || list.length === 0) return null;
	attachTapCounts.scans++;
	const follow = o.lineAnchors.follow;
	follow.setList(list);
	const members = o.lineAnchors.freeFor(path, strokes).members;
	const byIcon = (m: AttachMark | null) => {
		const id = m && members.get(m.id)?.[0]?.id;
		return id ? { id, ...(m.noteLink ? { link: m.id } : {}) } : null;
	};
	const on = byIcon(iconAt(o, x, y, 0));
	if (on?.link) return on;
	let best: string | null = null, bestEdge = Infinity;
	for (const [id, ms] of members) {
		const off = follow.groupOffset(id);
		if (!off) continue;
		const px = x - off.dx, py = y - off.dy;
		for (const s of ms) {
			const d = lineDistSq(s, px, py, reach + s.width / 2);
			if (d === Infinity) continue;
			const edge = Math.sqrt(d) - s.width / 2;
			if (edge < bestEdge) {
				bestEdge = edge;
				best = s.id;
			}
		}
	}
	return best !== null ? { id: best } : byIcon(iconAt(o, x, y, LINK_ICON_TOUCH_PAD_PX));
}

function markedGroups(o: ChromeOverlay, list: readonly AttachmentData[], chips: ChipState): readonly string[] {
	const images = o.selection.imageIds;
	if (!images?.length) return chips.groupIds;
	const pins = pinsOf(list), members = o.lineAnchors.follow.memberMap, ids = new Set<string>();
	for (const image of images) {
		const pin = pins.get(image);
		if (pin) ids.add(pin.id);
	}
	for (const stroke of o.selection.strokeIds) {
		const g = members.get(stroke);
		if (g !== undefined) ids.add(g);
	}
	return [...ids];
}

function selectedTargets(o: ChromeOverlay, list: readonly AttachmentData[], groupIds: readonly string[]): TargetSpan[] {
	const spans: TargetSpan[] = [];
	for (const g of groupIds) {
		const r = list.find((x) => x.id === g), a = r && textTie(r);
		if (!a || !o.lineAnchors.follow.followsText(a.id)) continue;
		const { from, to } = a.target;
		if (!spans.some((s) => s.from === from && s.to === to)) spans.push({ from, to });
	}
	return spans.sort((p, q) => p.from - q.from || p.to - q.to);
}

function syncAfterRedraw(o: ChromeOverlay, list: readonly AttachmentData[], chips: ChipState): void {
	let kept = overlayKept.get(o);
	if (!kept) overlayKept.set(o, (kept = {}));
	const spans = selectedTargets(o, list, markedGroups(o, list, chips));
	const key = spans.map((s) => `${s.from}:${s.to}`).join(",");
	const chipsChanged = kept.chips !== undefined && (kept.chips.attach !== chips.attach || kept.chips.detach !== chips.detach);
	kept.chips = chips;
	if (key === (kept.target ?? "") && !chipsChanged) return;
	const markChanged = key !== (kept.target ?? "");
	kept.target = key;
	const view = o.view;
	const value = spans.length === 0 ? null : spans.length === 1 ? spans[0]! : spans;
	queueMicrotask(() => {
		if (chipsChanged) o.refreshStrip();
		if (markChanged && view.dom.isConnected) view.dispatch({ effects: setAttachTarget.of(value) });
	});
}

export function paintAttachChrome(o: ChromeOverlay, tail: ChromeTail, cam: CameraState, chrome: AttachChrome, outline: string, cssScale: number): void {
	if (chrome === NO_CHROME) return;
	let kept = overlayKept.get(o);
	if (!kept) overlayKept.set(o, (kept = {}));
	const colours = keptColours(o, kept);
	drawAttachChrome(tail, cam, chrome, outline, colours, cssScale);
}

export function narrowedTo(o: ChromeOverlay, list: readonly AttachmentData[], strokes: readonly InkStroke[], x: number, y: number, pad: number): string[] | null {
	const path = o.filePath();
	if (!path || list.length < 2) return null;
	const chips = selectionChips(o, list);
	if (chips.groupIds.length < 2) return null;
	const follow = o.lineAnchors.follow, members = o.lineAnchors.freeFor(path, strokes).members;
	const boxes = groupBoxes(list, members, (id) => follow.groupOffset(id), (id) => follow.followsText(id), () => undefined);
	const id = groupAt(boxes, chips.groupIds, x, y, pad);
	const ms = id === null ? undefined : members.get(id);
	return ms && ms.length > 0 ? ms.map((s) => s.id) : null;
}

export function overlayColours(o: ChromeOverlay): ChromeColours {
	let kept = overlayKept.get(o);
	if (!kept) overlayKept.set(o, (kept = {}));
	return keptColours(o, kept);
}

export interface AttachToggleSurface extends AttachSurface {
	attachSelected(): boolean;
	detachSelected(): boolean;
}

export function toggleAttach(o: AttachToggleSurface, list: readonly AttachmentData[]): "attached" | "detached" | null {
	const chips = selectionChips(o, list);
	if (attachButtonAttached(chips)) return o.detachSelected() ? "detached" : null;
	if (!chips.attach) return null;
	if (o.attachSelected()) return "attached";
	new Notice(ATTACH_STRINGS.noText);
	return null;
}
