import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { blockLayout } from "../../src/blocks/BlockEmbed";
import { blockEmbedExtension, placeDraft, type BlockEmbedHost } from "../../src/blocks/BlockEmbedExtension";
import { remeasureBlocks } from "../../src/blocks/BlockHits";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { registerPlacedBlockPictures } from "../../src/blocks/BlockPlaceRead";
import { blockPictureFrame } from "../../src/blocks/BlockSvgWriter";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { inkToSvgSliced } from "../../src/ink/SvgExport";
import { attachEmbedInkOnceReady, initEmbedInkFontRef, initEmbedInkRefresh, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { inlineInk, setScrollExpansionEnabled } from "../../src/inline/InkOverlayRegistry";
import { lineKey } from "../../src/inline/LineAnchor";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();

export interface SizeCase {
	panes: number[];
	readable: boolean;
	font: number;
	ref: number;
	infinite?: boolean;
	box: number | { width: number; height: number; madeWidth?: number; strip?: number };
	over?: "text" | "table";
	inside?: string;
	classes?: string;
	snippet?: string;
	rem?: boolean;
	low?: boolean;
	mark?: [number, number];
}
export interface Place {
	pane: { x: number; y: number; width: number; height: number };
	text: { left: number; width: number };
	words: number;
	block: number;
	from: number;
	wide: number;
	sideways: number;
}

const snippet = document.head.appendChild(document.createElement("style"));
const OTHER = "other.md", ID = "n.block1", LINE = 1.5, GAP = 20, HEIGHT = 900;
const TEXT = ["The first paragraph of the note has words enough for a line.", "", "The words under the block are these, and they stay.", "", "The last paragraph."];
const TABLE = ["| a | b |", "| - | - |"];
const frame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => done()));
const settle = async (n = 6): Promise<void> => {
	for (let i = 0; i < n; i++) await frame();
};

type Post = (el: HTMLElement, ctx: unknown) => Promise<void>;
let now: SizeCase, editor: EditorView | null = null, views: HTMLElement[] = [], box: NonNullable<ReturnType<typeof newBlockPage>["blockBox"]>;
let note = "note.md", opened = 0, kept: { src: readonly string[]; strokes: readonly InkStroke[]; post: Post };

function line(id: string, color: string, from: [number, number], to: [number, number]): InkStroke {
	const points = Array.from({ length: 80 }, (_, i) => ({ x: from[0] + ((to[0] - from[0]) * i) / 79, y: from[1] + ((to[1] - from[1]) * i) / 79, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color, width: 3, points, bbox: computeBBox(points, 3), createdAt: 0, pressureProfile: "exp7", pressureSensitivity: "on", gen: 1 } as InkStroke;
}

export const red = (b: { width: number; height: number }): { x0: number; y0: number; x1: number; y1: number } => ({ x0: 60, y0: 24, x1: b.width - 20, y1: b.height - 12 });

function paneAt(k: number): HTMLElement {
	const root = document.body.appendChild(document.createElement("div")), tab = root.appendChild(document.createElement("div")), leaf = tab.appendChild(document.createElement("div"));
	root.className = "workspace-split mod-vertical mod-root";
	tab.className = "workspace-leaf";
	leaf.className = "workspace-leaf-content";
	leaf.setAttribute("data-type", "markdown");
	leaf.style.cssText = `position:absolute;top:0;left:${[now.panes[0]!, ...now.panes].slice(0, k).reduce((x, w) => x + w + GAP, 0)}px;height:${HEIGHT}px`;
	const content = leaf.appendChild(document.createElement("div"));
	content.className = "view-content";
	content.style.height = "100%";
	return content;
}

function lay(): void {
	document.body.style.setProperty("--font-preferred-size", `${now.font}px`);
	document.body.style.setProperty("--font-text-size", `${now.font}px`);
	document.documentElement.style.fontSize = now.rem ? `${now.font}px` : "";
	document.querySelectorAll<HTMLElement>(".workspace-leaf-content").forEach((leaf, k) => (leaf.style.width = `${now.panes[Math.max(0, k - 1)]}px`));
	for (const el of Array.from(document.querySelectorAll(".markdown-source-view, .markdown-reading-view > .markdown-preview-view"))) el.classList.toggle("is-readable-line-width", now.readable);
}

function editorIn(content: HTMLElement, page: ReturnType<typeof newBlockPage>, text: string, at: number): void {
	const parent = content.appendChild(document.createElement("div"));
	parent.className = `markdown-source-view cm-s-obsidian mod-cm6 is-live-preview ${now.classes ?? ""}`;
	const host = {
		resolveSvg: () => null, stat: async () => null, read: async () => "", loadBlock: async () => null,
		rowPx: (v: EditorView) => Number.parseFloat(getComputedStyle(v.contentDOM).lineHeight), fontZoom: () => now.font / now.ref, infiniteCanvas: () => now.infinite === true,
		guideColor: () => "#ffffff",
		places: { read: () => ({ places: [], twice: [], unplaced: [] }), watch: () => () => {}, set: () => {}, move: () => {}, takeOut: () => {}, picture: () => null, ownPicture: async () => null, remove: async () => false },
	} as unknown as BlockEmbedHost;
	editor = new EditorView({ parent, state: EditorState.create({ doc: text, extensions: [EditorView.lineWrapping, editorInfoField, editorLivePreviewField, blockEmbedExtension(host)] }) });
	const sizer = document.createElement("div"), container = sizer.appendChild(document.createElement("div"));
	sizer.className = "cm-sizer";
	container.className = "cm-contentContainer";
	editor.contentDOM.parentElement!.insertBefore(sizer, editor.contentDOM);
	container.appendChild(editor.contentDOM);
	lay();
	editor.dispatch({ effects: placeDraft.of({ pageId: ID, from: at, page, draft: true }) });
}

async function readingIn(content: HTMLElement, src: readonly string[], strokes: readonly InkStroke[], post: Post, path = note): Promise<HTMLElement> {
	const make = (parent: HTMLElement, cls: string): HTMLElement => {
		const el = parent.appendChild(document.createElement("div"));
		el.className = cls;
		return el;
	};
	const reading = make(now.inside ? make(content, now.inside) : content, "markdown-reading-view");
	reading.style.height = "100%";
	const view = make(reading, `markdown-preview-view markdown-rendered ${path === note ? (now.classes ?? "") : ""}`), sizer = make(view, "markdown-preview-sizer markdown-preview-section");
	make(sizer, "markdown-preview-pusher").style.cssText = "width: 1px; height: 0.1px;";
	lay();
	const text = src.join("\n");
	for (let i = 0; i < src.length; i++) {
		if (!src[i]) continue;
		const lineStart = i, table = src[i]!.startsWith("|");
		while (table && src[i + 1]) i++;
		const lineEnd = i, el = document.createElement("div");
		el.className = table ? "el-table" : "el-p";
		if (table) el.appendChild(document.createElement("table")).insertRow().insertCell().textContent = "a";
		else el.appendChild(document.createElement("p")).textContent = src[i]!;
		sizer.appendChild(el);
		const info = () => ({ text, lineStart, lineEnd });
		attachEmbedInkOnceReady(el, sizer, path, () => strokes, undefined, true, { section: info, cached: () => null });
		await post(el, { sourcePath: path, containerEl: sizer, getSectionInfo: info });
	}
	return view;
}

function place(pane: HTMLElement, first: Element, words: Element, block: Element): Place {
	const p = pane.getBoundingClientRect(), t = first.getBoundingClientRect();
	return { pane: { x: p.left, y: p.top, width: p.width, height: p.height }, text: { left: t.left, width: t.width }, words: words.getBoundingClientRect().top, block: block.getBoundingClientRect().top, from: block.getBoundingClientRect().left, wide: block.getBoundingClientRect().width, sideways: pane.scrollWidth - pane.clientWidth };
}
function placeIn(view: HTMLElement): Place {
	const ps = Array.from(view.querySelectorAll("p"));
	return place(view, ps[0]!, ps[now.low ? 2 : 1]!, view.querySelector(".handwriting-block-picture")!);
}

const api = {
	async mount(o: SizeCase): Promise<void> {
		api.end();
		now = o;
		snippet.textContent = o.snippet ?? "";
		setScrollExpansionEnabled(o.infinite === true);
		const zoom = o.font / o.ref, page = newBlockPage(ID, { width: typeof o.box === "number" ? o.box / zoom : 1, rowPx: o.ref * LINE });
		if (typeof o.box === "number") page.blockBox!.height = o.ref * LINE * 8;
		else page.blockBox = { ...o.box };
		box = page.blockBox!;
		const r = red(box);
		page.strokes = [line("red", "#ff0000", [r.x0, r.y0], [r.x1, r.y1])];
		const svg = (await inkToSvgSliced(page.strokes, { pageId: ID, stamp: "1:2:3" }, async () => true, 4, () => 0, blockPictureFrame(page)!))!;
		const src = o.over === "table" ? [...TEXT.slice(0, 2), ...TABLE, "", ...TEXT.slice(2)] : TEXT, from = src.slice(0, 2).join("\n").length + 1;
		editorIn(paneAt(0), page, src.join("\n"), from);
		await settle();
		const content = editor!.contentDOM, wide = content.querySelector(".cm-line")!.getBoundingClientRect().width / zoom;
		const row = o.ref * LINE, last = src.length - (o.low ? 1 : 3), over = blockLayout(box, wide, row, 1, { room: wide, infinite: true })!.cssHeight;
		const anchored = (s: InkStroke, l: number): InkStroke => ({ ...s, lineAnchor: { line: l + 1, top: l * row, key: lineKey(src[l]!), width: content.clientWidth, fontPx: o.font, y: s.bbox.y } }) as InkStroke;
		const [x, y]: [number, number] = o.mark ?? [70, 8], strokes = [
			anchored(line("green", "#00b400", [x, 2 * row + y], [x + 40, 2 * row + y]), 2),
			anchored(line("blue", "#0000ff", [10, last * row + over + row / 2], [60, last * row + over + row / 2]), last),
		];
		initEmbedInkRefresh(() => strokes);
		initEmbedInkFontRef(() => o.ref);
		inlineInk.blockPlaces = () => [];
		inlineInk.strokes = () => strokes;
		inlineInk.fontRefPx = () => o.ref;
		const posts: Post[] = [];
		registerPlacedBlockPictures({
			registerMarkdownPostProcessor: (f: (el: HTMLElement, ctx: unknown) => Promise<void>) => posts.push(f), register: () => {}, registerEvent: () => {},
			store: { latestUnlanded: (id: string) => (id === ID ? page : null) },
			blockPlaced: { read: () => ({ places: [{ pageId: ID, from }], twice: [], unplaced: [] }), watch: () => () => {}, ownPicture: async () => "note.block1.svg" },
			app: { workspace: { on: () => ({}), getLeavesOfType: () => [] }, vault: { on: () => ({}), getFileByPath: (path: string) => ({ path }), getResourcePath: () => `data:image/svg+xml,${encodeURIComponent(svg)}`, getConfig: (key: string) => (key === "readableLineLength" ? now.readable : undefined) }, metadataCache: { getFileCache: () => ({ frontmatter: now.classes ? { cssclasses: now.classes.split(" ") } : {} }), getFirstLinkpathDest: () => null } },
		} as never);
		for (let k = 0; k < o.panes.length; k++) views.push(await readingIn(paneAt(k + 1), src, strokes, posts[0]!));
		kept = { src, strokes, post: posts[0]! };
		await settle(12);
	},
	async startedAgain(o: Partial<SizeCase>): Promise<{ at: Place; made: number }> {
		editor?.destroy();
		editor = null;
		document.body.replaceChildren();
		now = { ...now, ...o };
		note = `note ${++opened}.md`;
		let made = 0;
		const count = (records: MutationRecord[]): void => records.forEach((r) => r.addedNodes.forEach((n) => (made += (n as HTMLElement).style.visibility === "hidden" ? 1 : 0)));
		const watch = new MutationObserver(count);
		watch.observe(document.body, { childList: true });
		const [, mine, other] = [0, ...now.panes].map((_, k) => paneAt(k));
		if (other) await readingIn(other, ["The words of another note."], [], async () => {}, OTHER);
		views = [await readingIn(mine!, kept.src, kept.strokes, kept.post)];
		await settle(12);
		count(watch.takeRecords());
		watch.disconnect();
		return { at: placeIn(views[0]!), made };
	},
	async change(o: Partial<SizeCase>): Promise<void> {
		now = { ...now, ...o };
		lay();
		if (editor) remeasureBlocks(editor);
		await settle(12);
	},
	async away(o: Partial<SizeCase>): Promise<void> {
		const section = views[0]!.querySelector(".handwriting-block-picture")!.parentElement!, next = section.nextSibling, parent = section.parentElement!;
		section.remove();
		await api.change(o);
		parent.insertBefore(section, next);
		await settle(12);
	},
	async hidden(o: Partial<SizeCase>): Promise<void> {
		views[0]!.parentElement!.style.display = "none";
		await api.change(o);
		views[0]!.parentElement!.style.display = "";
		await settle(12);
	},
	look(): { editor: Place; reading: Place[] } {
		const lines = Array.from(editor!.contentDOM.querySelectorAll(".cm-line"));
		return {
			editor: place(editor!.scrollDOM, lines[0]!, lines[2]!, editor!.contentDOM.querySelector(".handwriting-block")!),
			reading: views.map(placeIn),
		};
	},
	frame(k = 0): { zoom: number; left: number; height: number } {
		const view = views[k]!, p = view.querySelector("p")!, text = p.getBoundingClientRect(), left = text.left - view.getBoundingClientRect().left;
		const layout = blockLayout(box, text.width, Number.parseFloat(getComputedStyle(p).lineHeight), now.font / now.ref, { room: Math.floor(view.clientWidth - left), margin: left, infinite: now.infinite === true })!;
		return { zoom: layout.cam.zoom, left: layout.left, height: layout.cssHeight };
	},
	box: () => box,
	end(): void {
		editor?.destroy();
		editor = null;
		teardownEmbedInk();
		views = [];
		document.body.replaceChildren();
	},
};
export type SizeApi = typeof api;
(window as unknown as { blockSize: SizeApi }).blockSize = api;
