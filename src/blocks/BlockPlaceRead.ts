import type { EditorView } from "@codemirror/view";
import { resolveSubpath, type CachedMetadata, type MarkdownPostProcessorContext, type MarkdownPreviewView, type MarkdownView } from "obsidian";
import { inkRevision } from "../ink/StrokeRev";
import type { HandwritingPlugin } from "../main";
import { canvasForNote, onCanvasOverrideChanged } from "../inline/CanvasNoteOverride";
import { textColumn } from "../inline/ContentOrigin";
import { anchorSizer, embedInkIsLiveEditorBlock, embedInkIsSectionEmbed, inkZoomOf, isNotColumn, layers } from "../inline/EmbedInk";
import { embedInkPart } from "../inline/EmbedInkRoot";
import { exportDivOf } from "../inline/EmbedInkMobileExport";
import { isPrintContainer } from "../inline/EmbedInkPrint";
import { type BlockInEditor, frontmatterOf, mapCachedSections, splitLines, UNRENDERED, type CachedSection } from "../inline/EmbedInkLines";
import { keepToldBlocks, placeInkAgain, putBlockAside, readingColumn, tellPlacedBlock } from "../inline/EmbedInkMeasure";
import { attachmentMembership } from "../inline/InkAttachments";
import { inlineInk, instances, overlayForPath, scrollExpansionEnabled } from "../inline/InkOverlayRegistry";
import { anchorHeight } from "../inline/LineAnchor";
import { fontZoomFactor } from "../inline/ZoomScale";
import { type PageData, parsePage } from "../model/PageData";
import { runDetached } from "../util/Detached";
import { isMarkdownPath, stripMarkdownExtension } from "../util/MarkdownPath";
import { blockLayout, svgEmbedsIn, type BlockLayout } from "./BlockEmbed";
import { linesSeen, noteInEditor } from "./BlockEmbedExtension";
import { liveBlockPage } from "./BlockInkSession";
import { blockPlaceStart, blockStructures, placeOutside, type BlockStructure } from "./BlockPlace";
import type { BlockPlaceData } from "./BlockPlaceSave";

export const BLOCK_PICTURE_ATTR = "data-handwriting-block";
const PICTURE_CLS = "handwriting-block-picture";

interface TextLines { lines: readonly string[]; structures?: readonly BlockStructure[]; places: Map<number, number> }
const textLines = new Map<string, TextLines>();

function linesOf(text: string): TextLines {
	let held = textLines.get(text);
	if (!held) {
		if (textLines.size === 0 && typeof window !== "undefined") window.setTimeout(() => textLines.clear(), REDRAW_REST_MS);
		textLines.set(text, (held = { lines: text.split("\n"), places: new Map() }));
	}
	return held;
}

const asInEditor = (text: string): string => text.replace(/\r\n/g, "\n");

function lineOfPlace(text: string, from: number): number {
	const held = linesOf(text), { lines, places } = held, known = places.get(from);
	if (known !== undefined) return known;
	const start = blockPlaceStart(text, from);
	const at = start < text.length ? placeOutside((held.structures ??= blockStructures(text)), start) : start;
	let line = 0;
	for (let pos = 0; line < lines.length && pos !== at; line++) pos += lines[line]!.length + 1;
	places.set(from, line);
	return line;
}

function textAt(text: string, i: number): boolean {
	const lines = splitLines(text);
	return (lines[i] ?? "").trim() !== "" && i > (frontmatterOf(lines)?.to ?? -1);
}

function oneBlankGap(section: HTMLElement, row: number): { top: number; under: number } {
	const over = section.previousElementSibling?.lastElementChild, own = Array.from(section.children).find((el) => !el.classList.contains(PICTURE_CLS));
	if (!own) return { top: 0, under: 0 };
	const px = (el: Element, name: "marginTop" | "marginBottom" | "lineHeight"): number => Number.parseFloat(getComputedStyle(el)[name]) || 0;
	const above = px(over && over.getClientRects().length > 0 ? over : own, "marginBottom"), gap = Math.max(above, px(own, "marginTop"));
	const under = Math.min(px(own, "lineHeight") || row, gap), rest = gap - under;
	return { top: rest > above ? rest : rest - above, under };
}

function topDown<P extends { from: number }>(text: string, places: readonly P[]): P[] {
	return [...places].sort((a, b) => lineOfPlace(text, a.from) - lineOfPlace(text, b.from));
}

const ROW_SLACK = 0.02;

async function savedBox(plugin: HandwritingPlugin, pageId: string): Promise<PageData["blockBox"] | null> {
	const store = plugin.store as HandwritingPlugin["store"] | undefined, waiting = store?.latestUnlanded(pageId);
	if (!store) return null;
	if (waiting) return waiting.blockBox ?? null;
	try {
		const file = await store.resolveFor(pageId);
		if (!file.found) return null;
		const read = parsePage(await store.readText(file.path), pageId);
		return read.damaged || read.futureVersion !== undefined ? null : (read.data.blockBox ?? null);
	} catch {
		return null;
	}
}

interface DrawnFrom {
	width: number;
	height: number;
	picture: string;
}

const drawnBlocks = new WeakMap<HandwritingPlugin, Map<string, DrawnFrom>>();

function drawnFrom(plugin: HandwritingPlugin): Map<string, DrawnFrom> {
	let drawn = drawnBlocks.get(plugin);
	if (!drawn) drawnBlocks.set(plugin, (drawn = new Map<string, DrawnFrom>()));
	return drawn;
}

async function boxNow(plugin: HandwritingPlugin, pageId: string): Promise<PageData["blockBox"] | null> {
	return liveBlockPage(pageId)?.blockBox ?? (await savedBox(plugin, pageId));
}

function hasOwnWidth(line: Element, width: number): boolean {
	const max = getComputedStyle(line).maxWidth, cap = Number.parseFloat(max), room = line.parentElement?.clientWidth ?? 0;
	return width < room - 1 && (max.endsWith("%") ? width < (cap * room) / 100 - 1 : Math.abs(width - cap) < 1);
}

const lastColumns = new Map<string, { content: number; column: number; own: boolean }>();

function frameBeside(b: NonNullable<PageData["blockBox"]>, width: number, row: number): BlockLayout | null {
	return blockLayout({ ...b, height: b.height - ROW_SLACK }, width, row, 1, { room: width, infinite: true });
}

const EDITOR_CHAIN = ["workspace", "workspace-split mod-vertical mod-root", "workspace-tabs", "workspace-tab-container", "workspace-leaf mod-active", "workspace-leaf-content", "view-content", "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview is-readable-line-width", "cm-editor", "cm-scroller"];

function themeColumn(doc: Document, classes: string, width: number): { px: number; font: number } | null {
	const pane = doc.body.createDiv();
	try {
		pane.setCssStyles({ position: "fixed", top: "0", left: "0", visibility: "hidden" });
		const scroller = EDITOR_CHAIN.reduce((up, cls) => {
			const el = up.createDiv({ cls: cls.startsWith("markdown") ? `${cls} ${classes}` : cls, attr: cls === "workspace-leaf-content" ? { "data-type": "markdown" } : {} });
			el.setCssStyles({ display: "block", width: `${width}px`, minWidth: "0", maxWidth: "none", margin: "0", border: "0", padding: "0", overflow: "visible" });
			return el;
		}, pane);
		const content = scroller.createDiv({ cls: "cm-sizer" }).createDiv({ cls: "cm-contentContainer" }).createDiv({ cls: "cm-content" });
		const column = Math.abs(content.clientWidth - width) < 1 ? textColumn(content) : null;
		return column && { px: column.width, font: Number.parseFloat(getComputedStyle(content).fontSize) };
	} catch {
		return null;
	} finally {
		pane.remove();
	}
}

const INK_TELLS_COLUMN = false;
type Asked = { plugin: HandwritingPlugin; text: string; doc: Document };
const drawnBoxes = new Map<string, NonNullable<PageData["blockBox"]>>();
let answers = { at: -1, by: new Map<string, number>() };
const SIZES = ["--file-line-width", "--line-width", "--line-width-wide", "--max-width", "--font-text-size"];
const HANG_SLACK = 0.5;
const TALL_LINE = /^\s*(#{1,6}\s|[>|])|!\[|\$\$/;

function inkColumn(path: string, guess: number, content: number, row: number, { plugin, text, doc }: Asked): number {
	if (!INK_TELLS_COLUMN) return guess;
	const { vault, metadataCache } = plugin.app, strokes = inlineInk.strokes(path), groups = inlineInk.attachments(path), ref = inlineInk.fontRefPx(path);
	if (!ref || (vault as { getConfig?(key: string): unknown }).getConfig?.("readableLineLength") !== true) return guess;
	const file = vault.getFileByPath(path), front: Record<string, unknown> = (file && metadataCache.getFileCache(file)?.frontmatter) ?? {};
	const named = Object.keys(front).filter((name) => /^cssclass(es)?$/i.test(name) && front[name] != null), list: unknown = named.length ? front.cssclasses : [];
	if (named.length > 1 || !Array.isArray(list) || !list.every((c) => typeof c === "string" && /^[^\s,]+$/.test(c))) return guess;
	const classes = list.join(" "), places = (plugin.blockPlaced?.read(path)?.places ?? []).map((p) => ({ line: lineOfPlace(text, p.from), box: liveBlockPage(p.pageId)?.blockBox ?? drawnBoxes.get(p.pageId) }));
	const page = getComputedStyle(doc.body), key = JSON.stringify([path, guess, content, row, ref, classes, doc.body.className, SIZES.map((name) => page.getPropertyValue(name)), groups.map((g) => ("strokeIds" in g ? g.strokeIds.length : 0)), places]);
	if (answers.at !== inkRevision()) answers = { at: inkRevision(), by: new Map() };
	if (answers.by.has(key)) return answers.by.get(key)!;
	const tied = attachmentMembership(groups), { lines } = linesOf(text), free = strokes.filter(({ id, lineAnchor: a }) => a && !tied.has(id) && !TALL_LINE.test(lines[a.line - 1] ?? "") && Math.abs((a.width * ref) / a.fontPx - content) < 1 && places.some((p) => p.line < a.line));
	const beside = (column: number) => {
		const frames = places.map((p) => (p.box ? frameBeside(p.box, column, row) : null));
		const hang = free.map((s) => places.reduce((y, p, k) => (p.line < s.lineAnchor!.line ? y - (frames[k]?.cssHeight ?? NaN) : y), anchorHeight(s) - s.lineAnchor!.top));
		const past = free.map(({ bbox: b, lineAnchor: a }) => frames.some((f, k) => f && places[k]!.line < a!.line && (b.x < -f.left - HANG_SLACK || b.x + b.width > f.cssWidth - f.left + HANG_SLACK)));
		return { hang, past, inRow: hang.some((y) => y > -HANG_SLACK && y < row + HANG_SLACK) };
	};
	const now = beside(guess), a = free[0]?.lineAnchor, theme = a && !now.inRow ? themeColumn(doc, classes, a.width) : null;
	const told = theme && [theme.font, a!.fontPx].some((size) => {
		const then = beside((theme.px * ref) / size);
		return then.inRow && !then.hang.some((y, k) => y >= row + HANG_SLACK || (now.hang[k]! < 0 && then.past[k]));
	});
	answers.by.set(key, told ? (theme.px * ref) / theme.font : guess);
	return answers.by.get(key)!;
}

function editorColumn(drawnFor: string, content: number, own: HTMLElement | null, ink = (_path: string, guess: number): number => guess): number {
	const path = (own && layers.get(own)) ?? drawnFor, editor = overlayForPath(path)?.view?.contentDOM;
	const told = (el: HTMLElement, wide: number, column: number, line: Element | null | undefined): number | null => {
		const zoom = inkZoomOf(el, path);
		return wide / zoom >= content - 1 || (line && hasOwnWidth(line, column)) ? Math.min(content, column / zoom) : null;
	};
	const inEditor = (dom: HTMLElement | undefined): number | null => {
		const column = dom && dom.clientWidth > 0 ? textColumn(dom) : null;
		return dom && dom.clientWidth > 0 ? told(dom, dom.clientWidth, column?.width ?? dom.clientWidth, column?.line) : null;
	};
	const inReading = (view: HTMLElement): number | null => {
		const sizer = anchorSizer(view), column = sizer && ownView(sizer) && readingColumn(sizer);
		return sizer && column ? told(view, sizer.clientWidth, column.width, Array.from(sizer.children).find((el) => Math.abs(el.clientWidth - column.width) < 1)) : null;
	};
	if (editor && editor.clientWidth > 0) {
		const column = textColumn(editor)?.width;
		lastColumns.set(path, { content, column: column === undefined ? content : Math.min(content, column / inkZoomOf(editor, path)), own: true });
		return lastColumns.get(path)!.column;
	}
	if (own) return inReading(own) ?? ink(path, content);
	let column: number | null = null;
	for (const [view, shown] of layers) if (shown === path) column ??= inReading(view);
	const itsOwn = column !== null;
	for (const view of layers.keys()) column ??= inReading(view);
	for (const overlay of instances) column ??= inEditor(overlay.view?.contentDOM);
	if (column !== null) lastColumns.set(path, { content, column, own: itsOwn });
	const last = lastColumns.get(path), known = last && Math.abs(last.content - content) < 1 ? last : null;
	return known?.own ? known.column : ink(path, known?.column ?? content);
}

function heightIn(pageId: string, box: PageData["blockBox"] | null, path: string, view?: BlockView, asked?: Asked): (width: number, row: number) => number | null {
	return (content, row) => {
		const b = liveBlockPage(pageId)?.blockBox ?? box, width = editorColumn(path, content, view?.own() ?? null, asked && ((note, guess) => inkColumn(note, guess, content, row, asked)));
		return b ? (frameBeside(b, width, row)?.cssHeight ?? null) : null;
	};
}

const lastLines = new Map<string, { content: number; column: number; row: number; pitch: number }>();

function editorLines(path: string, content: number): { column: number; row: number; pitch: number } | null {
	const overlay = overlayForPath(path), seen = overlay && linesSeen(overlay.view), sig = overlay?.lineAnchorState?.sig;
	if (seen && sig) {
		const zoom = fontZoomFactor(sig.fontPx, inlineInk.fontRefPx(path) ?? sig.fontPx);
		lastLines.set(path, { content: sig.width / zoom, column: Math.min(sig.width, seen.width) / zoom, row: seen.rowPx / zoom, pitch: seen.pitch });
	}
	const last = lastLines.get(path);
	return last && Math.abs(last.content - content) < 1 && last.row > 0 ? last : null;
}

function inEditorOf(pageId: string, box: PageData["blockBox"] | null, drawnFor: string, view?: BlockView): (content: number) => BlockInEditor | null {
	return (content) => {
		const own = view?.own() ?? null, b = liveBlockPage(pageId)?.blockBox ?? box, lines = b ? editorLines((own && layers.get(own)) ?? drawnFor, content) : null;
		const layout = b && lines && frameBeside(b, lines.column, lines.row);
		return layout ? { column: lines.column, row: lines.row, pitch: lines.pitch, height: layout.cssHeight, scale: layout.cam.zoom, left: -layout.left, right: layout.cssWidth - layout.left } : null;
	};
}

export function placeAtSection(text: string, from: number, start: number, end: number): "before" | "after" | null {
	const { lines } = linesOf(text), line = lineOfPlace(text, from);
	if (start >= lines.length) return null;
	const blank = (a: number, b: number): boolean => { while (a < b && lines[a]!.trim() === "") a++; return a >= b; };
	if (line > start && line <= end) return "after";
	if (line <= start) return blank(line, start) ? "before" : null;
	return blank(end + 1, lines.length) ? "after" : null;
}

function partOf(cache: CachedMetadata | null, link: string | null, lines: readonly string[]): { from: number; body: number; end: number; to: number } | null {
	const found = cache && link ? resolveSubpath(cache, link) : null, from = found?.start.line ?? 0, to = found?.end?.line ?? Infinity;
	const name = (words: string): string => words.replace(/ \^[\w-]+\s*$|[\s!-/:-@[-`{-~]/g, "");
	if (found?.type === "heading") {
		const there = [found.current, found.next].every((h) => !h || (name(h.heading) !== "" && name(lines[h.position.start.line] ?? "") === name(h.heading)));
		return there ? { from, body: found.current.position.end.line + 1, end: to, to } : null;
	}
	const id = found?.type === "block" ? `^${found.block.id}`.toLowerCase() : null;
	const named = lines.slice(from, to + 3).map((line) => line.trim().toLowerCase()).some((line, i) => (from + i <= to ? line.endsWith(id ?? "") : line === id));
	return id && named ? { from, body: from, end: to + 1, to } : null;
}

function carried(was: readonly string[], is: readonly string[], line: number): number | null {
	if (was === is) return line;
	const most = Math.min(was.length, is.length);
	let head = 0, tail = 0;
	while (head < most && was[head] === is[head]) head++;
	while (tail < most - head && was[was.length - 1 - tail] === is[is.length - 1 - tail]) tail++;
	return line >= was.length - tail ? line + is.length - was.length : line <= head ? line : null;
}

const docText = new WeakMap<object, string>();

function noteNow(path: string, file: string, saved: readonly BlockPlaceData[]): { text: string; places: readonly BlockPlaceData[]; open: boolean } | null {
	const editor = noteInEditor(path);
	if (!editor) return saved.every(({ from }) => from === 0 || from === file.length || file[from - 1] === "\n") ? { text: file, places: saved, open: false } : null;
	const text = docText.get(editor.doc) ?? editor.doc.toString();
	docText.set(editor.doc, text);
	return { text, places: saved.map((p) => ({ ...p, from: editor.at.get(p.pageId) ?? p.from })), open: true };
}

function blocksInPart(part: NonNullable<ReturnType<typeof partOf>>, path: string, file: string, saved: readonly BlockPlaceData[], told: string, titled: boolean): { text: string; places: BlockPlaceData[] } | null {
	const note = noteNow(path, file, saved);
	if (!note) return null;
	const was = linesOf(file).lines, now = linesOf(note.text).lines, from = carried(was, now, part.from), end = part.end === Infinity ? now.length : carried(was, now, part.end);
	if (from === null || end === null || now[end] !== was[part.end]) return null;
	const body = from + part.body - part.from, to = part.to === Infinity ? part.to : end + part.to - part.end, over = titled ? 0 : part.body - part.from;
	const text = told || was.slice(part.body - over, part.end).join("\n"), shown = linesOf(text).lines;
	const shows = (rows: readonly string[]): boolean => rows.join("\n").trimEnd() === shown.slice(over).join("\n").trimEnd();
	const typed = shows(now.slice(body, end));
	if (text.trim() === "" || (!typed && !shows(was.slice(part.body, part.end)))) return null;
	const places: BlockPlaceData[] = [];
	for (const p of note.places) {
		const line = lineOfPlace(note.text, p.from), there = typed ? line - body : carried(now, was, p.from < note.text.length ? line : now.length);
		if (line <= from || line > to) continue;
		if (there === null) return null;
		const row = Math.max(typed ? there : there - part.body, 0);
		places.push({ ...p, from: Math.min(text.length, shown.slice(0, over + row).reduce((sum, line) => sum + line.length + 1, 0)) });
	}
	return { text, places };
}

function placesOpen(path: string, shown: string, saved: readonly BlockPlaceData[]): readonly BlockPlaceData[] {
	const note = noteInEditor(path) && noteNow(path, shown, saved);
	if (!note) return saved;
	const now = linesOf(note.text).lines, { lines } = linesOf(shown);
	return note.places.map((p, i) => {
		const line = carried(now, lines, p.from < note.text.length ? lineOfPlace(note.text, p.from) : now.length);
		return line === null ? saved[i]! : { ...p, from: Math.min(shown.length, lines.slice(0, line).reduce((sum, words) => sum + words.length + 1, 0)) };
	});
}

interface Drawing {
	pageId: string;
	lost: boolean;
	at: number;
	overBlank?: boolean;
	parent: HTMLElement;
	put?: (holder: HTMLElement) => void;
}

function settled(img: HTMLImageElement): Promise<void> {
	return new Promise((done) => {
		for (const name of ["load", "error"]) img.addEventListener(name, () => done(), { once: true });
	});
}

function imageIn(doc: Document, src: string): HTMLImageElement {
	const img = (doc.win as Window & { createEl(tag: "img"): HTMLImageElement }).createEl("img");
	img.alt = "";
	img.src = src;
	return img;
}

const lastDrawing = new WeakMap<HTMLElement, object>();

function begin(scope: HTMLElement): () => boolean {
	const drawing = {};
	lastDrawing.set(scope, drawing);
	return () => lastDrawing.get(scope) !== drawing;
}

interface Ready {
	note: NoteBlocks;
	change: number;
	done: boolean;
	blocks: Map<string, { picture: string | null; box: PageData["blockBox"] | null; src: string; img: HTMLImageElement | null }>;
}

async function makeReady(plugin: HandwritingPlugin, path: string, doc: Document, ready: Ready): Promise<void> {
	const places = plugin.blockPlaced, saved = places?.read(path), { vault } = plugin.app;
	if (!places || !saved) return;
	await Promise.all([...saved.places.map((p) => p.pageId), ...saved.twice, ...saved.unplaced].map(async (pageId) => {
		const picture = await places.ownPicture(path, pageId), box = await boxNow(plugin, pageId), file = picture ? vault.getFileByPath(picture) : null;
		const src = file ? vault.getResourcePath(file) : "", img = file ? imageIn(doc, src) : null;
		ready.blocks.set(pageId, { picture, box, src, img });
		if (img?.complete === false) await settled(img);
	}));
}

interface OnePicture {
	holder: HTMLElement;
	section: HTMLElement;
	from: number;
	aside?: ReturnType<typeof putBlockAside>;
}

interface BlockView {
	size(holder: HTMLElement, box: NonNullable<PageData["blockBox"]>, overBlank: boolean): void;
	own(): HTMLElement | null;
	standing(pageId: string, added?: HTMLElement): HTMLElement[];
	take?(pageId: string): ReturnType<Ready["blocks"]["get"]>;
}

function inPlace(el: HTMLElement, drawings: readonly Drawing[], view: BlockView): boolean {
	const held = drawings.flatMap((d) => view.standing(d.pageId).map((holder) => ({ d, holder }))), over = held.filter(({ d }) => d.put).length;
	return held.every(({ holder }, k) => holder === el.children[k < over ? k : el.children.length - held.length + k]);
}

function ownView(sizer: HTMLElement): HTMLElement | null {
	const view = sizer.parentElement;
	return view?.classList.contains("markdown-preview-view") && sizer.classList.contains("markdown-preview-sizer") && !sizer.closest(".markdown-embed, .popover") ? view : null;
}

const drawnImages = new WeakMap<HandwritingPlugin, Map<string, WeakRef<HTMLImageElement>[]>>();

function imagesOf(plugin: HandwritingPlugin): Map<string, WeakRef<HTMLImageElement>[]> {
	let images = drawnImages.get(plugin);
	if (!images) drawnImages.set(plugin, (images = new Map<string, WeakRef<HTMLImageElement>[]>()));
	return images;
}

function ownPictures(scope: HTMLElement, pageId: string): HTMLElement[] {
	const named = `[${BLOCK_PICTURE_ATTR}="${pageId}"]`, box = ".markdown-embed-content";
	return scope.querySelector(named) ? Array.from(scope.querySelectorAll<HTMLElement>(named)).filter((el) => el.closest(box) === scope.closest(box)) : [];
}

async function drawAll(plugin: HandwritingPlugin, path: string, text: string, scope: HTMLElement, drawings: readonly Drawing[], over: () => boolean, ready?: Ready, view?: BlockView): Promise<void> {
	const places = plugin.blockPlaced;
	if (!places) return;
	const drawn = (pageId: string): boolean => ownPictures(scope, pageId).length > 0 || (view !== undefined && view.standing(pageId).length > 0);
	let embedded: Set<string> | undefined, right = !view?.take || inPlace(scope, drawings, view);
	for (const d of drawings) {
		const taken = right ? undefined : view?.take?.(d.pageId);
		if (drawn(d.pageId)) continue;
		const known = ready && ready.change === ready.note.change ? ready.blocks.get(d.pageId) : taken;
		const picture = known ? known.picture : await places.ownPicture(path, d.pageId);
		const file = picture ? plugin.app.vault.getFileByPath(picture) : null;
		if (over()) return;
		if (drawn(d.pageId)) continue;
		if (file && d.lost && (embedded ??= embeddedPictures(plugin, path, text)).has(file.path)) continue;
		const box = known ? known.box : await boxNow(plugin, d.pageId);
		if (over()) return;
		if (drawn(d.pageId)) continue;
		const from = drawnFrom(plugin);
		if (!from.has(d.pageId)) from.set(d.pageId, { width: box?.width ?? 0, height: box?.height ?? 0, picture: file?.path ?? "" });
		const tell = (): void => {
			if (box) drawnBoxes.set(d.pageId, box);
			else drawnBoxes.delete(d.pageId);
			if (box) tellPlacedBlock(scope, { pageId: d.pageId, at: d.at, height: heightIn(d.pageId, box, path, view, { plugin, text, doc: scope.ownerDocument }), inEditor: inEditorOf(d.pageId, box, path, view) });
		};
		if (!file) {
			tell();
			continue;
		}
		const holder = d.parent.createDiv({ cls: PICTURE_CLS, attr: { [BLOCK_PICTURE_ATTR]: d.pageId } });
		const src = plugin.app.vault.getResourcePath(file), loaded = known?.src === src ? known.img : null;
		const img = loaded ?? holder.createEl("img", { attr: { src, alt: "" } });
		if (known && loaded) {
			holder.appendChild(loaded);
			known.img = null;
		}
		img.setCssStyles({ display: "block", maxWidth: "100%", opacity: "1", pointerEvents: "none" });
		const images = imagesOf(plugin);
		if (!images.get(d.pageId)?.some((ref) => ref.deref() === img)) images.set(d.pageId, [...(images.get(d.pageId) ?? []).filter((ref) => ref.deref()), new WeakRef(img)]);
		if (img.complete === false) {
			holder.remove();
			await settled(img);
			if (over()) return;
			if (drawn(d.pageId)) continue;
			d.parent.appendChild(holder);
		}
		tell();
		d.put?.(holder);
		view?.standing(d.pageId, holder);
		right = false;
		if (box) view?.size(holder, box, d.overBlank ?? false);
	}
}

export async function drawPlacedPictures(plugin: HandwritingPlugin, el: HTMLElement, path: string, told: { text: string; lineStart: number; lineEnd: number }, ready?: Ready, view?: BlockView, link: string | null = null, titled = false): Promise<void> {
	const over = begin(el), file = told.text === "" || link ? plugin.app.vault.getFileByPath(path) : null;
	const shown = asInEditor(told.text), whole = file ? asInEditor(await plugin.app.vault.cachedRead(file)) : shown;
	const all = over() ? undefined : plugin.blockPlaced?.read(path);
	if (!all) return;
	const part = file && link ? partOf(plugin.app.metadataCache.getFileCache(file), link, linesOf(whole).lines) : null;
	const own = part && blocksInPart(part, path, whole, all.places, shown, titled);
	const info = { ...told, text: own?.text ?? (shown || whole) }, seen = view && link === "" ? placesOpen(path, info.text, all.places) : all.places, saved = { ...all, places: own?.places ?? seen };
	const before = (holder: HTMLElement): void => {
		let own = el.firstChild;
		while ((own as Element | null)?.classList?.contains(PICTURE_CLS)) own = own!.nextSibling;
		el.insertBefore(holder, own);
	};
	const drawings: Drawing[] = [];
	for (const place of topDown(info.text, saved.places)) {
		const where = placeAtSection(info.text, place.from, info.lineStart, info.lineEnd);
		if (where === null) continue;
		const at = lineOfPlace(info.text, place.from) - info.lineStart;
		drawings.push({ pageId: place.pageId, lost: false, at, overBlank: at === -1 && textAt(info.text, info.lineStart - 2), parent: el, put: where === "before" ? before : undefined });
	}
	if (placeAtSection(info.text, info.text.length, info.lineStart, info.lineEnd) === "after" || info.text.trim() === "") {
		const at = info.text.split("\n").length - info.lineStart;
		for (const pageId of [...saved.twice, ...saved.unplaced]) drawings.push({ pageId, lost: true, at, parent: el });
	}
	keepToldBlocks(el, new Set(drawings.map((d) => d.pageId)));
	await drawAll(plugin, path, info.text, el, drawings, over, ready, view);
}

const NOT_A_BLOCK = ["inline-title", "metadata-container", "mod-header", "mod-footer", "frontmatter", "mod-frontmatter", "embed-title", "markdown-embed-title", "footnotes"];

function blockElements(root: HTMLElement): HTMLElement[] {
	const els: HTMLElement[] = [];
	const children = root.children;
	for (let i = 0; i < children.length; i++) {
		const child = children[i] as HTMLElement | undefined;
		if (!child || child.classList.contains(PICTURE_CLS) || isNotColumn(child)) continue;
		if (NOT_A_BLOCK.some((cls) => child.classList.contains(cls) || child.firstElementChild?.classList.contains(cls))) continue;
		els.push(child);
	}
	return els;
}

function blocksOf(root: HTMLElement, sections: readonly CachedSection[]): ({ el: HTMLElement } & CachedSection)[] | null {
	const els = blockElements(root);
	const pair = (list: readonly HTMLElement[]) => {
		const mapped = mapCachedSections(sections, list.map((b) => [b.tagName, b.firstElementChild?.tagName ?? null] as const));
		return mapped && mapped.map((s, k) => ({ el: list[k]!, ...s }));
	};
	return pair(els) ?? (els[0]?.tagName === "H1" ? pair(els.slice(1)) : null);
}

const TYPED = new Set(["heading", "list", "code", "table", "thematicBreak"]);

const copyOf = new WeakMap<HTMLElement, string>();

const hasEmbedClass = (box: HTMLElement | null): boolean => box?.classList.contains("markdown-embed-content") === true;

function isEmbedBox(box: HTMLElement | null): boolean {
	return hasEmbedClass(box) && box?.closest("[src]")?.querySelector(".markdown-embed-content") === box;
}

function inCopy(root: HTMLElement, path: string, embeds = false): boolean {
	const editor = (at: HTMLElement): boolean => [...instances].some((overlay) => overlay.view?.dom === at && overlay.showsPath(path));
	for (let at = root.parentElement; at && (embeds || !isEmbedBox(at)); at = at.parentElement) if (copyOf.get(at) === path || editor(at)) return true;
	return false;
}

const NOT_SHOWN = /((`+)[\s\S]*?\2|\\[^\w\s])|!\[\[[^\]]*\]\]|!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])|\[\[[^\]|]*\||\]\([^)]*\)|\]\[(?!\[)[^\]]*\]|\[\^[^\]]+\]|\^\[[^\]]*\]|(?:^|[ \t])\^[\w-]+$|%%[\s\S]*?%%|<!--[\s\S]*?-->|\$\$[\s\S]*?\$\$|\$(?!\s)[^$\n]*[^$\s]\$(?!\d)|<\/?[a-z][\w-]*(?:[\s/][^>]*)?>|&#(\d+);|&#?\w+;/gim;
const ASIDE = /<(span|div|sup)\b[^>]*class="(?:math|footnote-ref|internal-embed)\b[^>]*>[\s\S]*?<\/\1>|<[^>]*>|&\w+;/gi;

function saysTheSame(markup: string, text: string, many: boolean): boolean {
	const words = (from: string): string[] => from.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
	const said = words(markup.replace(ASIDE, " ")), own = words(text.replace(NOT_SHOWN, (_all, kept?: string, _ticks?: string, sign?: string) => kept ?? (sign ? String.fromCharCode(Number(sign)) : " ")));
	const left = new Map<string, number>();
	for (const word of said) left.set(word, (left.get(word) ?? 0) + 1);
	const both = own.filter((word) => left.get(word) && left.set(word, left.get(word)! - 1));
	return many ? both.length > 0 || said.length * own.length === 0 : text.includes("](") || both.length * 2 >= Math.max(said.length, own.length);
}

function exportedCopy(root: HTMLElement): HTMLElement | null {
	const div = exportDivOf(root), box = root.parentElement;
	if (!div || !box || !isPrintContainer(root)) return null;
	return box === div || (isEmbedBox(box) && !embedInkIsSectionEmbed(root, null)) ? box : null;
}

export async function drawPlacedPicturesInRender(plugin: HandwritingPlugin, root: HTMLElement, path: string, said: readonly string[] | null): Promise<void> {
	const saved = plugin.blockPlaced?.read(path);
	if (!saved || saved.places.length + saved.twice.length + saved.unplaced.length === 0) return;
	const begun = begin(root), over = (): boolean => begun() || inCopy(root, path), file = plugin.app.vault.getFileByPath(path), copy = exportedCopy(root);
	const cache = file ? plugin.app.metadataCache.getFileCache(file) : null, cached = cache?.sections;
	if (!file || (!cached && !copy)) return;
	const text = asInEditor(await plugin.app.vault.cachedRead(file));
	const { lines } = linesOf(text), link = embedInkPart(root, null), under = (cached?.[cached.length - 1]?.position.end.line ?? -1) + 1;
	const older = under > lines.length || lines.slice(under).some((line) => line.trim() !== "");
	const heading = older || link?.includes("#^") ? null : partOf(cache, link, lines), note = heading && noteNow(path, text, saved.places);
	const quoted = heading && cached?.some(({ position: { start, end } }) => start.line < heading.from && end.line >= heading.from);
	const named = note?.text === text && !quoted ? heading : null, part = named ?? { from: -1, to: Infinity }, places = (named && note?.places) ?? saved.places;
	if (!named && link?.includes("#") && exportDivOf(root) && inCopy(root, path, true)) return;
	const inPart = (s: { position: { start: { line: number } } }): boolean => s.position.start.line >= part.from && s.position.start.line < part.to;
	const paired = cached ? blocksOf(root, cached.filter(inPart).map((s) => ({ type: s.type, lineStart: s.position.start.line, lineEnd: s.position.end.line }))) : null;
	if (!paired && !copy) return;
	const many = (paired?.length ?? 0) > 1;
	const own = (paired ?? []).filter((b) => b.type !== "code" && b.type !== "html").map((b) => lines.slice(b.lineStart, b.lineEnd + 1).join("\n")).join("\n");
	if (!older && said && (many || paired?.[0]?.type === "paragraph") && !saysTheSame(said.slice(many ? 0 : -1).join(" "), own, many)) return;
	const blocks = paired ?? blockElements(root).slice(-1).map((el) => ({ el, type: "", lineStart: -1, lineEnd: Infinity }));
	type Slot = { pageId: string; lost: boolean; at: number };
	const before: Slot[][] = blocks.map(() => []);
	const after: Slot[][] = blocks.map(() => []);
	const atEnd: Slot[] = [];
	for (const place of topDown(text, places).filter((p) => { const line = lineOfPlace(text, p.from); return line > part.from && line <= part.to; })) {
		const slot = { pageId: place.pageId, lost: false, at: lineOfPlace(text, place.from) };
		const k = blocks.findIndex((b) => placeAtSection(text, place.from, b.lineStart, b.lineEnd) !== null);
		if (k >= 0) {
			(placeAtSection(text, place.from, blocks[k]!.lineStart, blocks[k]!.lineEnd) === "before" ? before : after)[k]!.push(slot);
			continue;
		}
		let above = -1;
		for (let j = 0; j < blocks.length; j++) if (blocks[j]!.lineEnd < slot.at) above = j;
		if (above >= 0) after[above]!.push(slot);
		else if (blocks.length > 0) before[0]!.push(slot);
		else atEnd.push(slot);
	}
	const end = text.split("\n").length;
	for (const pageId of !named || cached?.every((s) => UNRENDERED.has(s.type) || inPart(s)) ? [...saved.twice, ...saved.unplaced] : []) (blocks.length > 0 ? after[blocks.length - 1]! : atEnd).push({ pageId, lost: true, at: end });
	const wrapped = (el: HTMLElement | undefined): el is HTMLElement => el !== undefined && el.tagName === "DIV" && el.className === "";
	const drawings: Drawing[] = [];
	blocks.forEach((b, k) => {
		const above = blocks[k - 1]?.el;
		const first = b.el.firstChild;
		for (const slot of before[k]!) {
			if (wrapped(above)) drawings.push({ ...slot, parent: above });
			else if (wrapped(b.el)) {
				const ref = TYPED.has(b.type) ? (first?.nextSibling ?? null) : first;
				drawings.push({ ...slot, parent: b.el, put: (h) => void b.el.insertBefore(h, ref) });
			} else drawings.push({ ...slot, parent: root, put: (h) => void root.insertBefore(h, b.el) });
		}
		let tail: HTMLElement | null = null;
		for (const slot of after[k]!) {
			if (wrapped(b.el)) drawings.push({ ...slot, parent: b.el });
			else
				drawings.push({
					...slot,
					parent: root,
					put: (h) => {
						root.insertBefore(h, (tail ?? b.el).nextSibling);
						tail = h;
					},
				});
		}
	});
	for (const slot of atEnd) drawings.push({ ...slot, parent: root });
	const standing = (pageId: string): HTMLElement[] => (copy ? ownPictures(copy, pageId) : []);
	await drawAll(plugin, path, text, root, drawings, over, undefined, paired ? undefined : { size: () => {}, own: () => null, standing });
}

function embeddedPictures(plugin: HandwritingPlugin, path: string, text: string): Set<string> {
	const out = new Set<string>();
	for (const embed of svgEmbedsIn(text)) {
		if (blockPlaceStart(text, embed.from) > embed.from) continue;
		const dest = plugin.app.metadataCache.getFirstLinkpathDest(embed.link, path);
		if (dest) out.add(dest.path);
	}
	return out;
}

const REDRAW_REST_MS = 1000;
const TEXT_LOOK_MS = 100;
const READY_MS = 2000;

interface PreviewRenderer {
	text?: string;
	lastText?: string | null;
	onRendered?(run: () => void): void;
	sections?: readonly { el: HTMLElement; start: { line: number }; end: { line: number }; resetCompute?(): void }[];
	queueRender?(): void;
}

function rendererOf(preview: MarkdownPreviewView): PreviewRenderer | undefined {
	return (preview as unknown as { renderer?: PreviewRenderer }).renderer;
}

function textWaits(preview: MarkdownPreviewView): boolean {
	const renderer = rendererOf(preview);
	return renderer?.text !== undefined && renderer.lastText !== undefined && renderer.lastText !== renderer.text;
}

interface NoteBlocks {
	change: number;
	changedAt: number;
	first: boolean;
	ids: string;
	at: string;
	text: string | null;
	doc?: EditorView["state"]["doc"];
}

class OpenReadingViews {
	private readonly notes = new Map<string, NoteBlocks>();
	private readonly drawn = new WeakMap<Element, { note: NoteBlocks; change: number }>();
	private readonly ready = new WeakMap<Element, Ready>();
	private readonly inUse = new WeakMap<Element, Ready>();
	private readonly newest = new Map<string, string>();
	private readonly settled = new WeakMap<object, string>();
	private readonly pictures = new WeakMap<object, Set<HTMLElement>>();
	private readonly single = new WeakMap<Element, Map<string, OnePicture[]>>();
	private timer: number | null = null;
	private unloaded = false;
	private readonly boxes = new WeakMap<Element, { box: NonNullable<PageData["blockBox"]>; overBlank: boolean }>();
	private readonly watches = new WeakMap<Element, ResizeObserver>();

	constructor(private readonly plugin: HandwritingPlugin) {
		const stop = plugin.blockPlaced?.watch?.((path) => this.placesChanged(path));
		if (stop) plugin.register?.(stop);
		plugin.register?.(onCanvasOverrideChanged((path) => {
			for (const view of this.viewsOf(path)) {
				const sizer = (view.previewMode as MarkdownPreviewView | undefined)?.containerEl?.querySelector<HTMLElement>(".markdown-preview-sizer");
				if (sizer && this.watches.has(sizer)) this.sizeAll(sizer, path);
			}
		}));
		plugin.register?.(() => {
			this.unloaded = true;
			this.rest();
		});
		const { vault, workspace } = plugin.app;
		if (typeof workspace?.on === "function") {
			plugin.registerEvent?.(workspace.on("layout-change", () => this.look()));
			plugin.registerEvent?.(workspace.on("active-leaf-change", () => this.look()));
			plugin.registerEvent?.(workspace.on("css-change", () => {
				answers.at = -1;
				lastLines.clear();
			}));
			plugin.registerEvent?.(workspace.on("editor-change", (_cell, info) => this.edited(info.file?.path ?? "", (info.editor as unknown as { cm?: EditorView } | undefined)?.cm?.state.doc)));
		}
		if (typeof vault?.on === "function") {
			plugin.registerEvent?.(vault.on("create", (file) => this.pictureWritten(file.path)));
			plugin.registerEvent?.(vault.on("modify", (file) => this.pictureWritten(file.path)));
			plugin.registerEvent?.(vault.on("rename", (file, oldPath) => {
				for (const held of drawnFrom(plugin).values()) if (held.picture === oldPath) held.picture = file.path;
				const note = this.notes.get(oldPath);
				if (!note) return;
				this.notes.delete(oldPath);
				this.notes.set(file.path, note);
			}));
		}
	}

	drawing(path: string, sizer: Element | null): Ready | undefined {
		let note = this.notes.get(path);
		if (!note) {
			const now = this.blocksNow(path);
			if (!now) return undefined;
			this.notes.set(path, (note = { change: 0, changedAt: -Infinity, first: false, ...now }));
		}
		if (sizer && this.drawn.get(sizer)?.note !== note) this.drawn.set(sizer, { note, change: note.change });
		return sizer ? this.inUse.get(sizer) : undefined;
	}

	size(sizer: HTMLElement, path: string, holder: HTMLElement, box: NonNullable<PageData["blockBox"]>, overBlank: boolean): void {
		const view = ownView(sizer);
		if (!view) return;
		this.boxes.set(holder, { box, overBlank });
		holder.setCssStyles({ position: "relative", direction: "ltr" });
		let watch = this.watches.get(sizer);
		const Observer = view.ownerDocument.defaultView?.ResizeObserver;
		if (!watch && Observer) {
			const made = new Observer(() => (this.unloaded ? made.disconnect() : this.sizeAll(sizer, path)));
			made.observe(view);
			this.watches.set(sizer, (watch = made));
		}
		const ruler = holder.createDiv();
		ruler.setCssStyles({ height: "0", width: "calc(100% - 1em)" });
		watch?.observe(ruler);
		this.fit(sizer, path, Array.from(holder.parentElement?.querySelectorAll<HTMLElement>(`:scope > .${PICTURE_CLS}`) ?? [holder]));
	}

	private sizeAll(sizer: HTMLElement, path: string): void {
		this.fit(sizer, path, Array.from(sizer.querySelectorAll<HTMLElement>(`.${PICTURE_CLS}`)));
		placeInkAgain(sizer);
	}

	private fit(sizer: HTMLElement, drawnFor: string, holders: readonly HTMLElement[]): void {
		const view = sizer.parentElement, column = readingColumn(sizer);
		if (!view || !column) return;
		const path = layers.get(view) ?? drawnFor, zoom = inkZoomOf(view, path);
		const pane = { room: Math.floor(view.clientWidth - column.left), margin: column.left, infinite: canvasForNote(path, scrollExpansionEnabled) };
		for (const holder of holders) {
			const drawn = this.boxes.get(holder), layout = drawn ? blockLayout(drawn.box, column.width, column.row, zoom, pane) : null;
			if (!drawn || !layout) continue;
			const under = holder.nextElementSibling, margin = under ? Number.parseFloat(getComputedStyle(under).marginTop) || 0 : 0;
			const gap = drawn.overBlank && holder.parentElement ? oneBlankGap(holder.parentElement, column.row) : null, foot = gap && !under?.classList.contains(PICTURE_CLS) ? gap.under : 0;
			if (gap) holder.setCssStyles({ marginTop: `${holder.previousElementSibling ? 0 : gap.top}px` });
			holder.setCssStyles({ left: `${-layout.left}px`, minHeight: `${layout.cssHeight}px`, marginBottom: `${foot > margin ? foot : foot - margin}px` });
			holder.querySelector("img")?.setCssStyles({ width: "auto", height: "auto", maxWidth: "none", zoom: `${layout.cam.zoom}` });
		}
	}

	private viewsOf(path?: string): MarkdownView[] {
		const leaves = this.plugin.app.workspace?.getLeavesOfType?.("markdown") ?? [];
		return leaves.map((leaf) => leaf.view as MarkdownView).filter((view) => view.file && (path === undefined || view.file.path === path));
	}

	private textNow(path: string): string | null {
		const [first, ...others] = this.viewsOf(path).map((view) => (view.getViewData?.() ?? "").replace(/\r\n/g, "\n"));
		return others.every((text) => text === first) ? (first ?? "") : null;
	}

	private blocksNow(path: string): Pick<NoteBlocks, "ids" | "at" | "text"> | null {
		const saved = this.plugin.blockPlaced?.read(path);
		if (!saved) return null;
		const ids = saved.places.length + saved.twice.length + saved.unplaced.length > 0 ? JSON.stringify([saved.places.map((p) => p.pageId).sort(), saved.twice, saved.unplaced]) : "";
		return { ids, at: JSON.stringify(saved.places.map((p) => [p.pageId, p.from])), text: this.textNow(path) };
	}

	private placesChanged(path: string): void {
		const note = this.notes.get(path), now = note && this.blocksNow(path);
		if (!note || !now) return;
		const changed = now.ids !== note.ids || (now.at !== note.at && now.text !== null && now.text === note.text);
		Object.assign(note, now);
		if (changed) this.changed(note);
	}

	private edited(path: string, doc: NoteBlocks["doc"]): void {
		const note = this.notes.get(path);
		if (!note?.ids) return;
		Object.assign(note, { doc, changedAt: performance.now() });
		this.timer ??= window.setTimeout(() => this.look(), REDRAW_REST_MS);
	}

	standing(sizer: HTMLElement, path: string, pageId: string, added?: HTMLElement, lineOf: (section: HTMLElement) => number | undefined = () => undefined, linked = false): HTMLElement[] {
		const view = this.viewsOf(path).find(({ previewMode }) => previewMode?.containerEl?.querySelector(".markdown-preview-sizer") === sizer), sections = view && rendererOf(view.previewMode)?.sections;
		if (!sections && added && !view && !ownView(sizer)) this.once(sizer, path, pageId, added, lineOf, linked);
		if (!sections) return [];
		const held = this.pictures.get(sections) ?? new Set(sections.flatMap((s) => Array.from(s.el.querySelectorAll<HTMLElement>(`:scope > .${PICTURE_CLS}`))));
		this.pictures.set(sections, added ? held.add(added) : held);
		return [...held].filter((h) => h.getAttribute(BLOCK_PICTURE_ATTR) === pageId && sections.some((s) => s.el === h.parentElement));
	}

	private once(sizer: HTMLElement, path: string, pageId: string, added: HTMLElement, lineOf: (section: HTMLElement) => number | undefined, linked: boolean): void {
		const all = this.single.get(sizer) ?? new Map<string, OnePicture[]>(), section = added.parentElement;
		if (!section || lineOf(section) === undefined) return;
		const inView = (p: OnePicture): boolean => (p.aside?.mark ?? p.holder).parentNode === p.section && lineOf(p.section) !== undefined;
		const now: OnePicture = { holder: added, section, from: this.plugin.blockPlaced?.read(path)?.places.find((p) => p.pageId === pageId)?.from ?? Number.NaN };
		const others = (all.get(pageId) ?? []).filter((p) => p.section !== section && inView(p)), last = others.find((p) => !p.aside), stays = last?.from === now.from && !noteInEditor(path) ? last : now;
		const list = [stays, ...[now, ...others].filter((p) => p !== stays)], Observer = sizer.ownerDocument?.defaultView?.MutationObserver;
		this.single.set(sizer, all.set(pageId, list));
		if (Observer && last && lineOf(last.section) !== lineOf(section) && (linked || !noteInEditor(path))) for (const p of list) if (p !== stays) p.aside ??= putBlockAside(p.holder, pageId);
		if (!Observer || !list.some((p) => p.aside)) return;
		const watch = new Observer(() => {
			const left = this.unloaded || all.get(pageId) !== list ? [] : list.filter(inView), next = left[0]?.aside;
			if (next && left.every((p) => p.aside)) {
				Object.assign(left[0]!, { aside: undefined, from: Number.NaN });
				next.back();
			}
			if (!left.some((p) => p.aside)) watch.disconnect();
		});
		watch.observe(sizer, { childList: true, subtree: true });
	}

	private settle(preview: MarkdownPreviewView, sizer: HTMLElement, path: string, note: NoteBlocks): void {
		const renderer = rendererOf(preview), { vault } = this.plugin.app;
		renderer?.onRendered?.(() => {
			const { sections } = renderer;
			if (this.unloaded || !sections || this.settled.get(sections) === note.at || performance.now() < note.changedAt + REDRAW_REST_MS) return;
			const text = renderer.lastText?.replace(/\r\n/g, "\n");
			if (!text || note.doc?.toString() !== text) return;
			this.settled.set(sections, note.at);
			const own = (): HTMLElement | null => ownView(sizer), standing = (pageId: string, added?: HTMLElement): HTMLElement[] => this.standing(sizer, path, pageId, added);
			const take = (pageId: string): ReturnType<Ready["blocks"]["get"]> => {
				const holders = standing(pageId), holder = holders[0], file = vault.getFileByPath(drawnFrom(this.plugin).get(pageId)?.picture ?? "");
				for (const s of sections) if (holders.some((h) => h.parentElement === s.el)) s.resetCompute?.();
				for (const h of holders) h.remove();
				return holder && file ? { picture: file.path, box: this.boxes.get(holder)?.box ?? null, src: vault.getResourcePath(file), img: holder.querySelector("img") } : undefined;
			};
			drawAgain(preview, sizer, () => this.unloaded, () => {}, () => Promise.all(sections.filter((s) => lastDrawing.has(s.el)).map((s) =>
				drawPlacedPictures(this.plugin, s.el, path, { text, lineStart: s.start.line, lineEnd: s.end.line }, undefined, { own, standing, take, size: (...picture) => { s.resetCompute?.(); this.size(sizer, path, ...picture); } })
			)).finally(() => renderer.queueRender?.()));
			this.sizeAll(sizer, path);
		});
	}

	private pictureWritten(path: string): void {
		const named = /^(.*)(\.block[1-9][0-9]*)(?:-[0-9]+)?\.svg$/i.exec(path);
		if (!named) return;
		const stem = named[1]!.toLowerCase(), block = named[2]!.toLowerCase();
		for (const note of this.notes.keys()) {
			if (stripMarkdownExtension(note).toLowerCase() === stem) runDetached(this.pictureRead(note, block), "look at a handwriting block's new picture");
		}
	}

	private async pictureRead(path: string, block: string): Promise<void> {
		const note = this.notes.get(path), places = this.plugin.blockPlaced, saved = places?.read(path), drawn = drawnFrom(this.plugin);
		if (!note || !places || !saved) return;
		let changed = false, first = false;
		for (const pageId of [...saved.places.map((p) => p.pageId), ...saved.twice, ...saved.unplaced]) {
			if (!pageId.endsWith(block) || !drawn.has(pageId)) continue;
			const box = await boxNow(this.plugin, pageId), held = drawn.get(pageId)!.picture;
			const picture = held && this.plugin.app.vault.getFileByPath(held) ? held : (await places.ownPicture(path, pageId)) ?? held;
			const was = drawn.get(pageId)!, { width, height } = box ?? was;
			if ((picture === "") === (was.picture === "") && Math.abs(width - was.width) <= ROW_SLACK && Math.abs(height - was.height) <= ROW_SLACK) {
				was.picture = picture;
				await this.showNew(pageId, picture);
				continue;
			}
			imagesOf(this.plugin).delete(pageId);
			drawn.set(pageId, { width, height, picture });
			changed = true;
			first ||= was.picture === "" && picture !== "";
		}
		if (changed) this.changed(note, first);
	}

	private async showNew(pageId: string, picture: string): Promise<void> {
		const file = picture ? this.plugin.app.vault.getFileByPath(picture) : null;
		if (!file) return;
		const src = this.plugin.app.vault.getResourcePath(file);
		this.newest.set(pageId, src);
		await Promise.all((imagesOf(this.plugin).get(pageId) ?? []).map(async (ref) => {
			const img = ref.deref();
			if (!img || img.src === src) return;
			const next = imageIn(img.ownerDocument, src);
			if (next.complete === false) await settled(next);
			if (next.naturalWidth > 0 && this.newest.get(pageId) === src && imagesOf(this.plugin).get(pageId)?.includes(ref)) img.src = src;
		}));
	}

	private changed(note: NoteBlocks, first = false): void {
		note.change++;
		note.changedAt = performance.now();
		note.first = first;
		this.look();
	}

	private rest(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
	}

	private look(): void {
		this.rest();
		if (this.unloaded) return;
		const now = performance.now();
		let wait = Infinity;
		for (const view of this.viewsOf()) {
			const preview = view.previewMode as MarkdownPreviewView | undefined, path = view.file!.path;
			if (!preview?.containerEl || view.getMode?.() !== "preview") continue;
			const sizer = preview.containerEl.querySelector<HTMLElement>(".markdown-preview-sizer"), drawn = sizer && this.drawn.get(sizer), stands = drawn?.change === drawn?.note.change;
			if (!drawn || drawn.note !== this.notes.get(path) || (stands && !drawn.note.ids) || !preview.containerEl.isShown()) continue;
			const behind = this.textNow(path) === null ? REDRAW_REST_MS : !stands && textWaits(preview) ? TEXT_LOOK_MS : 0;
			const rest = stands ? REDRAW_REST_MS + TEXT_LOOK_MS : drawn.note.first && !this.inUse.has(sizer) ? 0 : REDRAW_REST_MS;
			const left = Math.max(behind, drawn.note.changedAt + rest - now);
			if (left > 0) wait = Math.min(wait, left);
			else if (stands) this.settle(preview, sizer, path, drawn.note);
			if (left > 0 || stands) continue;
			const ready = this.ready.get(sizer);
			if (!ready || ready.note !== drawn.note || ready.change !== drawn.note.change) {
				runDetached(this.prepare(sizer, path, drawn.note), "read a note's handwriting blocks before its view is drawn again");
				continue;
			}
			if (!ready.done) continue;
			this.ready.delete(sizer);
			this.drawn.delete(sizer);
			this.inUse.set(sizer, ready);
			drawAgain(preview, sizer, () => this.unloaded, () => {
				if (this.inUse.get(sizer) === ready) this.inUse.delete(sizer);
			});
		}
		if (wait < Infinity) this.timer = window.setTimeout(() => this.look(), wait);
	}

	private async prepare(sizer: Element, path: string, note: NoteBlocks): Promise<void> {
		const ready: Ready = { note, change: note.change, done: false, blocks: new Map() };
		this.ready.set(sizer, ready);
		try {
			await Promise.race([makeReady(this.plugin, path, sizer.ownerDocument, ready), new Promise((late) => window.setTimeout(late, READY_MS))]);
		} finally {
			ready.done = true;
			this.look();
		}
	}
}

function drawAgain(preview: MarkdownPreviewView, sizer: Element, stopped: () => boolean, drawn: () => void, move?: () => Promise<unknown>): void {
	const view = sizer.parentElement, win = sizer.ownerDocument?.defaultView, until = performance.now() + READY_MS;
	const top = view && view.scrollTop > 0 ? view.getBoundingClientRect().top : null;
	const first = top === null ? undefined : Array.from(move ? sizer.querySelectorAll(`:scope > * > :not(.${PICTURE_CLS})`) : sizer.children).find((el) => el.getBoundingClientRect().bottom > top);
	const place = (): number => first!.getBoundingClientRect().top - view!.getBoundingClientRect().top + view!.scrollTop;
	let at = first ? place() : 0, ended = false;
	const stay = (): void => {
		const now = first?.isConnected ? place() : at;
		if (Math.abs(now - at) < 1) return;
		view!.scrollTop += now - at;
		at = now;
	};
	if (first) view!.setCssStyles({ overflowAnchor: "none" });
	const end = (): void => {
		if (ended) return;
		ended = true;
		if (first) view!.setCssStyles({ overflowAnchor: "" });
		drawn();
	};
	const hold = (): void => {
		if (ended) return;
		if (stopped() || performance.now() > until || !preview.containerEl.isShown()) return end();
		stay();
		win!.requestAnimationFrame(hold);
	};
	const renderer = rendererOf(preview), parsed = renderer?.lastText, moved = move?.();
	if (moved) stay();
	else preview.rerender(true);
	if (renderer && parsed !== undefined) renderer.lastText = parsed;
	if (first) win?.requestAnimationFrame(hold);
	const wait = (): void => (renderer?.onRendered ? renderer.onRendered(() => {
		if (!ended && !stopped()) stay();
		end();
	}) : void window.setTimeout(end, REDRAW_REST_MS));
	if (moved) runDetached(moved.finally(wait), "put a handwriting block's picture where it belongs");
	else wait();
}

export function registerPlacedBlockPictures(plugin: HandwritingPlugin): void {
	const views = new OpenReadingViews(plugin);
	plugin.registerMarkdownPostProcessor((el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
		const path = ctx.sourcePath;
		if (!path || !isMarkdownPath(path)) return;
		const containerEl = (ctx as { containerEl?: unknown }).containerEl;
		const container = containerEl && typeof (containerEl as HTMLElement).closest === "function" ? (containerEl as HTMLElement) : null;
		if (embedInkIsLiveEditorBlock(el, container)) return;
		if (el.parentElement?.classList.contains("inline-title")) return;
		const info = ctx.getSectionInfo(el);
		const app = info !== null || hasEmbedClass(el.parentElement) || exportedCopy(el) !== null;
		if (app) copyOf.set(el, path);
		if (info && container) copyOf.set(container, path);
		const said = app ? null : blockElements(el).map((b) => b.innerHTML);
		const link = embedInkPart(el, container), titled = !(el.isConnected ? el : (container ?? el)).closest?.("[src]");
		const draw = (): Promise<void> => {
			const ready = views.drawing(path, container);
			const view: BlockView | undefined = container ? { size: (holder, box, overBlank) => views.size(container, path, holder, box, overBlank), own: () => ownView(container), standing: (pageId, added) => views.standing(container, path, pageId, added, (section) => ctx.getSectionInfo(section)?.lineStart, link !== null) } : undefined;
			return (info ? drawPlacedPictures(plugin, el, path, info, ready, view, link, titled) : drawPlacedPicturesInRender(plugin, el, path, said)).catch((err: unknown) => console.error("[handwriting] a handwriting block's picture could not be drawn", err));
		};
		if (inlineInk.blockPlaces(path) !== undefined) return draw();
		return inlineInk.ensureLoaded(path).then(draw, () => undefined);
	});
}
