import { contentOriginLeft } from "../../src/inline/ContentOrigin";

export interface ColumnReading {
	contentLeft: number;
	originLeft: number;
	textLeft: number;
	wideLeft: number;
	markerLeft: number;
	markerWidth: number;
	markerHeight: number;
	contentWidth: number;
	textWidth: number;
}

interface ColumnApi {
	build(): void;
	setReadable(on: boolean): void;
	setPaneWidth(px: number): void;
	read(): ColumnReading;
}

declare global {
	interface Window {
		__hwcol: ColumnApi;
	}
}

const el = (tag: string, cls: string): HTMLElement => {
	const node = document.createElement(tag);
	node.className = cls;
	return node;
};

function build(): void {
	document.body.innerHTML = "";
	const pane = el("div", "workspace-leaf-content hw-pane");
	const view = el("div", "markdown-source-view cm-s-obsidian mod-cm6 is-readable-line-width");
	const editor = el("div", "cm-editor");
	const scroller = el("div", "cm-scroller");
	const sizer = el("div", "cm-sizer");
	const container = el("div", "cm-contentContainer");
	const content = el("div", "cm-content");
	content.id = "content";

	const marker = el("div", "hw-block-marker");
	marker.id = "marker";
	marker.style.width = "0px";
	marker.style.height = "0px";
	content.appendChild(marker);

	const buffer = document.createElement("img");
	buffer.className = "cm-widgetBuffer";
	buffer.setAttribute("aria-hidden", "true");
	content.appendChild(buffer);

	const wide = el("div", "cm-line hw-wide");
	wide.id = "wide";
	const table = document.createElement("table");
	const row = document.createElement("tr");
	const cell = document.createElement("td");
	cell.textContent = "cell";
	row.appendChild(cell);
	table.appendChild(row);
	wide.appendChild(table);
	content.appendChild(wide);

	for (let i = 0; i < 3; i++) {
		const line = el("div", "cm-line");
		line.id = `line${i}`;
		line.textContent = "the quick brown fox jumps over the lazy dog";
		content.appendChild(line);
	}

	container.appendChild(content);
	sizer.appendChild(container);
	scroller.appendChild(sizer);
	editor.appendChild(scroller);
	view.appendChild(editor);
	pane.appendChild(view);
	document.body.appendChild(pane);
}

function setReadable(on: boolean): void {
	const view = document.querySelector(".markdown-source-view");
	if (!view) throw new Error("fixture not built");
	view.classList.toggle("is-readable-line-width", on);
}

function setPaneWidth(px: number): void {
	const pane = document.querySelector(".hw-pane");
	if (!(pane instanceof HTMLElement)) throw new Error("fixture not built");
	pane.style.width = `${px}px`;
}

function read(): ColumnReading {
	const content = document.getElementById("content");
	const text = document.getElementById("line2");
	const wide = document.getElementById("wide");
	const marker = document.getElementById("marker");
	if (!(content instanceof HTMLElement) || !text || !wide || !marker) {
		throw new Error("fixture not built");
	}
	const c = content.getBoundingClientRect();
	const t = text.getBoundingClientRect();
	const m = marker.getBoundingClientRect();
	return {
		contentLeft: c.left,
		originLeft: contentOriginLeft(content) ?? c.left,
		textLeft: t.left,
		wideLeft: wide.getBoundingClientRect().left,
		markerLeft: m.left,
		markerWidth: m.width,
		markerHeight: m.height,
		contentWidth: c.width,
		textWidth: t.width,
	};
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
	window.__hwcol = { build, setReadable, setPaneWidth, read };
}
