import { Annotation, EditorSelection, EditorState, StateEffect, StateField, type Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { inlineInk, inkOverlayExtension, overlayForPath } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { editorInfoField } from "./iphoneObsidianStub";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
inlineInk.attachHost({
	readPageId: (path: string) => path,
	claimId: async (path: string) => ({ pageId: path }),
	loadSidecar: async () => null,
	scheduleSidecar: () => {},
	scheduleSidecarNow: async () => {},
	notify: () => {},
} as never);

const TABLE = "| item | value |\n| --- | --- |\n| alpha | beta |";
const BEFORE = "first line\n\n";
const TEXT = `${BEFORE}${TABLE}\n\n${Array.from({ length: 200 }, (_, i) => `${i} ${"some text ".repeat(4)}`).join("\n")}`;
const AWAY = 2000;

const byTable = Annotation.define<boolean>();
const look = StateEffect.define<null>();

class TableWidget extends WidgetType {
	constructor(readonly el: HTMLElement) {
		super();
	}
	eq(other: TableWidget): boolean {
		return other.el === this.el;
	}
	toDOM(): HTMLElement {
		return this.el;
	}
	ignoreEvent(): boolean {
		return true;
	}
}

class NoteTable {
	readonly el: HTMLElement;
	private readonly td: HTMLElement;
	private readonly resting: HTMLElement;
	private readonly start = BEFORE.length + TABLE.indexOf("alpha");
	private text = "alpha";
	note: EditorView | null = null;
	open: EditorView | null = null;
	opened = 0;
	closed = 0;
	waiting = 0;

	constructor(private readonly doc: Document, private readonly info: object) {
		const el = (parent: HTMLElement | null, tag: string, cls = "", text = ""): HTMLElement => {
			const e = doc.createElement(tag);
			e.className = cls;
			e.textContent = text;
			parent?.appendChild(e);
			return e;
		};
		this.el = el(null, "div", "cm-embed-block cm-table-widget markdown-rendered");
		const table = el(el(this.el, "div", "table-wrapper"), "table", "table-editor");
		const cells = [["item", "value"], ["alpha", "beta"]].map((row) => {
			const tr = el(table, "tr");
			return row.map((text) => el(el(tr, "td"), "div", "table-cell-wrapper", text));
		});
		this.resting = cells[1]![0]!;
		this.td = this.resting.parentElement!;
	}

	extension() {
		return [
			StateField.define<DecorationSet>({
				create: () => Decoration.set([Decoration.replace({ widget: new TableWidget(this.el), block: true }).range(BEFORE.length, BEFORE.length + TABLE.length)]),
				update: (value, tr) => {
					this.receive(tr);
					return value.map(tr.changes);
				},
				provide: (f) => EditorView.decorations.from(f),
			}),
			EditorView.domEventHandlers({
				focus: () => {
					this.close();
					this.lookLater();
				},
				blur: () => this.lookLater(),
			}),
		];
	}

	private lookLater(): void {
		this.waiting++;
		this.doc.defaultView!.setTimeout(() => {
			this.waiting--;
			this.note!.dispatch({ effects: look.of(null) });
		}, 10);
	}

	private receive(tr: Transaction): void {
		if (!this.note || !(this.note.hasFocus || this.open?.hasFocus) || tr.annotation(byTable)) return;
		const { from, to } = tr.newSelection.main;
		if (from < this.start || to > this.start + this.text.length) return;
		if (this.open && !tr.selection) return;
		const cell = this.open ?? this.edit();
		if (this.note.hasFocus) cell.focus();
		cell.dispatch({ selection: { anchor: tr.newSelection.main.anchor - this.start, head: tr.newSelection.main.head - this.start }, annotations: byTable.of(true) });
		this.goThere();
	}

	private edit(): EditorView {
		const wrapper = this.doc.createElement("div");
		wrapper.className = "table-cell-wrapper";
		const cell = new EditorView({
			parent: wrapper,
			root: this.doc,
			state: EditorState.create({
				doc: this.text,
				extensions: [
					editorInfoField.init(() => this.info as never),
					inkOverlayExtension(),
					EditorView.updateListener.of((u) => {
						if (!(u.docChanged || u.selectionSet) || u.transactions.some((t) => t.annotation(byTable))) return;
						const to = this.start + this.text.length;
						this.text = u.state.doc.toString();
						const sel = u.state.selection.main;
						this.note!.dispatch({
							...(u.docChanged ? { changes: { from: this.start, to, insert: this.text } } : {}),
							selection: { anchor: this.start + sel.anchor, head: this.start + sel.head },
							annotations: byTable.of(true),
						});
					}),
				],
			}),
		});
		this.open = cell;
		this.opened++;
		this.resting.style.display = "none";
		this.td.appendChild(wrapper);
		cell.focus();
		return cell;
	}

	private close(): void {
		const cell = this.open;
		if (!cell) return;
		this.open = null;
		this.closed++;
		cell.dom.parentElement!.remove();
		this.resting.textContent = this.text;
		this.resting.style.display = "";
		cell.destroy();
	}

	private goThere(): void {
		const pane = this.note!.scrollDOM;
		const box = pane.getBoundingClientRect();
		const at = this.td.getBoundingClientRect();
		if (at.top < box.top) pane.scrollBy(0, at.top - box.top);
		else if (at.bottom > box.bottom) pane.scrollBy(0, at.bottom - box.bottom);
	}
}

interface Note { path: string; view: EditorView; table: NoteTable; scrolls: number[] }
const notes: Note[] = [];

const frames = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r()));
};
const settled = async (): Promise<void> => {
	await frames(3);
	while (notes.some((n) => n.table.waiting > 0)) await frames(1);
	await frames(3);
};

function makeNote(doc: Document, path: string, left: number): Note {
	const host = doc.body.appendChild(doc.createElement("div"));
	host.className = "markdown-source-view";
	host.style.cssText = `position:absolute;left:${left}px;top:0;width:600px;height:700px;overflow:hidden`;
	const info = { app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} };
	const table = new NoteTable(doc, info);
	const view = new EditorView({
		parent: host,
		root: doc,
		state: EditorState.create({
			doc: TEXT,
			selection: EditorSelection.cursor(0),
			extensions: [
				editorInfoField.init(() => info as never),
				table.extension(),
				inkOverlayExtension(),
				EditorView.theme({ "&": { width: "600px", height: "700px" }, ".cm-scroller": { overflow: "auto" } }),
			],
		}),
	});
	table.note = view;
	const note: Note = { path, view, table, scrolls: [] };
	view.scrollDOM.addEventListener("scroll", () => note.scrolls.push(view.scrollDOM.scrollTop));
	notes.push(note);
	return note;
}

function popoutDocument(): Document {
	const frame = document.body.appendChild(document.createElement("iframe"));
	frame.style.cssText = "position:absolute;left:0;top:0;width:1000px;height:720px;border:0";
	const doc = frame.contentDocument!;
	doc.body.style.margin = "0";
	for (const style of document.querySelectorAll("style")) doc.head.appendChild(style.cloneNode(true));
	const own = doc.defaultView as unknown as { HTMLElement: typeof HTMLElement; Document: typeof Document };
	for (const name of ["createEl", "createDiv", "createSpan", "setText", "empty", "detach", "addClass", "removeClass", "toggleClass", "setCssStyles", "setCssProps"]) {
		Object.defineProperty(own.HTMLElement.prototype, name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)!);
	}
	Object.defineProperty(own.Document.prototype, "win", Object.getOwnPropertyDescriptor(Document.prototype, "win")!);
	return doc;
}

async function setup(kind: "one" | "popout" | "two") {
	const doc = kind === "popout" ? popoutDocument() : document;
	const written = makeNote(doc, "written.md", 0);
	const typed = kind === "two" ? makeNote(doc, "typed.md", 620) : written;
	await frames(6);
	setPenInk(true);
	await frames(2);
	typed.view.focus();
	typed.view.dispatch({ selection: EditorSelection.cursor(BEFORE.length + TABLE.indexOf("alpha") + 5) });
	await settled();
	return { overlay: overlayForPath("written.md") !== null, scrollerTop: written.view.scrollDOM.getBoundingClientRect().top };
}

async function scrollOn() {
	const note = notes[0]!;
	note.view.scrollDOM.scrollTop = AWAY;
	await settled();
	note.scrolls.length = 0;
	return read();
}

function read() {
	const written = notes[0]!;
	const typed = notes[notes.length - 1]!;
	const doc = written.view.dom.ownerDocument;
	const pane = written.view.scrollDOM.getBoundingClientRect();
	return {
		scrollTop: written.view.scrollDOM.scrollTop,
		scrolls: [...written.scrolls],
		tableOnScreen: written.table.el.isConnected && written.table.el.getBoundingClientRect().bottom > pane.top,
		keys: typed.table.open && doc.activeElement === typed.table.open.contentDOM ? "cell" : doc.activeElement === written.view.contentDOM ? "note" : doc.activeElement?.className ?? null,
		opened: typed.table.opened,
		closed: typed.table.closed,
		cell: typed.table.open?.state.doc.toString() ?? null,
		strokes: inlineInk.strokes("written.md").length,
	};
}

function giveNoteTheKeys(): void {
	notes[0]!.view.focus();
}

(window as unknown as { __penNearTable: unknown }).__penNearTable = { setup, scrollOn, settled, read, giveNoteTheKeys };
