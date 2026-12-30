import type { EditorView } from "@codemirror/view";
import type { BlockFrame } from "../diag/InkActionRows";
import { type PenSample, stillTap } from "../input/PointerRouter";
import type { PageData } from "../model/PageData";
import { beginBlockContact, endBlockContact } from "./BlockContacts";
import { blockOwnerUnread, mayWriteBlock } from "./BlockOwnership";
import type { BlockLayout } from "./BlockEmbed";

export interface BlockPenSurface {
	page(): PageData;
	fontZoom(): number;
	dpr(): number;
	wet(reach?: number): HTMLCanvasElement | null;
	wetBacking?(): number;
	dry?(): void;
	span?(): { cap: number; reach: number } | null;
	cap?(): number | null;
}

export interface BlockHit {
	readonly sourcePath?: string;
	readonly picturePath?: string;
	readonly wrap: HTMLElement;
	readonly pageId: string;
	layout(): BlockLayout | null;
	readonly pen?: BlockPenSurface;
	readonly measure?: () => void;
	readonly layOut?: () => () => void;
	readonly lock?: { rect(): { left: number; top: number; right: number; bottom: number } | null; press(): void; took?(): void };
}

let landed: BlockLockPress | null = null;

export function landedOn(hit: BlockHit): BlockLockPress | null {
	return landed?.hit.wrap === hit.wrap ? landed : null;
}

export function landedOnStrip(): boolean | undefined { return landed?.onStrip; }

export function blockRect(hit: BlockHit): { left: number; top: number; right: number; bottom: number } {
	return landedOn(hit)?.rect ?? hit.wrap.getBoundingClientRect();
}

function current(hit: BlockHit): boolean {
	return (hit.wrap.isConnected || landedOn(hit) !== null) && (hit.sourcePath === undefined || mayWriteBlock(hit.pageId, hit.sourcePath));
}

const views = new WeakMap<BlockHit, EditorView>();

export function viewOfBlock(hit: BlockHit): EditorView | undefined {
	return views.get(hit);
}

const listed = new WeakMap<EditorView, Set<BlockHit>>();

export function listBlock(view: EditorView, hit: BlockHit): () => void {
	let set = listed.get(view);
	if (!set) {
		set = new Set();
		listed.set(view, set);
	}
	views.set(hit, view);
	set.add(hit);
	const own = set;
	return () => void own.delete(hit);
}

export function remeasureBlocks(view: EditorView): void {
	for (const hit of listed.get(view) ?? []) if (hit.wrap.isConnected) hit.measure?.();
}

const reached = new WeakMap<object, { x: number; out: { x: number; y: number } }>();

export function frontierWithBlocks<T extends { x: number; y: number }>(frontier: T, view: EditorView, fontZoom: number, infinite: boolean): T | { x: number; y: number } {
	if (!infinite || !(fontZoom > 0)) return frontier;
	let widest = 0;
	for (const hit of listed.get(view) ?? []) {
		const layout = hit.wrap.isConnected ? hit.layout() : null;
		const w = layout ? layout.cssWidth - (layout.left ?? 0) : undefined;
		if (w !== undefined && w > widest) widest = w;
	}
	const x = widest / fontZoom;
	if (!(x > frontier.x)) return frontier;
	const was = reached.get(frontier);
	if (was && was.x === x) return was.out;
	const out = { x, y: frontier.y };
	reached.set(frontier, { x, out });
	return out;
}

export function blockHitFor(view: EditorView, pageId: string): BlockHit | null {
	for (const hit of listed.get(view) ?? []) if (hit.pageId === pageId && current(hit)) return hit;
	return null;
}

export function drawnBlock(view: EditorView, pageId: string): HTMLElement | null {
	for (const hit of listed.get(view) ?? []) if (hit.pageId === pageId && hit.wrap.isConnected) return hit.wrap;
	return null;
}

function rightEdge(hit: BlockHit, r: { left: number; right: number }): number {
	const w = hit.layout()?.cssWidth;
	if (w === undefined || !Number.isFinite(w)) return r.right;
	const own = hit.wrap.clientWidth;
	const scale = own > 0 && r.right > r.left ? (r.right - r.left) / own : 1;
	return r.left + w * scale;
}

function askedAt(view: EditorView, y: number): Iterable<BlockHit> {
	const set = listed.get(view) ?? [], asked = new Set<BlockHit>();
	const without = (hit: BlockHit): boolean => !asked.has(hit) && !!hit.layOut && hit.layout() === null && hit.wrap.isConnected && hit.wrap.getBoundingClientRect().top <= y;
	for (let bare; (bare = [...set].filter(without)).length > 0; ) for (const draw of bare.map((hit) => (asked.add(hit), hit.layOut!()))) draw();
	return set;
}

export interface BlockPlace { hit: BlockHit; left: number; top: number; right: number; bottom: number }

export function blockPlace(hit: BlockHit): BlockPlace {
	const r = hit.wrap.getBoundingClientRect();
	return { hit, left: r.left, top: r.top, right: rightEdge(hit, r), bottom: r.bottom };
}

export function blockPlaces(view: EditorView): BlockPlace[] {
	return [...(listed.get(view) ?? [])].filter((hit) => hit.pen && hit.wrap.isConnected).map(blockPlace);
}

export function blockFrames(view: EditorView): BlockFrame[] {
	return blockPlaces(view).map(({ hit, ...frame }) => ({ ...frame, locked: hit.pen?.page().blockBox?.locked === true }));
}

export function blockLockAt(view: EditorView, clientX: number, clientY: number, covered?: () => boolean): BlockHit | null {
	for (const hit of askedAt(view, clientY)) {
		if (!current(hit) || !hit.lock) continue;
		const r = hit.lock.rect();
		if (r && clientX >= r.left && clientX < r.right && clientY >= r.top && clientY < r.bottom) return covered?.() ? null : hit;
	}
	return null;
}

export class BlockLockPress {
	readonly holdsCopy = false;
	readonly samples: PenSample[] = [];
	readonly rect: DOMRect;
	readonly right: number;
	readonly block: BlockHit;
	private lost = false;
	private counted = true;
	constructor(readonly hit: BlockHit, readonly sample: PenSample, readonly down: PointerEvent, readonly onStrip: boolean) {
		this.rect = hit.wrap.getBoundingClientRect();
		this.block = [...(listed.get(views.get(hit)!) ?? [])].find((b) => b.wrap === hit.wrap && b.pen) ?? hit;
		this.right = rightEdge(this.block, this.rect);
		beginBlockContact(hit.pageId);
	}
	get pageId(): string {
		return this.hit.pageId;
	}
	holds(samples: readonly PenSample[], cssScale: number, ev: PointerEvent): boolean {
		this.samples.push(...samples);
		const { x, y, timestamp } = this.sample;
		return stillTap(ev.clientX - this.down.clientX, ev.clientY - this.down.clientY, 0) &&
			samples.every((s) => stillTap((s.x - x) * cssScale, (s.y - y) * cssScale, s.timestamp - timestamp));
	}
	asLanded(start: () => void): void {
		landed = this.lost ? null : this;
		try { start(); } finally { landed = null; this.cancel(); }
	}
	loseBlock(): void { this.lost = true; }
	press(): void {
		if (current(this.hit)) this.hit.lock?.press();
	}
	cancel(): void {
		if (!this.counted) return;
		this.counted = false;
		endBlockContact(this.hit.pageId);
	}
}

export function blockHitHeld(hit: BlockHit): boolean {
	return current(hit);
}

export function blockAt(view: EditorView, clientX: number, clientY: number): BlockHit | null {
	for (const hit of landed ? [landed.block] : askedAt(view, clientY)) {
		if (!current(hit) && !(hit.wrap.isConnected && blockOwnerUnread(hit.pageId, hit.sourcePath))) continue;
		const r = blockRect(hit);
		if (clientX >= r.left && clientX < (landedOn(hit)?.right ?? rightEdge(hit, r)) && clientY >= r.top && clientY < r.bottom) return hit;
	}
	return null;
}
