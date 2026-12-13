/**
 * A word with attached ink cut in note A, then pasted in note B's pane that has had no mouse-down since its overlay was
 * made. The word edit handlers reach the overlay the pane holds at the event, so the cut's own clipboard brings the word,
 * a copy of its stroke and its group in one undo step; a second paste there brings the text only.
 *
 * Premises: note A's pane was double-clicked and its cut took the word, its stroke and its group; note B's pane counts no
 * mouse-down since its overlay was made.
 * Arms: the paste in the pane never clicked; a second paste there; the pane's overlay replaced after a mouse-down.
 * Red when the paste brings the text without the stroke copy and the group, or reaches an overlay the pane no longer holds.
 * Controls: a paste after a mouse-down; cut, Backspace and Delete on a tinted word; another clipboard's paste is the
 * editor's own text paste.
 *
 * Real: InkOverlayPlugin by its real constructor and its destroy, handleEditorPointerDown and handleEditorMouseDown, the
 * word edit handlers attachTargetExtension installs (keydown, cut, paste), deleteTintedWord, cutTintedWord, pasteCutWord,
 * applyInkOp, the store and its save, real CodeMirror states and history.
 * Mirrored (as WordCutOtherNote.test.ts): the element tree and fake view; the double-click's tint as pickTint gives it; the
 * pane's mount (a container set after an inert construction) and the ink half of its update; the editor's own text paste
 * and text delete when no handler takes the event.
 */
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
import { clearInkClipboard } from "./InkClipboard";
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

const NOTE_A = "word-paste-noclick-a.md";
const PAGE_A = "word-paste-noclick-a-id";
const NOTE_B = "word-paste-noclick-b.md";
const PAGE_B = "word-paste-noclick-b-id";
const FONT_REF = 16;
const LINE_PX = 24;
const CHAR_PX = 8;
const WORD = "echo";
const noop = (): void => undefined;

const A_TEXT = ["# Note A", "The first line of note A.", "Here the echo word carries a mark.", "Last line of note A."].join("\n");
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

/** Note A's group: one stroke under "echo", its ref read where the word is. */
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
	page.fontRefPx = FONT_REF;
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

/** The word edit handlers (keydown, cut, paste) as attachTargetExtension installs them on every editor. */
function wordEditHandler(name: "keydown" | "cut" | "paste"): (event: unknown, view: unknown) => boolean {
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

/**
 * A note pane of `path` holding `doc`, caret at `caret`: its overlay built inert, a container set after, its update the
 * ink half of updateInner. `rebuild` destroys the overlay and makes a new one on the same view, as CodeMirror replaces a
 * plugin. `presses` counts the mouse-downs since the overlay now held was made.
 */
function editor(path: string, doc: string, caret: number) {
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
	const leaf = new Node(docEl, "workspace-leaf-content", body);
	const host = new Node(docEl, "view-content", leaf);
	const pane = new Node(docEl, "markdown-source-view cm-s-obsidian mod-cm6", host);
	const dom = new Node(docEl, "cm-editor", pane);
	const owner = { file: { path }, editor: {} } as unknown as MarkdownFileInfo;
	let cm = EditorState.create({
		doc,
		selection: EditorSelection.cursor(caret),
		extensions: [history(), inkHistorySupport(), editorInfoField.init(() => owner)],
	});
	let built = false;
	const inert = () => ({ field: () => undefined, doc: cm.doc, selection: cm.selection });
	// The class lists and style setters the overlay's destroy reads on the scroller and the content.
	const classList = { add: noop, remove: noop, contains: () => false, toggle: () => false };
	const view: Record<string, unknown> = {
		dom,
		contentDOM: { clientWidth: 450, classList, setCssStyles: noop, getBoundingClientRect: () => ({ left: 0, top: 0, width: 450, height: cm.doc.lines * LINE_PX }) },
		scrollDOM: { clientWidth: 450, clientHeight: 300, scrollLeft: 0, scrollTop: 0, classList, setCssStyles: noop, addEventListener: noop, removeEventListener: noop },
		get state() { return built ? cm : inert(); },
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
	const build = (): Overlay => {
		built = false;
		const ov = new InkOverlayPlugin(view as never) as unknown as Overlay;
		built = true;
		const container = { remove: noop, getBoundingClientRect: () => ({ left: 0, top: 0, right: 450, bottom: 600, width: 450, height: 600 }) };
		Object.assign(ov, { container, refFontPx: FONT_REF, scheduleRepaint: noop, redrawSelectionUI: noop });
		ov.lineAnchors.follow.setList(inlineInk.attachments(path));
		return ov;
	};
	const e = {
		ov: build(), view, path, presses: 0,
		state: () => cm,
		dispatch: (input: Transaction | TransactionSpec): void => {
			const tr = input instanceof Transaction ? input : cm.update(input);
			cm = tr.state;
			// The ink half of updateInner, step for step, on the overlay the pane holds now.
			if (tr.annotation(inkApplied)) return;
			const call = (name: string, ...a: unknown[]): unknown => (e.ov[name] as (...x: unknown[]) => unknown).apply(e.ov, a);
			const ops = tr.effects.filter((x) => x.is(inkEffect)).map((x) => x.value as InkOp);
			if (ops.length > 1) {
				call("endLiveGestureForHistory");
				if (!ops.every((op) => call("inkOpStands", op, tr.docChanged))) return;
			}
			for (const op of ops) call("applyInkOp", op, tr.docChanged);
		},
		rebuild(): Overlay {
			(e.ov as unknown as { destroy(): void }).destroy();
			e.ov = build();
			e.presses = 0;
			return e.ov;
		},
	};
	view.dispatch = e.dispatch;
	return e;
}

type Editor = ReturnType<typeof editor>;

/** A mouse press into the editor, as the overlay's pointerdown and mousedown handlers see it. */
function press(e: Editor, clicks: number): void {
	e.ov.handleEditorPointerDown({ pointerType: "mouse" } as never);
	e.ov.handleEditorMouseDown({ detail: clicks } as never);
	e.presses++;
}

/** A paste of `clip` through the word edit handler at the caret, or the editor's own text paste when it does not take it. */
function paste(e: Editor, clip: Clip): boolean {
	const took = wordEditHandler("paste")({ clipboardData: clip, preventDefault: noop }, e.view);
	if (!took) {
		const { from, to } = e.state().selection.main;
		e.dispatch({ changes: { from, to, insert: clip.getData("text/plain") }, userEvent: "input.paste" });
	}
	return took;
}

/** Backspace or Delete through the word edit handler, or the editor's own one-character delete when it does not take it. */
function key(e: Editor, name: "Backspace" | "Delete"): boolean {
	const ev = { key: name, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: noop };
	const took = wordEditHandler("keydown")(ev, e.view);
	if (!took) {
		const { from, to } = e.state().selection.main;
		const span = from !== to ? { from, to } : name === "Backspace" ? { from: Math.max(0, from - 1), to } : { from, to: Math.min(e.state().doc.length, to + 1) };
		e.dispatch({ changes: span, userEvent: name === "Backspace" ? "delete.backward" : "delete.forward" });
	}
	return took;
}

/** One undo in the editor. */
const undoIn = (e: Editor): boolean => undo({ state: e.state(), dispatch: e.dispatch } as never);

const groups = (path: string) => inlineInk.attachments(path).filter((a): a is AttachmentRecord => !isOpaqueAttachment(a));
const strokeIds = (path: string) => inlineInk.strokes(path).map((s) => s.id);

/** Note A's pane double-clicks the word and tints it, as pickTint gives it. */
function tintInA(): Editor {
	const a = editor(NOTE_A, A_TEXT, A_FROM);
	press(a, 2);
	a.dispatch({ selection: EditorSelection.single(A_FROM, A_TO) });
	setTint(a.ov, { path: NOTE_A, from: A_FROM, to: A_TO, ids: wordGroups(inlineInk.attachments(NOTE_A), A_FROM, A_TO, () => true) });
	return a;
}

/** Note A's pane double-clicks the word and cuts it. */
async function cutInA() {
	const a = tintInA();
	const clip = new Clip();
	const cut = wordEditHandler("cut")({ clipboardData: clip, preventDefault: noop }, a.view);
	await flush();
	expect([cut, a.state().doc.toString() === A_CUT, strokeIds(NOTE_A), groups(NOTE_A).length], "premise: the cut took the word, its stroke and its group out of note A").toEqual([true, true, ["free-a"], 0]);
	return { a, clip };
}

/** What note B holds: its text is the pasted one, the stroke copies, the groups with where they sit and what they hold. */
function bNow(b: Editor) {
	const doc = b.state().doc.toString();
	const copies = strokeIds(NOTE_B).filter((id) => id !== "free-b");
	const got = groups(NOTE_B).map((r) => [r.target.from, r.target.to, doc.slice(r.target.from, r.target.to), r.strokeIds]);
	return { doc, copies, got, depth: undoDepth(b.state()) };
}

describe("a cut word pasted in a pane with no mouse-down since its overlay was made", () => {
	afterEach(() => {
		for (const p of [...instances]) {
			const named = (p as unknown as { filePath?(): string | null }).filePath?.();
			if (named && [NOTE_A, NOTE_B].includes(named)) instances.delete(p);
		}
		for (const path of [NOTE_A, NOTE_B]) inlineInk.handleDelete(path);
		keepWordCut(null);
		clearInkClipboard();
		vi.restoreAllMocks();
	});

	it("the cut's own clipboard brings the word, a copy of its stroke and its group, in one undo step; undo takes all three out", async () => {
		const written = await loadNotes();
		const bFile = savedBytes(written, NOTE_B);
		const { clip } = await cutInA();
		const b = editor(NOTE_B, B_TEXT, B_AT);
		expect([b.presses, b.state().selection.main.head], "premise: note B's pane has had no mouse-down; its caret is where the paste goes").toEqual([0, B_AT]);
		const took = paste(b, clip);
		await flush();
		const now = bNow(b);
		console.log("[word-paste-noclick arm] " + JSON.stringify({ took, pasted: now.doc === B_PASTED, copies: now.copies, groups: now.got, depth: now.depth, saves: written[NOTE_B]!.length }));
		expect.soft([took, now.doc === B_PASTED], "the paste took the word into note B").toEqual([true, true]);
		expect.soft(now.copies.length, "one copy of the cut stroke arrived").toBe(1);
		expect.soft(now.got, "the group sits on the pasted word, holding the copy").toEqual([[B_AT, B_AT + WORD.length, WORD, now.copies]]);
		expect.soft(now.depth, "word, stroke and group came in one undo step").toBe(1);
		expect.soft(savedBytes(written, NOTE_B) !== bFile, "note B saved the paste").toBe(true);
		expect(undoIn(b), "the undo in note B took a step").toBe(true);
		await flush();
		expect([b.state().doc.toString() === B_TEXT, strokeIds(NOTE_B), groups(NOTE_B).length], "one undo took the word, the stroke and the group out of note B").toEqual([true, ["free-b"], 0]);
	});

	it("a second paste there, still with no mouse-down, brings the text only", async () => {
		await loadNotes();
		const { clip } = await cutInA();
		const b = editor(NOTE_B, B_TEXT, B_AT);
		const first = paste(b, clip);
		await flush();
		const afterFirst = { copies: bNow(b).copies, groups: groups(NOTE_B).map((r) => r.id) };
		expect([first, afterFirst.copies.length, afterFirst.groups.length], "premise: the first paste brought one stroke copy and one group").toEqual([true, 1, 1]);
		b.dispatch({ selection: EditorSelection.cursor(0) });
		const again = paste(b, clip);
		await flush();
		const now = bNow(b);
		console.log("[word-paste-noclick second] " + JSON.stringify({ again, presses: b.presses, startsWithWord: now.doc.startsWith(WORD), copies: now.copies, groups: groups(NOTE_B).map((r) => r.id) }));
		expect([b.presses, again, now.doc.startsWith(WORD)], "the second paste took the word as text, with no mouse-down").toEqual([0, false, true]);
		expect({ copies: now.copies, groups: groups(NOTE_B).map((r) => r.id) }, "the second paste added no stroke and no group").toEqual(afterFirst);
	});

	it("the pane's overlay replaced after a mouse-down: the paste reaches the overlay the pane holds now", async () => {
		await loadNotes();
		const { clip } = await cutInA();
		const b = editor(NOTE_B, B_TEXT, B_AT);
		press(b, 1);
		const old = b.ov;
		const now = b.rebuild();
		expect([now !== old, instances.has(old), instances.has(now), now.view === old.view, b.presses], "premise: the pane holds a new overlay on the same view; the old one is gone from the overlay set").toEqual([true, false, true, true, 0]);
		const oldPaste = vi.spyOn(old as unknown as { pasteCutWord(d: unknown): boolean }, "pasteCutWord");
		const nowPaste = vi.spyOn(now as unknown as { pasteCutWord(d: unknown): boolean }, "pasteCutWord");
		const took = paste(b, clip);
		await flush();
		const got = bNow(b);
		console.log("[word-paste-noclick replaced] " + JSON.stringify({ took, oldCalls: oldPaste.mock.calls.length, nowCalls: nowPaste.mock.calls.length, copies: got.copies, groups: got.got }));
		expect.soft([oldPaste.mock.calls.length, nowPaste.mock.calls.length], "the paste reached the overlay the pane holds now, not the old one").toEqual([0, 1]);
		expect.soft([took, got.doc === B_PASTED, got.copies.length, got.got.length, got.depth], "the paste took the word, one stroke copy and one group, in one step").toEqual([true, true, 1, 1, 1]);
	});

	it("control: a paste after a mouse-down in note B's pane brings the word, a copy of its stroke and its group", async () => {
		await loadNotes();
		const { clip } = await cutInA();
		const b = editor(NOTE_B, B_TEXT, B_AT);
		press(b, 1);
		const took = paste(b, clip);
		await flush();
		const now = bNow(b);
		expect([took, now.doc === B_PASTED, now.copies.length, now.depth], "the paste took the word and one stroke copy in one step").toEqual([true, true, 1, 1]);
		expect(now.got, "the group sits on the pasted word, holding the copy").toEqual([[B_AT, B_AT + WORD.length, WORD, now.copies]]);
	});

	it("control: cut on a tinted word takes the word, its stroke and its group", async () => {
		const written = await loadNotes();
		const aFile = savedBytes(written, NOTE_A);
		const { a } = await cutInA();
		expect([a.state().doc.toString() === A_CUT, savedBytes(written, NOTE_A) !== aFile], "note A lost the word and saved without its ink").toEqual([true, true]);
	});

	for (const name of ["Backspace", "Delete"] as const) {
		it(`control: ${name} on a tinted word takes the word, its stroke and its group in one step`, async () => {
			await loadNotes();
			const a = tintInA();
			const took = key(a, name);
			await flush();
			expect([took, a.state().doc.toString() === A_CUT, strokeIds(NOTE_A), groups(NOTE_A).length, undoDepth(a.state())], `${name} took the word, its stroke and its group`).toEqual([true, true, ["free-a"], 0, 1]);
		});
	}

	it("control: another clipboard's paste is the editor's own, in a pane never pressed and after a press", async () => {
		const written = await loadNotes();
		await cutInA();
		const other = new Clip();
		other.setData("text/plain", WORD);
		const b = editor(NOTE_B, B_TEXT, B_AT);
		const bSaves = written[NOTE_B]!.length;
		const unpressed = paste(b, other);
		await flush();
		expect([b.presses, unpressed, b.state().doc.toString() === B_PASTED, strokeIds(NOTE_B), groups(NOTE_B).length, written[NOTE_B]!.length], "never pressed: the word arrives as text only").toEqual([0, false, true, ["free-b"], 0, bSaves]);
		press(b, 1);
		b.dispatch({ selection: EditorSelection.cursor(0) });
		const pressed = paste(b, other);
		await flush();
		expect([pressed, b.state().doc.toString().startsWith(WORD), strokeIds(NOTE_B), groups(NOTE_B).length, written[NOTE_B]!.length], "after a press: the word arrives as text only").toEqual([false, true, ["free-b"], 0, bSaves]);
	});
});
