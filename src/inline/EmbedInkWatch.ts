import { timerHost } from "../util/RuntimeScheduler";
import { runDetached } from "../util/Detached";
import { InkStroke } from "../ink/Stroke";
import { armPrintSwap, printing, printVectorFor } from "./EmbedInkPrint";
import { embedInkInPopover, embedInkIsCollapsed, embedInkIsLiveEditorBlock, embedInkIsSectionEmbed, embedInkKeepWaiting, embedInkResolveRoot, embedInkRetryDelay } from "./EmbedInkRoot";
import { type EmbedInkLineSource, lineSources, recordLines } from "./EmbedInkMeasure";
import { anchorLayer, anchorSizer, diagnose, emptyLayer, layers, MARKER_ATTR, paint, queueReplace, reserveLeft, strokesFor, sweepDisconnected } from "./EmbedInk";

const pendingWaits = new Set<() => void>();
export const pendingWaitPaths = new Map<() => void, { path: string }>();
const bodyWatches = new Map<HTMLElement, { observer: MutationObserver; probes: Set<() => void> }>();
const sizeWatches = new Map<HTMLElement, () => void>();

const anchorWatches = new Map<HTMLElement, { stop(): void; sizer: HTMLElement | null; boxes: HTMLElement[] }>();

function embedBoxes(root: HTMLElement): HTMLElement[] {
	const out: HTMLElement[] = [];
	const kids = root.children as ArrayLike<Element> | undefined;
	if (!kids) return out;
	for (let i = 0; i < kids.length; i++) {
		const kid = kids[i] as HTMLElement | undefined;
		if (kid && !kid.classList?.contains("handwriting-embed-ink")) out.push(kid);
	}
	return out;
}

export function embedInkAnchorWatchCount(): number {
	return anchorWatches.size;
}

export function embedInkPendingWaitCount(): number {
	return pendingWaits.size;
}

export function embedInkSizeWatchCount(): number {
	return sizeWatches.size;
}

export function sweepSizeWatches(): void {
	if (anchorWatches.size > 0) {
		for (const root of [...anchorWatches.keys()]) if (!root.isConnected) stopAnchorWatch(root);
	}
	if (sizeWatches.size === 0) return;
	for (const root of [...sizeWatches.keys()]) {
		if (!root.isConnected) stopSizeWatch(root);
	}
}

export function attachEmbedInk(
	root: HTMLElement,
	path: string,
	strokes: readonly InkStroke[]
): void {
	sweepDisconnected();
	layers.set(root, path);
	const win = root.ownerDocument.defaultView ?? window;
	armPrintSwap(win);
	paint(root, path, strokes);
	if (printing.has(win)) printVectorFor(root, path, true);
}

export function attachEmbedInkOnceReady(
	el: HTMLElement,
	container: HTMLElement | null,
	path: string,
	strokes: () => readonly InkStroke[],
	wholeNote?: () => Promise<boolean>,
	popoverProven = false,
	lines?: EmbedInkLineSource
): () => void {
	if (embedInkIsLiveEditorBlock(el, container)) return () => {};
	if (embedInkIsSectionEmbed(el, container)) {
		const own = embedInkResolveRoot(el, container).root;
		for (const root of own?.classList?.contains("inline-title") ? [...layers.keys()] : [own]) {
			if (!root?.getAttribute?.(MARKER_ATTR) || !embedInkIsSectionEmbed(root, null)) continue;
			layers.delete(root);
			root.removeAttribute(MARKER_ATTR);
			emptyLayer(root);
		}
		return () => {};
	}
	if (!popoverProven && embedInkInPopover(el, container)) {
		if (!wholeNote) return () => {};
		let cancelled = false;
		let inner: (() => void) | null = null;
		runDetached(
			wholeNote().then((whole) => {
				if (whole && !cancelled) inner = attachEmbedInkOnceReady(el, container, path, strokes, undefined, true, lines);
			}),
			"check whether a hover preview rendered the whole note"
		);
		return () => {
			cancelled = true;
			inner?.();
		};
	}
	const immediate = embedInkResolveRoot(el, container);
	if (immediate.root) {
		if (lines) recordLines(immediate.root, el, lines);
		attachEmbedInk(immediate.root, path, strokes());
		diagnose?.(immediate.via, path, 0);
		return () => {};
	}
	const view = el.ownerDocument?.defaultView ?? null;
	const started = Date.now();
	let timer: number | null = null;
	let unwatchBody: (() => void) | null = null;
	let done = false;
	const wait = { path };

	const cancel = (): void => {
		if (done) return;
		done = true;
		if (timer !== null) {
			clearTimer(view, timer);
			timer = null;
		}
		unwatchBody?.();
		unwatchBody = null;
		pendingWaits.delete(cancel);
		pendingWaitPaths.delete(cancel);
	};

	const settle = (via: "observer" | "timer"): boolean => {
		if (done) return false;
		if (
			embedInkIsLiveEditorBlock(el, container) ||
			embedInkIsSectionEmbed(el, container) ||
			(!popoverProven && embedInkInPopover(el, container))
		) {
			cancel();
			return true;
		}
		const late = embedInkResolveRoot(el, container);
		if (!late.root) return false;
		const waited = Date.now() - started;
		const shown = wait.path;
		cancel();
		if (lines) recordLines(late.root, el, lines);
		attachEmbedInk(late.root, shown, shown === path ? strokes() : strokesFor ? strokesFor(shown) : []);
		diagnose?.(via, shown, waited);
		return true;
	};

	const tick = (): void => {
		timer = null;
		if (done) return;
		if (settle("timer")) return;
		const elapsed = Date.now() - started;
		if (!embedInkKeepWaiting(elapsed)) {
			cancel();
			diagnose?.("none", path, elapsed);
			return;
		}
		timer = setTimer(view, tick, embedInkRetryDelay(elapsed));
	};

	pendingWaits.add(cancel);
	pendingWaitPaths.set(cancel, wait);
	const body = el.ownerDocument?.body ?? el.ownerDocument?.documentElement ?? null;
	unwatchBody = watchBodyForSections(view, body, () => void settle("observer"));
	if (!done) timer = setTimer(view, tick, embedInkRetryDelay(0));
	return cancel;
}

function watchBodyForSections(
	view: Document["defaultView"],
	body: HTMLElement | null,
	probe: () => void
): (() => void) | null {
	const MO = view?.MutationObserver ?? null;
	if (!MO || !body) return null;
	let entry = bodyWatches.get(body);
	if (!entry) {
		const probes = new Set<() => void>();
		const observer = new MO(() => {
			for (const p of [...probes]) p();
		});
		observer.observe(body, { childList: true, subtree: true });
		entry = { observer, probes };
		bodyWatches.set(body, entry);
	}
	entry.probes.add(probe);
	return () => {
		const live = bodyWatches.get(body);
		if (!live) return;
		live.probes.delete(probe);
		if (live.probes.size > 0) return;
		live.observer.disconnect();
		bodyWatches.delete(body);
	};
}

export function setTimer(view: Window | null, fn: () => void, ms: number): number {
	if (view && typeof view.setTimeout === "function") return view.setTimeout(fn, ms);
	return timerHost().setTimeout(fn, ms);
}

export function clearTimer(view: Window | null, handle: number): void {
	if (view && typeof view.clearTimeout === "function") {
		view.clearTimeout(handle);
		return;
	}
	timerHost().clearTimeout(handle);
}

export function cancelPendingWaits(): void {
	for (const cancel of [...pendingWaits]) cancel();
	pendingWaits.clear();
	pendingWaitPaths.clear();
	for (const { observer } of bodyWatches.values()) observer.disconnect();
	bodyWatches.clear();
}

export function stopSizeWatch(root: HTMLElement): void {
	const stop = sizeWatches.get(root);
	if (!stop) return;
	stop();
	sizeWatches.delete(root);
}

export function stopAllSizeWatches(): void {
	for (const stop of [...sizeWatches.values()]) stop();
	sizeWatches.clear();
}

export function stopAnchorWatch(root: HTMLElement): void {
	const watch = anchorWatches.get(root);
	if (!watch) return;
	watch.stop();
	anchorWatches.delete(root);
}

export function stopAllAnchorWatches(): void {
	for (const watch of [...anchorWatches.values()]) watch.stop();
	anchorWatches.clear();
}

export function watchAnchor(root: HTMLElement): void {
	if (anchorWatches.has(root)) return;
	const reading = root.classList?.contains("markdown-preview-view") === true;
	if (!reading && !(lineSources.has(root) && root.classList?.contains("markdown-embed-content") === true)) return;
	const RO = root.ownerDocument?.defaultView?.ResizeObserver ?? null;
	if (!RO) return;
	const sync = (): void => {
		if (anchorWatches.get(root) !== watch) return;
		if (!root.isConnected) {
			stopAnchorWatch(root);
			return;
		}
		if (!reading) {
			const boxes = embedBoxes(root);
			if (boxes.length !== watch.boxes.length || boxes.some((b, i) => b !== watch.boxes[i])) {
				for (const b of watch.boxes) ro.unobserve(b);
				watch.boxes = boxes;
				for (const b of boxes) ro.observe(b);
			}
		}
		const sizer = anchorSizer(root);
		if (watch.sizer !== sizer) {
			if (watch.sizer) ro.unobserve(watch.sizer);
			watch.sizer = sizer;
			if (sizer) ro.observe(sizer);
			sections?.disconnect();
			if (sizer) sections?.observe(sizer, { childList: true });
		}
		const canvas = root.querySelector<HTMLCanvasElement>(":scope > canvas.handwriting-embed-ink");
		if (canvas) reserveLeft(root);
		if (canvas) anchorLayer(root, canvas, true);
		const svg = root.querySelector<SVGSVGElement>(":scope > svg.handwriting-embed-ink");
		if (svg) anchorLayer(root, svg, !canvas);
		if (canvas && lineSources.has(root)) queueReplace(root);
	};
	const ro = new RO(sync);
	const MO = root.ownerDocument?.defaultView?.MutationObserver ?? null;
	const mo = MO ? new MO(sync) : null;
	const sections = MO
		? new MO(() => {
			if (anchorWatches.get(root) === watch && lineSources.has(root)) queueReplace(root);
		})
		: null;
	const watch = { sizer: null as HTMLElement | null, boxes: [] as HTMLElement[], stop: () => { ro.disconnect(); mo?.disconnect(); sections?.disconnect(); } };
	anchorWatches.set(root, watch);
	ro.observe(root);
	mo?.observe(root, { childList: true });
	sync();
}

export function watchIfCollapsed(root: HTMLElement, path: string): void {
	if (typeof root.getBoundingClientRect !== "function") return;
	if (root.isConnected === false) {
		stopSizeWatch(root);
		return;
	}
	const view = root.ownerDocument?.defaultView ?? null;
	const RO = view?.ResizeObserver ?? null;
	if (!RO) return;
	if (!embedInkIsCollapsed(root.getBoundingClientRect())) {
		stopSizeWatch(root);
		return;
	}
	if (sizeWatches.has(root)) return;
	const ro = new RO(() => {
		if (!sizeWatches.has(root)) return;
		if (embedInkIsCollapsed(root.getBoundingClientRect())) return;
		stopSizeWatch(root);
		root.removeAttribute(MARKER_ATTR);
		const shown = layers.get(root) ?? path;
		paint(root, shown, strokesFor ? strokesFor(shown) : []);
	});
	ro.observe(root);
	sizeWatches.set(root, () => ro.disconnect());
}
