import { contentOriginLeft } from "../../src/inline/ContentOrigin";

export type ChildKind =
	| "prose"
	| "heading"
	| "blank"
	| "listItem"
	| "codeLine"
	| "tableSourceLine"
	| "tableWidget"
	| "dataviewTable"
	| "basesEmbed"
	| "imageContainer"
	| "imageDirect"
	| "externalImg"
	| "callout"
	| "mathBlock"
	| "htmlEmbedHidden"
	| "gap"
	| "widgetBuffer"
	| "markerCollapsed";

export interface ShapeRequest {
	kinds: ChildKind[];
	readable?: boolean;
	rtl?: boolean;
	noteClass?: string;
	paneWidth?: number;
	tail?: boolean;
}

export interface ChildProbe {
	kind: ChildKind;
	cls: string;
	left: number;
	width: number;
	height: number;
	isLine: boolean;
	usableToday: boolean;
}

export interface ShapeReading {
	contentLeft: number;
	contentWidth: number;
	originLeft: number;
	originWidthOnly: number;
	originProposed: number;
	columnLeft: number;
	columnWidth: number;
	tailProseLeft: number | null;
	error: number;
	childCount: number;
	window: ChildProbe[];
	linesInWindow: number;
	usableInWindow: number;
	linesInDoc: number;
}

export const SCAN_WINDOW = 12;

export function widthOnlyOriginLeft(contentDOM: HTMLElement): number {
	const lines: number[] = [];
	const others: number[] = [];
	const children = contentDOM.children;
	const scanned = Math.min(children.length, SCAN_WINDOW);
	for (let i = 0; i < scanned; i++) {
		const child = children[i];
		if (!child) continue;
		const rect = child.getBoundingClientRect();
		if (rect.width <= 0) continue;
		(child.classList.contains("cm-line") ? lines : others).push(rect.left);
	}
	const candidates = lines.length > 0 ? lines : others;
	if (candidates.length === 0) return contentDOM.getBoundingClientRect().left;
	return Math.max(...candidates);
}

const SAMPLE_END = 6;

export function proposedOriginLeft(contentDOM: HTMLElement): number {
	const children = contentDOM.children;
	const lineIndices: number[] = [];
	for (let i = 0; i < children.length; i++) {
		const child = children[i];
		if (child && child.classList.contains("cm-line")) lineIndices.push(i);
	}
	const sampled =
		lineIndices.length <= SAMPLE_END * 2
			? lineIndices
			: [...lineIndices.slice(0, SAMPLE_END), ...lineIndices.slice(-SAMPLE_END)];
	const lefts: number[] = [];
	for (const index of sampled) {
		const child = children[index];
		if (!child) continue;
		const rect = child.getBoundingClientRect();
		if (rect.width > 0) lefts.push(rect.left);
	}
	if (lefts.length === 0) {
		const scanned = Math.min(children.length, SCAN_WINDOW);
		for (let i = 0; i < scanned; i++) {
			const child = children[i];
			if (!child) continue;
			const rect = child.getBoundingClientRect();
			if (rect.width > 0) lefts.push(rect.left);
		}
	}
	if (lefts.length === 0) return contentDOM.getBoundingClientRect().left;
	return Math.max(...lefts);
}

const el = (tag: string, cls: string): HTMLElement => {
	const node = document.createElement(tag);
	if (cls) node.className = cls;
	return node;
};

const withText = (node: HTMLElement, text: string): HTMLElement => {
	node.textContent = text;
	return node;
};

const sizedImg = (cls: string, w: number, h: number): HTMLElement => {
	const img = el("img", cls);
	img.style.width = `${w}px`;
	img.style.height = `${h}px`;
	return img;
};

const table = (): HTMLElement => {
	const t = document.createElement("table");
	const row = document.createElement("tr");
	const cell = document.createElement("td");
	cell.textContent = "cell";
	row.appendChild(cell);
	t.appendChild(row);
	return t;
};

const PROSE = "the quick brown fox jumps over the lazy dog";

const FACTORY: Record<ChildKind, () => HTMLElement> = {
	prose: () => withText(el("div", "cm-line"), PROSE),
	heading: () => {
		const line = el("div", "cm-line HyperMD-header HyperMD-header-2");
		line.appendChild(withText(el("span", "cm-header cm-header-2"), "A heading"));
		return line;
	},
	blank: () => {
		const line = el("div", "cm-line");
		line.appendChild(document.createElement("br"));
		return line;
	},
	listItem: () => {
		const line = el("div", "cm-line HyperMD-list-line HyperMD-list-line-1");
		line.style.textIndent = "-26px";
		line.style.paddingInlineStart = "26px";
		return withText(line, `- ${PROSE}`);
	},
	codeLine: () =>
		withText(el("div", "cm-line HyperMD-codeblock HyperMD-codeblock-bg"), "const x = 1;"),
	tableSourceLine: () => {
		const line = el("div", "cm-line");
		line.appendChild(table());
		return line;
	},
	tableWidget: () => {
		const block = el("div", "cm-embed-block cm-table-widget markdown-rendered");
		block.appendChild(table());
		return block;
	},
	dataviewTable: () => {
		const block = el("div", "");
		const dv = el("div", "block-language-dataview");
		dv.appendChild(table());
		block.appendChild(dv);
		return block;
	},
	basesEmbed: () => {
		const block = el("div", "bases-embed");
		block.appendChild(withText(el("div", "bases-view"), "base"));
		return block;
	},
	imageContainer: () => {
		const block = el("div", "cm-embed-block");
		const embed = el("div", "internal-embed image-embed is-loaded");
		embed.appendChild(sizedImg("", 320, 180));
		block.appendChild(embed);
		return block;
	},
	imageDirect: () => {
		const embed = el("div", "internal-embed image-embed is-loaded");
		embed.appendChild(sizedImg("", 320, 180));
		return embed;
	},
	externalImg: () => sizedImg("", 200, 120),
	callout: () => {
		const block = el("div", "cm-embed-block cm-callout");
		const callout = el("div", "callout");
		callout.appendChild(withText(el("div", "callout-title"), "Note"));
		callout.appendChild(withText(el("div", "callout-content"), PROSE));
		block.appendChild(callout);
		return block;
	},
	mathBlock: () => {
		const block = el("div", "cm-embed-block math math-block");
		block.appendChild(withText(el("span", "math"), "∑ x"));
		return block;
	},
	htmlEmbedHidden: () => {
		const block = el("div", "");
		block.appendChild(el("div", "cm-html-embed"));
		return block;
	},
	gap: () => {
		const gap = el("div", "cm-gap");
		gap.style.height = "420px";
		return gap;
	},
	widgetBuffer: () => {
		const img = el("img", "cm-widgetBuffer");
		img.setAttribute("aria-hidden", "true");
		return img;
	},
	markerCollapsed: () => {
		const marker = el("div", "hw-block-marker");
		marker.style.width = "0px";
		marker.style.height = "0px";
		return marker;
	},
};

interface Pane {
	view: HTMLElement;
	content: HTMLElement;
}

function buildPane(id: string, req: ShapeRequest): Pane {
	const pane = el("div", "workspace-leaf-content hw-pane");
	pane.style.width = `${req.paneWidth ?? 1400}px`;
	const viewClasses = [
		"markdown-source-view",
		"cm-s-obsidian",
		"mod-cm6",
		"is-live-preview",
	];
	if (req.readable !== false) viewClasses.push("is-readable-line-width");
	if (req.rtl) viewClasses.push("is-rtl");
	if (req.noteClass) viewClasses.push(req.noteClass);
	const view = el("div", viewClasses.join(" "));
	if (req.rtl) view.style.direction = "rtl";
	const editor = el("div", "cm-editor");
	const scroller = el("div", "cm-scroller");
	const sizer = el("div", "cm-sizer");
	const container = el("div", "cm-contentContainer");
	const content = el("div", "cm-content cm-lineWrapping");
	content.id = id;
	container.appendChild(content);
	sizer.appendChild(container);
	scroller.appendChild(sizer);
	editor.appendChild(scroller);
	view.appendChild(editor);
	pane.appendChild(view);
	document.body.appendChild(pane);
	return { view, content };
}

let kinds: ChildKind[] = [];

function build(req: ShapeRequest): void {
	document.body.innerHTML = "";
	kinds = [...req.kinds];
	const shape = buildPane("shape", req);
	for (const kind of kinds) shape.content.appendChild(FACTORY[kind]());
	if (req.tail !== false && kinds.length >= SCAN_WINDOW) {
		const tail = FACTORY.prose();
		tail.id = "tail";
		shape.content.appendChild(tail);
	}
	const ruler = buildPane("ruler", req);
	const line = FACTORY.prose();
	line.id = "rulerline";
	ruler.content.appendChild(line);
}

function probe(child: Element, kind: ChildKind): ChildProbe {
	const rect = child.getBoundingClientRect();
	return {
		kind,
		cls: child.className,
		left: rect.left,
		width: rect.width,
		height: rect.height,
		isLine: child.classList.contains("cm-line"),
		usableToday: rect.width > 0 && rect.height > 0,
	};
}

function read(): ShapeReading {
	const content = document.getElementById("shape");
	const rulerLine = document.getElementById("rulerline");
	const rulerContent = document.getElementById("ruler");
	if (
		!(content instanceof HTMLElement) ||
		!(rulerLine instanceof HTMLElement) ||
		!(rulerContent instanceof HTMLElement)
	) {
		throw new Error("shape fixture not built");
	}
	const tail = document.getElementById("tail");
	const c = content.getBoundingClientRect();
	const col = rulerLine.getBoundingClientRect();
	const window_: ChildProbe[] = [];
	for (let i = 0; i < Math.min(content.children.length, SCAN_WINDOW); i++) {
		const child = content.children[i];
		const kind = kinds[i];
		if (!child || !kind) continue;
		window_.push(probe(child, kind));
	}
	const originLeft = contentOriginLeft(content) ?? c.left;
	return {
		contentLeft: c.left,
		contentWidth: c.width,
		originLeft,
		originWidthOnly: widthOnlyOriginLeft(content),
		originProposed: proposedOriginLeft(content),
		columnLeft: col.left,
		columnWidth: col.width,
		tailProseLeft: tail ? tail.getBoundingClientRect().left : null,
		error: originLeft - col.left,
		childCount: content.children.length,
		window: window_,
		linesInWindow: window_.filter((p) => p.isLine).length,
		usableInWindow: window_.filter((p) => p.usableToday).length,
		linesInDoc: content.querySelectorAll(":scope > .cm-line").length,
	};
}

export interface CostProbe {
	childCount: number;
	todayRects: number;
	proposedRects: number;
	proposedVisited: number;
}

function countRects(run: (content: HTMLElement) => number | null, content: HTMLElement): number {
	const proto = Element.prototype as unknown as {
		getBoundingClientRect: () => DOMRect;
	};
	const original = proto.getBoundingClientRect;
	let count = 0;
	proto.getBoundingClientRect = function (this: Element): DOMRect {
		count++;
		return original.call(this);
	};
	try {
		run(content);
	} finally {
		proto.getBoundingClientRect = original;
	}
	return count;
}

function cost(childCount: number): CostProbe {
	build({ kinds: rep("prose", childCount), tail: false });
	const content = document.getElementById("shape");
	if (!(content instanceof HTMLElement)) throw new Error("shape fixture not built");
	content.getBoundingClientRect();
	return {
		childCount: content.children.length,
		todayRects: countRects(contentOriginLeft, content),
		proposedRects: countRects(proposedOriginLeft, content),
		proposedVisited: content.children.length,
	};
}

const rep = (kind: ChildKind, n: number): ChildKind[] =>
	Array.from({ length: n }, () => kind);

interface ShapesApi {
	measure(req: ShapeRequest): ShapeReading;
	cost(childCount: number): CostProbe;
}

declare global {
	interface Window {
		__hwshapes: ShapesApi;
	}
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
	window.__hwshapes = {
		measure(req: ShapeRequest): ShapeReading {
			build(req);
			return read();
		},
		cost,
	};
}
