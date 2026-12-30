import { Platform, type App } from "obsidian";
import type { CameraState } from "../camera/coordinates";
import { pickLinkTarget } from "../commands/LassoLinkPicker";
import type { BBox, InkStroke } from "../ink/Stroke";
import { drawLinkIcon, linkIconRect, themeColours } from "../inline/AttachDecoration";
import { SELECTION_COLOR } from "../inline/InkOverlayLassoSpace";
import { ownsNativeFallout } from "../inline/InlinePenRouter";
import { LINK_STRINGS, resolveLinkTarget } from "../inline/LassoLink";
import { ATTACH_BUTTON_DRAW_PX, attachButtonPoint, drawAttachButton } from "../inline/LassoTransform";
import { penInkEnabled } from "../inline/PenInk";
import { TAP_MAX_MOVE_PX, TAP_MAX_MS, type PenSample } from "../input/PointerRouter";
import { newId, type PdfLinkData } from "../model/PageData";
import { unionBounds } from "../objects/Selection";
import { pageAt, type PageBox } from "./PageMap";
import { turnMatrix, type TurnMatrix } from "./PdfInkBand";
import type { Attached, PdfInkController } from "./PdfInkController";
import type { LinkStep, LinkStepResult } from "./PdfInkHistory";
import { pdfInkNotReady } from "./PdfInkNotReady";
import type { PdfInkStore } from "./PdfInkStore";

export interface PdfLinkHost {
	app: App;
	store: PdfInkStore;
	renames: [string, string][];
	refreshPeers(id: string): void;
}

type Point = { x: number; y: number };
type Links = readonly PdfLinkData[];
export type LinkResult = "linked" | "refused" | "cancelled";
const empty: Links = [];
const pending = new WeakMap<PdfInkController, object>();

function ready(c: PdfInkController): boolean {
	return c.identified && !c.syntheticSources() && c.inkReady() && !c.openingCarries();
}

function refuse(c: PdfInkController, why = pdfInkNotReady()): "refused" {
	c.notify(why);
	return "refused";
}

export function pageLinks(c: PdfInkController): Links {
	const id = c.documentId();
	const links = id && !c.syntheticSources() ? c.linkHost()?.store.links(id) : null;
	return links?.length ? links : empty;
}

function changed(c: PdfInkController, host: PdfLinkHost, id: string): void {
	c.refresh();
	host.refreshPeers(id);
}

function openTarget(host: PdfLinkHost, link: PdfLinkData): string | null {
	return resolveLinkTarget(link.target.path, p => host.app.vault.getFileByPath(p) !== null, host.renames);
}

export function linkSelected(c: PdfInkController): Promise<LinkResult> | null {
	if (!c.selected.length) return null;
	if (!eligible(c, c.selectionPage)) return Promise.resolve(refuse(c));
	return choose(c, c.selectionPage, c.selected);
}

async function choose(c: PdfInkController, page: number, ids: string[], replace?: PdfLinkData): Promise<LinkResult> {
	const id = c.documentId(), path = c.documentFile(), host = c.linkHost();
	if (!host || !id || !path || !ready(c) || !c.idle) return refuse(c);
	const before = host.store.links(id);
	const picked = new Set(ids);
	const members = c.strokes(page).filter(s => picked.has(s.id));
	if (!members.length || (!replace && members.length !== picked.size)) return refuse(c, LINK_STRINGS.gone);
	const token = {};
	pending.set(c, token);
	const file = await pickLinkTarget(host.app, path);
	if (pending.get(c) !== token) return "cancelled";
	pending.delete(c);
	if (!file) return "cancelled";
	if (!ready(c)) return refuse(c);
	const live = new Set(c.strokes(page));
	if (c.linkHost()?.store !== host.store || id !== c.documentId() || path !== c.documentFile() ||
		!c.idle || before !== host.store.links(id) ||
		(!replace && (ids !== c.selected || !eligible(c, page))) ||
		!members.every(s => live.has(s)) || !host.store.linksFit(id, before)) return refuse(c, LINK_STRINGS.gone);

	const links: PdfLinkData[] = [];
	for (const link of before) {
		if (link === replace) {
			links.push({ ...link, target: { ...link.target, path: file.path } });
			continue;
		}
		const strokeIds = host.store.withoutPicked(id, link, picked);
		if (strokeIds.length) links.push({ ...link, strokeIds });
	}
	if (!replace) links.push({ id: newId("link"), page, strokeIds: [...picked], target: { path: file.path } });
	if (!host.store.putLinks(id, links, before)) return refuse(c);
	const after = host.store.links(id);
	if (after !== before) {
		const step: LinkStep = { type: "pdf-link", path: id, before, after };
		c.history.record(step, host.store.rememberLinkStep(step));
	}
	changed(c, host, id);
	c.refreshStrip();
	const there = new Set(before.flatMap(link => openTarget(host, link) === file.path ? link.strokeIds : []));
	if (!members.every(s => there.has(s.id))) c.notify(LINK_STRINGS.linked(file.name));
	return "linked";
}

export function applyLinkStep(c: PdfInkController, entry: LinkStep, redo: boolean): LinkStepResult {
	const host = c.linkHost(), id = entry.path;
	if (!host || id !== c.documentId() || !ready(c)) return false;
	const { before, after } = host.store.linkSides(entry);
	const expected = redo ? before : after;
	const target = redo ? after : before;
	const live = host.store.links(id);
	const same = (a?: PdfLinkData, b?: PdfLinkData): boolean => {
		if (!a || !b) return a === b;
		const ordered = (link: PdfLinkData) => ({ ...link, strokeIds: [...link.strokeIds].sort() });
		return JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
	};
	const from = new Map(expected.map(link => [link.id, link]));
	const into = new Map(target.map(link => [link.id, link]));
	const touched = new Set([...from.keys(), ...into.keys()]);
	for (const key of touched) if (same(from.get(key), into.get(key))) touched.delete(key);

	const current = new Map(live.map(link => [link.id, link]));
	const placed = new Set(host.store.strokes(id).map(st => st.id));
	for (const key of touched) {
		const was = from.get(key), now = current.get(key);
		if (same(was, now)) continue;
		if (!was || !now || !host.store.linksFit(id, [was])) return "stale";
		const members = new Set(now.strokeIds);
		const filtered = was.strokeIds.filter(st => members.has(st) || placed.has(st));
		if (!same({ ...was, strokeIds: filtered }, now)) return "stale";
	}
	const result = live.flatMap(link => {
		if (!touched.has(link.id)) return [link];
		const replacement = into.get(link.id);
		return replacement ? [replacement] : [];
	});
	target.forEach((link, index) => {
		if (!touched.has(link.id) || current.has(link.id)) return;
		for (let i = index - 1; i >= 0; i--) {
			const at = result.findIndex(group => group.id === target[i]!.id);
			if (at >= 0) {
				result.splice(at + 1, 0, link);
				return;
			}
		}
		for (let i = index + 1; i < target.length; i++) {
			const at = result.findIndex(group => group.id === target[i]!.id);
			if (at >= 0) {
				result.splice(at, 0, link);
				return;
			}
		}
		result.splice(index, 0, link);
	});
	if (!host.store.linksFit(id, result)) return "stale";
	if (!host.store.putLinks(id, result)) return false;
	changed(c, host, id);
	return true;
}

type Button = { page: number; selected: string[]; bounds: BBox };
const buttons = new WeakMap<PdfInkController, Button>();
const eligiblePage = new WeakMap<PdfInkController, number>();
const shownLinked = new WeakMap<PdfInkController, boolean>();
interface PaintedTags {
	links: Links;
	strokes: readonly InkStroke[];
	page: number;
	zoom: number;
	width: number;
	height: number;
	matrix: TurnMatrix;
	tags: Map<string, BBox>;
}
const painted = new WeakMap<Attached, PaintedTags>();

function buttonVisible(c: PdfInkController, page: number): boolean {
	return c.selectionPage === page && c.selected.length > 0 && c.lassoPts.length === 0 && !c.dragFrom &&
		!c.rotated.has(page) && !c.viewTurn() && c.linkHost() !== null;
}

function eligible(c: PdfInkController, page: number): boolean {
	return buttonVisible(c, page) && ready(c);
}

function selectionLinked(c: PdfInkController, page: number): boolean {
	const links = pageLinks(c);
	if (!links.length) return false;
	const picked = new Set(c.selected);
	const held = c.strokes(page).filter(s => picked.has(s.id));
	const link = held.length ? links.find(l => l.page === page && l.strokeIds.includes(held[0]!.id)) : undefined;
	if (!link) return false;
	const members = new Set(link.strokeIds);
	return held.every(s => members.has(s.id));
}

export function buttonChanged(c: PdfInkController, page: number): boolean {
	const shown = eligible(c, page);
	return shown !== (eligiblePage.get(c) === page) || (shown && selectionLinked(c, page) !== shownLinked.get(c));
}

export function drawLinkButton(c: PdfInkController, ctx: CanvasRenderingContext2D, box: PageBox, cam: CameraState, bounds: BBox | null): void {
	buttons.delete(c);
	eligiblePage.delete(c);
	if (!eligible(c, box.pageNumber)) return;
	eligiblePage.set(c, box.pageNumber);
	const linked = selectionLinked(c, box.pageNumber);
	shownLinked.set(c, linked);
	if (!bounds) return;
	const button = placeButton(c, box, cam.zoom, bounds);
	if (!button) return;
	const colours = themeColours(c.root);
	drawAttachButton(ctx, button.placed, cam, linked, { loose: colours.muted, attached: SELECTION_COLOR, background: colours.background }, 1, true);
	buttons.set(c, { page: box.pageNumber, selected: c.selected, bounds });
}

function placeButton(c: PdfInkController, box: PageBox, zoom: number, bounds: BBox) {
	const band = c.bandBoxFor(box);
	if (!band) return;
	const { left, top } = band;
	const right = left + band.width, bottom = top + band.height;
	const r = ATTACH_BUTTON_DRAW_PX / 2;
	if (right - left < 2 * r || bottom - top < 2 * r) return;
	const center = attachButtonPoint(bounds, zoom);
	const cx = center.x * zoom, cy = center.y * zoom;
	const above = bounds.y * zoom - (cy - (bounds.y + bounds.height) * zoom);
	if (cx < left || cx > right || bounds.y * zoom > bottom || (bounds.y + bounds.height) * zoom < top) return;
	const x = Math.max(left + r, Math.min(right - r, cx));
	const y = Math.max(top + r, Math.min(bottom - r, cy + r > bottom ? above : cy));
	const placed = { ...bounds, x: bounds.x + (x - cx) / zoom, y: bounds.y + (y - cy) / zoom };
	return { x, y, placed };
}

export function linksChanged(a: Attached, links: Links): boolean {
	return (painted.get(a)?.links ?? empty) !== links;
}

function placeTags(strokes: readonly InkStroke[], links: Links, page: number, zoom: number, width: number, height: number,
	matrix: TurnMatrix, draw?: (box: BBox) => void): Map<string, BBox> {
	const tags = new Map<string, BBox>();
	const placed: (Point & { shared?: boolean })[] = [];
	const [xx, xy, yx, yy, dx, dy] = matrix;
	const byId = new Map(strokes.map(s => [s.id, s.bbox]));
	for (const link of links) {
		if (link.page !== page) continue;
		const bounds = unionBounds(link.strokeIds.flatMap(id => byId.get(id) ?? []));
		if (!bounds) continue;
		const rect = linkIconRect(bounds, zoom, 1);
		const startX = Math.max(0, Math.min(width - rect.width, rect.x));
		const startY = Math.max(0, Math.min(height - rect.height, rect.y));
		let left = startX, top = startY;
		const covers = (p: Point, x: number, y: number) =>
			Math.abs(x - p.x) <= rect.width / 2 && Math.abs(y - p.y) <= rect.height / 2;
		const blocked = (x: number, y: number) => placed.some(p => covers(p, x, y) &&
			(p.shared || (Math.abs(x - p.x) < rect.width / 2 && Math.abs(y - p.y) < rect.height / 2)));
		if (blocked(left, top)) {
			const across = Math.floor((width - startX) / rect.width);
			const down = Math.floor((height - startY) / rect.height);
			search: for (let row = 0; row < down + Math.floor(startY / rect.height); row++) {
				const y = startY + (row < down ? row : down - row - 1) * rect.height;
				for (let col = 0; col < across + Math.floor(startX / rect.width); col++) {
					const x = startX + (col < across ? col : across - col - 1) * rect.width;
					if (blocked(x, y)) continue;
					left = x;
					top = y;
					break search;
				}
			}
		}
		for (const p of placed) if (covers(p, left, top)) p.shared = true;
		placed.push({ x: left, y: top });
		const box = { ...bounds, x: bounds.x + left - rect.x, y: bounds.y + top - rect.y };
		const half = rect.width * zoom / 2;
		const x = left * zoom + half, y = top * zoom + half;
		draw?.(box);
		tags.set(link.id, { x: xx * x + yx * y + dx - half, y: xy * x + yy * y + dy - half, width: 2 * half, height: 2 * half });
	}
	return tags;
}

export function drawTags(c: PdfInkController, a: Attached, ctx: CanvasRenderingContext2D, cam: CameraState, page: number,
	strokes: readonly InkStroke[], links: Links, matrix: TurnMatrix): void {
	const size = c.pageSize.get(page);
	if (!links.length || !size) {
		painted.delete(a);
		return;
	}
	const { muted } = themeColours(c.root);
	const tags = placeTags(strokes, links, page, cam.zoom, size.wPt, size.hPt, matrix,
		box => drawLinkIcon(ctx, cam, box, muted, 1, true));
	painted.set(a, { links, strokes, page, zoom: cam.zoom, width: size.wPt, height: size.hPt, matrix, tags });
}

function liveTags(c: PdfInkController, page: number, links: Links, state?: PaintedTags) {
	const box = c.frameBox(page);
	if (!box) return null;
	const turn = c.boxTurn(box), sideways = turn === 90 || turn === 270;
	const w = sideways ? box.heightPx : box.widthPx, h = sideways ? box.widthPx : box.heightPx;
	const size = c.pageSize.get(page);
	const zoom = size ? w / size.wPt : c.probe()?.scaleFactor;
	if (!zoom || zoom <= 0) return null;
	const strokes = c.strokes(page);
	const matrix = turnMatrix(turn, box.widthPx, box.heightPx);
	const width = w / zoom, height = h / zoom;
	if (state?.links === links && state.page === page && state.zoom === zoom &&
		state.width === width && state.height === height && matrix.every((v, i) => v === state.matrix[i]) &&
		state.strokes.length === strokes.length && strokes.every((s, i) => s === state.strokes[i])) return state.tags;
	return placeTags(strokes, links, page, zoom, width, height, matrix);
}

export function pdfLinkChromeAt(c: PdfInkController, page: number, p: Point): string | null {
	const button = buttons.get(c);
	if (button && page === button.page && button.selected === c.selected && buttonVisible(c, page)) {
		const box = c.frameBox(page);
		const cam = box && c.cameraFor(box);
		const bounds = c.selectionBounds(page) ?? (!ready(c) ? button.bounds : null);
		const at = box && cam && bounds && placeButton(c, box, cam.zoom, bounds);
		const r = ATTACH_BUTTON_DRAW_PX / 2;
		if (at && Math.abs(p.x - at.x) <= r && Math.abs(p.y - at.y) <= r) return "button";
	}
	const overlay = c.overlays.get(page);
	const state = overlay && painted.get(overlay);
	const links = pageLinks(c);
	if (!links.length) return null;
	const tags = liveTags(c, page, links, state);
	if (!tags) return null;
	let hit: string | null = null;
	for (const [id, b] of tags) {
		if (p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height) hit = id;
	}
	return hit;
}

function atSample(c: PdfInkController, s: Point) {
	const probe = c.probe();
	if (!probe) return null;
	const x = s.x + probe.scroller.scrollLeft, y = s.y + probe.scroller.scrollTop;
	const page = pageAt(probe.pages, x, y);
	if (!page) return null;
	return pdfLinkChromeAt(c, page.pageNumber, { x: x - page.leftPx, y: y - page.topPx });
}

function atClient(c: PdfInkController, e: MouseEvent): string | null {
	const rect = c.boundScroller?.getBoundingClientRect();
	return rect ? atSample(c, { x: e.clientX - rect.left, y: e.clientY - rect.top }) : null;
}

export function clickLink(c: PdfInkController, e: MouseEvent): void {
	if (e.detail !== 0 && liftOpened.delete(c)) {
		e.preventDefault();
		e.stopPropagation();
		return;
	}
	const ev = e as PointerEvent;
	const touch = (e as MouseEvent & { sourceCapabilities?: { firesTouchEvents: boolean } }).sourceCapabilities?.firesTouchEvents;
	if (e.button !== 0 || touch || (ev.pointerType && ev.pointerType !== "mouse" && ev.pointerType !== "pen")) return;
	if (ev.pointerType === "pen" ? penInkEnabled() : c.router?.mouseMayStartOrHover(ev)) return;
	const hit = atClient(c, e);
	if (!hit) return;
	e.preventDefault();
	e.stopPropagation();
	activate(c, hit);
}

function activate(c: PdfInkController, hit: string): void {
	if (hit === "button") {
		void c.linkSelected();
		return;
	}
	const host = c.linkHost(), path = c.documentFile();
	const link = pageLinks(c).find(l => l.id === hit);
	if (!host || !path || !link) return;
	const target = openTarget(host, link);
	if (target) {
		void host.app.workspace.openLinkText(target, path, false);
	} else {
		c.notify(LINK_STRINGS.targetGone);
		void choose(c, link.page, link.strokeIds, link);
	}
}

export function tapLink(c: PdfInkController, sample: PenSample): boolean {
	const hit = atSample(c, sample);
	if (!hit) return false;
	activate(c, hit);
	return true;
}

interface Press {
	hit: string;
	id: string | null;
	down: PointerEvent;
	cancelled: boolean;
}
const presses = new WeakMap<PdfInkController, Press>();
const tagPresses = new WeakMap<PdfInkController, Omit<Press, "cancelled">>();
const liftOpened = new WeakSet<PdfInkController>();

export function resetLinkPress(c: PdfInkController): void {
	pending.delete(c);
	buttons.delete(c);
	eligiblePage.delete(c);
	presses.delete(c);
	tagPresses.delete(c);
	liftOpened.delete(c);
}

function liftsInPlace(c: PdfInkController, { id, down }: Pick<Press, "id" | "down">, e: PointerEvent): boolean {
	return e.type === "pointerup" && e.pointerId === down.pointerId && e.timeStamp - down.timeStamp <= TAP_MAX_MS &&
		id === c.documentId() && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) <= TAP_MAX_MOVE_PX;
}

function onBar(c: PdfInkController, e: MouseEvent): boolean {
	const s = c.boundScroller, rect = s?.getBoundingClientRect();
	if (!s || !rect) return false;
	const x = e.clientX - rect.left - s.clientLeft, y = e.clientY - rect.top - s.clientTop;
	return x < 0 || y < 0 || x >= s.clientWidth || y >= s.clientHeight;
}

export function pressTag(c: PdfInkController, e: PointerEvent): void {
	tagPresses.delete(c);
	liftOpened.delete(c);
	const plain = e.pointerType === "mouse" && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
	if (!plain || c.router?.mouseMayStartOrHover(e) || onBar(c, e)) return;
	const hit = atClient(c, e);
	if (hit && hit !== "button") tagPresses.set(c, { hit, id: c.documentId(), down: e });
}

export function liftTag(c: PdfInkController, e: PointerEvent): void {
	const held = tagPresses.get(c), router = c.router;
	tagPresses.delete(c);
	if (!held || !router) return;
	if (e.button !== 0 || router.mouseMayStartOrHover(e) || !liftsInPlace(c, held, e)) return;
	if (ownsNativeFallout({ activeStroke: router.isStroking, now: performance.now(), ownershipTailUntil: router.ownershipTailUntil })) return;
	if (atClient(c, e) !== held.hit) return;
	liftOpened.add(c);
	activate(c, held.hit);
}

export function pressLink(c: PdfInkController, s: PenSample, e?: PointerEvent): boolean {
	presses.delete(c);
	if (!e || !c.idle || (!buttons.has(c) && e.pointerType !== "mouse")) return false;
	const hit = atSample(c, s);
	if (!hit) return false;
	const modifiedMouse = e.pointerType === "mouse" && (Platform.isMacOS ? e.metaKey : e.ctrlKey);
	if (hit !== "button" && !modifiedMouse) return false;
	c.pinchBridge.cancel();
	const cancelled = hit === "button" && !eligible(c, c.selectionPage);
	if (cancelled) refuse(c);
	presses.set(c, { hit, id: c.documentId(), down: e, cancelled });
	return true;
}

export function moveLinkPress(c: PdfInkController, samples: readonly PenSample[], e?: PointerEvent): boolean {
	const held = presses.get(c);
	if (!held) return false;
	const start = held.down;
	if ((e && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > TAP_MAX_MOVE_PX) ||
		samples.some(s => atSample(c, s) !== held.hit)) held.cancelled = true;
	return true;
}

export function liftLink(c: PdfInkController, e?: PointerEvent): boolean {
	const held = presses.get(c);
	if (!held) return false;
	presses.delete(c);
	if (e && !held.cancelled && liftsInPlace(c, held, e) &&
		c.router && atSample(c, c.router.sampleAt(e)) === held.hit) activate(c, held.hit);
	return true;
}
