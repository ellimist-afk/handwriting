const SCAN_LIMIT = 12;

const SAMPLE_END = SCAN_LIMIT / 2;

const BLOCK_WIDGET_CLASSES = ["cm-table-widget", "image-embed", "bases-embed"];
const BLOCK_LANGUAGE_PREFIX = "block-language-";

export const THEME_PLACED_BLOCKS = ".cm-table-widget, .image-embed, .bases-embed, img, :has(table, .image-embed, .bases-embed, .bases-view, .block-language-base, .block-language-chart, .block-language-dataviewjs canvas, iframe, .cm-html-embed)";

function carriesBlockWidget(line: Element): boolean {
	const kids = line.children;
	for (let i = 0; i < kids.length; i++) {
		const kid = kids[i];
		if (!kid) continue;
		const tag = kid.tagName;
		if (tag === "TABLE" || tag === "IFRAME" || tag === "CANVAS") return true;
		if (tag === "SPAN") continue;
		const classes = kid.classList;
		if (!classes) continue;
		for (const name of BLOCK_WIDGET_CLASSES) {
			if (classes.contains(name)) return true;
		}
		for (let c = 0; c < classes.length; c++) {
			const name = classes[c];
			if (name !== undefined && name.startsWith(BLOCK_LANGUAGE_PREFIX)) return true;
		}
	}
	return false;
}


export interface ContentOrigin {
	line: Element | null;
	left: number | null;
}

export function contentOrigin(contentDOM: HTMLElement): ContentOrigin {
	const children = contentDOM.children;
	const count = children.length;

	let bestLine: Element | null = null;
	let bestLeft = 0;
	let rects = SCAN_LIMIT;
	const consider = (child: Element): void => {
		if (rects <= 0) return;
		const rect = child.getBoundingClientRect();
		if (rect.width <= 0) return;
		rects--;
		if (bestLine === null || rect.left > bestLeft) {
			bestLine = child;
			bestLeft = rect.left;
		}
	};

	let headStop = 0;
	let taken = 0;
	while (headStop < count && taken < SAMPLE_END) {
		const child = children[headStop];
		headStop++;
		if (!child || !child.classList.contains("cm-line")) continue;
		taken++;
		if (carriesBlockWidget(child)) continue;
		consider(child);
	}
	taken = 0;
	for (let i = count - 1; i >= headStop && taken < SAMPLE_END; i--) {
		const child = children[i];
		if (!child || !child.classList.contains("cm-line")) continue;
		taken++;
		if (carriesBlockWidget(child)) continue;
		consider(child);
	}
	if (bestLine !== null) return { line: bestLine, left: bestLeft };

	const scanned = Math.min(children.length, SCAN_LIMIT);
	for (let i = 0; i < scanned; i++) {
		const child = children[i];
		if (child) consider(child);
	}
	if (bestLine !== null) return { line: bestLine, left: bestLeft };

	return { line: null, left: null };
}

export function contentOriginLeft(contentDOM: HTMLElement): number | null {
	return contentOrigin(contentDOM).left;
}

export interface TextColumn {
	width: number;
	left: number;
	start: number;
	centred: boolean;
	line: Element | null;
}

const SAME_COLUMN_PX = 1;

const OWN_LINES_CLASS = "handwriting-note-viewport-own-lines";

function isTextLine(child: Element): boolean {
	return child.classList.contains("cm-line") && !child.classList.contains("HyperMD-table-row") && !carriesBlockWidget(child);
}

export function textColumn(contentDOM: HTMLElement): TextColumn | null {
	if (!contentDOM.children || !(contentDOM.offsetWidth > 0) || typeof contentDOM.getBoundingClientRect !== "function") return null;
	const read = contentOrigin(contentDOM).line;
	const line = read !== null && isTextLine(read)
		? read
		: Array.from(contentDOM.children).find((child) => isTextLine(child) && child.getBoundingClientRect().width > 0);
	if (line !== undefined) return columnOf(contentDOM, contentDOM, line, line);
	const parent = contentDOM.parentElement;
	if (parent === null || typeof contentDOM.cloneNode !== "function") return null;
	const copy = contentDOM.cloneNode(false) as HTMLElement;
	if (typeof copy.createDiv !== "function") return null;
	copy.setCssStyles({ position: "absolute", visibility: "hidden", boxSizing: "border-box", width: `${contentDOM.offsetWidth}px`, maxWidth: "none" });
	const probe = copy.createDiv({ cls: "cm-line" });
	parent.appendChild(copy);
	try {
		return columnOf(contentDOM, copy, probe, null);
	} finally {
		copy.remove();
	}
}

function columnOf(contentDOM: HTMLElement, box: HTMLElement, line: Element, seen: Element | null): TextColumn | null {
	const style = getComputedStyle(contentDOM);
	const padLeft = Number.parseFloat(style.paddingLeft) || 0;
	const inner = contentDOM.clientWidth - padLeft - (Number.parseFloat(style.paddingRight) || 0);
	const width = (line as HTMLElement).offsetWidth;
	const outer = contentDOM.getBoundingClientRect();
	const scale = outer.width / contentDOM.offsetWidth;
	const edge = (contentDOM.clientLeft || 0) + padLeft;
	const start = (line.getBoundingClientRect().left - box.getBoundingClientRect().left) / scale - edge;
	if (!(width > 0) || !(inner > 0) || !(scale > 0) || !Number.isFinite(start)) return null;
	const setIn = start > SAME_COLUMN_PX && inner - width - start > SAME_COLUMN_PX;
	if (!setIn && contentDOM.closest(`.${OWN_LINES_CLASS}`) === null) return null;
	return { width, left: outer.left + (start + edge) * scale, start, centred: Math.abs(start - (inner - width) / 2) <= SAME_COLUMN_PX, line: seen };
}

const LETTERS = "etaoinshrdlu 1 etaoin 2 cmfwypg 3 vbkxjqz 4 ETAOINS";
const lettersOn = new WeakMap<Document, HTMLCanvasElement>();

export function letterWidth(el: Element | null | undefined): number {
	const page = el?.ownerDocument, canvas = (page && lettersOn.get(page)) ?? el?.ownerDocument?.createElement?.("canvas"), pen = canvas?.getContext?.("2d");
	if (page && canvas) lettersOn.set(page, canvas);
	if (!el || !pen?.measureText || typeof getComputedStyle !== "function") return Number.NaN;
	const style = getComputedStyle(el), blanks = (LETTERS.split(" ").length - 1) / LETTERS.length;
	pen.font = `${style.fontStyle} ${style.fontWeight} 100px ${style.fontFamily}`;
	return pen.measureText(LETTERS).width / LETTERS.length / 100 + ((Number.parseFloat(style.letterSpacing) || 0) + (Number.parseFloat(style.wordSpacing) || 0) * blanks) / Number.parseFloat(style.fontSize);
}
