import { loadImages, withMobileImages } from "../images/NoteImageExport";
import { Platform } from "obsidian";
import { timerHost } from "../util/RuntimeScheduler";
import { embedInkRootIsEmbed, layers, sweepDisconnected } from "./EmbedInk";
import { countPrintSwap, isPrintContainer, printVectorFor } from "./EmbedInkPrint";

const CANVAS_SEL = "canvas.handwriting-embed-ink";

export const MOBILE_EXPORT_WAIT_MS = 5000;

function isExportDiv(node: Node | null | undefined, body: HTMLElement): node is HTMLElement {
	const el = node as HTMLElement | null | undefined;
	return !!el && el.parentElement === body && el.tagName === "DIV" && el.classList?.contains("print") === true;
}

export function exportDivOf(el: Element): HTMLElement | null {
	const div = el.closest?.(".print");
	const body = el.ownerDocument?.body;
	return body && isExportDiv(div, body) ? div : null;
}

export function mobileExportDiv(el: Element): HTMLElement | null {
	if (!Platform.isMobileApp) return null;
	return exportDivOf(el);
}

export function mobileExportWait(el: HTMLElement, loading: Promise<unknown> | null, path: string): Promise<void> | undefined {
	if (!exportDivOf(el)) return undefined;
	const pending = Platform.isMobileApp && loading ? loading : loadImages(path);
	if (!pending) return undefined;
	const host = timerHost(el.ownerDocument?.defaultView);
	return new Promise<void>((resolve) => {
		let expired = false;
		const cap = host.setTimeout(() => {
			expired = true;
			resolve();
		}, MOBILE_EXPORT_WAIT_MS);
		const done = () => {
			host.clearTimeout(cap);
			resolve();
		};
		const ready = async () => {
			await pending;
			let next: Promise<void> | undefined;
			while (!expired && (next = loadImages(path))) await next;
		};
		ready().then(done, done);
	});
}

function isExportRoot(root: HTMLElement, div: HTMLElement): boolean {
	return root.parentElement === div && isPrintContainer(root);
}

const pinned = new WeakSet<HTMLElement>();

function pinPadding(root: HTMLElement): void {
	if (pinned.has(root)) return;
	const style = root.ownerDocument?.defaultView?.getComputedStyle?.(root);
	if (!style) return;
	pinned.add(root);
	root.style.paddingLeft = style.paddingLeft;
	root.style.paddingRight = style.paddingRight;
	root.style.paddingTop = style.paddingTop;
}

const pinnedViews = new WeakSet<HTMLElement>();

function pinEmbedView(root: HTMLElement, div: HTMLElement): void {
	if (!embedInkRootIsEmbed(root) || !root.querySelector(":scope > svg.handwriting-embed-ink")) return;
	for (let box: HTMLElement | null = root; box && box !== div; box = box.parentElement) {
		if (embedInkRootIsEmbed(box)) pinView(box.querySelector<HTMLElement>(":scope > .markdown-preview-view"));
	}
}

function pinView(view: HTMLElement | null): void {
	if (!view || pinnedViews.has(view)) return;
	const style = view.ownerDocument?.defaultView?.getComputedStyle?.(view);
	if (!style || !(Number.parseFloat(style.width) > 0)) return;
	pinnedViews.add(view);
	view.style.paddingTop = style.paddingTop;
	view.style.paddingRight = style.paddingRight;
	view.style.paddingBottom = style.paddingBottom;
	view.style.paddingLeft = style.paddingLeft;
	view.style.maxWidth = style.width;
}

const HOST_STRIP_SEL = ":scope > * > svg.handwriting-embed-ink-strip";

const EMBED_SEL = ".internal-embed, .inline-embed";

const P_CLOSER_SEL = [
	"address", "article", "aside", "blockquote", "center", "details", "dialog", "dir", "div", "dl", "dd", "dt", "fieldset",
	"figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "listing",
	"main", "menu", "nav", "ol", "p", "plaintext", "pre", "search", "section", "summary", "table", "ul", "xmp",
].join(", ");

const heldLines = new WeakSet<Element>();

export function isHeldLine(el: Element | null | undefined): boolean {
	return !!el && heldLines.has(el);
}

const takenLines = new WeakSet<Element>();

function linesToHold(root: HTMLElement): HTMLElement[] {
	const out = new Set<HTMLElement>();
	for (const strip of Array.from(root.querySelectorAll(HOST_STRIP_SEL))) {
		const block = strip.parentElement;
		if (!block) continue;
		for (const span of Array.from(block.querySelectorAll<HTMLElement>(EMBED_SEL))) {
			if (!span.querySelector(P_CLOSER_SEL)) continue;
			const line = span.parentElement;
			if (line && line.tagName === "P" && !takenLines.has(line)) out.add(line);
		}
	}
	return [...out];
}

function holdHostLines(root: HTMLElement): void {
	for (const line of linesToHold(root)) holdLine(line);
}

function holdLine(line: HTMLElement): void {
	takenLines.add(line);
	const style = line.ownerDocument?.defaultView?.getComputedStyle?.(line);
	if (!style) return;
	const div = createDiv();
	for (const attr of Array.from(line.attributes)) div.setAttribute(attr.name, attr.value);
	div.style.marginTop = style.marginTop;
	div.style.marginBottom = style.marginBottom;
	heldLines.add(div);
	while (line.firstChild) div.appendChild(line.firstChild);
	line.replaceWith(div);
}

function unzoomed(div: HTMLElement, fn: () => void): void {
	const zoom = div.style.zoom;
	if (zoom) div.style.removeProperty("zoom");
	try {
		fn();
	} finally {
		if (zoom) div.style.zoom = zoom;
	}
}

const cutTops = new WeakMap<HTMLElement, number[]>();

const TOP_MOVE_PX = 0.5;

function childTops(root: HTMLElement): number[] {
	const top = root.getBoundingClientRect().top;
	return Array.from(root.children, (child) => child.getBoundingClientRect().top - top);
}

function noteCut(root: HTMLElement): void {
	cutTops.set(root, childTops(root));
}

function stripsStale(root: HTMLElement): boolean {
	const was = cutTops.get(root);
	if (!was) return false;
	if (linesToHold(root).length > 0) return true;
	const now = childTops(root);
	return now.length !== was.length || now.some((top, i) => Math.abs(top - (was[i] ?? top)) > TOP_MOVE_PX);
}

const OWN_NODE_SEL = "svg.handwriting-embed-ink, svg.handwriting-embed-ink-strip, canvas.handwriting-embed-ink";

function lateEntry(node: Node, div: HTMLElement): boolean {
	if (!div.contains(node)) return false;
	const el = (node.nodeType === 1 ? node : node.parentNode) as Element | null;
	return !el || typeof el.closest !== "function" || el.closest(OWN_NODE_SEL) === null;
}

function staleRoots(div: HTMLElement, out: Set<HTMLElement>): void {
	try {
		unzoomed(div, () => {
			for (const root of layers.keys()) {
				if (!out.has(root) && isExportRoot(root, div) && stripsStale(root)) out.add(root);
			}
		});
	} catch (error) {
		console.error("[handwriting] look again at a phone or tablet export", error);
	}
}

export function buildMobileExport(root: HTMLElement, path: string, div: HTMLElement, pinView = true): void {
	const zoomed = div.style.zoom !== "";
	unzoomed(div, () => {
		printVectorFor(root, path, false);
		const outer = isExportRoot(root, div);
		if (outer) pinPadding(root);
		withMobileImages(div, path, () => printVectorFor(root, path, true, true));
		if (pinView && zoomed) {
			if (outer) {
				noteCut(root);
				holdHostLines(root);
			} else pinEmbedView(root, div);
		}
	});
}

interface ExportWatch {
	zoom: string;
	observers: MutationObserver[];
}

function buildInside(div: HTMLElement, only: Set<HTMLElement> | null): void {
	if (!Platform.isMobileApp) return;
	sweepDisconnected();
	const inner: Array<[HTMLElement, string]> = [];
	const outer: Array<[HTMLElement, string]> = [];
	for (const [root, path] of layers) {
		if (!div.contains(root) || (only !== null && !only.has(root))) continue;
		(isExportRoot(root, div) ? outer : inner).push([root, path]);
	}
	if (inner.length + outer.length === 0) return;
	countPrintSwap();
	for (const [root, path] of [...inner, ...outer]) {
		try {
			buildMobileExport(root, path, div, false);
		} catch (error) {
			console.error("[handwriting] build ink for a phone or tablet export", error);
		}
	}
	try {
		unzoomed(div, () => {
			for (const [root] of inner) pinEmbedView(root, div);
			for (const [root] of outer) {
				noteCut(root);
				holdHostLines(root);
			}
		});
	} catch (error) {
		console.error("[handwriting] pin an embed for a phone or tablet export", error);
	}
}

function canvasRoots(node: Node, out: Set<HTMLElement>): void {
	const el = node as Element;
	if (typeof el.matches !== "function") return;
	const found = el.matches(CANVAS_SEL) ? [el] : Array.from(el.querySelectorAll(CANVAS_SEL));
	for (const canvas of found) {
		const root = canvas.parentElement;
		if (root && layers.has(root)) out.add(root);
	}
}

export function armMobileExport(win: Window): (() => void) | null {
	if (!Platform.isMobileApp) return null;
	const body = win.document?.body;
	const Observer = (win as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver;
	if (!body || typeof Observer !== "function") return null;
	const watched = new Map<HTMLElement, ExportWatch>();
	const unwatch = (div: HTMLElement) => {
		const w = watched.get(div);
		if (!w) return;
		watched.delete(div);
		for (const o of w.observers) o.disconnect();
	};
	const watch = (div: HTMLElement) => {
		if (watched.has(div)) return;
		const w: ExportWatch = { zoom: "", observers: [] };
		watched.set(div, w);
		const onStyle = new Observer(() => {
			const zoom = div.style.zoom;
			if (!zoom || zoom === w.zoom || !div.isConnected) return;
			w.zoom = zoom;
			buildInside(div, null);
		});
		onStyle.observe(div, { attributes: true, attributeFilter: ["style"] });
		const onTree = new Observer((records) => {
			if (!div.style.zoom || !div.isConnected) return;
			const roots = new Set<HTMLElement>();
			let entered = false;
			for (const r of records) {
				for (const node of Array.from(r.addedNodes)) {
					if (heldLines.has(node as Element)) continue;
					canvasRoots(node, roots);
					if (!entered && lateEntry(node, div)) entered = true;
				}
			}
			if (entered) staleRoots(div, roots);
			if (roots.size > 0) buildInside(div, roots);
		});
		onTree.observe(div, { childList: true, subtree: true });
		w.observers.push(onStyle, onTree);
	};
	const onBody = new Observer((records) => {
		for (const r of records) {
			for (const node of Array.from(r.removedNodes)) unwatch(node as HTMLElement);
			for (const node of Array.from(r.addedNodes)) if (isExportDiv(node, body)) watch(node);
		}
	});
	onBody.observe(body, { childList: true });
	for (const node of Array.from(body.querySelectorAll(":scope > div.print"))) if (isExportDiv(node, body)) watch(node);
	return () => {
		onBody.disconnect();
		for (const div of [...watched.keys()]) unwatch(div);
	};
}
