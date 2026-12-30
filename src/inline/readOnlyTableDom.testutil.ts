import { vi } from "vitest";
import { FDoc, FEl, FNode, FText, SEPARATOR_ROW, type Box } from "./tableWidgetDom.testutil";
import { recordLines, type HeldTops } from "./EmbedInkMeasure";
import type { CachedSection } from "./EmbedInkLines";

export type ViewKind = "reading" | "embed" | "print";
export const VIEWS: readonly ViewKind[] = ["reading", "embed", "print"];

export interface ViewSection {
	lineStart: number;
	lineEnd: number;
	type: string;
	el: FEl;
	top: number;
	height: number;
}

const ELEMENT = 1, TEXT = 3;

function domGlobals(): void {
	if (typeof Node === "undefined") vi.stubGlobal("Node", { ELEMENT_NODE: ELEMENT, TEXT_NODE: TEXT });
	if (typeof NodeFilter === "undefined") vi.stubGlobal("NodeFilter", { SHOW_ELEMENT: 1, SHOW_TEXT: 4, SHOW_ALL: 0xffffffff, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 });
}

function treeWalker(doc: FDoc, root: FNode, what: number, filter?: { acceptNode(n: FNode): number } | ((n: FNode) => number) | null) {
	doc.counted("walk");
	const order: FNode[] = [];
	const shows = (n: FNode) => (n.nodeType === ELEMENT ? (what & 1) !== 0 : n.nodeType === TEXT ? (what & 4) !== 0 : false);
	const verdict = (n: FNode) => (!filter ? 1 : typeof filter === "function" ? filter(n) : filter.acceptNode(n));
	const walk = (n: FNode) => {
		for (const c of n.childNodes) {
			if (!shows(c)) { walk(c); continue; }
			const v = verdict(c);
			if (v === 2) continue;
			if (v === 1) order.push(c);
			walk(c);
		}
	};
	walk(root);
	let at = -1;
	return {
		root,
		get currentNode() { return order[at] ?? root; },
		nextNode: () => order[++at] ?? null,
	};
}

function shiftTree(n: FNode, dy: number): void {
	const s = (b: Box): Box => ({ ...b, top: b.top + dy, bottom: b.bottom + dy, y: b.y + dy });
	if (n instanceof FEl) n.rect = s(n.rect);
	if (n instanceof FText) n.chars = n.chars.map(s);
	n.childNodes.forEach((c) => shiftTree(c, dy));
}

function laidOut(el: FEl, root: FEl, top: number, height: number): void {
	Object.defineProperties(el, {
		offsetParent: { value: root, configurable: true },
		offsetTop: { value: top, configurable: true, writable: true },
		offsetLeft: { value: 0, configurable: true },
		offsetHeight: { value: height, configurable: true },
		clientTop: { value: 0, configurable: true },
	});
}

function elementLinks(n: FNode): void {
	if (n instanceof FEl && !Object.getOwnPropertyDescriptor(n, "firstElementChild")) {
		Object.defineProperties(n, {
			firstElementChild: { get: () => n.children[0] ?? null, configurable: true },
			nextElementSibling: {
				get: () => {
					const s = n.parentNode?.children ?? [];
					return s[s.indexOf(n) + 1] ?? null;
				},
				configurable: true,
			},
		});
	}
	n.childNodes.forEach(elementLinks);
}

export function readOnlyView(
	doc: FDoc,
	kind: ViewKind,
	lines: readonly string[],
	sections: readonly ViewSection[],
	opts: { pagedBy?: number; pagedFrom?: number } = {}
): { root: HTMLElement; held: HeldTops | undefined; blocks: FEl[]; doc: FDoc } {
	domGlobals();
	if (!(doc as unknown as { createTreeWalker?: unknown }).createTreeWalker) {
		Object.assign(doc, { createTreeWalker: (r: FNode, what: number, filter?: never) => treeWalker(doc, r, what, filter) });
	}
	const root = new FEl("div", `rig-read-only rig-${kind}`, doc);
	const width = 1400, height = sections.reduce((h, s) => Math.max(h, s.top + s.height), 0);
	root.rect = { left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 };
	Object.defineProperties(root, { offsetParent: { value: null }, offsetHeight: { value: height }, clientTop: { value: 0 } });
	const text = lines.join("\n");
	const pagedBy = kind === "print" ? opts.pagedBy ?? 0 : 0, pagedFrom = opts.pagedFrom ?? 0;
	const blocks: FEl[] = [];
	sections.forEach((s, k) => {
		const block = new FEl("div", kind === "print" ? "" : s.type === "table" ? "el-table" : s.type === "heading" ? "el-h1" : "el-p", doc);
		block.append(s.el);
		if (k >= pagedFrom && pagedBy !== 0) shiftTree(s.el, pagedBy);
		const top = s.top + (k >= pagedFrom ? pagedBy : 0);
		block.rect = { left: 0, top, right: width, bottom: top + s.height, width, height: s.height, x: 0, y: top };
		laidOut(block, root, top, s.height);
		root.append(block);
		blocks.push(block);
	});
	elementLinks(root);
	const cachedSections: CachedSection[] = sections.map((s) => ({ type: s.type, lineStart: s.lineStart, lineEnd: s.lineEnd }));
	if (kind === "reading") {
		sections.forEach((s, k) => recordLines(root as unknown as HTMLElement, blocks[k] as unknown as HTMLElement, {
			section: () => ({ text, lineStart: s.lineStart, lineEnd: s.lineEnd }),
			cached: () => null,
		}));
	} else {
		recordLines(root as unknown as HTMLElement, root as unknown as HTMLElement, {
			section: () => null,
			cached: () => ({ sections: cachedSections, text }),
		});
	}
	const held: HeldTops | undefined = kind === "print"
		? { blocks: blocks as unknown as HTMLElement[], tops: sections.map((s) => s.top) }
		: undefined;
	return { root: root as unknown as HTMLElement, held, blocks, doc };
}

export function sectionsOf(lines: readonly string[]): { lineStart: number; lineEnd: number; type: string }[] {
	const out: { lineStart: number; lineEnd: number; type: string }[] = [];
	const quoted = (l: string) => /^\s*>/.test(l);
	for (let i = 0; i < lines.length; i++) {
		if (lines[i]!.trim() === "") continue;
		let j = i;
		if (quoted(lines[i]!)) {
			while (j + 1 < lines.length && quoted(lines[j + 1]!)) j++;
			out.push({ lineStart: i, lineEnd: j, type: "callout" });
			i = j;
			continue;
		}
		const pipes = lines[i]!.includes("|");
		while (j + 1 < lines.length && lines[j + 1]!.trim() !== "" && !quoted(lines[j + 1]!) && lines[j + 1]!.includes("|") === pipes) j++;
		out.push({ lineStart: i, lineEnd: j, type: pipes && j > i && SEPARATOR_ROW.test(lines[i + 1]!) ? "table" : "paragraph" });
		i = j;
	}
	return out;
}

export function paragraphEl(doc: FDoc, text: string, x0: number, top: number, lh: number, cw: number, fh: number): FEl {
	const p = new FEl("p", "", doc), t = new FText(text, doc), ty = top + (lh - fh) / 2;
	p.rect = { left: x0, top, right: x0 + text.length * cw, bottom: top + lh, width: text.length * cw, height: lh, x: x0, y: top };
	t.chars = [...text].map((_, i) => ({ left: x0 + i * cw, right: x0 + (i + 1) * cw, top: ty, bottom: ty + fh, width: cw, height: fh, x: x0 + i * cw, y: ty }));
	return p.append(t);
}
