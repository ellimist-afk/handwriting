import type { PenSample } from "../input/PointerRouter";
import type { InlinePenRouter } from "./InlinePenRouter";
import { tr } from "./InlinePenRouterTrace";
import { diagnosticsEnabled } from "../diag/DiagSwitch";

export interface HeldRaw {
	readonly e: PointerEvent;
	readonly events: readonly PointerEvent[];
}

export const RAW_LIFT_WAIT_MS = 100;

export function mergeByFullerList<T extends { readonly timeStamp: number }>(lists: readonly (readonly T[])[]): T[] {
	const from = new Map<number, { list: number; count: number }>();
	lists.forEach((list, li) => {
		const counts = new Map<number, number>();
		for (const s of list) counts.set(s.timeStamp, (counts.get(s.timeStamp) ?? 0) + 1);
		for (const [ts, count] of counts) {
			const best = from.get(ts);
			if (best === undefined || count > best.count) from.set(ts, { list: li, count });
		}
	});
	const merged: T[] = [];
	lists.forEach((list, li) => {
		for (const s of list) if (from.get(s.timeStamp)?.list === li) merged.push(s);
	});
	return merged.sort((a, b) => a.timeStamp - b.timeStamp);
}

export function mergeHeldRaw(r: InlinePenRouter, moveEvents: readonly PointerEvent[]): PointerEvent[] {
	return mergeByFullerList([moveEvents, ...r.inkFeed.takeHeld().map((held) => held.events)]);
}

export function traceHeldAtEnd(e: PointerEvent | null, raws: number, endedBy: string): void {
	if (raws > 0 && diagnosticsEnabled()) tr("held-raw", e, `held raw at stroke end (${endedBy}): ${raws} raw(s), no move after them`, undefined, "annotation");
}

export function releaseHeldRaw(r: InlinePenRouter, e: PointerEvent | null, endedBy: string | null): number {
	let inked = 0;
	const raws = r.inkFeed.takeHeld();
	if (endedBy !== null) traceHeldAtEnd(e, raws.length, endedBy);
	for (const held of raws) {
		const fed = r.inkFeed.feed(held.events.map((ce) => ce.timeStamp));
		const samples: PenSample[] = [];
		for (const i of fed) {
			const ce = held.events[i];
			if (ce !== undefined) samples.push(r.sampleFrom(ce));
		}
		if (samples.length > 0) {
			r.cb.onPenRaw(r.smoothed(samples), held.e);
			inked += samples.length;
		}
	}
	return inked;
}
