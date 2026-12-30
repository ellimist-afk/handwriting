import { EditorState, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { history, redo, undo, undoDepth, redoDepth } from "@codemirror/commands";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { Platform } from "obsidian";
import * as Ink from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { keepMovedLines, linesLanded, setMovedLineStore } from "../../src/inline/MovedLines";
import { setPenInk } from "../../src/inline/PenInk";
import { claimMarkdown } from "../../src/inline/InlineClaim";
import { parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

const { inlineInk, inkOverlayExtension, overlayForPath, setInlineTool, setInkSizeMult, setScrollExpansionEnabled } = Ink;
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

const PATH = "FirstUndo.md";
const FONT_PX = 16, LINE_PX = 24, CONTENT_PAD = 32, PROPERTIES_PX = 46;
const LANDS_MS = 7;
const w = window as unknown as Record<string, unknown>;
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

type Mode = "visible" | "hidden" | "source";
type Shape = "broad" | "narrow";
type Hides = "at once" | "a frame later";
interface MountOptions { text: string; mode: Mode; shape: Shape; hides?: Hides; canvas?: boolean; zoom?: number; paneW: number; paneH: number; sidecars?: Record<string, string>; kept?: Record<string, string> }

let EV: EditorView | null = null, PROPS: HTMLElement | null = null, PANE: HTMLElement | null = null;
let mode: Mode = "visible", shape: Shape = "broad", hides: Hides = "at once";
let file = "";
const sidecars = new Map<string, string>();
const kept = new Map<string, string>();
const claims: string[] = [];
const notices: string[] = [];

const idIn = (text: string): string | null => /^---\n(?:[^\n]*\n)*?handwriting-page-id: *"?([\w-]+)"?\n(?:[^\n]*\n)*?---(?:\n|$)/.exec(text)?.[1] ?? null;

function fileLands(): void {
	const view = EV;
	if (!view) return;
	const old = view.state.doc.toString();
	if (old === file) return;
	let from = 0, tail = 0;
	if (shape === "narrow") {
		while (from < old.length && from < file.length && old[from] === file[from]) from++;
		while (tail < old.length - from && tail < file.length - from && old[old.length - 1 - tail] === file[file.length - 1 - tail]) tail++;
	}
	view.dispatch({ changes: { from, to: old.length - tail, insert: file.slice(from, file.length - tail) }, userEvent: "set" });
}

const stampOf = (text: string): string => `${text.length}.${Array.from(text).reduce((h, c) => ((h * 33) ^ c.charCodeAt(0)) >>> 0, 5381)}`;
const put = (id: string, page: Parameters<typeof serializePage>[0]): void => {
	const json = serializePage(page);
	sidecars.set(id, json);
	linesLanded(id, page, json);
};
setMovedLineStore({
	load: (key) => (kept.has(key) ? JSON.parse(kept.get(key)!) as unknown : null),
	save: (key, value) => { if (value === null) kept.delete(key); else kept.set(key, JSON.stringify(value)); },
});
inlineInk.attachHost({
	readPageId: () => idIn(file),
	claimId: async (_path, id) => {
		claims.push(id);
		const r = claimMarkdown(file, id);
		file = r.content;
		if (r.changed) setTimeout(fileLands, LANDS_MS);
		return { pageId: r.pageId, written: r.changed };
	},
	loadSidecar: async (id) => (sidecars.has(id) ? parsePage(sidecars.get(id)!, id) : null),
	scheduleSidecar: (id, page) => put(id, page),
	scheduleSidecarNow: async (id, page) => put(id, page),
	sidecarStamp: (id: string) => (sidecars.has(id) ? stampOf(sidecars.get(id)!) : undefined),
	noteText: async () => file,
	notify: (m: unknown) => { notices.push(String(m)); },
} as Parameters<typeof inlineInk.attachHost>[0]);

function frontmatterEnd(doc: { lines: number; line(n: number): { text: string } }): number {
	if (doc.lines < 2 || doc.line(1).text !== "---") return 0;
	for (let n = 2; n <= doc.lines; n++) if (doc.line(n).text === "---") return n;
	return 0;
}

const hideNow = StateEffect.define<null>();
const hideField = StateField.define<DecorationSet>({
	create: (state) => hideOf(state),
	update: (d, tr) => {
		if (tr.effects.some((e) => e.is(hideNow))) return hideOf(tr.state);
		if (!tr.docChanged) return d;
		return hides === "at once" || frontmatterEnd(tr.state.doc) === 0 ? hideOf(tr.state) : d.map(tr.changes);
	},
	provide: (f) => EditorView.decorations.from(f),
});
function hideOf(state: EditorState): DecorationSet {
	const b = new RangeSetBuilder<Decoration>(), end = frontmatterEnd(state.doc);
	if (end > 0 && mode !== "source") b.add(0, state.doc.line(end).to, Decoration.replace({ block: true }));
	return b.finish();
}
const themeOf = (state: EditorState): DecorationSet => {
	const b = new RangeSetBuilder<Decoration>();
	for (let n = 1; n <= state.doc.lines; n++) if (state.doc.line(n).text.startsWith("%%")) b.add(state.doc.line(n).from, state.doc.line(n).from, Decoration.line({ class: "theme-hides" }));
	return b.finish();
};
const themeField = StateField.define<DecorationSet>({ create: themeOf, update: (d, tr) => (tr.docChanged ? themeOf(tr.state) : d), provide: (f) => EditorView.decorations.from(f) });
function showProperties(state: EditorState): void {
	if (PROPS) PROPS.style.display = mode === "visible" && frontmatterEnd(state.doc) > 0 ? "block" : "none";
}

async function mountEditor(text: string, paneW: number, paneH: number): Promise<void> {
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6 is-live-preview";
	pane.style.cssText = `position:relative;width:${paneW}px;height:${paneH}px;overflow:hidden;background:#fff;color:#000`;
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [
		history(),
		EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} }) as never),
		hideField,
		themeField,
		EditorView.updateListener.of((u) => {
			if (!u.docChanged) return;
			showProperties(u.state);
			if (hides === "a frame later" && frontmatterEnd(u.state.doc) > 0) requestAnimationFrame(() => { if (EV === u.view) u.view.dispatch({ effects: hideNow.of(null) }); });
		}),
		inkOverlayExtension() as never,
		EditorView.theme({ ".theme-hides": { display: "none !important" }, "&": { width: `${paneW}px`, height: `${paneH}px` }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" },
			".cm-content": { fontSize: `${FONT_PX}px`, lineHeight: `${LINE_PX}px`, fontFamily: "sans-serif", paddingTop: `${CONTENT_PAD}px`, paddingBottom: "400px" } }),
	] }) });
	const content = view.contentDOM, sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer";
	container.className = "cm-contentContainer";
	content.parentElement!.insertBefore(sizer, content);
	PROPS = sizer.appendChild(document.createElement("div"));
	PROPS.className = "metadata-container";
	PROPS.style.cssText = `height:${PROPERTIES_PX}px;box-sizing:border-box`;
	sizer.appendChild(container);
	container.appendChild(content);
	EV = view;
	PANE = pane;
	showProperties(view.state);
	view.focus();
	await settle(30);
}

w.fuMount = async (o: MountOptions) => {
	mode = o.mode;
	shape = o.shape;
	hides = o.hides ?? "at once";
	file = o.text;
	for (const [id, text] of Object.entries(o.sidecars ?? {})) sidecars.set(id, text);
	for (const [key, text] of Object.entries(o.kept ?? {})) kept.set(key, text);
	setPenInk(true);
	setScrollExpansionEnabled(o.canvas ?? true);
	if (o.zoom) Ink.setRegularNoteZoomEnabled?.(true);
	setInlineTool("pen");
	setInkColorHex("pen", "#ff0000");
	setInkSizeMult("pen", 2);
	await mountEditor(o.text, o.paneW, o.paneH);
	await wait(400);
	const ov = overlayForPath(PATH) as unknown as { zoomNoteBy(k: number): boolean; pinchScaleNow: number } | null;
	if (o.zoom) {
		ov?.zoomNoteBy(o.zoom / ov.pinchScaleNow);
		await settle(60);
		EV!.scrollDOM.scrollLeft = 0;
		EV!.scrollDOM.scrollTop = 0;
		await settle(20);
	}
	return { overlay: !!ov, strokes: inlineInk.strokes(PATH).length, zoom: o.zoom ? Math.round((ov?.pinchScaleNow ?? 0) * 100) / 100 : 1 };
};

w.fuOpenAgain = async (o: { paneW: number; paneH: number }) => {
	EV!.destroy();
	PANE!.remove();
	await settle(4);
	await mountEditor(file, o.paneW, o.paneH);
	await wait(1000);
	return { strokes: inlineInk.strokes(PATH).length };
};

const lineTopOf = (n: number): number => {
	const at = (overlayForPath(PATH) as unknown as { lineLayout?(): { pxPerWorld: number; lineTop(n: number): number } | null } | null)?.lineLayout?.();
	return at ? at.lineTop(n) / at.pxPerWorld : EV!.lineBlockAt(EV!.state.doc.line(n).from).top;
};

const pen = (type: string, x: number, y: number, buttons: number) =>
	document.elementFromPoint(x, y)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 902, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));

w.fuDraw = async (o: { body: number; row: number; x: number; color: string }) => {
	const view = EV!, cr = view.contentDOM.getBoundingClientRect();
	setInkColorHex("pen", o.color);
	const line = view.state.doc.line(frontmatterEnd(view.state.doc) + 1 + o.body), c = view.coordsAtPos(line.from);
	if (!c) throw new Error("body line not drawn");
	const y = (c.top + c.bottom) / 2 + o.row * LINE_PX * ((overlayForPath(PATH) as unknown as { pinchScaleNow?: number } | null)?.pinchScaleNow ?? 1), x0 = cr.left + o.x;
	pen("pointerdown", x0, y - 4, 1);
	for (let j = 1; j <= 12; j++) pen("pointermove", x0 + j * 5, y + (j % 2 ? 4 : -4), 1);
	pen("pointerup", x0 + 60, y - 4, 0);
	const last = inlineInk.strokes(PATH).at(-1), on = last ? r3(last.bbox.y - lineTopOf(line.number)) : null;
	await settle(10);
	return { strokes: inlineInk.strokes(PATH).length, claims: claims.length, on };
};

w.fuWait = async (ms: number) => { await wait(ms); await settle(4); return true; };
w.fuUndo = async () => { EV!.focus(); const took = undo(EV!); await settle(4); return took; };
w.fuRedo = async () => { EV!.focus(); const took = redo(EV!); await settle(4); return took; };
w.fuSave = async () => { file = EV!.state.doc.toString(); await settle(2); return idIn(file); };
w.fuNoFrontmatter = async () => {
	const doc = EV!.state.doc, end = frontmatterEnd(doc);
	if (end > 0) EV!.dispatch({ changes: { from: 0, to: doc.line(end + 1).from } });
	await settle(4);
	return end;
};
w.fuFileAgain = async () => { fileLands(); await settle(4); return idIn(EV!.state.doc.toString()) !== null; };
w.fuSync = async (o: { text: string }) => { file = o.text; fileLands(); await settle(4); return EV!.state.doc.toString() === file; };
w.fuWriteBack = async () => {
	const ink = inlineInk as unknown as { heldOwnClaim(p: string): string | null; rewriteOwnClaim(p: string, again: () => void): void };
	const held = ink.heldOwnClaim(PATH), before = claims.length;
	if (held !== null) ink.rewriteOwnClaim(PATH, () => {});
	await wait(600);
	await settle(8);
	return { held: held !== null, wrote: claims.length - before, idInFile: idIn(file) !== null, idInEditor: idIn(EV!.state.doc.toString()) !== null };
};

w.fuRead = async (drawn: { body: number }[]) => {
	await settle(6);
	const view = EV!, ov = overlayForPath(PATH) as unknown as { lineLayout?(): { pxPerWorld: number } | null; lineAnchorDy(s: unknown): number } | null;
	const layout = ov?.lineLayout?.() ?? null, end = frontmatterEnd(view.state.doc), id = idIn(file) ?? claims[0] ?? [...sidecars.keys()][0] ?? null;
	const saved = id !== null && sidecars.has(id) ? parsePage(sidecars.get(id)!, id).data!.strokes : [];
	const first = view.state.doc.line(end + 1);
	const strokes = inlineInk.strokes(PATH).map((s, i) => {
		const px = layout?.pxPerWorld ?? 1, dy = ov ? ov.lineAnchorDy(s) : 0, top = (s.bbox.y + dy) * px;
		const line = view.state.doc.line(Math.min(end + 1 + (drawn[i]?.body ?? 0), view.state.doc.lines)), lineTop = lineTopOf(line.number);
		const a = s.lineAnchor, f = saved.find((x) => x.id === s.id);
		return { on: r3(s.bbox.y + dy - lineTop), screen: r3(view.documentTop + top), dy: r3(dy), y: r3(s.bbox.y), anchor: a ? { line: a.line, top: r3(a.top), y: r3(a.y) } : null,
			file: f ? { y: r3(f.bbox.y), anchor: f.lineAnchor ? { line: f.lineAnchor.line, top: r3(f.lineAnchor.top), y: r3(f.lineAnchor.y) } : null } : null };
	});
	return { strokes, idInEditor: end > 0, idInFile: idIn(file) !== null, firstRows: r3(view.lineBlockAt(first.from).height / LINE_PX), firstTop: r3(view.coordsAtPos(first.from)?.top ?? NaN),
		scroll: r3(view.scrollDOM.scrollTop), undo: undoDepth(view.state), redo: redoDepth(view.state), savedStrokes: saved.length, notices: notices.length };
};

w.fuDisk = async () => {
	keepMovedLines();
	return { file, sidecars: Object.fromEntries(sidecars), kept: Object.fromEntries(kept) };
};
