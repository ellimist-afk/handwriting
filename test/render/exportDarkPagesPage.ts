import { Platform } from "obsidian";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { registerPlacedBlockPictures } from "../../src/blocks/BlockPlaceRead";
import { blockPictureFrame } from "../../src/blocks/BlockSvgWriter";
import { loadImages, provideImages } from "../../src/images/NoteImageExport";
import { registerImageStore } from "../../src/images/NoteImageFiles";
import type { InkStroke } from "../../src/ink/Stroke";
import { attachEmbedInkOnceReady, initEmbedInkAttachments, initEmbedInkColumnWidth, initEmbedInkFontRef, initEmbedInkLineSignature, initEmbedInkRefresh } from "../../src/inline/EmbedInk";
import { initEmbedInkPrintCanvas, initEmbedInkPrintPaper, setPrintPageSetting } from "../../src/inline/EmbedInkPrint";
import { inlineInk } from "../../src/inline/InkOverlayRegistry";
import { lineKey } from "../../src/inline/LineAnchor";
import { installObsidianDom } from "./obsidianDom";

export interface Note {
	source: string[];
	ink?: number[];
	block?: number;
	picture?: { x: number; y: number; width: number; height: number };
	html?: Record<number, string>;
}
export interface Export {
	page: "dark" | "white";
	pageSize: "Letter" | "A5";
	noSheets?: boolean;
}

const ROW = 24, COLUMN = 600, FONT = 16, PATH = "Rain.md";
Object.assign(Platform, { isMobile: false, isMobileApp: false });
Object.assign(window, { activeWindow: window });
installObsidianDom();
Object.assign(SVGElement.prototype, { setCssStyles: HTMLElement.prototype.setCssStyles });
Object.defineProperty(HTMLElement.prototype, "win", { configurable: true, get: () => window });
const frames = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise((done) => requestAnimationFrame(done));
};

function stroke(source: string[], line: number): InkStroke {
	const top = line * ROW, y = top + ROW / 2, bbox = { x: 4.5, y: y - 5.5, width: 47, height: 11 };
	const points = Array.from({ length: 9 }, (_, i) => ({ x: 10 + 4.5 * i, y, pressure: 0.5, t: i * 9 }));
	return { id: `ink${line}`, tool: "pen", color: "#ff00ff", width: 3, createdAt: 0, points, bbox, lineAnchor: { line: line + 1, top, key: lineKey(source[line]!), width: COLUMN, fontPx: FONT, y: bbox.y } } as InkStroke;
}

async function place(picture: Note["picture"]): Promise<void> {
	const canvas = createEl("canvas"), pictures = picture ? [{ id: "placed", z: 0, ...picture }] : [];
	canvas.width = canvas.height = 40;
	const ctx = canvas.getContext("2d")!;
	ctx.fillStyle = "#008000";
	ctx.fillRect(0, 0, 40, 40);
	const png = await new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!)));
	const app = { vault: { adapter: { exists: async () => true, readBinary: () => png.arrayBuffer() } } };
	registerImageStore({ app, resolvePath: async () => "handwriting/page.json" } as never);
	provideImages({ images: () => pictures, byPath: new Map([[PATH, { pageId: "page" }]]) } as never, app, () => {});
	await loadImages(PATH);
}

async function mount(note: Note, o: Export): Promise<{ rooms: number; strips: number; blocks: number; dark: boolean }> {
	const { source } = note, text = source.join("\n"), strokes = (note.ink ?? []).map((line) => stroke(source, line));
	const sections = source.flatMap((words, line) => (words ? [{ type: "paragraph", lineStart: line, lineEnd: line }] : []));
	document.querySelector("body > .print")?.remove();
	document.body.className = "theme-light";
	if (o.noSheets) Object.assign(window, { CSSStyleSheet: undefined });
	setPrintPageSetting(() => o.page);
	initEmbedInkColumnWidth(() => COLUMN);
	initEmbedInkFontRef(() => FONT);
	initEmbedInkLineSignature(() => ({ width: COLUMN, fontPx: FONT, charWidth: 8 }) as never);
	initEmbedInkPrintPaper(() => ({ includeName: true, pageSize: o.pageSize, landscape: false, margin: "0", downscalePercent: 100 }));
	initEmbedInkPrintCanvas(null);
	initEmbedInkRefresh(() => strokes);
	initEmbedInkAttachments(() => []);
	inlineInk.blockPlaces = () => [];
	await place(note.picture);

	const view = document.body.createDiv({ cls: "print" }).createDiv({ cls: "markdown-preview-view markdown-rendered" });
	view.createEl("h1", { text: "Rain" });
	for (const { lineStart: line } of sections) {
		const section = view.createDiv(), html = note.html?.[line];
		if (html && /^<(div|table)/.test(html)) section.innerHTML = html;
		else if (html) section.createEl("p").innerHTML = html;
		else section.createEl("p", { text: source[line] });
	}
	const block = newBlockPage("n.block1", { width: COLUMN, rowPx: ROW }), frame = blockPictureFrame(block)!;
	const drawn = `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.width}" height="${frame.height}"><rect width="${frame.width}" height="${frame.height}" fill="#0000ff"/></svg>`;
	const places = note.block === undefined ? [] : [{ pageId: "n.block1", from: source.slice(0, note.block).join("\n").length + 1 }];
	let draws: ((el: HTMLElement, ctx: unknown) => unknown) | undefined;
	registerPlacedBlockPictures({
		registerMarkdownPostProcessor: (run: typeof draws) => (draws = run), register: () => {}, registerEvent: () => {}, store: { latestUnlanded: () => block },
		blockPlaced: { read: () => ({ places, twice: [], unplaced: [] }), watch: () => () => {}, ownPicture: async (_: string, id: string) => id },
		app: {
			workspace: { on: () => ({}), getLeavesOfType: () => [] }, vault: { on: () => ({}), getFileByPath: (path: string) => ({ path }), getResourcePath: () => `data:image/svg+xml,${encodeURIComponent(drawn)}`, cachedRead: async () => text },
			metadataCache: { getFileCache: () => ({ sections: sections.map((s) => ({ type: s.type, position: { start: { line: s.lineStart }, end: { line: s.lineEnd } } })) }), getFirstLinkpathDest: () => null },
		},
	} as never);
	await draws!(view, { sourcePath: PATH, containerEl: view, getSectionInfo: () => null });
	await Promise.all([...document.querySelectorAll("img")].map((img) => img.decode()));
	attachEmbedInkOnceReady(view, view, PATH, () => strokes, undefined, false, { section: () => null, cached: () => ({ sections, text }) });
	await frames(4);
	window.dispatchEvent(new Event("beforeprint"));
	await frames(2);
	const count = (selector: string): number => document.querySelectorAll(selector).length;
	return { rooms: count(".handwriting-embed-ink-room"), strips: count(".handwriting-embed-ink-strip"), blocks: count(".handwriting-block-picture img"), dark: count("html.handwriting-dark-export") === 1 };
}

const api = { mount };
export type ExportDarkPagesApi = typeof api;
(window as unknown as { darkPages: ExportDarkPagesApi }).darkPages = api;
