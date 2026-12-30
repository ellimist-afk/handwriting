import type { EditorView } from "@codemirror/view";
import type { PenSample } from "../input/PointerRouter";
import type { InkOp } from "../inline/InkHistory";
import { inlineEraserRadiusPx } from "../inline/InkOverlayToolState";
import { noteToVisual } from "../inline/ZoomScale";
import { blockPlace, blockPlaces, type BlockHit, type BlockPlace } from "./BlockHits";
import { BlockPenContact } from "./BlockPenContact";

const past = (v: number, lo: number, hi: number): number => Math.max(lo - v, 0, v - hi);

export class EraserBlocks {
	private readonly met = new Map<string, { hit: BlockHit; contact: BlockPenContact | null }>();
	private places: BlockPlace[] | null = null;
	private bare = new Set<BlockPlace>();

	constructor(private readonly view: EditorView, private readonly begun?: string) {}

	moved(): void {
		this.places = null;
	}

	move(samples: readonly PenSample[], layer: { left: number; top: number }, k: number, covered: (s: PenSample) => boolean): void {
		const x = (s: PenSample): number => layer.left + noteToVisual(s.x, k), y = (s: PenSample): number => layer.top + noteToVisual(s.y, k);
		if (!this.places) {
			this.places = blockPlaces(this.view).filter((p) => p.hit.pageId !== this.begun);
			this.bare = new Set(this.places.filter((p) => p.hit.layout() === null));
		}
		for (let p: BlockPlace | undefined; (p = [...this.bare].find((b) => samples.some((s) => past(y(s), b.top, b.bottom) <= inlineEraserRadiusPx))); ) {
			const { bottom } = p;
			this.bare.delete(p);
			if (p.hit.layout() === null) p.hit.layOut?.()();
			Object.assign(p, blockPlace(p.hit));
			if (p.bottom !== bottom) for (const q of this.places) Object.assign(q, blockPlace(q.hit));
		}
		for (const p of this.places) {
			const over = samples.filter((s) => Math.hypot(past(x(s), p.left, p.right), past(y(s), p.top, p.bottom)) <= inlineEraserRadiusPx && !covered(s));
			if (over.length === 0) continue;
			let to = this.met.get(p.hit.pageId);
			if (!to) {
				const s = over.shift()!;
				to = { hit: p.hit, contact: BlockPenContact.start(p.hit, s, { clientX: x(s), clientY: y(s), pointerType: "pen" }, k, true) };
				this.met.set(p.hit.pageId, to);
			}
			if (to.hit === p.hit) to.contact?.moveFrom(p, layer, k, over);
		}
	}

	lift(): InkOp[] {
		return [...this.met.values()].flatMap(({ contact }) => contact?.lift() ?? []);
	}

	cancel(): void {
		for (const { contact } of this.met.values()) contact?.cancel();
	}

	holds(pageId: string): boolean {
		return this.met.get(pageId)?.contact?.holdsCopy === true;
	}

	lose(lost: (hit: BlockHit) => boolean): void {
		for (const { contact } of this.met.values()) if (contact && lost(contact.hit)) contact.loseBlock();
	}
}
