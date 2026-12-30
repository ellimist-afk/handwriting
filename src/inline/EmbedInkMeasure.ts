import { type BlockBox, type BlockInEditor, type BlockLines, type BlockRows, type BlockTable, type CachedSection, frontmatterOf, type KeptRun, type LineSpans, type LineText, type PlacedBlock, type PlacedPicture, spansFromCache, splitLines, type ViewColumn } from "./EmbedInkLines";
import { embedInkAnchor } from "./EmbedInkRoot";
import { letterWidth } from "./ContentOrigin";
import { isNotColumn, queueReplace } from "./EmbedInk";
import { isHeldLine } from "./EmbedInkMobileExport";
import type { PlacedBlockBox } from "./LineAnchor";

export interface EmbedInkLineSource {
	section(): { text: string; lineStart: number; lineEnd: number } | null;
	cached(wake: () => void): { sections: readonly CachedSection[]; text: string } | null;
}

export const lineSources = new WeakMap<HTMLElement, Map<HTMLElement, EmbedInkLineSource>>();
export const lineMemos = new WeakMap<HTMLElement, { text: string; lines: string[]; of: WeakMap<HTMLElement, { lineStart: number; lineEnd: number }> }>();
const lastBlockBoxes = new WeakMap<HTMLElement, BlockBox>();
const lastLineHeights = new WeakMap<HTMLElement, number>();

export const ROOM_BOX_CLS = "handwriting-embed-ink-room";

const INK_STRIP_CLS = "handwriting-embed-ink-strip";

const BLOCK_PICTURE_CLS = "handwriting-block-picture";
const BLOCK_PICTURE_ID = "data-handwriting-block";

export interface ToldBlock {
	pageId: string;
	at: number;
	height(width: number, row: number): number | null;
	inEditor?(width: number): BlockInEditor | null;
}

const toldBlocks = new WeakMap<Element, readonly ToldBlock[]>();

export function tellPlacedBlock(el: HTMLElement, block: ToldBlock): void {
	toldBlocks.set(el, [...(toldBlocks.get(el) ?? []).filter((b) => b.pageId !== block.pageId), block]);
	placeInkAgain(el);
}

export function keepToldBlocks(el: HTMLElement, pageIds: ReadonlySet<string>): void {
	const told = toldBlocks.get(el);
	if (!told || told.every((b) => pageIds.has(b.pageId))) return;
	toldBlocks.set(el, told.filter((b) => pageIds.has(b.pageId)));
	placeInkAgain(el);
}

export function putBlockAside(holder: HTMLElement, pageId: string): { mark: Comment; back: () => void } {
	const el = holder.parentElement, all = (el && toldBlocks.get(el)) ?? [], told = all.find((b) => b.pageId === pageId), mark = holder.ownerDocument.createComment("");
	holder.replaceWith(mark);
	if (el) keepToldBlocks(el, new Set(all.filter((b) => b !== told).map((b) => b.pageId)));
	return { mark, back: () => {
		mark.replaceWith(holder);
		if (el && told) tellPlacedBlock(el, told);
	} };
}

export function placeInkAgain(el: HTMLElement): void {
	for (let root: HTMLElement | null = el; root; root = root.parentElement) {
		if (!lineSources.has(root)) continue;
		queueReplace(root);
		return;
	}
}

const lastPictureBoxes = new WeakMap<Element, { offset: number; height: number }>();

function isBlockPicture(el: Element | null | undefined): boolean {
	return !!el?.classList?.contains(BLOCK_PICTURE_CLS);
}

function isRoomBox(el: Element | null | undefined): boolean {
	return !!el?.classList?.contains(ROOM_BOX_CLS);
}

function contentChild(el: Element): HTMLElement | null {
	const first = el.firstElementChild;
	if (!isBlockPicture(first)) return first as HTMLElement | null;
	for (const c of Array.from(el.children)) if (!isBlockPicture(c) && !isRoomBox(c)) return c as HTMLElement;
	return null;
}

function flowOf(el: Element): Element[] {
	return Array.from((el.children as ArrayLike<Element> | undefined) ?? []).filter((c) => !c.classList?.contains(INK_STRIP_CLS));
}

function roomBoxHeight(el: HTMLElement, last = false): number {
	let h = 0;
	for (const c of flowOf(el)) {
		if (isRoomBox(c)) h += parseFloat(c.getAttribute("height") ?? "") || 0;
		else if (last) h = 0;
	}
	return h;
}

export function recordLines(root: HTMLElement, el: HTMLElement, source: EmbedInkLineSource): void {
	let held = lineSources.get(root);
	if (!held) lineSources.set(root, (held = new Map<HTMLElement, EmbedInkLineSource>()));
	held.set(el, source);
}

function topInRoot(root: HTMLElement, el: HTMLElement): number | null {
	let top = 0;
	for (let node: HTMLElement = el; node !== root; ) {
		const parent = node.offsetParent as HTMLElement | null;
		if (!parent) return null;
		top += node.offsetTop;
		if (parent === root) return top;
		if (parent.contains(root)) return null;
		top += parent.clientTop || 0;
		node = parent;
	}
	return 0;
}

function pictureOver(el: HTMLElement): number {
	const own = isBlockPicture(el.firstElementChild) ? contentChild(el) : null;
	if (!own) return 0;
	const frame = el.getBoundingClientRect();
	if (!(frame.height > 0) || !(el.offsetHeight > 0)) return 0;
	const scale = Math.abs(el.offsetHeight - frame.height) <= 1 ? 1 : el.offsetHeight / frame.height;
	return (own.getBoundingClientRect().top - frame.top) * scale;
}

function pictureUnder(el: HTMLElement): number {
	const under = flowOf(el).reverse(), at = under.findIndex((c) => !isBlockPicture(c) && !isRoomBox(c));
	return at >= 0 && under.slice(0, at).some(isBlockPicture) ? footIn(el, under[at]!) : 0;
}

function footIn(el: HTMLElement, child: Element): number {
	const frame = el.getBoundingClientRect();
	if (!(frame.height > 0) || !(el.offsetHeight > 0)) return 0;
	const scale = Math.abs(el.offsetHeight - frame.height) <= 1 ? 1 : el.offsetHeight / frame.height;
	return (child.getBoundingClientRect().bottom - frame.top) * scale;
}

export function feetOverPictures(blocks: readonly HTMLElement[]): Map<HTMLElement, number> {
	const out = new Map<HTMLElement, number>();
	const beside = (el: HTMLElement | undefined, over: boolean): Element[] => {
		const flow = el ? flowOf(el) : [], own = (c: Element): boolean => !isBlockPicture(c) && !isRoomBox(c);
		if (!over) flow.reverse();
		const at = flow.findIndex(own);
		return at < 0 && over ? [] : flow.slice(0, at < 0 ? flow.length : at);
	};
	blocks.forEach((el, k) => {
		const under = beside(el, false), gap = [...under, ...beside(blocks[k + 1], true)];
		if (!gap.some(isRoomBox) || !(gap.some(isBlockPicture) || isBlockPicture(el.nextElementSibling))) return;
		const own = flowOf(el).reverse()[under.length];
		out.set(el, own ? footIn(el, own) : el.offsetHeight - roomBoxHeight(el, true));
	});
	return out;
}

function computedLineHeight(target: HTMLElement): number {
	const style = target.ownerDocument?.defaultView?.getComputedStyle?.(target);
	const lh = parseFloat(style?.lineHeight ?? "");
	if (Number.isFinite(lh) && lh > 0) return lh;
	const font = parseFloat(style?.fontSize ?? "");
	return Number.isFinite(font) && font > 0 ? font * 1.2 : 0;
}

function lineHeightOf(root: HTMLElement, el: HTMLElement): number {
	const own = computedLineHeight(contentChild(el) ?? el);
	if (own > 0) {
		lastLineHeights.set(el, own);
		return own;
	}
	return lastLineHeights.get(el) ?? computedLineHeight(root);
}

const ROW_HOST = /^(UL|OL|PRE|P)$/;

function isRowHost(el: Element | null): el is HTMLElement {
	return !!el && (ROW_HOST.test(el.tagName) || isHeldLine(el));
}

function rowsOf(el: HTMLElement): BlockRows | null {
	const first = contentChild(el);
	const host = isRowHost(el) ? el : isRowHost(first) ? first : null;
	if (!host) return null;
	const frame = el.getBoundingClientRect();
	if (!(frame.height > 0) || !(el.offsetHeight > 0)) return null;
	const scale = Math.abs(el.offsetHeight - frame.height) <= 1 ? 1 : el.offsetHeight / frame.height;
	const below = (clientTop: number) => (clientTop - frame.top) * scale;
	if (host.tagName === "UL" || host.tagName === "OL") {
		const items: Element[] = [];
		for (let c = host.firstElementChild; c; c = c.nextElementSibling) if (c.tagName === "LI") items.push(c);
		return {
			kind: "list",
			count: items.length,
			top: (k) => {
				const item = items[k];
				return item ? below(item.getBoundingClientRect().top) : null;
			},
		};
	}
	const style = el.ownerDocument.defaultView?.getComputedStyle(host);
	const contentTop = below(host.getBoundingClientRect().top) + host.clientTop + (parseFloat(style?.paddingTop ?? "") || 0);
	const fromFirst = (top: number | null, firstTop: number | null) =>
		top === null || firstTop === null ? null : contentTop + (top - firstTop) * scale;
	if (host.tagName === "PRE") {
		const code = host.querySelector<HTMLElement>(":scope > code");
		if (!code) return null;
		const starts: Array<[Text, number]> = [];
		let open = true;
		for (const node of textNodes(code)) {
			for (let i = 0; i < node.data.length; i++) {
				if (open) starts.push([node, i]);
				open = node.data.charCodeAt(i) === 10;
			}
		}
		return {
			kind: "code",
			count: starts.length,
			top: (k) => {
				const at = starts[k], at0 = starts[0];
				return at && at0 ? fromFirst(charTop(at[0], at[1]), charTop(at0[0], at0[1])) : null;
			},
		};
	}
	const held: LineHeld[] = [];
	const starts = lineStarts(host, held);
	const textRowTop = (box: DOMRect) => below(box.top) - Math.floor((computedLineHeight(host) - box.height * scale) / 2);
	const boxRowTop = (k: number): number | null => {
		let least = Infinity, inline = true, strut: DOMRect | null = null;
		for (const box of held[k]!.boxes) {
			for (const part of [box, ...Array.from(box.children)]) {
				const r = part.getBoundingClientRect();
				if (r.width > 0 || r.height > 0) least = Math.min(least, r.top);
			}
			const display = el.ownerDocument.defaultView?.getComputedStyle(box).display ?? "";
			if (!display.startsWith("inline")) inline = false;
			else if (!strut && box.tagName !== "IMG") strut = box.getBoundingClientRect();
		}
		if (!Number.isFinite(least)) return null;
		const close = held[k + 1]?.br?.getBoundingClientRect();
		if (close && close.height > 0) strut = close;
		let own = inline && strut && strut.height > 0 ? textRowTop(strut) : Infinity;
		if (inline && own === Infinity && k === held.length - 1) {
			const bottom = below(host.getBoundingClientRect().bottom) - (parseFloat(style?.borderBottomWidth ?? "") || 0)
				- (parseFloat(style?.paddingBottom ?? "") || 0);
			own = bottom - computedLineHeight(host);
		}
		return Math.min(below(least), own);
	};
	return {
		kind: "breaks",
		count: starts.length,
		top: (k) => {
			if (k === 0) return contentTop;
			const at = starts[k], at0 = starts[0];
			if (at && at0) return fromFirst(charTop(at[0], at[1]), charTop(at0[0], at0[1]));
			const line = held[k];
			if (!line) return null;
			if (!at) return line.boxes.length ? boxRowTop(k) : null;
			if (!held[0]!.boxes.length || line.boxes.length || line.other) return null;
			const box = charBox(at[0], at[1]);
			return box ? textRowTop(box) : null;
		},
	};
}

const NOT_LINES = "svg, math, mjx-container, .math, .internal-embed, .markdown-embed";
const EMBED_BOX = ".internal-embed, .markdown-embed";
const NOT_TEXT = "iframe, video, audio, canvas, object, embed, input";

interface LineHeld {
	boxes: Element[];
	other: boolean;
	br: Element | null;
}

function lineStarts(host: HTMLElement, held?: LineHeld[]): Array<[Text, number] | null> {
	const starts: Array<[Text, number] | null> = [null];
	const lines: LineHeld[] = held ?? [];
	lines.push({ boxes: [], other: false, br: null });
	let afterBreak = false, endsInFeed = false;
	const walker = host.ownerDocument.createTreeWalker(host, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
		acceptNode: (n) => {
			if (n.nodeType === Node.TEXT_NODE || !(n as Element).matches(NOT_LINES)) return NodeFilter.FILTER_ACCEPT;
			const line = lines[lines.length - 1]!;
			if ((n as Element).matches(EMBED_BOX)) line.boxes.push(n as Element);
			else line.other = true;
			return NodeFilter.FILTER_REJECT;
		},
	});
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		if (n.nodeType !== Node.TEXT_NODE) {
			if ((n as Element).tagName === "BR") {
				starts.push(null);
				lines.push({ boxes: [], other: false, br: n as Element });
				afterBreak = true;
				endsInFeed = false;
			} else if ((n as Element).tagName === "IMG") lines[lines.length - 1]!.boxes.push(n as Element);
			else if ((n as Element).matches(NOT_TEXT)) lines[lines.length - 1]!.other = true;
			continue;
		}
		const data = (n as Text).data;
		for (let i = 0; i < data.length; i++) {
			if (data.charCodeAt(i) === 10) {
				if (afterBreak) afterBreak = false;
				else {
					starts.push(null);
					lines.push({ boxes: [], other: false, br: null });
					endsInFeed = true;
				}
				continue;
			}
			if (/\s/.test(data[i]!)) continue;
			afterBreak = endsInFeed = false;
			if (starts[starts.length - 1] === null) starts[starts.length - 1] = [n as Text, i];
		}
	}
	if (endsInFeed) {
		starts.pop();
		lines.pop();
	}
	return starts;
}

function lastTextOf(el: HTMLElement): LineText | null {
	const own = /^(P|H[1-6]|UL|OL)$/.test(el.tagName) || isHeldLine(el) ? el : contentChild(el), frame = el.getBoundingClientRect();
	if (!own || !(frame.height > 0) || !(el.offsetHeight > 0)) return null;
	const list = own.tagName === "UL" || own.tagName === "OL", host = list ? own.lastElementChild as HTMLElement | null : own;
	if (!host || (list ? host.tagName !== "LI" || host.querySelector("ul, ol, p") : !/^(P|H[1-6])$/.test(host.tagName) && !isHeldLine(host))) return null;
	const held: LineHeld[] = [], first = lineStarts(host, held).pop(), last = held.pop()!;
	if (!first || last.boxes.length > 0 || last.other || (held.length > 0 && !last.br)) return null;
	const scale = Math.abs(el.offsetHeight - frame.height) <= 1 ? 1 : el.offsetHeight / frame.height, nodes = textNodes(host), words: number[][] = [];
	const set = (by: Element): string => [getComputedStyle(by).fontFamily, getComputedStyle(by).fontSize].join();
	let space = 0, letters = 0, open = false, mixed = false;
	for (const node of nodes.slice(nodes.indexOf(first[0]))) {
		const by = node.parentElement;
		if (!mixed && by && by !== host) mixed = set(by) !== set(host);
		const range = node.ownerDocument.createRange(), from = node === first[0] ? first[1] : 0;
		letters += node.data.length - from;
		for (const { 0: part, index } of node.data.slice(from).matchAll(PARTS)) {
			range.setStart(node, from + index);
			range.setEnd(node, from + index + part.length);
			const width = Array.from(range.getClientRects()).reduce((sum, r) => sum + r.width * scale, 0), blank = part.trim() === "";
			if (blank) space = Math.max(space, width);
			else if (open) words[words.length - 1]!.push(width);
			else words.push([width]);
			open = !blank;
		}
	}
	return words.some((parts) => parts.some((px) => px > 0)) ? { words, space, letters, mixed, pitch: letterWidth(/^H/.test(host.tagName) ? host.parentElement : host) } : null;
}
const PARTS = /[ \t\n]+|[\u2E80-\uFFEF]|[^ \t\n\u2E80-\uFFEF/?\u2013\u2014-]*[/?\u2013\u2014-]+|[^ \t\n\u2E80-\uFFEF/?\u2013\u2014-]+/gu;

function textNodes(root: HTMLElement): Text[] {
	const out: Text[] = [];
	const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
	return out;
}

function charTop(node: Text, at: number): number | null {
	const range = node.ownerDocument.createRange();
	range.setStart(node, at);
	range.setEnd(node, at + 1);
	const rect = range.getClientRects().item(0);
	return rect && (rect.height > 0 || rect.width > 0) ? rect.top : null;
}

function charBox(node: Text, at: number): DOMRect | null {
	const range = node.ownerDocument.createRange();
	range.setStart(node, at);
	range.setEnd(node, at + 1);
	const rect = range.getClientRects().item(0);
	return rect && (rect.height > 0 || rect.width > 0) ? rect : null;
}

const NOT_SECTION = ["inline-title", "metadata-container", "mod-header", "mod-footer", "frontmatter", "mod-frontmatter", "embed-title", "markdown-embed-title", "footnotes"];

function notSection(el: Element | null): boolean {
	if (!el) return false;
	for (const cls of NOT_SECTION) if (el.classList?.contains(cls)) return true;
	return false;
}

function topBlocks(root: HTMLElement, el: HTMLElement): HTMLElement[] {
	const title = el === root ? root.querySelector<HTMLElement>(":scope > h1") : null;
	const out: HTMLElement[] = [];
	const children = el.children as ArrayLike<Element> | undefined;
	if (!children) return out;
	for (let i = 0; i < children.length; i++) {
		const child = children[i] as HTMLElement | undefined;
		if (!child || child === title || isNotColumn(child) || !child.offsetParent) continue;
		if (notSection(child) || notSection(child.firstElementChild)) continue;
		out.push(child);
	}
	return out;
}

export interface HeldTops {
	blocks: readonly HTMLElement[];
	tops: readonly number[];
	feet?: ReadonlyMap<HTMLElement, number>;
}

function shownTexts(el: Node, out: Text[] = []): Text[] {
	for (let c = el.firstChild; c; c = c.nextSibling) {
		if (c.nodeType === Node.TEXT_NODE) out.push(c as Text);
		else if (c.nodeType === Node.ELEMENT_NODE && (c as HTMLElement).style?.display !== "none") shownTexts(c, out);
	}
	return out;
}

const NOT_OWN_TABLE = ".internal-embed, .markdown-embed, blockquote, .callout";

interface OwnTable {
	table: Element;
	rows: Element[];
}

function ownTables(el: HTMLElement): OwnTable[] {
	const out: OwnTable[] = [], rowsOf = new Map<Element, Element[]>();
	for (const n of Array.from(el.querySelectorAll("table, tr"))) {
		if (n.tagName !== "TABLE") {
			const t = n.closest("table");
			if (t) rowsOf.get(t)?.push(n);
			continue;
		}
		let theirs = false;
		for (let p = n.parentElement; p && p !== el && !theirs; p = p.parentElement) theirs = p.matches(NOT_OWN_TABLE);
		if (theirs) continue;
		const rows: Element[] = [];
		rowsOf.set(n, rows);
		out.push({ table: n, rows });
	}
	return out;
}

function tableOf(root: HTMLElement, el: HTMLElement, table: OwnTable | undefined, rows: number, ncol: number, top: () => number | null, left: () => number): BlockTable | null {
	const own = table?.rows ?? [];
	if (!table || own.length !== rows) return null;
	const cells = own.map((tr) => Array.from(tr.children).filter((c) => c.tagName === "TD" || c.tagName === "TH"));
	if (cells.some((r) => r.length !== ncol)) return null;
	const texts = new Map<number, { text: string; nodes: { node: Text; start: number }[] } | null>();
	const read = (row: number, col: number) => {
		const key = row * ncol + col;
		if (texts.has(key)) return texts.get(key)!;
		const td = cells[row]?.[col] as HTMLElement | undefined;
		let out: { text: string; nodes: { node: Text; start: number }[] } | null = null;
		if (td && td.style?.display !== "none") {
			const nodes: { node: Text; start: number }[] = [];
			let at = 0;
			for (const node of shownTexts(td)) {
				nodes.push({ node, start: at });
				at += node.data.length;
			}
			out = { text: nodes.map((n) => n.node.data).join(""), nodes };
		}
		texts.set(key, out);
		return out;
	};
	return {
		text: (row, col) => read(row, col)?.text ?? null,
		charAt: (row, col, k) => {
			const c = read(row, col);
			let n = c?.nodes[0];
			for (const x of c?.nodes ?? []) if (x.start <= k) n = x;
			if (!n || k < n.start || k - n.start >= n.node.data.length) return null;
			const range = n.node.ownerDocument.createRange();
			range.setStart(n.node, k - n.start);
			range.setEnd(n.node, k - n.start + 1);
			const rect = range.getClientRects().item(0);
			const blockTop = top();
			if (!rect || blockTop === null) return null;
			const frame = el.getBoundingClientRect(), edge = root.getBoundingClientRect();
			if (!(frame.height > 0) || !(el.offsetHeight > 0)) return null;
			const scale = Math.abs(el.offsetHeight - frame.height) <= 1 ? 1 : el.offsetHeight / frame.height;
			return {
				left: (rect.left - edge.left - (root.clientLeft || 0)) * scale + (root.scrollLeft || 0) - left(),
				top: blockTop + (rect.top - frame.top) * scale,
			};
		},
	};
}

export function measureSpans(root: HTMLElement, held?: HeldTops, left: () => number = () => 0): LineSpans | null {
	const sources = lineSources.get(root);
	if (!sources || sources.size === 0) return null;
	const anchorTop = embedInkAnchor(root)?.top ?? 0;
	const block = (el: HTMLElement, lineStart: number, lineEnd: number): BlockLines => {
		let box: BlockBox | null | undefined;
		let rows: BlockRows | null | undefined;
		let text: LineText | null | undefined;
		let tables: OwnTable[] | undefined;
		const reads = new Map<string, BlockTable | null>();
		const boxOf = (): BlockBox | null => {
			if (box !== undefined) return box;
			const k = held ? held.blocks.indexOf(el) : -1;
			if (held && k >= 0 && held.tops[k] !== undefined) {
				const room = roomBoxHeight(el, true), below = held.tops[k + 1], foot = held.feet?.get(el);
				box = { top: held.tops[k], height: el.offsetHeight - room };
				if (room > 0 && below !== undefined && foot === undefined) box.roomTop = below - room;
				const over = pictureOver(el), under = foot ?? pictureUnder(el);
				if (over > 0) box.textTop = box.top + over;
				if (under > 0) box.textFoot = box.top + under;
				return box;
			}
			const inLayer = (b: BlockBox): BlockBox => {
				const out: BlockBox = { top: b.top - anchorTop, height: b.height };
				if (b.textTop !== undefined) out.textTop = b.textTop - anchorTop;
				if (b.textFoot !== undefined) out.textFoot = b.textFoot - anchorTop;
				return out;
			};
			const top = topInRoot(root, el);
			if (top === null) {
				const last = lastBlockBoxes.get(el);
				return (box = last ? inLayer(last) : null);
			}
			const at: BlockBox = { top, height: el.offsetHeight - roomBoxHeight(el, true) }, over = pictureOver(el), under = pictureUnder(el);
			if (over > 0) at.textTop = top + over;
			if (under > 0) at.textFoot = top + under;
			lastBlockBoxes.set(el, at);
			return (box = inLayer(at));
		};
		return {
			lineStart,
			lineEnd,
			box: boxOf,
			table: (index, count, n, ncol) => {
				const key = `${index}/${count}:${n}x${ncol}`;
				let read = reads.get(key);
				if (read !== undefined) return read;
				tables ??= ownTables(el);
				read = tables.length === count ? tableOf(root, el, tables[index], n, ncol, () => boxOf()?.top ?? null, left) : null;
				reads.set(key, read);
				return read;
			},
			lineHeight: () => lineHeightOf(root, el),
			node: el,
			rows: () => (rows !== undefined ? rows : (rows = rowsOf(el))),
			lastText: () => (text !== undefined ? text : (text = lastTextOf(el))),
		};
	};
	let memo = lineMemos.get(root);
	let asked = false;
	const found: Array<{ el: HTMLElement; lineStart: number; lineEnd: number }> = [];
	for (const [el, source] of [...sources]) {
		let lines = memo?.of.get(el);
		if (!lines || !asked || !el.isConnected) {
			const info = source.section();
			if (!info) {
				if (!el.isConnected || asked) sources.delete(el);
				continue;
			}
			if (!memo || memo.text !== info.text) {
				memo = { text: info.text, lines: splitLines(info.text), of: new WeakMap() };
				lineMemos.set(root, memo);
			}
			lines = { lineStart: info.lineStart, lineEnd: info.lineEnd };
			memo.of.set(el, lines);
			asked = true;
		}
		found.push({ el, ...lines });
	}
	if (memo && found.length > 0) {
		const skip = frontmatterOf(memo.lines);
		found.sort((a, b) => a.lineStart - b.lineStart || Number(b.el.isConnected) - Number(a.el.isConnected));
		const blocks: BlockLines[] = [];
		let end = -1;
		for (const f of found) {
			if (skip && f.lineStart <= skip.to) continue;
			if (f.lineStart <= end || f.lineEnd < f.lineStart) continue;
			blocks.push(block(f.el, f.lineStart, f.lineEnd));
			end = f.lineEnd;
		}
		return withViewReads(root, { lines: memo.lines, blocks, skip: skip ? [skip] : [] });
	}
	for (const [el, source] of sources) {
		const cache = source.cached(() => queueReplace(root));
		if (!cache) continue;
		const spans = spansFromCache(cache, topBlocks(root, el), (b) => [b.tagName, contentChild(b)?.tagName ?? null] as const, block);
		return spans && withViewReads(root, spans, el);
	}
	return null;
}

function withViewReads(root: HTMLElement, spans: LineSpans, render?: HTMLElement): LineSpans {
	spans.blankHeight = (above, below) => bodyLineHeight(root, [spans.blocks[above]?.node, spans.blocks[below]?.node]);
	let column: ViewColumn | null | undefined;
	spans.column = () => (column !== undefined ? column : (column = columnOf(spans.blocks)));
	return withPlacedBlocks(spans, render);
}

interface HeldPicture {
	el: Element;
	host: number;
	gap: number;
	line: number;
}

const heldPictures = new WeakMap<LineSpans, readonly HeldPicture[]>();

function linesInRun(run: KeptRun, pictures: readonly HeldPicture[]): number[] {
	let at = run.from;
	return pictures.map((p) => (at = Math.min(run.to + 1, Math.max(at, p.line))));
}

function withPlacedBlocks(spans: LineSpans, render?: HTMLElement): LineSpans {
	const { blocks } = spans, held: HeldPicture[] = [];
	const told: { block: ToldBlock; line: number }[] = [];
	if (render) for (const block of toldBlocks.get(render) ?? []) told.push({ block, line: block.at });
	blocks.forEach((b, k) => {
		if (!b.node) return;
		if (!render) for (const block of toldBlocks.get(b.node) ?? []) told.push({ block, line: b.lineStart + block.at });
		const children = b.node.children as ArrayLike<Element> | undefined;
		let own = false;
		for (let i = 0; i < (children?.length ?? 0); i++) {
			const el = children![i]!;
			if (isBlockPicture(el)) held.push({ el, host: k, gap: own ? k + 1 : k, line: 0 });
			else own = true;
		}
	});
	if (render) held.push(...picturesBetween(render, blocks));
	if (held.length === 0 && told.length === 0) return spans;
	const rank = (p: HeldPicture): number => (p.host < 0 ? 1 : p.host < p.gap ? 0 : 2);
	held.sort((a, b) => a.gap - b.gap || rank(a) - rank(b));
	let boxes: Map<Element, PlacedPicture> | undefined;
	const pictureOf = (el: Element | undefined) => () => (el ? (boxes ??= pictureBoxes(spans, held, render)).get(el) ?? null : null);
	const placed: PlacedBlock[] = [], left = new Set(held);
	for (const { block, line: at } of told) {
		const p = held.find((h) => left.has(h) && h.el.getAttribute(BLOCK_PICTURE_ID) === block.pageId), line = Math.max(0, Math.min(at, spans.lines.length));
		if (p) {
			left.delete(p);
			p.line = line;
		}
		placed.push({ line, height: (width, row) => block.height(width, row), inEditor: (width) => block.inEditor?.(width) ?? null, picture: pictureOf(p?.el) });
	}
	for (const p of left) {
		p.line = blocks[p.gap]?.lineStart ?? spans.lines.length;
		placed.push({ line: p.line, height: () => null, picture: pictureOf(p.el) });
	}
	heldPictures.set(spans, held);
	spans.placed = placed.sort((a, b) => a.line - b.line);
	return spans;
}

function picturesBetween(render: HTMLElement, blocks: readonly BlockLines[]): HeldPicture[] {
	const out: HeldPicture[] = [];
	const children = render.children as ArrayLike<Element> | undefined;
	let k = 0;
	for (let i = 0; i < (children?.length ?? 0); i++) {
		const el = children![i]!;
		if (isBlockPicture(el)) out.push({ el, host: -1, gap: k, line: 0 });
		else if (blocks[k]?.node === el) k++;
	}
	return out;
}

function pictureBoxes(spans: LineSpans, held: readonly HeldPicture[], render?: HTMLElement): Map<Element, PlacedPicture> {
	const { blocks } = spans, out = new Map<Element, PlacedPicture>();
	const at = held.flatMap((p) => {
		const box = p.host < 0 ? betweenBox(render!, p.el, blocks[p.gap - 1] ?? null, blocks[p.gap] ?? null) : childBox(blocks[p.host]!, p.el);
		return box ? [{ ...p, ...box, scale: pictureScale(p.el, box.height) }] : [];
	});
	at.forEach((p, k) => {
		const next = at[k + 1], under = blocks[p.gap]?.box() ?? null, over = blocks[p.gap - 1]?.box() ?? null;
		const below = next?.gap === p.gap ? next.top : under ? under.textTop ?? under.top : p.top + p.height;
		const first = at[k - 1]?.gap !== p.gap, foot = over ? over.textFoot ?? over.top + over.height : p.top;
		const run = spans.kept?.find((r) => r.below === p.gap);
		if (!run) return void out.set(p.el, { top: p.top, height: p.height, gap: p.gap, scale: p.scale, push: below - p.top, lead: first && !blocks[p.gap] ? Math.max(0, p.top - foot) : 0 });
		const beside = at.filter((q) => q.gap === p.gap), lines = linesInRun(run, beside), n = beside.indexOf(p);
		const lead = first && over ? p.top - foot - (lines[0]! - run.from) * run.lineHeight : 0;
		out.set(p.el, { top: p.top, height: p.height, gap: p.gap, scale: p.scale, push: lead + below - p.top - ((lines[n + 1] ?? run.to + 1) - lines[n]!) * run.lineHeight, lead: 0 });
	});
	return out;
}

function pictureScale(holder: Element, height: number): number | undefined {
	const img = holder.querySelector?.("img"), given = Number.parseFloat(img?.style.zoom ?? "");
	if (!img) return undefined;
	const box = img.getBoundingClientRect(), frame = holder.getBoundingClientRect();
	if (img.naturalWidth > 0 && Math.abs((box.width * img.naturalHeight) / img.naturalWidth - box.height) > 2) return undefined;
	return given > 0 ? given : img.naturalWidth > 0 && box.width > 0 && frame.height > 0 ? ((box.width / img.naturalWidth) * height) / frame.height : undefined;
}

function betweenBox(render: HTMLElement, picture: Element, above: BlockLines | null, below: BlockLines | null): PlacedBlockBox | null {
	const frame = render.getBoundingClientRect();
	if (!(frame.height > 0) || !(render.offsetHeight > 0)) return null;
	const scale = Math.abs(render.offsetHeight - frame.height) <= 1 ? 1 : render.offsetHeight / frame.height;
	const near = below ?? above, box = near?.box(), r = picture.getBoundingClientRect();
	if (!near?.node || !box || !(r.height > 0)) return null;
	const top = box.top + (r.top - near.node.getBoundingClientRect().top) * scale, over = below ? above?.box() : null;
	return { top: over ? Math.max(top, over.top + over.height) : top, height: r.height * scale };
}

function childBox(b: BlockLines, picture: Element): PlacedBlockBox | null {
	const box = b.box(), el = b.node;
	if (!box || !el) return null;
	const frame = el.getBoundingClientRect();
	let at = lastPictureBoxes.get(picture);
	if (frame.height > 0 && el.offsetHeight > 0) {
		const scale = Math.abs(el.offsetHeight - frame.height) <= 1 ? 1 : el.offsetHeight / frame.height;
		const r = picture.getBoundingClientRect();
		if (r.height > 0) lastPictureBoxes.set(picture, (at = { offset: (r.top - frame.top) * scale, height: r.height * scale }));
	}
	return at ? { top: box.top + at.offset, height: at.height } : null;
}

function columnOf(blocks: readonly BlockLines[]): ViewColumn | null {
	for (const b of blocks) {
		const holder = b.node?.parentElement;
		if (!holder) continue;
		const style = holder.ownerDocument?.defaultView?.getComputedStyle(holder);
		const pad = (Number.parseFloat(style?.paddingLeft ?? "") || 0) + (Number.parseFloat(style?.paddingRight ?? "") || 0);
		const width = holder.clientWidth - pad, fontPx = Number.parseFloat(style?.fontSize ?? "");
		return width > 0 && fontPx > 0 ? { width, fontPx } : null;
	}
	return null;
}

const COLUMN_SECTIONS = 8;

export function readingColumn(sizer: HTMLElement): { left: number; width: number; row: number } | null {
	const view = sizer.parentElement, win = sizer.ownerDocument.defaultView;
	if (!view || !win) return null;
	const edge = view.getBoundingClientRect().left + view.clientLeft - view.scrollLeft;
	let column: { left: number; width: number } | null = null, read = 0;
	for (const el of Array.from(sizer.children)) {
		if (read === COLUMN_SECTIONS) break;
		const box = isNotColumn(el) ? null : el.getBoundingClientRect();
		if (!box || !(box.width > 0)) continue;
		read++;
		const style = win.getComputedStyle(el), before = Number.parseFloat(style.paddingLeft) || 0;
		const left = box.left + before - edge, width = box.width - before - (Number.parseFloat(style.paddingRight) || 0);
		if (!column || left > column.left + 0.5 || (left > column.left - 0.5 && width < column.width)) column = { left, width };
	}
	return column && { ...column, row: computedLineHeight(sizer) };
}

interface HeldRoom {
	prop: "margin-bottom" | "margin-top";
	prev: string;
	ours: string;
	shift: number;
	bare: boolean;
}

const rooms = new WeakMap<HTMLElement, Map<HTMLElement, HeldRoom[]>>();

function bodyLineHeight(root: HTMLElement, near: readonly (HTMLElement | undefined)[]): number {
	for (const el of near) if (el && contentChild(el)?.tagName === "P") return lineHeightOf(root, el);
	return computedLineHeight(root);
}

export function leadRoomOf(root: HTMLElement, el: HTMLElement): number {
	return rooms.get(root)?.get(el)?.find((r) => r.prop === "margin-top")?.shift ?? 0;
}

export function holdsBlankRoom(root: HTMLElement): boolean {
	return (rooms.get(root)?.size ?? 0) > 0;
}

export function blocksAboveRuns(root: HTMLElement): HTMLElement[] {
	const out: HTMLElement[] = [];
	for (const [el, rs] of rooms.get(root) ?? []) if (rs.some((r) => r.prop === "margin-bottom")) out.push(el);
	return out;
}

export function releaseBlankRoom(root: HTMLElement): void {
	const held = rooms.get(root);
	if (!held) return;
	for (const el of held.keys()) if (roomBoxHeight(el) > 0 || (el.parentElement && roomBoxHeight(el.parentElement) > 0)) return;
	for (const [el, rs] of held) for (const r of rs) release(el, r);
	rooms.delete(root);
}

function release(el: HTMLElement, r: HeldRoom): void {
	if (el.style.getPropertyValue(r.prop) !== r.ours) return;
	if (r.prev) el.style.setProperty(r.prop, r.prev);
	else el.style.removeProperty(r.prop);
	if (r.bare && el.getAttribute("style") === "") el.removeAttribute("style");
}

export function holdBlankRoom(root: HTMLElement, spans: LineSpans, kept: readonly KeptRun[], write: boolean): (KeptRun & { lineHeight: number })[] {
	const out: (KeptRun & { lineHeight: number })[] = [];
	const held = rooms.get(root) ?? new Map<HTMLElement, HeldRoom[]>();
	const want = new Map<HTMLElement, Set<HeldRoom["prop"]>>();
	const lay = write && !spans.blocks.some((b) => b.node && roomBoxHeight(b.node) > 0);
	for (const run of kept) {
		const above = run.above >= 0 ? spans.blocks[run.above]?.node : undefined, below = spans.blocks[run.below]?.node;
		if (!below || (run.above >= 0 && !above)) continue;
		const lineHeight = bodyLineHeight(root, [above, below]);
		if (!(lineHeight > 0)) continue;
		out.push({ ...run, lineHeight });
		for (const s of stretchesOf(spans, run, above ?? null, below)) {
			const el = s.over ?? s.under;
			let props = want.get(el);
			if (!props) want.set(el, (props = new Set()));
			props.add(s.over ? "margin-bottom" : "margin-top");
			if (lay) layRoom(root, el, s.over, s.under, s.lines * lineHeight, held);
		}
	}
	if (lay) {
		for (const [el, rs] of held) {
			const keep = rs.filter((r) => want.get(el)?.has(r.prop));
			for (const r of rs) if (!keep.includes(r)) release(el, r);
			if (keep.length > 0) held.set(el, keep);
			else held.delete(el);
		}
		if (held.size > 0) rooms.set(root, held);
		else rooms.delete(root);
	}
	return out;
}

interface Stretch {
	over: HTMLElement | null;
	under: HTMLElement;
	lines: number;
}

function stretchesOf(spans: LineSpans, run: KeptRun, above: HTMLElement | null, below: HTMLElement): Stretch[] {
	const out: Stretch[] = [], pictures = (heldPictures.get(spans) ?? []).filter((p) => p.gap === run.below), lines = linesInRun(run, pictures);
	let over: HeldPicture | null = null, from = run.from;
	const add = (under: HeldPicture | null, to: number): void => {
		let a: Element | null, b: Element | null;
		if (under && under.host >= 0 && under.host === run.above) [a, b] = [under.el.previousElementSibling, under.el];
		else if (over && over.host === run.below) [a, b] = [over.el, over.el.nextElementSibling];
		else [a, b] = [over && over.host < 0 ? over.el : above, under && under.host < 0 ? under.el : below];
		if (to > from && b && (a || (!over && run.above < 0))) out.push({ over: a as HTMLElement | null, under: b as HTMLElement, lines: to - from });
		over = under;
		from = to;
	};
	pictures.forEach((p, k) => add(p, lines[k]!));
	add(null, run.to + 1);
	return out;
}

function layRoom(root: HTMLElement, el: HTMLElement, above: HTMLElement | null, below: HTMLElement, gap: number, held: Map<HTMLElement, HeldRoom[]>): void {
	const prop = above ? "margin-bottom" : "margin-top";
	let rs = held.get(el) ?? [];
	let r = rs.find((x) => x.prop === prop);
	if (r && el.style.getPropertyValue(r.prop) !== r.ours) {
		release(el, r);
		rs = rs.filter((x) => x !== r);
		if (rs.length > 0) held.set(el, rs);
		else held.delete(el);
		r = undefined;
	}
	const start = topInRoot(root, below);
	if (start === null) return;
	const base = above ? null : start - (r?.shift ?? 0);
	for (let pass = 0; pass < 4; pass++) {
		const top = topInRoot(root, below);
		const from = above ? topInRoot(root, above) : base;
		if (top === null || from === null) return;
		const miss = gap - (top - (above ? from + above.offsetHeight : from));
		if (Math.abs(miss) < 0.5) break;
		const now = r ? parseFloat(r.ours) : parseFloat(el.ownerDocument.defaultView?.getComputedStyle(el).getPropertyValue(prop) ?? "") || 0;
		const ours = `${Math.max(0, now + miss).toFixed(2)}px`;
		if (!r) {
			r = { prop, prev: el.style.getPropertyValue(prop), ours, shift: 0, bare: rs[0]?.bare ?? el.getAttribute("style") === null };
			held.set(el, (rs = [...rs, r]));
		}
		el.style.setProperty(prop, ours);
		r.ours = el.style.getPropertyValue(prop);
	}
	const end = topInRoot(root, below);
	if (r && end !== null) r.shift += end - start;
}
