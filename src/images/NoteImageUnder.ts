import { BEHIND_CLASS } from "./NoteImage";

type Layer = HTMLCanvasElement | SVGSVGElement;
type Under = { layer: Layer; box: HTMLElement; inner: SVGSVGElement; watch: MutationObserver; parent: HTMLElement | null };

const SVG_NS = "http://www.w3.org/2000/svg";
const HTML_NS = "http://www.w3.org/1999/xhtml";
const LAYER_CLASS = "handwriting-embed-ink";
const STRIPPED_CLASS = "is-stripped";

const unders = new WeakMap<Element, Under>();
const live = new Set<Under>();
let due = false;
const isolated = new WeakSet<HTMLElement>();

function put(style: CSSStyleDeclaration, key: "left" | "top" | "width" | "height" | "display", value: string): void {
	if (style[key] !== value) style[key] = value;
}

function follow(layer: Layer, under: Under): boolean {
	const parent = layer.parentElement;
	if (!parent) return false;
	if (under.parent !== parent) {
		release(under);
		under.parent = parent;
		under.watch.observe(parent, { childList: true });
	}
	if (under.box.parentNode !== parent || under.box.previousSibling !== layer) parent.insertBefore(under.box, layer.nextSibling);
	if (parent.style.isolation !== "isolate") {
		parent.setCssStyles({ isolation: "isolate" });
		isolated.add(parent);
	}
	const from = layer.style, to = under.box.style;
	put(to, "left", from.left);
	put(to, "top", from.top);
	put(to, "display", from.display === "none" || layer.classList.contains(STRIPPED_CLASS) ? "none" : "");
	if (layer.namespaceURI === SVG_NS) {
		for (const name of ["viewBox", "width", "height"]) {
			const value = layer.getAttribute(name);
			if (value !== null && under.inner.getAttribute(name) !== value) under.inner.setAttribute(name, value);
		}
	} else {
		put(under.inner.style, "width", from.width);
		put(under.inner.style, "height", from.height);
	}
	return true;
}

function release(under: Under): void {
	const parent = under.parent;
	under.box.remove();
	under.parent = null;
	if (!parent || !isolated.has(parent) || parent.querySelector(":scope > ." + BEHIND_CLASS)) return;
	isolated.delete(parent);
	parent.style.removeProperty("isolation");
	if (parent.getAttribute("style") === "") parent.removeAttribute("style");
}

export function dropUnder(layer: Element): void {
	const under = unders.get(layer);
	if (!under) return;
	unders.delete(layer);
	live.delete(under);
	under.watch.disconnect();
	release(under);
}

export function settleUnders(): void {
	due = false;
	for (const under of [...live]) if (!follow(under.layer, under)) dropUnder(under.layer);
}

export function underLayer(layer: Layer): SVGSVGElement | null {
	const doc = layer.ownerDocument;
	if (!doc || typeof MutationObserver === "undefined" || typeof doc.createElementNS !== "function") return null;
	let under = unders.get(layer);
	if (!under) {
		const box = doc.createElementNS(HTML_NS, "div");
		box.className = LAYER_CLASS + " " + BEHIND_CLASS;
		box.setAttribute("aria-hidden", "true");
		const inner = doc.createElementNS(SVG_NS, "svg");
		inner.setAttribute("preserveAspectRatio", "none");
		inner.setCssStyles({ display: "block" });
		box.appendChild(inner);
		const made: Under = { layer, box, inner, parent: null, watch: new MutationObserver(() => { if (!follow(layer, made)) dropUnder(layer); }) };
		made.watch.observe(layer, { attributes: true, attributeFilter: ["style", "class", "viewBox", "width", "height"] });
		unders.set(layer, made);
		live.add(made);
		under = made;
	}
	while (under.inner.firstChild) under.inner.removeChild(under.inner.firstChild);
	if (!follow(layer, under) && !due) {
		due = true;
		queueMicrotask(() => { if (due) settleUnders(); });
	}
	return under.inner;
}
