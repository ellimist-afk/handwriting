import { EditorState, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { noteInput, noteTyping, noteWriting } from "../../src/images/NoteImageInput";
import { inkOverlayExtension, inlineInk, overlayForPath, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { editorInfoField } from "./iphoneObsidianStub";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
inlineInk.attachHost({ readPageId: () => null, claimId: async (_path, pageId) => ({ pageId }), loadSidecar: async () => null,
	scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} });

const PATH = "paste-in-view.md", LINES = 300, ROW = 24;
const ROWS = { above: 5, shown: 150, left: 150, below: 295, end: LINES };

export interface PasteAsk {
	cursor: keyof typeof ROWS;
	input: "writing" | "typing";
	text: string;
	html: string;
	picture: boolean;
	rows?: number;
	zoom?: number;
	then?: "closes" | "shows another note";
}
export interface PasteView {
	zoom: number;
	input: string;
	pasted: boolean;
	steps: number;
	shown: boolean;
	cursorBehind: boolean;
	first: number;
	last: number;
	pane: number;
	topRow: [number, number];
	moves: number;
	end: number;
}

class Cells extends WidgetType {
	constructor(private readonly rows: number) { super(); }
	override eq(other: Cells): boolean { return other.rows === this.rows; }
	override get estimatedHeight(): number { return this.rows * ROW; }
	override toDOM(): HTMLElement {
		const el = document.createElement("div");
		el.style.height = `${this.rows * ROW}px`;
		return el;
	}
}

const frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r())); };
const rowsText = () => Array.from({ length: LINES }, (_, i) => (Object.values(ROWS).includes(i + 1) ? "" : `row ${i + 1}`)).join("\n");

(window as unknown as { pasteInView(ask: PasteAsk): Promise<PasteView> }).pasteInView = async (ask) => {
	const host = document.body.appendChild(document.createElement("div"));
	host.className = "markdown-source-view";
	host.style.cssText = "width:640px;height:480px;overflow:hidden;position:relative";
	const info = { app: { commands: { executeCommandById: () => false } }, file: { path: PATH, extension: "" }, editor: {} };
	setScrollExpansionEnabled(ask.zoom !== undefined);
	const isTable = ask.html.includes("<table"), rows = ask.rows ?? 1;
	const markdown = isTable ? "| a | b |\n| --- | --- |" + "\n| 1 | 2 |".repeat(rows) : "a b 1 2";
	let steps = 0;
	const drawn = StateField.define<DecorationSet>({
		create: () => Decoration.none,
		update: (_old, tr) => {
			const from = isTable ? tr.newDoc.toString().indexOf(markdown) : -1;
			return from < 0 ? Decoration.none
				: Decoration.set(Decoration.replace({ widget: new Cells(rows + 1), block: true, side: 1, inclusiveStart: true }).range(from, from + markdown.length));
		},
		provide: (field) => EditorView.decorations.from(field),
	});
	const extensions: Extension[] = [
		editorInfoField.init(() => info),
		inkOverlayExtension(),
		EditorView.theme({ "&": { width: "640px", height: "480px" }, ".cm-scroller": { overflow: "auto" }, ".cm-content": { fontSize: "16px", lineHeight: `${ROW}px` } }),
		drawn,
		EditorView.domEventHandlers({ paste: (event, v) => {
			if (!event.clipboardData?.getData("text/html")) return false;
			v.dispatch({ ...v.state.replaceSelection(markdown), userEvent: "input.paste" });
			if (ask.then === "closes") v.destroy();
			if (ask.then === "shows another note") {
				info.file = { path: "another.md", extension: "" };
				v.setState(EditorState.create({ doc: rowsText(), extensions }));
			}
			return true;
		} }),
		EditorView.updateListener.of((u) => {
			steps += u.transactions.length;
			const table = u.startState.field(drawn).iter(), { main } = u.state.selection;
			if (!table.value || !u.transactions.length || !main.empty || main.head !== table.to) return;
			const lastRow = table.to - 3;
			window.setTimeout(() => u.view.dispatch({ selection: { anchor: lastRow } }));
		}),
	];
	const view = new EditorView({ parent: host, state: EditorState.create({ doc: rowsText(), extensions }) });
	view.dispatch({});
	await frames(8);
	const o = overlayForPath(PATH), s = view.scrollDOM;
	if (!o) throw new Error("the overlay did not mount");
	const want = ask.zoom ?? 1, zoom = () => o.getNoteViewportState().zoom;
	for (let i = 0; i < 6 && zoom() !== want; i++) { o.zoomNoteBy(want / zoom()); await frames(30); }

	const pane = () => {
		const r = s.getBoundingClientRect(), h = host.getBoundingClientRect(), unit = r.width / s.offsetWidth;
		return { left: Math.max(r.left, h.left), right: Math.min(r.left + s.clientWidth * unit, h.right),
			top: Math.max(r.top, h.top), bottom: Math.min(r.top + s.clientHeight * unit, h.bottom) };
	};
	const shown = (from: number, to: number) => {
		const a = view.coordsAtPos(from), b = view.coordsAtPos(to), p = pane();
		return !!a && !!b && a.top >= p.top - 0.5 && b.bottom <= p.bottom + 0.5 && a.left >= p.left - 0.5 && a.left <= p.right + 0.5;
	};
	const topRow = () => Number(/\d+/.exec(view.state.doc.lineAt(view.posAtCoords({ x: pane().left + 40, y: pane().top + 2 }, false)).text)?.[0]);

	s.scrollLeft = 0;
	view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(ROWS.shown).from, { y: "center" }) });
	await frames(8);
	const start = view.state.doc.line(ROWS[ask.cursor]).from;
	view.dispatch({ selection: { anchor: start } });
	await frames(4);
	if (ask.cursor === "left") { s.scrollLeft = s.scrollWidth; await frames(4); }
	(ask.input === "writing" ? noteWriting : noteTyping)(o.container);
	const before = topRow(), length = view.state.doc.length;
	if (shown(start, start) !== (ask.cursor === "shown") || noteInput(o.container) !== ask.input) throw new Error("premise: the cursor and the input stand where the test says");

	const data = new DataTransfer();
	if (ask.text) data.setData("text/plain", ask.text);
	if (ask.html) data.setData("text/html", ask.html);
	if (ask.picture) data.items.add(new File([new Uint8Array([1])], "image.png", { type: "image/png" }));
	let moves = 0, last = s.scrollTop;
	steps = 0;
	view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
	for (let i = 0; i < 20; i++) {
		await frames(1);
		if (Math.abs(s.scrollTop - last) > 0.5) moves++;
		last = s.scrollTop;
	}
	const report: PasteView = { zoom: zoom(), input: noteInput(o.container), pasted: view.state.doc.length > length, steps, shown: false,
		cursorBehind: false, first: NaN, last: NaN, pane: NaN, topRow: [before, NaN], moves, end: last };
	if (ask.then !== "closes") {
		const p = pane(), head = view.state.selection.main.head, end = Math.min(start + markdown.length, view.state.doc.length);
		Object.assign(report, { shown: shown(start, end), cursorBehind: head === start + markdown.length, first: (view.coordsAtPos(start)?.top ?? NaN) - p.top,
			last: (view.coordsAtPos(end)?.bottom ?? NaN) - p.top, pane: p.bottom - p.top, topRow: [before, topRow()] });
		view.destroy();
	}
	host.remove();
	inlineInk.handleDelete(PATH);
	return report;
};
