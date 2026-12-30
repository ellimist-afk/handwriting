import { contentOriginLeft } from "../../src/inline/ContentOrigin";
import {
	effectiveScale,
	fontZoomFactor,
	noteToVisual,
	visualToNote,
} from "../../src/inline/ZoomScale";
import { bandFor, type BandViewport } from "../../src/inline/ScrollBand";
import { Camera } from "../../src/camera/Camera";

export interface SyncState {
	overlayLeft: number;
	overlayTop: number;
	overlayVisualWidth: number;
	overlayLayoutWidth: number;
	cssScale: number;
	fontPx: number;
	fontZoom: number;
	scale: number;
	origin: number;
	contentLeft: number;
	contentWidth: number;
	lineLeft: number;
	lineWidth: number;
	lineLayoutWidth: number;
	markX: number;
	linePaddingLeft: number;
	markOffsetInLine: number;
	rootFontPx: number;
}

export interface Capture {
	world: number;
	at: SyncState;
}

export type ResyncMode = "full" | "syncOnly" | "none";

export interface LawProbe {
	predicted: number;
	actual: number;
	error: number;
	before: SyncState;
	after: SyncState;
	world: number;
	mode: ResyncMode;
}

interface CameraApi {
	build(): void;
	setPaneWidth(px: number): void;
	setReadable(on: boolean): void;
	setEditorFontPx(px: number): void;
	setRootFontPx(px: number): void;
	syncBand(): void;
	sync(): SyncState;
	capture(): Capture;
	probe(cap: Capture, mode: ResyncMode): LawProbe;
	displacement(): { M: number; contentLeft: number; origin: number; contentWidth: number; lineLeft: number; lineWidth: number; paneWidth: number };
	ancestorTransforms(): AncestorNote[];
}

export interface AncestorNote {
	tag: string;
	cls: string;
	transform: string;
	zoom: string;
	scale: string;
	contain: string;
	filter: string;
	perspective: string;
	ratio: number | null;
}

declare global {
	interface Window {
		__hwcam: CameraApi;
	}
}

const el = (tag: string, cls: string): HTMLElement => {
	const node = document.createElement(tag);
	if (cls) node.className = cls;
	return node;
};

let refFontPx = 0;
let cachedFontZoom = 1;
let cachedFontStr = "";
let cachedCssScale = 1;
const camera = new Camera();

function need(id: string): HTMLElement {
	const node = document.getElementById(id);
	if (!(node instanceof HTMLElement)) throw new Error(`fixture not built: #${id}`);
	return node;
}

function build(): void {
	document.body.innerHTML = "";
	refFontPx = 0;
	cachedFontZoom = 1;
	cachedFontStr = "";
	cachedCssScale = 1;

	const app = el("div", "app-container");
	const main = el("div", "horizontal-main-container");
	const workspace = el("div", "workspace");
	const split = el("div", "workspace-split mod-vertical mod-root");
	const tabs = el("div", "workspace-tabs mod-top mod-active");
	const tabContainer = el("div", "workspace-tab-container");
	const leaf = el("div", "workspace-leaf");
	const leafContent = el("div", "workspace-leaf-content");
	leafContent.setAttribute("data-type", "markdown");
	leafContent.setAttribute("data-mode", "source");
	leafContent.id = "leaf-content";
	const viewContent = el("div", "view-content");
	const sourceView = el(
		"div",
		"markdown-source-view cm-s-obsidian mod-cm6 is-live-preview is-readable-line-width"
	);
	sourceView.id = "source-view";
	const editor = el("div", "cm-editor");
	editor.id = "editor";
	const scroller = el("div", "cm-scroller");
	scroller.id = "scroller";
	const sizer = el("div", "cm-sizer");
	sizer.id = "sizer";
	const container = el("div", "cm-contentContainer");
	const content = el("div", "cm-content cm-lineWrapping");
	content.id = "content";
	content.setAttribute("contenteditable", "true");

	const marker = el("div", "hw-block-marker");
	marker.id = "block-marker";
	marker.style.width = "0px";
	marker.style.height = "0px";
	content.appendChild(marker);

	for (let i = 0; i < 4; i++) {
		const line = el("div", "cm-line");
		line.id = `line${i}`;
		const shim = el("span", "hw-shim");
		shim.style.display = "inline-block";
		shim.style.width = "12em";
		shim.style.height = "1em";
		shim.style.verticalAlign = "baseline";
		line.appendChild(shim);
		const mark = el("span", "hw-mark");
		mark.id = `mark${i}`;
		mark.style.display = "inline-block";
		mark.style.width = "2em";
		mark.style.height = "1em";
		line.appendChild(mark);
		content.appendChild(line);
	}

	container.appendChild(content);
	sizer.appendChild(container);
	scroller.appendChild(sizer);

	const overlay = el("div", "handwriting-ink-overlay");
	overlay.id = "overlay";
	overlay.style.position = "absolute";
	overlay.style.left = "0";
	overlay.style.top = "0";
	overlay.style.width = "0";
	overlay.style.height = "0";
	overlay.style.overflow = "hidden";
	overlay.style.pointerEvents = "none";
	overlay.style.zIndex = "250";
	scroller.appendChild(overlay);

	editor.appendChild(scroller);
	sourceView.appendChild(editor);
	viewContent.appendChild(sourceView);
	leafContent.appendChild(viewContent);
	leaf.appendChild(leafContent);
	tabContainer.appendChild(leaf);
	tabs.appendChild(tabContainer);
	split.appendChild(tabs);
	workspace.appendChild(split);
	main.appendChild(workspace);
	app.appendChild(main);
	document.body.appendChild(app);

	if (getComputedStyle(scroller).position === "static") {
		scroller.style.position = "relative";
	}
}

function setPaneWidth(px: number): void {
	const leafContent = need("leaf-content");
	leafContent.style.width = `${px}px`;
	leafContent.style.height = "760px";
}

function setReadable(on: boolean): void {
	need("source-view").classList.toggle("is-readable-line-width", on);
}

function setEditorFontPx(px: number): void {
	document.body.style.setProperty("--font-text-size", `${px}px`);
}

function setRootFontPx(px: number): void {
	document.documentElement.style.fontSize = `${px}px`;
}

function syncBand(): void {
	const scroller = need("scroller");
	const overlay = need("overlay");
	const viewport: BandViewport = {
		scrollLeft: scroller.scrollLeft,
		scrollTop: scroller.scrollTop,
		clientWidth: scroller.clientWidth,
		clientHeight: scroller.clientHeight,
		scrollWidth: scroller.scrollWidth,
		scrollHeight: scroller.scrollHeight,
	};
	const band = bandFor(viewport);
	overlay.style.left = `${band.left}px`;
	overlay.style.top = `${band.top}px`;
	overlay.style.width = `${band.width}px`;
	overlay.style.height = `${band.height}px`;
}

function measure(fontZoom: number, cssScale: number): SyncState {
	const overlay = need("overlay");
	const content = need("content");
	const line = need("line2");
	const mark = need("mark2");
	const rect = overlay.getBoundingClientRect();
	const c = content.getBoundingClientRect();
	const l = line.getBoundingClientRect();
	const fontPx = Number.parseFloat(getComputedStyle(content).fontSize);
	const markLeft = mark.getBoundingClientRect().left;
	return {
		overlayLeft: rect.left,
		overlayTop: rect.top,
		overlayVisualWidth: rect.width,
		overlayLayoutWidth: overlay.offsetWidth,
		cssScale,
		fontPx,
		fontZoom,
		scale: cssScale * fontZoom,
		origin: contentOriginLeft(content) ?? c.left,
		contentLeft: c.left,
		contentWidth: c.width,
		lineLeft: l.left,
		lineWidth: l.width,
		lineLayoutWidth: line.offsetWidth,
		markX: markLeft,
		linePaddingLeft: Number.parseFloat(getComputedStyle(line).paddingLeft),
		markOffsetInLine: markLeft - l.left,
		rootFontPx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
	};
}

function sync(): SyncState {
	const overlay = need("overlay");
	const content = need("content");
	cachedFontStr = getComputedStyle(content).fontSize;
	const fontPx = Number.parseFloat(cachedFontStr);
	if (refFontPx <= 0 && Number.isFinite(fontPx) && fontPx > 0) refFontPx = fontPx;
	cachedFontZoom = fontZoomFactor(fontPx, refFontPx);
	cachedCssScale = effectiveScale({
		visualWidth: overlay.getBoundingClientRect().width,
		layoutWidth: overlay.offsetWidth,
	});
	return applyCamera();
}

function syncCameraOnly(): SyncState {
	const overlay = need("overlay");
	const measured = effectiveScale({
		visualWidth: overlay.getBoundingClientRect().width,
		layoutWidth: overlay.offsetWidth,
	});
	if (Math.abs(measured - cachedCssScale) > cachedCssScale * 1e-3) {
		cachedCssScale = measured;
	}
	const fontStr = getComputedStyle(need("content")).fontSize;
	if (fontStr !== cachedFontStr) {
		cachedFontStr = fontStr;
		cachedFontZoom = fontZoomFactor(Number.parseFloat(fontStr), refFontPx);
	}
	return applyCamera();
}

function applyCamera(): SyncState {
	const state = measure(cachedFontZoom, cachedCssScale);
	const documentTop = need("content").getBoundingClientRect().top;
	camera.setState(
		visualToNote(state.overlayLeft - state.origin, state.scale),
		visualToNote(state.overlayTop - documentTop, state.scale),
		state.fontZoom
	);
	return state;
}

function capture(): Capture {
	const at = sync();
	const local = visualToNote(at.markX - at.overlayLeft, at.cssScale);
	return { world: camera.screenToWorld(local, 0).x, at };
}

function probe(cap: Capture, mode: ResyncMode): LawProbe {
	if (mode === "full") {
		syncBand();
		sync();
	} else if (mode === "syncOnly") {
		syncBand();
		syncCameraOnly();
	}
	const after = measure(cachedFontZoom, cachedCssScale);
	const screen = camera.worldToScreen(cap.world, 0).x;
	const predicted = after.overlayLeft + noteToVisual(screen, after.cssScale);
	return {
		predicted,
		actual: after.markX,
		error: predicted - after.markX,
		before: cap.at,
		after,
		world: cap.world,
		mode,
	};
}

function displacement(): {
	M: number;
	contentLeft: number;
	origin: number;
	contentWidth: number;
	lineLeft: number;
	lineWidth: number;
	paneWidth: number;
} {
	const content = need("content");
	const line = need("line2");
	const c = content.getBoundingClientRect();
	const l = line.getBoundingClientRect();
	const origin = contentOriginLeft(content) ?? c.left;
	return {
		M: origin - c.left,
		contentLeft: c.left,
		origin,
		contentWidth: c.width,
		lineLeft: l.left,
		lineWidth: l.width,
		paneWidth: need("leaf-content").getBoundingClientRect().width,
	};
}

function ancestorTransforms(): AncestorNote[] {
	const notes: AncestorNote[] = [];
	let node: HTMLElement | null = need("overlay");
	while (node) {
		const cs = getComputedStyle(node);
		const rect = node.getBoundingClientRect();
		const layout = node.offsetWidth;
		notes.push({
			tag: node.tagName.toLowerCase(),
			cls: node.className || "(none)",
			transform: cs.transform,
			zoom: cs.zoom,
			scale: cs.scale,
			contain: cs.contain,
			filter: cs.filter,
			perspective: cs.perspective,
			ratio: layout > 0 ? rect.width / layout : null,
		});
		node = node.parentElement;
	}
	return notes;
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
	window.__hwcam = {
		build,
		setPaneWidth,
		setReadable,
		setEditorFontPx,
		setRootFontPx,
		syncBand,
		sync,
		capture,
		probe,
		displacement,
		ancestorTransforms,
	};
}
