import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap, defaultKeymap } from "@codemirror/commands";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { noteLanguage } from "../../src/blocks/blockEmbedDrawRig.test.util";
import { initEmbedInkRefresh, paint, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { printVectorFor } from "../../src/inline/EmbedInkPrint";
import { drawPlacedPictures } from "../../src/blocks/BlockPlaceRead";
import { blockPictureFrame } from "../../src/blocks/BlockSvgWriter";
import { inkToSvgSliced } from "../../src/ink/SvgExport";
import { at, body, noteId, oldFiles, openNote, path, type Disk } from "./note";

type Opts = { cls?: string; attr?: Record<string, string> };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}): HTMLElement {
	const el = document.createElement(tag);
	if (o.cls) el.className = o.cls;
	for (const [name, value] of Object.entries(o.attr ?? {})) el.setAttribute(name, value);
	this.appendChild(el);
	return el;
};
proto.createDiv = function (this: HTMLElement, o: Opts = {}): HTMLElement {
	return (this as unknown as { createEl(tag: string, o: Opts): HTMLElement }).createEl("div", o);
};
proto.setCssStyles = function (this: HTMLElement, styles: Record<string, string>): void {
	Object.assign(this.style, styles);
};
(globalThis as unknown as Record<string, unknown>).createDiv = (o: Opts = {}): HTMLElement => {
	const el = document.createElement("div");
	if (o.cls) el.className = o.cls;
	return el;
};

const pane = document.querySelector<HTMLElement>("#pane")!;
let view: EditorView;
let note: ReturnType<typeof openNote>;
let trusted = false;
document.addEventListener("mousedown", (e) => { trusted = e.isTrusted; }, true);

async function settle() {
	for (let i = 0; i < 7; i++) await new Promise<void>((done) => requestAnimationFrame(() => done()));
}

function lines() {
	const rows = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line"));
	return { first: rows[0]!, last: rows[rows.length - 1]! };
}

function edge(line: HTMLElement, end: boolean) {
	const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
	const nodes: Node[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node.textContent) nodes.push(node);
	}
	const node = end ? nodes[nodes.length - 1]! : nodes[0]!;
	const i = end ? node.textContent!.length - 1 : 0;
	const range = document.createRange();
	range.setStart(node, i);
	range.setEnd(node, i + 1);
	const rect = range.getBoundingClientRect();
	return { x: end ? rect.right - 0.4 : rect.left + 0.4, y: rect.top + rect.height / 2 };
}

function geometry() {
	const { first, last } = lines();
	const firstBox = first.getBoundingClientRect();
	const lastBox = last.getBoundingClientRect();
	const blocks = view.contentDOM.querySelectorAll(".handwriting-block");
	const cached = (view as unknown as { viewState: { docHeight: number } }).viewState;
	return {
		text: view.state.doc.toString(), width: pane.clientWidth, scroll: view.scrollDOM.scrollTop,
		count: blocks.length, height: blocks[0]?.getBoundingClientRect().height ?? 0,
		docHeight: cached.docHeight, span: lastBox.bottom - firstBox.top, distance: lastBox.top - firstBox.top,
		above: edge(first, true), below: edge(last, false), ranges: note.blocks(view),
	};
}

function pointFiles(text: string): Disk {
	const id = noteId + ".block1";
	const files = oldFiles(id, "note.block1.svg", true);
	const block = JSON.parse(files.pages[1]![1]) as { blockBox: object };
	block.blockBox = { width: 600, height: 144 };
	files.pages[1] = [id, JSON.stringify(block)];
	const source = JSON.parse(files.pages[0]![1]) as object;
	files.pages[0] = [noteId, JSON.stringify({ ...source, blockPlaces: [{ pageId: id, from: text.lastIndexOf("\n") + 1 }] })];
	return files;
}

async function point() {
	await settle();
	return geometry();
}

async function mount(text: string, width: number, files?: Disk, usePoint = false) {
	pane.style.height = usePoint ? "700px" : "520px";
	pane.style.width = width + "px";
	note = openNote(usePoint ? pointFiles(text) : files);
	view = new EditorView({ parent: pane, state: EditorState.create({
		doc: text, selection: { anchor: text.indexOf("\n\n") + (usePoint ? 2 : 1) },
		extensions: [
			editorInfoField, editorLivePreviewField, noteLanguage(), history(), keymap.of([...historyKeymap, ...defaultKeymap]),
			EditorView.lineWrapping, note.field, note.runner,
			EditorView.theme({
				"&": { height: "100%" },
				".cm-scroller": { overflow: "auto", fontFamily: "Georgia, serif", lineHeight: "24px", fontSize: "18px" },
				".cm-content": { padding: usePoint ? "20px 0" : "20px 0 420px", caretColor: "#192431" },
				".cm-line": { padding: "0" },
			}),
		],
	}) });
	await settle();
	return geometry();
}

async function insert() {
	await note.insert(view);
	await settle();
	const fresh = geometry();
	const id = note.write(view);
	await settle();
	return { fresh, ink: geometry(), files: note.snapshot(), id };
}

async function resize(width: number) {
	pane.style.width = width + "px";
	await settle();
	return geometry();
}

async function scroll() {
	view.scrollDOM.scrollTop = 48;
	await settle();
	return geometry();
}

async function surface(print: boolean, control: boolean) {
	const id = noteId + ".block1";
	const files = oldFiles(id, "note.block1.svg");
	const source = JSON.parse(files.pages[0]![1]) as object;
	files.pages[0] = [noteId, JSON.stringify({ ...source, blockPlaces: [{ pageId: id, from: at }] })];
	const data = openNote(files);
	const page = data.page(noteId)!;
	const block = data.page(id)!;
	const root = document.createElement("div");
	root.className = "markdown-preview-view";
	root.style.cssText = "width: 704px; position:relative; line-height:24px";
	document.body.appendChild(root);
	const container = print ? root : root.createEl("div", { cls: "markdown-preview-sizer" });
	const [above, below] = body.split("\n\n").map((line) => {
		const el = container.createEl("div", { cls: "el-p" });
		el.textContent = line!;
		return el;
	});
	const wordsTop = (el: HTMLElement) => {
		const text = Array.from(el.childNodes).find((n) => n.nodeType === Node.TEXT_NODE)!;
		const range = document.createRange();
		range.selectNodeContents(text);
		return range.getBoundingClientRect().top;
	};
	const spacing = () => wordsTop(below!) - above!.getBoundingClientRect().bottom;
	const plain = spacing();
	if (control) {
		initEmbedInkRefresh((p) => (p === path ? block.strokes : []));
		paint(root, path, block.strokes);
		if (print) printVectorFor(root, path, true);
	} else {
		const written = await inkToSvgSliced(block.strokes, { pageId: id, stamp: "saved" }, async () => true, 4, undefined, blockPictureFrame(block)!);
		data.pictures.set("note.block1.svg", written!);
		const pictures = data.pictures;
		const plugin = {
			blockPlaced: data.host.places,
			app: { vault: {
				getFileByPath: (p: string) => (pictures.has(p) ? { path: p } : null),
				getResourcePath: (f: { path: string }) => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(pictures.get(f.path)!),
			} },
		} as unknown as Parameters<typeof drawPlacedPictures>[0];
		const lines = body.split("\n");
		for (const [i, el] of [above, below].entries()) {
			const line = lines.indexOf(el!.textContent!);
			if (line < 0) throw Error("Section " + i + " has no line");
			await drawPlacedPictures(plugin, el!, path, { text: body, lineStart: line, lineEnd: line });
		}
		await Promise.all(Array.from(root.querySelectorAll("img")).map((img) => img.decode().catch(() => undefined)));
		if (print) printVectorFor(root, path, true);
	}
	await settle();
	const pictures = Array.from(root.querySelectorAll(control ? (print ? "svg path, svg polyline, svg polygon" : "canvas") : "img"));
	const ink = pictures.filter((el) => {
		if (el instanceof HTMLCanvasElement) {
			const rgba = el.getContext("2d")!.getImageData(0, 0, el.width, el.height).data;
			return rgba.some((v, i) => i % 4 === 3 && v > 0);
		}
		return el.getBoundingClientRect().height > 0;
	});
	const boxHeight = block.blockBox!.height;
	const asBox = (measured: number): number => (Math.abs(measured - boxHeight) <= 1 / 64 ? boxHeight : measured);
	const result = {
		count: ink.length, gap: asBox(spacing() - plain), height: boxHeight, drawn: asBox(ink[0]?.getBoundingClientRect().height ?? 0),
		between: ink.length === 1 && ink.every((el) => {
			const box = el.getBoundingClientRect();
			return box.top >= above!.getBoundingClientRect().bottom && box.bottom <= wordsTop(below!);
		}),
	};
	if (print) printVectorFor(root, path, false);
	if (control) teardownEmbedInk();
	void page;
	data.close();
	root.remove();
	return result;
}

Object.assign(window, { proof: {
	mount, insert, resize, scroll, surface, point,
	read: () => ({ text: view.state.doc.toString(), head: view.state.selection.main.head, trusted }),
	close: () => { view.destroy(); note.close(); },
} });
