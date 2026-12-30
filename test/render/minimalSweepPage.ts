import { contentOriginLeft } from "../../src/inline/ContentOrigin";
import { effectiveScale } from "../../src/inline/ZoomScale";

export type Shape =
	| "prose"
	| "gallery-img"
	| "gallery-table"
	| "gallery-mixed"
	| "inline-img";

export interface SweepConfig {
	shape: Shape;
	lineWidth: string;
	maxWidth: string;
	viewClasses: string[];
	bodyClasses: string[];
	paneWidth: number;
	fontSize: string;
	readable: boolean;
	editorScale: number;
}

export interface Reading {
	contentLeft: number;
	contentWidth: number;
	originLeft: number;
	textLeft: number;
	textWidth: number;
	wordLeft: number;
	tableLeft: number | null;
	imgLeft: number | null;
	overlayLeft: number;
	overlayVisualWidth: number;
	overlayLayoutWidth: number;
	cssScale: number;
	fontPx: number;
	childCount: number;
	scannedLines: number;
}

interface SweepApi {
	apply(cfg: SweepConfig): Reading;
}

declare global {
	interface Window {
		__hwmin: SweepApi;
	}
}

const el = (tag: string, cls: string): HTMLElement => {
	const node = document.createElement(tag);
	node.className = cls;
	return node;
};

function textLine(id: string): HTMLElement {
	const line = el("div", "cm-line");
	line.id = id;
	line.append(document.createTextNode("ab cd "));
	const word = el("span", "hw-word");
	word.id = id === "text" ? "word" : `${id}-word`;
	word.textContent = "ef";
	line.appendChild(word);
	return line;
}

function imageLine(id: string): HTMLElement {
	const line = el("div", "cm-line");
	line.id = id;
	const embed = el("div", "internal-embed image-embed");
	line.appendChild(embed);
	return line;
}

function inlineImageLine(id: string): HTMLElement {
	const line = textLine(id);
	const embed = el("span", "internal-embed image-embed is-loaded");
	line.appendChild(embed);
	return line;
}

function tableLine(id: string): HTMLElement {
	const line = el("div", "cm-line");
	line.id = id;
	const table = document.createElement("table");
	const row = document.createElement("tr");
	const cell = document.createElement("td");
	cell.textContent = "cell";
	row.appendChild(cell);
	table.appendChild(row);
	line.appendChild(table);
	return line;
}

let built: Shape | null = null;

function build(shape: Shape): void {
	document.body.innerHTML = "";
	const pane = el("div", "workspace-leaf-content hw-pane");
	const view = el("div", "markdown-source-view cm-s-obsidian mod-cm6");
	view.id = "view";
	const editor = el("div", "cm-editor");
	editor.id = "editor";
	const scroller = el("div", "cm-scroller");
	const sizer = el("div", "cm-sizer");
	const container = el("div", "cm-contentContainer");
	const content = el("div", "cm-content");
	content.id = "content";

	const overlay = el("div", "handwriting-ink-overlay");
	overlay.id = "overlay";

	if (shape === "prose") {
		const marker = el("div", "hw-block-marker");
		marker.id = "marker";
		marker.style.width = "0px";
		marker.style.height = "0px";
		content.appendChild(marker);

		const buffer = document.createElement("img");
		buffer.className = "cm-widgetBuffer";
		buffer.setAttribute("aria-hidden", "true");
		content.appendChild(buffer);

		content.appendChild(tableLine("table"));
		content.appendChild(imageLine("img"));
		content.appendChild(textLine("text"));
		for (let i = 0; i < 4; i++) content.appendChild(textLine(`t${i}`));
	} else if (shape === "inline-img") {
		content.appendChild(tableLine("table"));
		content.appendChild(inlineImageLine("text"));
		for (let i = 0; i < 11; i++) content.appendChild(inlineImageLine(`ii${i}`));
	} else if (shape === "gallery-mixed") {
		for (let i = 0; i < 6; i++) content.appendChild(imageLine(`img${i}`));
		content.appendChild(imageLine("img"));
		content.appendChild(textLine("text"));
		for (let i = 0; i < 4; i++) content.appendChild(textLine(`t${i}`));
	} else {
		const make = shape === "gallery-img" ? imageLine : tableLine;
		for (let i = 0; i < 12; i++) content.appendChild(make(`w${i}`));
		content.appendChild(shape === "gallery-img" ? imageLine("img") : tableLine("table"));
		content.appendChild(textLine("text"));
		for (let i = 0; i < 4; i++) content.appendChild(textLine(`t${i}`));
	}

	container.appendChild(content);
	sizer.appendChild(container);
	scroller.appendChild(sizer);
	scroller.appendChild(overlay);
	editor.appendChild(scroller);
	view.appendChild(editor);
	pane.appendChild(view);
	document.body.appendChild(pane);
	built = shape;
}

function need(id: string): HTMLElement {
	const node = document.getElementById(id);
	if (!(node instanceof HTMLElement)) throw new Error(`fixture missing #${id}`);
	return node;
}

function apply(cfg: SweepConfig): Reading {
	if (built !== cfg.shape) build(cfg.shape);

	const body = document.body;
	const view = need("view");
	const pane = document.querySelector(".hw-pane");
	if (!(pane instanceof HTMLElement)) throw new Error("fixture not built");

	body.className = cfg.bodyClasses.join(" ");
	body.style.setProperty("--line-width", cfg.lineWidth);
	body.style.setProperty("--max-width", cfg.maxWidth);

	view.className = [
		"markdown-source-view",
		"cm-s-obsidian",
		"mod-cm6",
		...(cfg.readable ? ["is-readable-line-width"] : []),
		...cfg.viewClasses,
	].join(" ");

	pane.style.width = `${cfg.paneWidth}px`;
	const content = need("content");
	content.style.fontSize = cfg.fontSize;
	const editor = need("editor");
	editor.style.transform = cfg.editorScale === 1 ? "" : `scale(${cfg.editorScale})`;
	editor.style.transformOrigin = "top left";

	void content.offsetWidth;

	const c = content.getBoundingClientRect();
	const text = need("text").getBoundingClientRect();
	const word = need("word").getBoundingClientRect();
	const overlay = need("overlay");
	const o = overlay.getBoundingClientRect();
	const table = document.getElementById("table");
	const img = document.getElementById("img");

	let scannedLines = 0;
	const limit = Math.min(content.children.length, 12);
	for (let i = 0; i < limit; i++) {
		const child = content.children[i];
		if (!child) continue;
		const r = child.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) continue;
		if (child.classList.contains("cm-line")) scannedLines++;
	}

	return {
		contentLeft: c.left,
		contentWidth: c.width,
		originLeft: contentOriginLeft(content) ?? c.left,
		textLeft: text.left,
		textWidth: text.width,
		wordLeft: word.left,
		tableLeft: table ? table.getBoundingClientRect().left : null,
		imgLeft: img ? img.getBoundingClientRect().left : null,
		overlayLeft: o.left,
		overlayVisualWidth: o.width,
		overlayLayoutWidth: overlay.offsetWidth,
		cssScale: effectiveScale({
			visualWidth: o.width,
			layoutWidth: overlay.offsetWidth,
		}),
		fontPx: Number.parseFloat(getComputedStyle(content).fontSize),
		childCount: content.children.length,
		scannedLines,
	};
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
	window.__hwmin = { apply };
}
