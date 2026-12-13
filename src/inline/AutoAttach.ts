// Automatic ink attaching: strokes lifted near text gather into a piece, and the piece attaches by lasso Attach's own pick.
import { Transaction } from "@codemirror/state";
import type { BBox, InkStroke } from "../ink/Stroke";
import type { Point2 } from "../ink/Smoothing";
import { unionBounds } from "../objects/Selection";
import { setAttachTarget } from "./AttachDecoration";
import type { InkOverlayPlugin } from "./InkOverlay";
import { attachmentMembership, isOpaqueAttachment } from "./InkAttachments";
import { inlineInk } from "./InkOverlayRegistry";
import { getInlineLassoMode } from "./InkOverlayToolState";
import { strokeById } from "./LineAnchor";

/** T: a stroke starting this long or less after the last lift joins the open piece; this long with no pen down closes it. */
export const AUTO_ATTACH_PAUSE_MS = 2000;
/** D: a stroke starting this many editor lines or less from the piece's box joins it. */
export const AUTO_ATTACH_REACH_LINES = 1;
/** How long the attached words stay lit. */
export const AUTO_ATTACH_LIGHT_MS = 1000;

/** The input that closes an open piece at once, caught before the page acts on it. */
const INPUTS = ["pointerdown", "keydown", "beforeinput"] as const;
/** Keys that type nothing on their own. */
function typesNothing(key: string): boolean {
	switch (key) {
		case "Shift":
		case "Control":
		case "Alt":
		case "AltGraph":
		case "Meta":
		case "CapsLock":
		case "Fn":
			return true;
		default:
			return false;
	}
}

/** One overlay's open piece: its note, strokes, box, last lift, close timer and input listener. */
interface Piece {
	path: string;
	ids: string[];
	box: BBox;
	lift: number;
	timer: number;
	doc: Pick<Document, "removeEventListener">;
	input: (ev: Event) => void;
}

let on = false;
const pieces = new Map<InkOverlayPlugin, Piece>();

/** The setting, applied at load and at each toggle; turning it off leaves every open piece loose. */
export function setAutoAttach(next: boolean): void {
	on = next;
	if (!next) for (const o of [...pieces.keys()]) drop(o);
}

/** Whether automatic attaching is on. */
export function autoAttachOn(): boolean {
	return on;
}

/** Link icons hide while the setting is on, and show with the lasso on. */
export function autoAttachHidesIcons(): boolean {
	return on && !getInlineLassoMode();
}

/** At each pen lift that added ink to the note: the strokes join the open piece, or close it and open their own. */
export function autoAttachLifted(o: InkOverlayPlugin, path: string, strokes: readonly InkStroke[]): void {
	if (!on || strokes.length === 0) return;
	const first = strokes[0]!.points[0], box = unionBounds(strokes.map((s) => s.bbox));
	if (!first || !box) return;
	// A stroke's createdAt is its lift, and its points' times count from its pen-down.
	const start = Math.min(...strokes.map((s) => s.createdAt - (s.points.at(-1)?.t ?? 0)));
	const lift = Math.max(...strokes.map((s) => s.createdAt));
	const ids = strokes.map((s) => s.id);
	const open = pieces.get(o);
	if (open && open.path === path && start - open.lift <= AUTO_ATTACH_PAUSE_MS && distance(open.box, first) <= reach(o)) {
		open.ids.push(...ids);
		open.box = unionBounds([open.box, box])!;
		open.lift = Math.max(open.lift, lift);
		window.clearTimeout(open.timer);
		open.timer = arm(o);
		return;
	}
	if (open) close(o, false);
	const doc = o.view.dom.ownerDocument;
	const input = (ev: Event) => {
		if (o.destroyed || closes(o, ev)) close(o, true, ev);
	};
	for (const type of INPUTS) doc.addEventListener(type, input, true);
	pieces.set(o, { path, ids, box, lift, timer: arm(o), doc, input });
}

/** D in world units on this overlay. */
function reach(o: InkOverlayPlugin): number {
	const px = o.view.scaleY * o.fontZoom;
	return px > 0 ? (AUTO_ATTACH_REACH_LINES * o.view.defaultLineHeight) / px : 0;
}

/** How far point `p` lies outside `box`, zero inside it. */
function distance(box: BBox, p: Point2): number {
	const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.width)), dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.height));
	return Math.hypot(dx, dy);
}

/** T from now: the piece closes, unless a stroke is being drawn on a pane still open, which decides at its own lift. */
function arm(o: InkOverlayPlugin): number {
	return window.setTimeout(() => {
		const p = pieces.get(o);
		if (!p) return;
		if (!o.destroyed && o.builder !== null) p.timer = arm(o);
		else close(o, false);
	}, AUTO_ATTACH_PAUSE_MS);
}

/** Typing, a hotkey, or a press off the writing surface (the toolbar, the file list, a tab) closes the piece. */
function closes(o: InkOverlayPlugin, ev: Event): boolean {
	if (ev.type === "keydown") return !typesNothing((ev as KeyboardEvent).key);
	if (ev.type === "pointerdown") return !o.view.scrollDOM.contains(ev.target as Node | null);
	return true;
}

/** The piece closed: attached now (`now`, before the input `ev` that closed it lands), in the next measure, or at a held zoom's end; loose if it cannot be, or its pane closed. */
function close(o: InkOverlayPlugin, now: boolean, ev?: Event): void {
	const p = pieces.get(o);
	if (!p) return;
	drop(o);
	// A pause ending under a held zoom attaches at the hold's end; a piece an input closed stays loose.
	if (!now && on && !o.destroyed && o.pinchHeld()) o.keepTillHoldEnds(`auto ${p.ids[0]}`, () => attachPiece(o, p, false, undefined, true));
	else attachPiece(o, p, now, ev);
}

/** The closed piece handed to lasso Attach's pick, unless the setting, the pane, the note or a held zoom refuses; `kept`: at a held zoom's end, no input to wait for, it lights at once. */
function attachPiece(o: InkOverlayPlugin, p: Piece, now: boolean, ev?: Event, kept = false): void {
	if (!on || o.destroyed || o.filePath() !== p.path || o.pinchHeld()) return;
	// Loose ink only: a piece with any stroke attached by hand since it opened stays as the user left it.
	const members = attachmentMembership(inlineInk.attachments(p.path));
	if (p.ids.some((id) => members.has(id))) return;
	const lit = () => light(o, p.path, p.ids);
	o.attachInBox(p.ids, shownBox(o, p.path, p.ids), { now, attached: () => (kept ? lit() : landed(o, ev, lit)) });
}

/** A press lands at its release. */
const RELEASES = ["pointerup", "pointercancel"] as const;

/** `then` in the first frame after the input that closed the piece has landed (an undo key has taken its stroke by then). */
function landed(o: InkOverlayPlugin, ev: Event | undefined, then: () => void): void {
	const win = o.winRef;
	if (ev?.type !== "pointerdown") {
		win.requestAnimationFrame(then);
		return;
	}
	const doc = o.view.dom.ownerDocument;
	const up = () => {
		for (const type of RELEASES) doc.removeEventListener(type, up, true);
		win.requestAnimationFrame(then);
	};
	for (const type of RELEASES) doc.addEventListener(type, up, true);
}

/** The piece forgotten: its timer and listener gone. */
function drop(o: InkOverlayPlugin): void {
	const p = pieces.get(o);
	if (!p) return;
	pieces.delete(o);
	window.clearTimeout(p.timer);
	for (const type of INPUTS) p.doc.removeEventListener(type, p.input, true);
}

/** The box lasso Attach reads for these strokes: each one where this surface shows it. */
function shownBox(o: InkOverlayPlugin, path: string, ids: readonly string[]): BBox | null {
	const list = inlineInk.strokes(path), boxes: BBox[] = [];
	for (const id of ids) {
		const s = strokeById(list, id), shown = s ? o.lineAnchors.shownOne(s) : null;
		if (shown) boxes.push(shown.bbox);
	}
	return unionBounds(boxes);
}

/** The attached words lit for AUTO_ATTACH_LIGHT_MS while a stroke of the piece is in the note shown, unless a selection's mark has taken the text since. */
function light(o: InkOverlayPlugin, path: string, ids: readonly string[]): void {
	const view = o.view;
	if (o.destroyed || !view.dom.isConnected || o.filePath() !== path) return;
	const here = new Set(inlineInk.strokes(path).map((s) => s.id));
	if (!ids.some((id) => here.has(id))) return;
	// The group's words where the note has them now: an edit since the attach has moved its target.
	const list = inlineInk.attachments(path), members = attachmentMembership(list);
	const gid = ids.map((id) => members.get(id)).find((g) => g !== undefined);
	const g = list.find((a) => a.id === gid);
	if (!g || isOpaqueAttachment(g)) return;
	view.dispatch({ effects: setAttachTarget.of({ from: g.target.from, to: g.target.to }), annotations: Transaction.addToHistory.of(false) });
	window.setTimeout(() => {
		if (view.dom.isConnected && o.selection.isEmpty) view.dispatch({ effects: setAttachTarget.of(null), annotations: Transaction.addToHistory.of(false) });
	}, AUTO_ATTACH_LIGHT_MS);
}
