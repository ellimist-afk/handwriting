// A word with attached ink cut in one note and pasted in another: word, stroke copies and groups arrive and leave together.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	const { StateField } = await import("@codemirror/state");
	const editorInfoField = StateField.define<unknown>({ create: () => null, update: (value) => value });
	return { ...actual, editorInfoField };
});

import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, undo, undoDepth } from "@codemirror/commands";
import { editorInfoField, type MarkdownFileInfo } from "obsidian";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { instances } from "./InkOverlayRegistry";
import { isOpaqueAttachment, targetAt, type AttachmentRecord } from "./InkAttachments";
import { attachTargetExtension } from "./AttachDecoration";
import { keepWordCut, setTint, wordGroups } from "./AttachSelection";
import { clearInkClipboard, copyInk, pasteInk } from "./InkClipboard";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "./InkHistory";
import { emptyPage, serializePage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const NOTE_A = "word-cut-note-a.md";
const PAGE_A = "word-cut-note-a-id";
const NOTE_B = "word-cut-note-b.md";
const PAGE_B = "word-cut-note-b-id";
/** The notes' paths after a rename. */
const NOTE_A2 = "word-cut-note-a-renamed.md";
const NOTE_B2 = "word-cut-note-b-renamed.md";
const FONT_REF = 16;
/** The font size note B's ink was first drawn at; FONT_REF but in the cell that pastes into a note latched at another. */
let bFontRef = FONT_REF;
const LINE_PX = 24;
const CHAR_PX = 8;
const WORD = "inside";
const noop = (): void => undefined;

const A_TEXT = ["# Note A", "The first line of note A.", "Here the inside word carries a mark.", "Last line of note A."].join("\n");
const B_TEXT = ["# Note B", "Note B starts here and goes on.", "Closing line of note B."].join("\n");
const A_FROM = A_TEXT.indexOf(WORD);
const A_TO = A_FROM + WORD.length;
const A_CUT = A_TEXT.slice(0, A_FROM) + A_TEXT.slice(A_TO);
/** Where the caret sits in note B for the paste, and B's text after it. */
const B_AT = B_TEXT.indexOf("here");
const B_PASTED = B_TEXT.slice(0, B_AT) + WORD + B_TEXT.slice(B_AT);

/** A character's top-left in the fake layout, note px. */
function place(doc: string, pos: number): { x: number; y: number } {
	const start = doc.lastIndexOf("\n", pos - 1) + 1;
	return { x: (pos - start) * CHAR_PX, y: (doc.slice(0, start).split("\n").length - 1) * LINE_PX };
}

const WORD_AT = place(A_TEXT, A_FROM);

function stroke(id: string, x: number, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x, y, pressure: 0.5, t: 0 }, { x: x + 40, y: y + 2, pressure: 0.5, t: 8 }],
		bbox: { x, y, width: 40, height: 2 },
	};
}

/** Note A's group: one stroke under "inside", its ref read where the word is. */
function aGroup(): AttachmentRecord {
	return {
		v: 1, id: "g-word", strokeIds: ["mark"], target: targetAt(A_TEXT, A_FROM, A_TO, "range"), ref: { ...WORD_AT },
		layout: { width: 450, font: FONT_REF }, probe: { id: "mark", x: WORD_AT.x + 4, y: WORD_AT.y + 18 },
	};
}

/** Each note's sidecar as the file holds it. */
function filePage(path: string): PageData {
	const page = emptyPage(path === NOTE_A ? PAGE_A : PAGE_B);
	page.surface = "inline";
	page.fontRefPx = path === NOTE_A ? FONT_REF : bFontRef;
	if (path === NOTE_A) {
		page.strokes.push(stroke("mark", WORD_AT.x + 4, WORD_AT.y + 18), stroke("free-a", 10, 60));
		page.attachments = [aGroup()];
	} else {
		page.strokes.push(stroke("free-b", 10, 30));
	}
	return page;
}

/** A small element tree with a real ancestor walk and class list, so the ownership gate decides for itself. */
class Node {
	readonly classes: Set<string>;
	readonly children: Node[] = [];
	readonly vars = new Map<string, string>();
	readonly classList = {
		add: (...c: string[]) => c.forEach((x) => this.classes.add(x)),
		remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)),
		toggle: (c: string, on?: boolean): boolean => {
			if (on ?? !this.classes.has(c)) this.classes.add(c);
			else this.classes.delete(c);
			return this.classes.has(c);
		},
		contains: (c: string) => this.classes.has(c),
	};
	readonly style = {
		setProperty: (k: string, v: string) => void this.vars.set(k, v),
		removeProperty: (k: string) => void this.vars.delete(k),
	};
	constructor(readonly ownerDocument: Record<string, unknown>, cls: string, readonly parentElement: Node | null = null) {
		this.classes = new Set(cls.split(/\s+/).filter(Boolean));
		parentElement?.children.push(this);
	}
	private matches(sel: string): boolean {
		if (!sel.startsWith(".")) throw new Error(`Node: unsupported selector ${sel}`);
		return sel.slice(1).split(".").every((c) => this.classes.has(c));
	}
	closest(selector: string): Node | null {
		const alts = selector.split(",").map((s) => s.trim());
		for (let n: Node | null = this; n; n = n.parentElement) {
			const cur = n;
			if (alts.some((a) => cur.matches(a))) return cur;
		}
		return null;
	}
	querySelector(selector: string): Node | null {
		for (const c of this.children) {
			if (c.closest(selector) === c) return c;
			const deep = c.querySelector(selector);
			if (deep) return deep;
		}
		return null;
	}
	addEventListener = noop;
	removeEventListener = noop;
	setCssStyles = noop;
}

const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The clipboard a cut fills and a paste reads. */
class Clip {
	private readonly m = new Map<string, string>();
	getData(t: string): string { return this.m.get(t) ?? ""; }
	setData(t: string, v: string): void { this.m.set(t, v); }
	clearData(): void { this.m.clear(); }
}

/** The word edit handlers (cut, paste) as attachTargetExtension installs them on every editor. */
function wordEditHandler(name: "cut" | "paste"): (event: unknown, view: unknown) => boolean {
	const ext = attachTargetExtension() as unknown as { inner?: { domEventHandlers?: Record<string, unknown> } }[];
	return ext[2]?.inner?.domEventHandlers?.[name] as (event: unknown, view: unknown) => boolean;
}

type Saves = Record<string, PageData[]>;

/** Both notes in the store; every save is kept per note. */
async function loadNotes(): Promise<Saves> {
	const written: Saves = { [NOTE_A]: [], [NOTE_B]: [] };
	const pathOf: Record<string, string> = { [PAGE_A]: NOTE_A, [PAGE_B]: NOTE_B };
	const idOf: Record<string, string> = { [NOTE_A]: PAGE_A, [NOTE_B]: PAGE_B };
	inlineInk.attachHost({
		readPageId: (p: string) => idOf[p] ?? null,
		claimId: async (p: string) => ({ pageId: idOf[p]! }),
		loadSidecar: async (id: string): Promise<ParseResult> => ({ data: filePage(pathOf[id]!), recovered: false }),
		scheduleSidecar: (id: string, page: PageData) => void written[pathOf[id]!]!.push(plain(page)),
		scheduleSidecarNow: async (id: string, page: PageData) => void written[pathOf[id]!]!.push(plain(page)),
		notify() {},
	} as never);
	await inlineInk.ensureLoaded(NOTE_A);
	await inlineInk.ensureLoaded(NOTE_B);
	return written;
}

/** The note's sidecar bytes as last saved, or as the file holds them before any save. */
const savedBytes = (w: Saves, path: string): string => serializePage(w[path]!.at(-1) ?? filePage(path));

/** Lets the store's save work that waits on a promise finish. */
async function flush(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

type Overlay = InkOverlayPlugin & Record<string, unknown>;

/** An overlay on an editor of `path` holding `doc`, caret at `caret`; `popup`: a section pop-up, never mounted. */
function editor(path: string, doc: string, caret: number, popup: boolean) {
	const win = {
		setTimeout: () => 0,
		clearTimeout: noop,
		requestAnimationFrame: () => 1,
		cancelAnimationFrame: noop,
		getComputedStyle: () => ({ position: "relative", fontSize: "16px", paddingLeft: "0", paddingRight: "0", getPropertyValue: () => "" }),
		devicePixelRatio: 1,
		matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
		addEventListener: noop,
		removeEventListener: noop,
		navigator: {},
	};
	const docEl: Record<string, unknown> = { defaultView: win, visibilityState: "visible" };
	const body = new Node(docEl, "app-container-body");
	docEl.body = body;
	let host: Node;
	if (popup) {
		const popover = new Node(docEl, "popover hover-popover", body);
		const embed = new Node(docEl, "markdown-embed is-loaded", popover);
		host = new Node(docEl, "markdown-embed-content", embed);
	} else {
		const leaf = new Node(docEl, "workspace-leaf-content", body);
		host = new Node(docEl, "view-content", leaf);
	}
	const pane = new Node(docEl, "markdown-source-view cm-s-obsidian mod-cm6", host);
	const dom = new Node(docEl, "cm-editor", pane);
	const owner = { file: { path }, editor: {} } as unknown as MarkdownFileInfo;
	let cm = EditorState.create({
		doc,
		selection: EditorSelection.cursor(caret),
		extensions: [history(), inkHistorySupport(), editorInfoField.init(() => owner)],
	});
	let built = popup;
	const inert = { field: () => undefined, doc: cm.doc, selection: cm.selection };
	const view: Record<string, unknown> = {
		dom,
		contentDOM: { clientWidth: 450, getBoundingClientRect: () => ({ left: 0, top: 0, width: 450, height: cm.doc.lines * LINE_PX }) },
		scrollDOM: { clientWidth: 450, clientHeight: 300, scrollLeft: 0, scrollTop: 0, addEventListener: noop, removeEventListener: noop },
		get state() { return built ? cm : inert; },
		get viewport() { return { from: 0, to: cm.doc.length }; },
		viewState: { mustMeasureContent: false },
		lineBlockAt: (pos: number) => {
			const n = cm.doc.lineAt(Math.max(0, Math.min(pos, cm.doc.length))).number;
			return { top: (n - 1) * LINE_PX, bottom: n * LINE_PX, from: cm.doc.line(n).from, to: cm.doc.line(n).to, height: LINE_PX };
		},
		coordsAtPos: (pos: number) => {
			const p = place(cm.doc.toString(), pos);
			return { left: p.x, right: p.x, top: p.y, bottom: p.y + LINE_PX };
		},
		defaultCharacterWidth: CHAR_PX,
		defaultLineHeight: LINE_PX,
		documentTop: 0,
		scaleX: 1,
		scaleY: 1,
		inView: true,
		hasFocus: false,
		requestMeasure: noop,
	};
	const ov = new InkOverlayPlugin(view as never) as unknown as Overlay;
	built = true;
	const container = { remove: noop, getBoundingClientRect: () => ({ left: 0, top: 0, right: 450, bottom: 600, width: 450, height: 600 }) };
	if (!popup) Object.assign(ov, { container, refFontPx: FONT_REF, scheduleRepaint: noop, redrawSelectionUI: noop });
	ov.lineAnchors.follow.setList(inlineInk.attachments(path));
	const call = (name: string, ...a: unknown[]): unknown => (ov[name] as (...x: unknown[]) => unknown).apply(ov, a);
	view.dispatch = (input: Transaction | TransactionSpec) => {
		const startState = cm;
		const tr = input instanceof Transaction ? input : cm.update(input);
		cm = tr.state;
		if (popup) {
			ov.update({
				view, state: cm, startState, transactions: [tr], changes: tr.changes, docChanged: tr.docChanged,
				selectionSet: tr.selection !== undefined, focusChanged: false, viewportChanged: false, geometryChanged: false, heightChanged: false,
			} as never);
			return;
		}
		// The ink half of updateInner, step for step.
		if (tr.annotation(inkApplied)) return;
		const ops = tr.effects.filter((e) => e.is(inkEffect)).map((e) => e.value as InkOp);
		if (ops.length > 1) {
			call("endLiveGestureForHistory");
			if (!ops.every((op) => call("inkOpStands", op, tr.docChanged))) return;
		}
		for (const op of ops) call("applyInkOp", op, tr.docChanged);
	};
	const dispatch = view.dispatch as (s: Transaction | TransactionSpec) => void;
	return { ov, view, path, dispatch, state: () => cm };
}

type Editor = ReturnType<typeof editor>;

/** A mouse press into the editor, as the overlay's pointerdown and mousedown handlers see it. */
function press(e: Editor, clicks: number): void {
	e.ov.handleEditorPointerDown({ pointerType: "mouse" } as never);
	e.ov.handleEditorMouseDown({ detail: clicks } as never);
}

/** A click at `caret`, then a paste of `clip` through the word edit handler, or the editor's own text paste. */
function pasteAt(e: Editor, caret: number, clip: Clip): boolean {
	e.dispatch({ selection: EditorSelection.cursor(caret) });
	press(e, 1);
	const took = wordEditHandler("paste")({ clipboardData: clip, preventDefault: noop }, e.view);
	if (!took) {
		const { from, to } = e.state().selection.main;
		e.dispatch({ changes: { from, to, insert: clip.getData("text/plain") }, userEvent: "input.paste" });
	}
	return took;
}

/** One undo in the editor. */
const undoIn = (e: Editor): boolean => undo({ state: e.state(), dispatch: e.dispatch } as never);

const groups = (path: string) => inlineInk.attachments(path).filter((a): a is AttachmentRecord => !isOpaqueAttachment(a));
const strokeIds = (path: string) => inlineInk.strokes(path).map((s) => s.id);
const strokeOf = (path: string, id: string) => inlineInk.strokes(path).find((s) => s.id === id);

/** Where the group's first stroke shows against the character at `pos`, read by the follow's measure; null while pending. */
function shownOnWord(e: Editor, id: string, pos: number): { x: number; y: number } | null {
	const f = e.ov.lineAnchors.follow, refAt = (p: number) => e.ov.followRefAt(p);
	f.setList(inlineInk.attachments(e.path));
	f.measure({ inView: () => true, refAt, blockTop: (p) => (e.view.lineBlockAt as (q: number) => { top: number })(p).top }, Infinity);
	const off = f.groupOffset(id), rec = groups(e.path).find((a) => a.id === id), word = refAt(pos);
	const s = rec ? strokeOf(e.path, rec.strokeIds[0]!) : undefined;
	return off && s && word ? { x: s.bbox.x + off.dx - word.x, y: s.bbox.y + off.dy - word.y } : null;
}

/** Note A's pane double-clicks the word and cuts it. */
async function cutInA() {
	const a = editor(NOTE_A, A_TEXT, A_FROM, false);
	const before = shownOnWord(a, "g-word", A_FROM);
	press(a, 2);
	a.dispatch({ selection: EditorSelection.single(A_FROM, A_TO) });
	setTint(a.ov, { path: NOTE_A, from: A_FROM, to: A_TO, ids: wordGroups(inlineInk.attachments(NOTE_A), A_FROM, A_TO, () => true) });
	const clip = new Clip();
	const cut = wordEditHandler("cut")({ clipboardData: clip, preventDefault: noop }, a.view);
	await flush();
	expect([cut, a.state().doc.toString() === A_CUT, strokeIds(NOTE_A), groups(NOTE_A).length], "premise: the cut took the word, its stroke and its group out of note A").toEqual([true, true, ["free-a"], 0]);
	return { a, clip, before };
}

const near = (p: { x: number; y: number } | null, q: { x: number; y: number } | null): boolean =>
	!!p && !!q && Math.abs(p.x - q.x) <= 1 && Math.abs(p.y - q.y) <= 1;

describe("a word with attached ink cut in one note and pasted in another", () => {
	afterEach(() => {
		for (const p of [...instances]) {
			const named = (p as unknown as { filePath?(): string | null }).filePath?.();
			if (named && [NOTE_A, NOTE_B, NOTE_A2, NOTE_B2].includes(named)) instances.delete(p);
		}
		for (const path of [NOTE_A, NOTE_B, NOTE_A2, NOTE_B2]) inlineInk.handleDelete(path);
		keepWordCut(null);
		clearInkClipboard();
		bFontRef = FONT_REF;
		vi.restoreAllMocks();
	});

	it("the word, copies of its strokes and its groups arrive in one undo step, on the pasted word; undo takes all three out", async () => {
		const written = await loadNotes();
		const bFile = savedBytes(written, NOTE_B);
		const { clip, before } = await cutInA();
		expect(before, "premise: in note A the stroke shows under its word as read").toEqual({ x: 4, y: 18 });
		const b = editor(NOTE_B, B_TEXT, B_AT, false);
		const took = pasteAt(b, B_AT, clip);
		await flush();
		const added = inlineInk.strokes(NOTE_B).filter((s) => s.id !== "free-b");
		const got = groups(NOTE_B);
		const at = got[0] ? shownOnWord(b, got[0].id, B_AT) : null;
		console.log("[word-cut-note arrive] " + JSON.stringify({
			took, doc: b.state().doc.toString() === B_PASTED, strokes: strokeIds(NOTE_B), groups: got.map((a) => [a.id, a.target.from, a.target.to, a.strokeIds]),
			depth: undoDepth(b.state()), before, at, saves: written[NOTE_B]!.length,
		}));
		expect([took, b.state().doc.toString() === B_PASTED, added.length, got.length], "the paste in note B took the word, one stroke copy and one group").toEqual([true, true, 1, 1]);
		const copy = added[0]!, mark = stroke("mark", WORD_AT.x + 4, WORD_AT.y + 18);
		expect([copy.id !== "mark", plain(copy.points)], "the stroke is a copy of the cut one, under a new id").toEqual([true, plain(mark.points)]);
		expect(got.map((a) => [a.target.from, a.target.to, B_PASTED.slice(a.target.from, a.target.to), a.strokeIds]), "the group sits on the pasted word, holding the copy").toEqual([[B_AT, B_AT + WORD.length, WORD, [copy.id]]]);
		expect(undoDepth(b.state()), "word, stroke and group came in one undo step").toBe(1);
		expect(near(at, before), `the group shows on the pasted word as on the cut word, within 1 css px: ${JSON.stringify({ at, before })}`).toBe(true);
		expect(savedBytes(written, NOTE_B) !== bFile, "note B saved the paste").toBe(true);
		expect(undoIn(b), "the undo in note B took a step").toBe(true);
		await flush();
		expect([b.state().doc.toString() === B_TEXT, strokeIds(NOTE_B), groups(NOTE_B).length, undoDepth(b.state())], "one undo took the word, the stroke and the group out of note B").toEqual([true, ["free-b"], 0, 0]);
		expect(savedBytes(written, NOTE_B), "note B's saved ink after the undo is byte the same as before the paste").toBe(bFile);
	});

	it("into a note whose ink was first drawn at another font size (16 px to 24 px): the ink keeps its size on screen and its place on the word", async () => {
		bFontRef = 24;
		const written = await loadNotes();
		const bFile = savedBytes(written, NOTE_B);
		expect([inlineInk.fontRefPx(NOTE_A), inlineInk.fontRefPx(NOTE_B)], "premise: note A's ink is held at 16 px, note B's at 24 px").toEqual([FONT_REF, 24]);
		const { clip } = await cutInA();
		const b = editor(NOTE_B, B_TEXT, B_AT, false);
		Object.assign(b.ov, { refFontPx: bFontRef });
		const took = pasteAt(b, B_AT, clip);
		await flush();
		const added = inlineInk.strokes(NOTE_B).filter((s) => s.id !== "free-b");
		const got = groups(NOTE_B);
		expect([took, b.state().doc.toString() === B_PASTED, added.length, got.length, undoDepth(b.state())], "premise: the paste took the word, one stroke copy and one group, in one step").toEqual([true, true, 1, 1, 1]);
		const copy = added[0]!, rec = got[0]!, mark = stroke("mark", WORD_AT.x + 4, WORD_AT.y + 18), cutGroup = aGroup();
		// Both notes shown at the same editor font size, 16 px: one note px is 16 / the size the note's ink is held at.
		const screenA = 16 / FONT_REF, screenB = 16 / bFontRef;
		const fromWord = (p: { x: number; y: number }, ref: { x: number; y: number }, s: number) => ({ x: (p.x - ref.x) * s, y: (p.y - ref.y) * s });
		const before = { width: mark.width * screenA, long: mark.bbox.width * screenA, at: fromWord(mark.points[0]!, cutGroup.ref, screenA) };
		const after = { width: copy.width * screenB, long: copy.bbox.width * screenB, at: fromWord(copy.points[0]!, rec.ref, screenB) };
		console.log("[word-cut-note other size] " + JSON.stringify({ before, after, ref: rec.ref, probe: rec.probe, first: copy.points[0] }));
		const sameSize = Math.abs(after.width - before.width) <= 1 && Math.abs(after.long - before.long) <= 1;
		expect(sameSize && near(after.at, before.at), `the pasted ink is the size on screen it was before the cut, at the same offset from its word, within 1 px: ${JSON.stringify({ before, after })}`).toBe(true);
		const shape = (s: InkStroke) => plain({ points: s.points, width: s.width, bbox: s.bbox });
		const inkPaste = pasteInk(NOTE_B, inlineInk.fontRefPx(NOTE_B))[0]!;
		expect(shape(copy), "the stroke is the ink paste's own copy of the cut ink into note B").toEqual(shape(inkPaste));
		expect([rec.probe.id === copy.id, rec.probe.x, rec.probe.y], "the group's probe is its stroke's first point").toEqual([true, copy.points[0]!.x, copy.points[0]!.y]);
		expect(undoIn(b), "the undo in note B took a step").toBe(true);
		await flush();
		expect([b.state().doc.toString() === B_TEXT, strokeIds(NOTE_B), groups(NOTE_B).length, savedBytes(written, NOTE_B) === bFile], "one undo took the word, the stroke and the group out of note B, back to its bytes").toEqual([true, ["free-b"], 0, true]);
	});

	it("into a note whose ink was first drawn at another font size (16 px to 24 px): the follow shows the pasted ink on its word where it showed on the cut word", async () => {
		bFontRef = 24;
		await loadNotes();
		const { clip, before } = await cutInA();
		expect(before, "premise: in note A the stroke shows under its word as read").toEqual({ x: 4, y: 18 });
		const b = editor(NOTE_B, B_TEXT, B_AT, false);
		Object.assign(b.ov, { refFontPx: bFontRef });
		const took = pasteAt(b, B_AT, clip);
		await flush();
		const got = groups(NOTE_B);
		expect([took, b.state().doc.toString() === B_PASTED, got.length, inlineInk.fontRefPx(NOTE_B)], "premise: the paste took the word and one group into note B, whose ink is held at 24 px").toEqual([true, true, 1, 24]);
		// Both notes shown at the same editor font size, 16 px: one note px is 16 / the size the note's ink is held at.
		const toEditor = (p: { x: number; y: number } | null, s: number) => (p ? { x: p.x * s, y: p.y * s } : null);
		const was = toEditor(before, 16 / FONT_REF), shown = toEditor(shownOnWord(b, got[0]!.id, B_AT), 16 / bFontRef);
		console.log("[word-cut-note other size follow] " + JSON.stringify({ before, was, shown, ref: got[0]!.ref }));
		expect(near(shown, was), `the follow shows the pasted ink against its word where it showed before the cut, within 1 editor px: ${JSON.stringify({ was, shown })}`).toBe(true);
	});

	it("note A is not written at the paste; its saved ink after the cut's undo is byte the same as before the cut", async () => {
		const written = await loadNotes();
		const aFile = savedBytes(written, NOTE_A);
		const { a, clip } = await cutInA();
		const aSaves = written[NOTE_A]!.length, aAfterCut = savedBytes(written, NOTE_A);
		expect([aSaves > 0, aAfterCut !== aFile], "premise: the cut saved note A without the word's ink").toEqual([true, true]);
		const b = editor(NOTE_B, B_TEXT, B_AT, false);
		pasteAt(b, B_AT, clip);
		await flush();
		expect([written[NOTE_A]!.length, savedBytes(written, NOTE_A) === aAfterCut, strokeIds(NOTE_A), groups(NOTE_A).length], "the paste in note B did not write note A").toEqual([aSaves, true, ["free-a"], 0]);
		expect(undoIn(a), "the cut's undo in note A took a step").toBe(true);
		await flush();
		expect([a.state().doc.toString() === A_TEXT, strokeIds(NOTE_A).sort(), groups(NOTE_A).map((r) => r.id)], "the cut's undo put the word, its stroke and its group back in note A").toEqual([true, ["free-a", "mark"], ["g-word"]]);
		expect(savedBytes(written, NOTE_A), "note A's saved ink after the cut's undo is byte the same as before the cut").toBe(aFile);
	});

	it("kept: the same-note paste brings the word, a copy of its stroke and its group back on the pasted word", async () => {
		await loadNotes();
		const { a, clip, before } = await cutInA();
		const at0 = A_CUT.indexOf("Last");
		const took = pasteAt(a, at0, clip);
		await flush();
		const added = inlineInk.strokes(NOTE_A).filter((s) => s.id !== "free-a");
		const got = groups(NOTE_A), doc = a.state().doc.toString();
		const at = got[0] ? shownOnWord(a, got[0].id, at0) : null;
		expect([took, doc === A_CUT.slice(0, at0) + WORD + A_CUT.slice(at0), added.length], "the paste in note A took the word and one stroke copy").toEqual([true, true, 1]);
		expect(got.map((r) => [r.target.from, r.target.to, doc.slice(r.target.from, r.target.to), r.strokeIds]), "the group sits on the pasted word").toEqual([[at0, at0 + WORD.length, WORD, [added[0]!.id]]]);
		expect(near(at, before), `the group shows on the pasted word as on the cut word, within 1 css px: ${JSON.stringify({ at, before })}`).toBe(true);
	});

	it("kept: a replaced clipboard pastes the text only in the other note", async () => {
		const written = await loadNotes();
		const { clip } = await cutInA();
		const b = editor(NOTE_B, B_TEXT, B_AT, false);
		const bSaves = written[NOTE_B]!.length;
		const other = new Clip();
		other.setData("text/plain", WORD);
		const tookOther = pasteAt(b, B_AT, other);
		await flush();
		expect([tookOther, b.state().doc.toString() === B_PASTED, strokeIds(NOTE_B), groups(NOTE_B).length, written[NOTE_B]!.length], "the same word copied from elsewhere arrives as text only").toEqual([false, true, ["free-b"], 0, bSaves]);
		copyInk([strokeOf(NOTE_B, "free-b")!], NOTE_B, FONT_REF);
		const tookStale = pasteAt(b, 0, clip);
		await flush();
		expect([tookStale, b.state().doc.toString().startsWith(WORD), strokeIds(NOTE_B), groups(NOTE_B).length, written[NOTE_B]!.length], "after a later ink copy, the cut's clipboard arrives as text only").toEqual([false, true, ["free-b"], 0, bSaves]);
	});

	it("kept: an editor that takes no word edits (a pop-up of the other note, never mounted) pastes the text only", async () => {
		const written = await loadNotes();
		const { clip } = await cutInA();
		const pop = editor(NOTE_B, B_TEXT, B_AT, true);
		expect(pop.ov.container, "premise: the pop-up's overlay never mounted").toBe(null);
		const bSaves = written[NOTE_B]!.length;
		const took = pasteAt(pop, B_AT, clip);
		await flush();
		expect([took, pop.state().doc.toString() === B_PASTED, strokeIds(NOTE_B), groups(NOTE_B).length, written[NOTE_B]!.length], "the pop-up took the word as text only").toEqual([false, true, ["free-b"], 0, bSaves]);
	});

	it("kept: a second paste in a note brings the text only while that note holds the first paste's ink, after a paste in note A between", async () => {
		await loadNotes();
		const { a, clip } = await cutInA();
		const b = editor(NOTE_B, B_TEXT, B_AT, false);
		pasteAt(b, B_AT, clip);
		await flush();
		const afterFirst = { strokes: strokeIds(NOTE_B), groups: groups(NOTE_B).map((r) => r.id) };
		const tookA = pasteAt(a, A_FROM, clip);
		await flush();
		expect([tookA, groups(NOTE_A).length], "premise: the paste back in note A brought its group").toEqual([true, 1]);
		const tookAgain = pasteAt(b, 0, clip);
		await flush();
		expect([tookAgain, b.state().doc.toString().startsWith(WORD), { strokes: strokeIds(NOTE_B), groups: groups(NOTE_B).map((r) => r.id) }], "the second paste in note B added no stroke and no group").toEqual([false, true, afterFirst]);
	});

	it("kept: after note B is renamed, a second paste there brings the text only while it holds the first paste's ink", async () => {
		await loadNotes();
		const { clip } = await cutInA();
		const b = editor(NOTE_B, B_TEXT, B_AT, false);
		const tookFirst = pasteAt(b, B_AT, clip);
		await flush();
		const afterFirst = { strokes: strokeIds(NOTE_B), groups: groups(NOTE_B).map((r) => r.id) };
		inlineInk.handleRename(NOTE_B, NOTE_B2);
		const renamed = { strokes: strokeIds(NOTE_B2), groups: groups(NOTE_B2).map((r) => r.id) };
		expect([tookFirst, afterFirst.groups.length, renamed], "premise: the first paste brought the ink and the rename carried it").toEqual([true, 1, afterFirst]);
		const b2 = editor(NOTE_B2, b.state().doc.toString(), 0, false);
		const took = pasteAt(b2, 0, clip);
		await flush();
		expect([took, b2.state().doc.toString().startsWith(WORD), { strokes: strokeIds(NOTE_B2), groups: groups(NOTE_B2).map((r) => r.id) }], "the second paste in the renamed note B added no stroke and no group").toEqual([false, true, afterFirst]);
	});

	it("kept: after a same-note paste and a rename of note A, a second paste there brings the text only", async () => {
		await loadNotes();
		const { a, clip } = await cutInA();
		const tookFirst = pasteAt(a, A_FROM, clip);
		await flush();
		const afterFirst = { strokes: strokeIds(NOTE_A), groups: groups(NOTE_A).map((r) => r.id) };
		inlineInk.handleRename(NOTE_A, NOTE_A2);
		const renamed = { strokes: strokeIds(NOTE_A2), groups: groups(NOTE_A2).map((r) => r.id) };
		expect([tookFirst, afterFirst.groups.length, renamed], "premise: the same-note paste brought the ink and the rename carried it").toEqual([true, 1, afterFirst]);
		const a2 = editor(NOTE_A2, a.state().doc.toString(), 0, false);
		const took = pasteAt(a2, 0, clip);
		await flush();
		expect([took, a2.state().doc.toString().startsWith(WORD), { strokes: strokeIds(NOTE_A2), groups: groups(NOTE_A2).map((r) => r.id) }], "the second paste in the renamed note A added no stroke and no group").toEqual([false, true, afterFirst]);
	});

	it("kept: note B renamed, then note A renamed to B's old name takes a paste; the renamed note B still brings the text only", async () => {
		await loadNotes();
		const { a, clip } = await cutInA();
		const b = editor(NOTE_B, B_TEXT, B_AT, false);
		pasteAt(b, B_AT, clip);
		await flush();
		const afterFirst = { strokes: strokeIds(NOTE_B), groups: groups(NOTE_B).map((r) => r.id) };
		inlineInk.handleRename(NOTE_B, NOTE_B2);
		inlineInk.handleRename(NOTE_A, NOTE_B);
		const moved = editor(NOTE_B, a.state().doc.toString(), 0, false);
		const tookA = pasteAt(moved, 0, clip);
		await flush();
		const inA = groups(NOTE_B);
		expect([afterFirst.groups.length, tookA, inA.length, inA.some((r) => afterFirst.groups.includes(r.id))], "premise: note A, under B's old name, took the ink as a new copy").toEqual([1, true, 1, false]);
		const b2 = editor(NOTE_B2, b.state().doc.toString(), 0, false);
		const took = pasteAt(b2, 0, clip);
		await flush();
		expect([took, b2.state().doc.toString().startsWith(WORD), { strokes: strokeIds(NOTE_B2), groups: groups(NOTE_B2).map((r) => r.id) }], "the paste in the renamed note B added no stroke and no group").toEqual([false, true, afterFirst]);
	});
});
