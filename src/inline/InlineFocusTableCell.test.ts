import { afterEach, describe, expect, it, vi } from "vitest";
import { focusClaimedPenEditor } from "./InlineFocus";

class El extends EventTarget {
	private readonly attrs = new Map<string, string>();
	constructor(readonly ownerDocument: Doc, private readonly parent: El | null, private readonly cls: string) {
		super();
	}
	child(cls: string): El {
		return new El(this.ownerDocument, this, cls);
	}
	matches(sel: string): boolean {
		const parts = sel.split(" ");
		if (!this.cls.split(" ").includes(parts.pop()!.slice(1))) return false;
		return parts.length === 0 || this.parent?.closest(parts.join(" ")) != null;
	}
	closest(sel: string): El | null {
		return this.matches(sel) ? this : this.parent?.closest(sel) ?? null;
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	removeAttribute(k: string): void {
		this.attrs.delete(k);
	}
}

class Doc {
	readonly body = new El(this, null, "body");
	activeElement: El = this.body;
}

function editor(place: El) {
	const dom = place.child("markdown-source-view cm-s-obsidian").child("cm-editor");
	const contentDOM = dom.child("cm-scroller").child("cm-sizer").child("cm-contentContainer").child("cm-content cm-lineWrapping");
	const doc = place.ownerDocument;
	const focus = vi.fn(() => {
		doc.activeElement.dispatchEvent(new Event("blur"));
		doc.activeElement = contentDOM;
	});
	const view = {
		dom,
		contentDOM,
		focus,
		get hasFocus() {
			return doc.activeElement === contentDOM;
		},
	};
	return { ...view, view: view as never, sizer: dom.child("cm-scroller").child("cm-sizer") };
}
type Editor = ReturnType<typeof editor>;

function cellOf(e: Editor) {
	const wrapper = e.contentDOM.child("cm-embed-block cm-table-widget markdown-rendered").child("table-wrapper").child("table-editor").child("table-cell-wrapper");
	return { wrapper, text: wrapper.child("cm-s-obsidian mod-cm6").child("cm-editor").child("cm-scroller").child("cm-content cm-lineWrapping") };
}

const pane = (doc: Doc): El => doc.body.child("workspace-leaf-content");

afterEach(() => vi.unstubAllGlobals());

describe("the pen lands on a note while a table cell of that same note has the keys", () => {
	it("the cell keeps them", () => {
		const doc = new Doc();
		const note = editor(pane(doc));
		doc.activeElement = cellOf(note).text;
		const cell = doc.activeElement;
		for (let stroke = 0; stroke < 3; stroke++) focusClaimedPenEditor(note.view);
		expect(note.focus).not.toHaveBeenCalled();
		expect(doc.activeElement).toBe(cell);
	});

	it("in a window of its own too: that window's keys count, not the main window's", () => {
		const main = new Doc(), popout = new Doc();
		vi.stubGlobal("document", main);
		main.activeElement = main.body.child("clickable-icon");
		const note = editor(pane(popout));
		popout.activeElement = cellOf(note).text;
		focusClaimedPenEditor(note.view);
		expect(note.focus).not.toHaveBeenCalled();
	});

	it("the keyboard hold still goes on the note's text, and a mouse or a finger in the note takes it off", () => {
		const doc = new Doc();
		const note = editor(pane(doc));
		note.contentDOM.setAttribute("inputmode", "text");
		const cell = doc.activeElement = cellOf(note).text;
		focusClaimedPenEditor(note.view);
		expect(note.contentDOM.getAttribute("inputmode")).toBe("none");
		expect(cell.getAttribute("inputmode"), "the cell's own keyboard setting").toBeNull();
		note.dom.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerType: "mouse" }));
		expect(note.contentDOM.getAttribute("inputmode")).toBe("text");
	});
});

describe("everywhere else the pen brings the keys to the note it writes on", () => {
	const places: Record<string, (note: Editor, doc: Doc) => El> = {
		nowhere: (_, doc) => doc.body,
		"a button outside the note": (_, doc) => doc.body.child("clickable-icon"),
		"the note's title": (note) => note.sizer.child("inline-title"),
		"the note's properties": (note) => note.sizer.child("metadata-container").child("metadata-property").child("metadata-input-longtext"),
		"the search box": (_, doc) => doc.body.child("workspace-leaf-content").child("search-input-container").child("search-input"),
		"the text of a note in another pane": (_, doc) => editor(pane(doc)).contentDOM,
		"a table cell of a note in another pane": (_, doc) => cellOf(editor(pane(doc))).text,
		"a card of a board": (_, doc) => editor(pane(doc).child("canvas-node").child("canvas-node-content")).contentDOM,
		"a table cell in a card of a board": (_, doc) => cellOf(editor(pane(doc).child("canvas-node").child("canvas-node-content"))).text,
		"a note embedded in this one": (note) => editor(note.contentDOM.child("cm-embed-block").child("markdown-embed")).contentDOM,
		"a table cell of a note embedded in this one": (note) => cellOf(editor(note.contentDOM.child("cm-embed-block").child("markdown-embed"))).text,
		"a button in this note's text": (note) => note.contentDOM.child("cm-embed-block").child("edit-block-button"),
		"a button in a table cell nobody types in": (note) => cellOf(note).wrapper.child("a-button"),
	};
	for (const [name, place] of Object.entries(places)) {
		it(`the keys are in: ${name}`, () => {
			const doc = new Doc();
			const note = editor(pane(doc));
			note.contentDOM.setAttribute("inputmode", "text");
			doc.activeElement = place(note, doc);
			focusClaimedPenEditor(note.view);
			expect(note.focus).toHaveBeenCalledOnce();
			expect(doc.activeElement).toBe(note.contentDOM);
			expect(note.contentDOM.getAttribute("inputmode"), "the keyboard hold for this focus").toBe("none");
			note.contentDOM.dispatchEvent(new Event("blur"));
			expect(note.contentDOM.getAttribute("inputmode"), "the hold after a blur").toBe("text");
			focusClaimedPenEditor(note.view);
			expect(note.focus, "the note already has them").toHaveBeenCalledOnce();
		});
	}

	it("the keys are in a table cell of a note in a window of its own, the pen writes in the main window", () => {
		const main = new Doc(), popout = new Doc();
		const note = editor(pane(main));
		popout.activeElement = cellOf(editor(pane(popout))).text;
		vi.stubGlobal("document", popout);
		focusClaimedPenEditor(note.view);
		expect(note.focus).toHaveBeenCalledOnce();
	});

	it("the pen writes in a card of a board, the keys are in a table cell of a note beside it", () => {
		const doc = new Doc();
		const card = editor(pane(doc).child("canvas-node").child("canvas-node-content"));
		doc.activeElement = cellOf(editor(pane(doc))).text;
		focusClaimedPenEditor(card.view);
		expect(card.focus).toHaveBeenCalledOnce();
	});

	it("a phone or tablet: no keys asked for, no hold placed, wherever the keys are", () => {
		for (const [name, place] of [...Object.entries(places), ["this note's own cell", (note: Editor) => cellOf(note).text] as const]) {
			const doc = new Doc();
			const note = editor(pane(doc));
			doc.activeElement = place(note, doc);
			focusClaimedPenEditor(note.view, true);
			expect(note.focus, name).not.toHaveBeenCalled();
			expect(note.contentDOM.getAttribute("inputmode"), name).toBeNull();
		}
	});
});
