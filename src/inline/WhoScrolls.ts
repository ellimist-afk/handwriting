interface Scroll { top: number; left: number; others: number; ours: boolean }
const watched = new WeakMap<Element, Scroll>();

export function watchScroll(pane: Element): void { if (!watched.has(pane)) watched.set(pane, { top: pane.scrollTop, left: pane.scrollLeft, others: 0, ours: false }); }
export function scrollUnwatched(pane: Element): void { watched.delete(pane); }
export const scrollWatched = (pane: Element): boolean => watched.has(pane);

export function scrolledByOthers(pane: Element): number {
	const s = watched.get(pane);
	if (!s) return 0;
	const { scrollTop: top, scrollLeft: left } = pane, shorter = (now: number, was: number, end: number): boolean => now < was && now >= end - 1;
	const went = (Math.abs(top - s.top) > 1 && !shorter(top, s.top, pane.scrollHeight - pane.clientHeight)) || (Math.abs(left - s.left) > 1 && !shorter(left, s.left, pane.scrollWidth - pane.clientWidth));
	if (went && !s.ours) s.others++;
	s.top = top;
	s.left = left;
	return s.others;
}

export function othersMayScroll(pane: Element): void {
	const s = watched.get(pane);
	if (s) s.others++;
}

export function weScroll(pane: Element): void {
	const s = watched.get(pane);
	if (!s || s.ours) return;
	scrolledByOthers(pane);
	s.ours = true;
	queueMicrotask(() => { scrolledByOthers(pane); s.ours = false; });
}
