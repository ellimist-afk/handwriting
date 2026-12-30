import { StreamLanguage } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { emptyCopySvg } from "../../src/ink/SvgExport";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { emptyPage, type PageData } from "../../src/model/PageData";
import { blockEmbedExtension, type BlockEmbedHost } from "../../src/blocks/BlockEmbedExtension";

const NOTE_ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";
const BLOCK = "note.block1.svg";

type Opts = { cls?: string };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}): HTMLElement {
	const el = document.createElement(tag);
	if (o.cls) el.className = o.cls;
	this.appendChild(el);
	return el;
};
proto.setCssStyles = function (this: HTMLElement, styles: Record<string, string>): void {
	Object.assign(this.style, styles);
};
(globalThis as unknown as Record<string, unknown>).createDiv = (o: Opts = {}): HTMLElement => {
	const el = document.createElement("div");
	if (o.cls) el.className = o.cls;
	return el;
};

const lines = StreamLanguage.define({
	token: (stream) => {
		stream.skipToEnd();
		return null;
	},
});

function thinLine(): InkStroke {
	const points = Array.from({ length: 50 }, (_, i) => ({ x: 30 + i * 10, y: 60, pressure: 0.5, t: i * 8 }));
	return { id: "thin", tool: "pen", color: "#000000", width: 0.3, points, bbox: computeBBox(points, 0.6), createdAt: 0, pressureProfile: "exp7", pressureSensitivity: "on", gen: 1 } as InkStroke;
}

function blockPage(pageId: string): PageData {
	const page = emptyPage(pageId);
	page.surface = "block";
	page.blockBox = { width: 560, height: 120 };
	page.strokes = [thinLine()];
	return page;
}

const host: BlockEmbedHost = {
	noteFor: () => "note.md",
	resolveSvg: (link) => link,
	stat: () => Promise.resolve({ mtime: 1, size: 1 }),
	read: () => Promise.resolve(emptyCopySvg({ pageId: `${NOTE_ID}.block1`, stamp: "1:2:3" })),
	loadBlock: (pageId) => Promise.resolve(blockPage(pageId)),
	rowPx: () => 24,
	guideColor: () => "#ffffff",
};

async function settle(): Promise<void> {
	for (let i = 0; i < 4; i++) {
		await new Promise((r) => setTimeout(r, 30));
		await new Promise((r) => requestAnimationFrame(() => r(null)));
	}
}

export interface ZoomedBlock {
	css: [number, number];
	pixels: [number, number];
	dpr: number;
	box: { x: number; y: number; width: number; height: number };
	wide: [number, number];
}

async function blockInkZoom(zoom: number, width = 640): Promise<ZoomedBlock | null> {
	document.body.innerHTML = "";
	document.body.style.cssText = "margin:0;background:#ffffff";
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view is-live-preview";
	pane.style.cssText = `width:${width / zoom}px;zoom:${zoom};background:#ffffff;color:#ffffff`;
	const view = new EditorView({
		parent: pane,
		state: EditorState.create({ doc: `Text.\n\n![[${BLOCK}]]\n\nText.`, extensions: [editorInfoField, editorLivePreviewField, lines, blockEmbedExtension(host)] }),
	});
	await settle();
	const canvases = view.contentDOM.querySelectorAll<HTMLCanvasElement>(".handwriting-block canvas");
	const pen = canvases[2];
	if (!pen) return null;
	const r = pen.getBoundingClientRect();
	const block = pen.parentElement!;
	return {
		css: [parseFloat(pen.style.width), parseFloat(pen.style.height)],
		pixels: [pen.width, pen.height],
		dpr: window.devicePixelRatio,
		box: { x: r.left, y: r.top, width: r.width, height: r.height },
		wide: [block.getBoundingClientRect().width, block.clientWidth],
	};
}

(window as unknown as Record<string, unknown>).blockInkZoom = blockInkZoom;
