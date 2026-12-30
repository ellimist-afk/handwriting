import { hasOwner } from "../images/NoteImageFollow";
import { automaticRides } from "../images/NoteImageAttach";
import { Transaction, type Text } from "@codemirror/state";
import { computeBBox, type BBox, type InkStroke } from "../ink/Stroke";
import type { Point2 } from "../ink/Smoothing";
import { unionBounds } from "../objects/Selection";
import { setAttachTarget } from "./AttachDecoration";
import type { InkOverlayPlugin } from "./InkOverlay";
import { attachmentMembership, isOpaqueAttachment, type AttachmentTarget } from "./InkAttachments";
import { inlineInk } from "./InkOverlayRegistry";
import { getInlineLassoMode } from "./InkOverlayToolState";
import { strokeById } from "./LineAnchor";

export const AUTO_ATTACH_PAUSE_MS = 2000;
export const AUTO_ATTACH_REACH_LINES = 1;
export const AUTO_ATTACH_REACH_SHARE = 0.5;
export const AUTO_ATTACH_REACH_MAX_LINES = 3;
export const AUTO_ATTACH_WORD_WAITS = 3;
export const AUTO_ATTACH_LIGHT_MS = 1000;

const INPUTS = ["pointerdown", "keydown", "beforeinput"] as const;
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

interface Letter {
	doc: Text;
	pos: number;
	ids: readonly string[];
	x: number;
	y: number;
	at: Point2;
	off: Point2;
	before: number;
	after: number;
	font: number;
}

interface Piece {
	path: string;
	ids: string[];
	box: BBox;
	lift: number;
	letters: Letter[];
	waits: number;
	timer: number;
	doc: Pick<Document, "removeEventListener">;
	input: (ev: Event) => void;
}

let on = false;
const pieces = new Map<InkOverlayPlugin, Piece>();

export function setAutoAttach(next: boolean): void {
	on = next;
	if (!next) for (const o of [...pieces.keys()]) drop(o);
}

export function autoAttachOn(): boolean {
	return on;
}

export function autoAttachHidesIcons(): boolean {
	return on && !getInlineLassoMode();
}

export function autoAttachLifted(o: InkOverlayPlugin, path: string, strokes: readonly InkStroke[]): void {
	if (!on || strokes.length === 0) return;
	strokes = automaticRides(o, inlineInk, path, strokes);
	if (!strokes.length) return;
	const first = strokes[0]!.points[0], box = unionBounds(strokes.map((s) => s.bbox));
	if (!first || !box) return;
	const start = Math.min(...strokes.map((s) => s.createdAt - (s.points.at(-1)?.t ?? 0)));
	const lift = Math.max(...strokes.map((s) => s.createdAt));
	const ids = strokes.map((s) => s.id);
	const open = pieces.get(o);
	if (open && open.path === path && start - open.lift <= AUTO_ATTACH_PAUSE_MS && distance(open.box, first) <= reach(o, open.box, box)) {
		open.ids.push(...ids);
		open.box = unionBounds([open.box, box])!;
		open.lift = Math.max(open.lift, lift);
		window.clearTimeout(open.timer);
		open.timer = arm(o);
		noteLetter(o, open, strokes);
		return;
	}
	if (open) close(o, false);
	const doc = o.view.dom.ownerDocument;
	const input = (ev: Event) => {
		if (o.destroyed || closes(o, ev)) close(o, true, ev);
	};
	for (const type of INPUTS) doc.addEventListener(type, input, true);
	const piece: Piece = { path, ids, box, lift, letters: [], waits: AUTO_ATTACH_WORD_WAITS, timer: arm(o), doc, input };
	pieces.set(o, piece);
	noteLetter(o, piece, strokes);
}

function reach(o: InkOverlayPlugin, piece: BBox, box: BBox): number {
	const px = o.view.scaleY * o.fontZoom;
	if (!(px > 0)) return 0;
	const line = o.view.defaultLineHeight / px;
	const share = AUTO_ATTACH_REACH_SHARE * Math.max(piece.height, box.height);
	return Math.min(Math.max(AUTO_ATTACH_REACH_LINES * line, share), AUTO_ATTACH_REACH_MAX_LINES * line);
}

function distance(box: BBox, p: Point2): number {
	const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.width)), dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.height));
	return Math.hypot(dx, dy);
}

function noteLetter(o: InkOverlayPlugin, p: Piece, strokes: readonly InkStroke[]): void {
	const read = () => {
		const l = letterUnder(o, p.path, strokes.map((s) => s.id));
		if (l) p.letters.push(l);
	};
	o.view.requestMeasure({ read, write: () => {} });
}

function letterUnder(o: InkOverlayPlugin, path: string, ids: readonly string[]): Letter | null {
	const view = o.view, doc = view.state.doc, row = view.defaultLineHeight / (view.scaleY * o.fontZoom);
	const box = shownBox(o, path, ids, true), kept = keptBox(path, ids), sig = o.lineAnchors.sig;
	if (!box || !kept || !sig) return null;
	const pos = letterAt(o, box.x + box.width / 2, box.y + box.height / 2 - (box.height <= row ? row / 4 : 0));
	const ref = pos === null ? null : o.followRefAt(pos);
	if (pos === null || !ref) return null;
	const line = doc.lineAt(pos), i = pos - line.from;
	const before = i - line.text.slice(0, i).lastIndexOf(" ") - 1, after = `${line.text} `.indexOf(" ", i) - i;
	const at = { x: ref.x, y: ref.y }, off = { x: box.x - kept.x, y: box.y - kept.y };
	return { doc, pos, ids, x: ref.x - box.x, y: ref.y - box.y, at, off, before, after, font: sig.fontPx };
}

function letterAt(o: InkOverlayPlugin, x: number, y: number): number | null {
	const view = o.view, row = view.defaultLineHeight, px = view.scaleY * o.fontZoom;
	let block = view.lineBlockAtHeight(y * px);
	if (block.to === block.from && block.from > 0) block = view.lineBlockAt(block.from - 1);
	const ref = o.followRefAt(block.from), start = view.coordsAtPos(block.from, 1);
	if (!ref || !start) return null;
	const left = start.left + (x - ref.x) * px, height = start.top + Math.min(y * px, block.bottom - row / 2) - ref.y * px;
	let lo = block.from, hi = block.to - 1, at = start;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1, c = view.coordsAtPos(mid, 1);
		if (!c) return null;
		const middle = (c.top + c.bottom) / 2, half = Math.max(row, c.bottom - c.top) / 2;
		if (middle - half > height || (middle + half > height && c.left > left)) hi = mid - 1;
		else {
			lo = mid;
			at = c;
		}
	}
	return Math.abs(left - at.left) <= at.bottom - at.top ? lo : null;
}

function mayTie(o: InkOverlayPlugin, p: Piece): boolean {
	const view = o.view, sig = o.lineAnchors.sig, row = view.defaultLineHeight / (view.scaleY * o.fontZoom);
	if (!sig) return true;
	const near = (dx: number, dy: number, letters = 0.5) => Math.abs(dx) < letters * sig.charWidth && Math.abs(dy) < row / 4;
	let pick: AttachmentTarget | null | undefined;
	return p.letters.every((l) => {
		const at = l.doc === view.state.doc ? o.followRefAt(l.pos) : null, box = at ? shownBox(o, p.path, l.ids, true) : null;
		const kept = keptBox(p.path, l.ids);
		if (!at || !box || !kept) return true;
		const sameSize = l.font === sig.fontPx, dx = at.x - box.x - l.x, dy = at.y - box.y - l.y;
		if (near(dx, dy, sameSize ? 0.5 : Math.max(0.5, dx < 0 ? l.after : l.before))) return true;
		if (sameSize && near(at.x - l.at.x, at.y - l.at.y) && near(box.x - kept.x - l.off.x, box.y - kept.y - l.off.y)) return true;
		if (pick === undefined) pick = pickNow(o, p);
		if (!pick) return true;
		if (l.pos < pick.from || l.pos >= pick.to) return false;
		return pick.kind === "range" ? !/\s/.test(pick.text) : shownBox(o, p.path, p.ids, true)!.height > 2 * row;
	});
}

function pickNow(o: InkOverlayPlugin, p: Piece): AttachmentTarget | null {
	const box = shownBox(o, p.path, p.ids);
	try {
		return box && o.attachTargetNow(p.ids, box);
	} catch {
		return null;
	}
}

function arm(o: InkOverlayPlugin): number {
	return window.setTimeout(() => {
		const p = pieces.get(o);
		if (!p) return;
		p.timer = arm(o);
		if (o.destroyed || (o.builder === null && (p.waits-- <= 0 || mayTie(o, p)))) close(o, false);
	}, AUTO_ATTACH_PAUSE_MS);
}

function closes(o: InkOverlayPlugin, ev: Event): boolean {
	if (ev.type === "keydown") return !typesNothing((ev as KeyboardEvent).key);
	if (ev.type === "pointerdown") return !o.view.scrollDOM.contains(ev.target as Node | null);
	return true;
}

function close(o: InkOverlayPlugin, now: boolean, ev?: Event): void {
	const p = pieces.get(o);
	if (!p) return;
	drop(o);
	const later = (kept: boolean) => {
		const doc = o.view.state.doc;
		const attach = () => {
			if (o.view.state.doc === doc) attachPiece(o, p, undefined, kept);
		};
		o.view.requestMeasure({ read: () => null, write: () => queueMicrotask(attach) });
	};
	if (!now && on && !o.destroyed && o.pinchHeld()) o.keepTillHoldEnds(`auto ${p.ids[0]}`, () => later(true));
	else if (now) attachPiece(o, p, ev, false);
	else later(false);
}

function attachPiece(o: InkOverlayPlugin, p: Piece, ev: Event | undefined, kept: boolean): void {
	if (!on || o.destroyed || o.filePath() !== p.path || o.pinchHeld()) return;
	if (hasOwner(inlineInk.attachments(p.path), p.ids)) return;
	const lit = () => light(o, p.path, p.ids);
	if (!o.inUpdate) o.view.lineBlockAtHeight(0);
	if (!mayTie(o, p)) return;
	o.attachInBox(p.ids, shownBox(o, p.path, p.ids), { now: true, attached: () => (kept ? lit() : landed(o, ev, lit)) });
}

const RELEASES = ["pointerup", "pointercancel"] as const;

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

function drop(o: InkOverlayPlugin): void {
	const p = pieces.get(o);
	if (!p) return;
	pieces.delete(o);
	window.clearTimeout(p.timer);
	for (const type of INPUTS) p.doc.removeEventListener(type, p.input, true);
}

function shownBox(o: InkOverlayPlugin, path: string, ids: readonly string[], drawn = false): BBox | null {
	const list = inlineInk.strokes(path), boxes: BBox[] = [];
	for (const id of ids) {
		const s = strokeById(list, id), shown = s ? o.lineAnchors.shownOne(s) : null;
		if (shown) boxes.push(drawn ? computeBBox(shown.points, 0) : shown.bbox);
	}
	return unionBounds(boxes);
}

function keptBox(path: string, ids: readonly string[]): BBox | null {
	const list = inlineInk.strokes(path);
	return unionBounds(ids.flatMap((id) => strokeById(list, id)?.bbox ?? []));
}

function light(o: InkOverlayPlugin, path: string, ids: readonly string[]): void {
	const view = o.view;
	if (o.destroyed || !view.dom.isConnected || o.filePath() !== path) return;
	const here = new Set(inlineInk.strokes(path).map((s) => s.id));
	if (!ids.some((id) => here.has(id))) return;
	const list = inlineInk.attachments(path), members = attachmentMembership(list);
	const gid = ids.map((id) => members.get(id)).find((g) => g !== undefined);
	const g = list.find((a) => a.id === gid);
	if (!g || isOpaqueAttachment(g)) return;
	view.dispatch({ effects: setAttachTarget.of({ from: g.target.from, to: g.target.to }), annotations: Transaction.addToHistory.of(false) });
	window.setTimeout(() => {
		if (view.dom.isConnected && o.selection.isEmpty) view.dispatch({ effects: setAttachTarget.of(null), annotations: Transaction.addToHistory.of(false) });
	}, AUTO_ATTACH_LIGHT_MS);
}
