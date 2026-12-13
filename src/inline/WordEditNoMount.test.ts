/**
 * Word edits on an overlay with no mount (a section pop-up of the note). Backspace and cut on a tinted word there take
 * no ink: the editor's own text edit happens, no ink step is sent, the session's list, its strokes and the file stay as
 * they were. A word cut in the note's pane, refused by the pop-up's paste, stays on the ink clipboard and pastes back in
 * the pane. Control: Backspace on the tinted word in the note's own pane takes the word and its ink, as now.
 *
 * Rig: the pop-up and pane editors of PopupPasteCutWord.test.ts, copied (element tree, fake view, the real overlay
 * by its constructor, the pane's container set after an inert build and the ink half of its update, each overlay's
 * follow fed the session's list as the note's load gives it). The tint is set as
 * the double-click gives it; the editor's own text edit is mirrored when no handler takes the event.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	const { StateField } = await import("@codemirror/state");
	const editorInfoField = StateField.define<unknown>({ create: () => null, update: (value) => value });
	return { ...actual, editorInfoField };
});

import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history } from "@codemirror/commands";
import { editorInfoField, type MarkdownFileInfo } from "obsidian";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { instances } from "./InkOverlayRegistry";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { attachTargetExtension } from "./AttachDecoration";
import { keepWordCut, setTint, wordCutFor } from "./AttachSelection";
import { clearInkClipboard, clipboardSize, inkClipboardMarker } from "./InkClipboard";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "./InkHistory";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const NOTE = "word-edit-no-mount.md";
const PAGE_ID = "word-edit-no-mount-id";
const FONT_REF = 16;
const LINE_PX = 24;
const WORD = "inside";
const CUT_TYPE = "application/x-handwriting-word-cut";
const noop = (): void => undefined;

const NOTE_TEXT = [
	"# Top",
	"The outside word sits on this line, well above the section heading.",
	"A filler line before the section begins.",
	"## Heading",
	"Section text runs on here so the inside word has its whole context in the section, before it and after it.",
	"Section line two.",
	"Section line three.",
	"## Later",
	"Closing line of the note.",
].join("\n");
const SECTION_FROM = NOTE_TEXT.indexOf("Section text runs");
const SECTION_TO = NOTE_TEXT.indexOf("\n## Later");
const SECTION = NOTE_TEXT.slice(SECTION_FROM, SECTION_TO);
const WORD_FROM = NOTE_TEXT.indexOf(WORD);
const WORD_TO = WORD_FROM + WORD.length;
const NOTE_CUT = NOTE_TEXT.slice(0, WORD_FROM) + NOTE_TEXT.slice(WORD_TO);
const SECTION_CUT = NOTE_CUT.slice(SECTION_FROM, SECTION_TO - WORD.length);
/** The word's place in the pop-up's text. */
const POP_FROM = WORD_FROM - SECTION_FROM;
const POP_TO = POP_FROM + WORD.length;

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x: 10, y, pressure: 0.5, t: 0 }, { x: 40, y: y + 6, pressure: 0.5, t: 8 }],
		bbox: { x: 10, y, width: 30, height: 6 },
	};
}

function group(id: string, strokeIds: string[], word: string, y: number): AttachmentRecord {
	const from = NOTE_TEXT.indexOf(word);
	return {
		v: 1, id, strokeIds, target: targetAt(NOTE_TEXT, from, from + word.length, "range"), ref: { x: 0, y },
		layout: { width: 700, font: FONT_REF }, probe: { id: strokeIds[0]!, x: 10, y },
	};
}

const fileGroups = (): AttachmentRecord[] => [group("g-in", ["in-a"], "inside", 96), group("g-out", ["out-a"], "outside", 24)];

/** A small element tree with an ancestor walk and a class list, so the ownership gate decides for itself. */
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

class Clip {
	private readonly m = new Map<string, string>();
	getData(t: string): string { return this.m.get(t) ?? ""; }
	setData(t: string, v: string): void { this.m.set(t, v); }
	clearData(): void { this.m.clear(); }
}

/** The word edit handlers as attachTargetExtension installs them on every editor. */
function wordEditHandler(name: "cut" | "paste" | "keydown"): (event: unknown, view: unknown) => boolean {
	const ext = attachTargetExtension() as unknown as { inner?: { domEventHandlers?: Record<string, unknown> } }[];
	return ext[2]?.inner?.domEventHandlers?.[name] as (event: unknown, view: unknown) => boolean;
}

/** The note's ink and groups in the store; every save is kept. */
async function loadNote(): Promise<PageData[]> {
	const written: PageData[] = [];
	inlineInk.attachHost({
		readPageId: (p: string) => (p === NOTE ? PAGE_ID : null),
		claimId: async () => ({ pageId: PAGE_ID }),
		loadSidecar: async (): Promise<ParseResult> => {
			const page = emptyPage(PAGE_ID);
			page.surface = "inline";
			page.fontRefPx = FONT_REF;
			page.strokes.push(stroke("out-a", 24), stroke("in-a", 96), stroke("free", 200));
			page.attachments = fileGroups();
			return { data: page, recovered: false };
		},
		scheduleSidecar: (_id: string, page: PageData) => void written.push(plain(page)),
		scheduleSidecarNow: async (_id: string, page: PageData) => void written.push(plain(page)),
		notify() {},
	} as never);
	await inlineInk.ensureLoaded(NOTE);
	return written;
}

async function flush(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

type Overlay = InkOverlayPlugin & Record<string, unknown>;

/** An overlay on an editor holding `doc`: in a section pop-up (never mounted), or the note's own pane (mounted). */
function editor(doc: string, caret: number, popup: boolean) {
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
	const owner = { file: { path: NOTE }, editor: {} } as unknown as MarkdownFileInfo;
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
		defaultCharacterWidth: 8,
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
	if (!popup) Object.assign(ov, { container: { remove: noop }, refFontPx: FONT_REF, scheduleRepaint: noop, redrawSelectionUI: noop });
	// The follow holds the session's list, so its groups follow their text.
	ov.lineAnchors.follow.setList(inlineInk.attachments(NOTE));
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
		if (tr.annotation(inkApplied)) return;
		const ops = tr.effects.filter((e) => e.is(inkEffect)).map((e) => e.value as InkOp);
		if (ops.length > 1) {
			call("endLiveGestureForHistory");
			if (!ops.every((op) => call("inkOpStands", op, tr.docChanged))) return;
		}
		for (const op of ops) call("applyInkOp", op, tr.docChanged);
	};
	const send = (s: TransactionSpec): void => (view.dispatch as (s: TransactionSpec) => void)(s);
	return { ov, view, send, state: () => cm };
}

type Editor = ReturnType<typeof editor>;

function press(e: Editor, clicks: number): void {
	e.ov.handleEditorPointerDown({ pointerType: "mouse" } as never);
	e.ov.handleEditorMouseDown({ detail: clicks } as never);
}

/** A double-click on the word at from..to: the selection and the tint on the inside word's group. */
function tintWord(e: Editor, from: number, to: number): void {
	press(e, 2);
	e.send({ selection: EditorSelection.single(from, to) });
	setTint(e.ov, { path: NOTE, from, to, ids: ["g-in"] });
}

/** Backspace through the word edit handler; the editor's own delete of the selection when the handler does not take it. */
function backspace(e: Editor): boolean {
	const ev = { key: "Backspace", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: noop };
	const took = wordEditHandler("keydown")(ev, e.view);
	if (!took) {
		const { from, to } = e.state().selection.main;
		e.send({ changes: { from, to }, userEvent: "delete.backward" });
	}
	return took;
}

/** A cut through the word edit handler; the editor's own cut of the selection when the handler does not take it. */
function cut(e: Editor, clip: Clip): boolean {
	const took = wordEditHandler("cut")({ clipboardData: clip, preventDefault: noop }, e.view);
	if (!took) {
		const { from, to } = e.state().selection.main;
		clip.setData("text/plain", e.state().sliceDoc(from, to));
		e.send({ changes: { from, to }, userEvent: "delete.cut" });
	}
	return took;
}

/** A paste through the word edit handler; the editor's own text paste when the handler does not take it. */
function paste(e: Editor, clip: Clip): boolean {
	const took = wordEditHandler("paste")({ clipboardData: clip, preventDefault: noop }, e.view);
	if (!took) {
		const { from, to } = e.state().selection.main;
		e.send({ changes: { from, to, insert: clip.getData("text/plain") }, userEvent: "input.paste" });
	}
	return took;
}

const targets = (l: readonly AttachmentRecord[]) => l.map((a) => `${a.id}:${a.target.from}-${a.target.to}`);
const ids = () => inlineInk.strokes(NOTE).map((s) => s.id);
const list = () => targets(plain(inlineInk.attachments(NOTE) as AttachmentRecord[]));

describe("word edits on an overlay with no mount", () => {
	afterEach(() => {
		for (const p of [...instances]) if ((p as unknown as { filePath(): string | null }).filePath?.() === NOTE) instances.delete(p);
		inlineInk.handleDelete(NOTE);
		keepWordCut(null);
		clearInkClipboard();
		vi.restoreAllMocks();
	});

	it("Backspace on the tinted word in the pop-up: the text goes, the ink and the file stay", async () => {
		const written = await loadNote();
		await flush();
		// The tinted group stored at the pop-up word's own offsets, so the tint finds it and only the mount gate stops the edit.
		inlineInk.setAttachments(NOTE, inlineInk.attachments(NOTE).map((a) => (a.id === "g-in" ? { ...(a as AttachmentRecord), target: targetAt(SECTION, POP_FROM, POP_TO, "range") } : a)), false);
		const pop = editor(SECTION, POP_FROM, true);
		expect([pop.ov.container, pop.state().sliceDoc(POP_FROM, POP_TO)], "premise: never mounted, the word in its text").toEqual([null, WORD]);
		const before = { list: list(), strokes: ids(), saves: written.length };
		tintWord(pop, POP_FROM, POP_TO);
		const took = backspace(pop);
		await flush();
		console.log("[no-mount backspace] " + JSON.stringify({ took, before, list: list(), strokes: ids(), saves: written.length }));
		expect(pop.state().doc.toString(), "the editor's own delete took the word").toBe(SECTION_CUT);
		expect.soft(took, "the word edit handler leaves the key to the editor").toBe(false);
		expect.soft(list(), "the session's group list is as it was").toEqual(before.list);
		expect.soft(ids(), "the session's strokes are as they were").toEqual(before.strokes);
		expect.soft(written.length, "nothing is saved to the file").toBe(before.saves);
	});

	it("cut of the tinted word in the pop-up: the text goes, the ink, the ink clipboard and the file stay", async () => {
		const written = await loadNote();
		await flush();
		// The tinted group stored at the pop-up word's own offsets, so the tint finds it and only the mount gate stops the edit.
		inlineInk.setAttachments(NOTE, inlineInk.attachments(NOTE).map((a) => (a.id === "g-in" ? { ...(a as AttachmentRecord), target: targetAt(SECTION, POP_FROM, POP_TO, "range") } : a)), false);
		const pop = editor(SECTION, POP_FROM, true);
		expect(pop.ov.container, "premise: never mounted").toBe(null);
		const before = { list: list(), strokes: ids(), saves: written.length, marker: inkClipboardMarker(), size: clipboardSize() };
		tintWord(pop, POP_FROM, POP_TO);
		const clip = new Clip();
		const took = cut(pop, clip);
		await flush();
		console.log("[no-mount cut] " + JSON.stringify({ took, before, list: list(), strokes: ids(), saves: written.length, marker: inkClipboardMarker(), size: clipboardSize() }));
		expect([pop.state().doc.toString(), clip.getData("text/plain")], "the editor's own cut took the word to the clipboard").toEqual([SECTION_CUT, WORD]);
		expect.soft(took, "the word edit handler leaves the cut to the editor").toBe(false);
		expect.soft(clip.getData(CUT_TYPE), "no word cut id on the clipboard").toBe("");
		expect.soft([inkClipboardMarker(), clipboardSize()], "the ink clipboard is as it was").toEqual([before.marker, before.size]);
		expect.soft(list(), "the session's group list is as it was").toEqual(before.list);
		expect.soft(ids(), "the session's strokes are as they were").toEqual(before.strokes);
		expect.soft(written.length, "nothing is saved to the file").toBe(before.saves);
	});

	it("a word cut in the pane and refused by the pop-up's paste stays on the ink clipboard and pastes back in the pane", async () => {
		await loadNote();
		const pane = editor(NOTE_TEXT, WORD_FROM, false);
		tintWord(pane, WORD_FROM, WORD_TO);
		const clip = new Clip();
		const cutTook = cut(pane, clip);
		await flush();
		const afterCut = { list: list(), strokes: ids(), marker: inkClipboardMarker(), size: clipboardSize() };
		expect([cutTook, pane.state().doc.toString() === NOTE_CUT, afterCut.strokes], "premise: the pane's cut took the word and its stroke").toEqual([true, true, ["out-a", "free"]]);
		const pop = editor(SECTION_CUT, POP_FROM, true);
		press(pop, 1);
		const popTook = paste(pop, clip);
		await flush();
		const held = new Set(inlineInk.recordIds(NOTE));
		const kept = wordCutFor(WORD, clip.getData(CUT_TYPE), inkClipboardMarker(), held) !== null;
		pane.send({ selection: EditorSelection.cursor(WORD_FROM) });
		press(pane, 1);
		const paneTook = paste(pane, clip);
		await flush();
		const back = (plain(inlineInk.attachments(NOTE) as AttachmentRecord[])).filter((a) => a.id !== "g-out");
		console.log("[no-mount paste back] " + JSON.stringify({ popTook, kept, afterCut, paneTook, list: list(), strokes: ids(), marker: inkClipboardMarker(), size: clipboardSize() }));
		expect.soft(popTook, "the pop-up's paste is the editor's text paste").toBe(false);
		expect.soft([inkClipboardMarker(), clipboardSize()], "the cut ink is still on the ink clipboard").toEqual([afterCut.marker, afterCut.size]);
		expect.soft(kept, "the cut is still kept for a paste in the note").toBe(true);
		expect.soft([paneTook, pane.state().doc.toString() === NOTE_TEXT], "the pane's paste took the word back").toEqual([true, true]);
		expect.soft(back.map((a) => [a.target.from, a.target.to]), "the group comes back on the pasted word").toEqual([[WORD_FROM, WORD_TO]]);
		expect.soft(ids().length, "one stroke comes back").toBe(3);
	});

	it("control, Backspace on the tinted word in the note's own pane: the word and its ink go, as now", async () => {
		const written = await loadNote();
		await flush();
		const pane = editor(NOTE_TEXT, WORD_FROM, false);
		const saves = written.length;
		tintWord(pane, WORD_FROM, WORD_TO);
		const took = backspace(pane);
		await flush();
		expect([took, pane.state().doc.toString() === NOTE_CUT], "the handler took the word").toEqual([true, true]);
		expect([list(), ids()], "the word's group and stroke left the session").toEqual([targets([fileGroups()[1]!]), ["out-a", "free"]]);
		expect(written.length, "the file is saved").toBeGreaterThan(saves);
	});
});
