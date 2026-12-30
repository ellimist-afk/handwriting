import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { blockEmbedsIn } from "./BlockEmbedExtension";
import { blockAt, listBlock } from "./BlockHits";
import { InkOverlayPlugin } from "../inline/InkOverlay";
import type { SvgCopyMarker } from "../ink/SvgExport";
import { emptyPage, type PageData } from "../model/PageData";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const PICTURE = "Pictures/b.svg";

describe("the Live Preview scan finds a block embed on a quote line as on a plain line", () => {
	const page = { ...emptyPage(BLOCK_1), surface: "block", blockBox: { width: 600, height: 120 } } as PageData;
	const resolve = (link: string): string | null => link;
	const peek = (path: string): SvgCopyMarker | null | undefined => (path === PICTURE ? { pageId: BLOCK_1, stamp: "s1" } : undefined);
	const pageOf = (pageId: string): PageData | null | undefined => (pageId === BLOCK_1 ? page : undefined);
	const found = (lines: string[]): string[] => {
		const doc = Text.of(lines);
		return blockEmbedsIn(doc, [{ from: 0, to: doc.length }], "Notes/n.md", resolve, peek, pageOf, []).map((f) => doc.sliceString(f.from, f.to));
	};
	const EMBED = `![[${PICTURE}]]`;

	it.each([
		["a plain line", [EMBED]],
		["a quote line", [`> ${EMBED}`]],
		["a quote inside a quote", [`>> ${EMBED}`]],
	])("in %s", (_where, lines) => {
		expect(found(lines)).toEqual([EMBED]);
	});

	it("and not when the text is a plain link", () => {
		expect(found([`[[${PICTURE}]]`])).toEqual([]);
	});
});

class El {
	readonly classes: Set<string>;
	readonly children: El[] = [];
	constructor(readonly ownerDocument: object, cls: string, readonly parentElement: El | null = null) {
		this.classes = new Set(cls.split(/\s+/).filter(Boolean));
		parentElement?.children.push(this);
	}
	private matches(sel: string): boolean {
		if (!sel.startsWith(".")) throw new Error(`El: unsupported selector ${sel}`);
		return sel.slice(1).split(".").every((c) => this.classes.has(c));
	}
	closest(selector: string): El | null {
		const alts = selector.split(",").map((s) => s.trim());
		for (let n: El | null = this; n; n = n.parentElement) {
			const cur = n;
			if (alts.some((a) => cur.matches(a))) return cur;
		}
		return null;
	}
	querySelector(selector: string): El | null {
		for (const c of this.children) {
			if (c.closest(selector) === c) return c;
			const deep = c.querySelector(selector);
			if (deep) return deep;
		}
		return null;
	}
}

function noteEditor(doc: object, parent: El): El {
	const leaf = new El(doc, "workspace-leaf-content", parent);
	const source = new El(doc, "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview", leaf);
	return new El(doc, "cm-editor", source);
}

const owns = (dom: El): boolean =>
	(InkOverlayPlugin.prototype as unknown as { ownsMarkdownEditorRoot(this: { view: { dom: El } }): boolean }).ownsMarkdownEditorRoot.call({ view: { dom } });

describe("the overlay, and with it the pen route, mounts only in the note editor itself", () => {
	const doc = {};
	const body = new El(doc, "app-container-body");
	const note = noteEditor(doc, body);

	it("the note editor of a leaf: mounts (the control)", () => {
		expect(owns(note)).toBe(true);
	});

	it.each([
		[
			"a hover popover",
			() => {
				const popover = new El(doc, "popover hover-popover", body);
				const embed = new El(doc, "markdown-embed is-loaded", popover);
				const source = new El(doc, "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview", new El(doc, "markdown-embed-content", embed));
				return new El(doc, "cm-editor", source);
			},
		],
		[
			"a note shown in another note",
			() => {
				const host = noteEditor(doc, body);
				const embed = new El(doc, "internal-embed markdown-embed is-loaded", new El(doc, "cm-content", new El(doc, "cm-scroller", host)));
				const source = new El(doc, "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview", new El(doc, "markdown-embed-content", embed));
				return new El(doc, "cm-editor", source);
			},
		],
		[
			"a table cell",
			() => {
				const host = noteEditor(doc, body);
				const table = new El(doc, "cm-embed-block cm-table-widget", new El(doc, "cm-content", new El(doc, "cm-scroller", host)));
				const cell = new El(doc, "table-cell-wrapper", table);
				return new El(doc, "cm-editor", cell);
			},
		],
		[
			"an editor inside another editor",
			() => {
				const host = noteEditor(doc, body);
				const source = new El(doc, "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview", new El(doc, "cm-content", new El(doc, "cm-scroller", host)));
				return new El(doc, "cm-editor", source);
			},
		],
		[
			"an embed in its own frame",
			() => {
				const frameBody = new El(doc, "mod-inside-iframe");
				return noteEditor(doc, frameBody);
			},
		],
	])("%s: never mounts", (_where, build) => {
		expect(owns(build())).toBe(false);
	});
});

describe("the hit list is kept per editor", () => {
	const wrap = { isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 60 }) } as unknown as HTMLElement;
	const noteView = {} as EditorView;
	const cellView = {} as EditorView;

	it("a block drawn by another editor is never found by the note editor, at the same point", () => {
		const unlist = listBlock(cellView, { wrap, pageId: BLOCK_1, layout: () => null });
		try {
			expect(blockAt(cellView, 50, 30)?.pageId, "premise: the editor that drew it finds it").toBe(BLOCK_1);
			expect(blockAt(noteView, 50, 30)).toBeNull();
		} finally {
			unlist();
		}
	});
});
