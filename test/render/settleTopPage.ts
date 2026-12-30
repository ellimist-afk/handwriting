import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Camera } from "../../src/camera/Camera";
import { visualToNote } from "../../src/inline/ZoomScale";
import { anchorTop } from "../../src/inline/DocumentTop";

export interface TopReading {
	documentTop: number;
	believedPadding: number;
	declaredPadding: number;
	contentTop: number;
	lineTop: number;
	geometryUpdates: number;
}

export interface MountOptions {
	paddingTop: number;
}

interface TopApi {
	mount(o: MountOptions): TopReading;
	read(): TopReading;
	growAbove(px: number): void;
	settle(): Promise<TopReading>;
	store(clientY: number): number;
	paint(worldY: number): number;
	storeAnchored(clientY: number): number;
	paintAnchored(worldY: number): number;
}

declare global {
	interface Window {
		__hwtop: TopApi;
	}
}

let view: EditorView | null = null;
let above: HTMLElement | null = null;
let overlay: HTMLElement | null = null;
let geometryUpdates = 0;
const camera = new Camera();

function must<T>(v: T | null, what: string): T {
	if (v === null) throw new Error(`${what} is not mounted`);
	return v;
}

function mount(o: MountOptions): TopReading {
	view?.destroy();
	view = null;
	document.head.querySelectorAll("style[data-hwtop]").forEach((s) => s.remove());
	document.body.replaceChildren();
	const style = document.createElement("style");
	style.setAttribute("data-hwtop", "");
	style.textContent = [
		"body { margin: 0; }",
		".cm-editor.cm-editor.cm-editor { height: 600px; }",
		".cm-editor.cm-editor.cm-editor .cm-scroller { flex-direction: column !important; align-items: stretch !important; }",
		`.cm-editor.cm-editor.cm-editor .cm-content { padding-top: ${o.paddingTop}px; }`,
		".hw-above { height: 0px; flex: none; }",
		".hw-overlay { position: absolute; left: 0; top: 0; width: 100%; height: 100%; pointer-events: none; }",
	].join("\n");
	document.head.appendChild(style);
	const host = document.createElement("div");
	document.body.appendChild(host);
	geometryUpdates = 0;
	view = new EditorView({
		state: EditorState.create({
			doc: "one\ntwo\nthree\nfour\nfive",
			extensions: [
				EditorView.updateListener.of((u) => {
					if (u.geometryChanged) geometryUpdates++;
				}),
			],
		}),
		parent: host,
	});
	above = document.createElement("div");
	above.className = "hw-above";
	view.scrollDOM.insertBefore(above, view.contentDOM);
	overlay = document.createElement("div");
	overlay.className = "hw-overlay";
	view.scrollDOM.appendChild(overlay);
	return read();
}

function read(): TopReading {
	const v = must(view, "view");
	const style = getComputedStyle(v.contentDOM);
	const line = v.contentDOM.querySelector(".cm-line");
	if (!(line instanceof HTMLElement)) throw new Error("no .cm-line rendered");
	return {
		documentTop: v.documentTop,
		believedPadding: v.documentPadding.top,
		declaredPadding: (parseInt(style.paddingTop) || 0) * v.scaleY,
		contentTop: v.contentDOM.getBoundingClientRect().top,
		lineTop: line.getBoundingClientRect().top,
		geometryUpdates,
	};
}

function growAbove(px: number): void {
	must(above, "above").style.height = `${px}px`;
}

function settle(): Promise<TopReading> {
	return new Promise((done) => {
		requestAnimationFrame(() => requestAnimationFrame(() => done(read())));
	});
}

function sync(anchored: boolean): DOMRect {
	const v = must(view, "view");
	const rect = must(overlay, "overlay").getBoundingClientRect();
	const top = anchored ? anchorTop(v, getComputedStyle(v.contentDOM).paddingTop) : v.documentTop;
	camera.setState(0, visualToNote(rect.top - top, 1), 1);
	return rect;
}

function storeVia(anchored: boolean, clientY: number): number {
	const rect = sync(anchored);
	return camera.screenToWorld(0, visualToNote(clientY - rect.top, 1)).y;
}

function paintVia(anchored: boolean, worldY: number): number {
	const rect = sync(anchored);
	return rect.top + camera.worldToScreen(0, worldY).y;
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
	window.__hwtop = {
		mount,
		read,
		growAbove,
		settle,
		store: (clientY) => storeVia(false, clientY),
		paint: (worldY) => paintVia(false, worldY),
		storeAnchored: (clientY) => storeVia(true, clientY),
		paintAnchored: (worldY) => paintVia(true, worldY),
	};
}
