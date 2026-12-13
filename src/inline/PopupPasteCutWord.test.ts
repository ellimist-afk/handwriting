/**
 * A word with attached ink is cut in the note's pane, then pasted into a section pop-up of the same note. The paste
 * handler finds the pop-up's overlay by its editor (overlayOf) and reaches pasteCutWord on that never-mounted
 * overlay, which places each group against the pop-up's text, the section alone; the overlay's update applies the step
 * before its mount check, and the attach step writes the session's list and saves the file.
 *
 * Premises: the pop-up's overlay never mounted (container null), names the note, its text is the section alone after the
 * cut; the cut took the word, its stroke and its group out of the session in one step and kept them for a paste.
 * Arm: a click into the pop-up, then the paste of the cut's own clipboard there. Red when the session's group list, the
 * saved groups or the session's strokes take the paste.
 * Control: the same paste in the note's own pane where the word was: the group and its stroke come back as now.
 *
 * Real: InkOverlayPlugin by its real constructor (the real mount refuses the pop-up), handleEditorPointerDown and
 * handleEditorMouseDown (armWordTint: the word pick only), the word edit handlers attachTargetExtension installs (their cut and paste) and overlayOf,
 * cutTintedWord, pasteCutWord, the pop-up overlay's own update, applyInkOp, the store and its save, real CodeMirror states.
 * Mirrored: the pop-up's element tree and fake view; the double-click's tint as pickTint gives it (wordGroups on the session's list, every group following its
 * text, each overlay's follow fed the session's list); the note pane's mount (a container set after an inert construction) and the ink half of its update (the loop
 * updateInner runs first, as overlayRig.testutil.ts copies it); the editor's own text paste when no handler takes it.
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
import { keepWordCut, setTint, wordCutFor, wordGroups } from "./AttachSelection";
import { clearInkClipboard, inkClipboardMarker } from "./InkClipboard";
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

const NOTE = "row9-03-popup-paste-cut.md";
const PAGE_ID = "row9-03-popup-paste-cut-id";
const FONT_REF = 16;
const LINE_PX = 24;
const WORD = "inside";
const noop = (): void => undefined;

/** The whole note. The section [[Note#Heading]] is the three lines under "## Heading"; a section pop-up drops the heading. */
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
const WORD_FROM = NOTE_TEXT.indexOf(WORD);
const WORD_TO = WORD_FROM + WORD.length;
/** The note once the word is cut, and the section a pop-up then shows. */
const NOTE_CUT = NOTE_TEXT.slice(0, WORD_FROM) + NOTE_TEXT.slice(WORD_TO);
const SECTION_CUT = NOTE_CUT.slice(SECTION_FROM, SECTION_TO - WORD.length);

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

/** The groups as the file holds them: one on "inside" (in the section), one on "outside" (above it). */
const fileGroups = (): AttachmentRecord[] => [group("g-in", ["in-a"], "inside", 96), group("g-out", ["out-a"], "outside", 24)];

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

/** The note's ink (two group members and a free stroke) and its groups in the store; what the store saves is kept. */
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

/** Lets the store's save work that waits on a promise finish. */
async function flush(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

type Overlay = InkOverlayPlugin & Record<string, unknown>;

/**
 * An overlay on an editor holding `doc` with the caret at `caret`. `popup`: the editor sits in a section pop-up, its
 * update is the overlay's own; else it is the note's own pane, inert at construction, a container set after, and its
 * update the ink half of updateInner.
 */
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
	// The note pane is built inert (no file info at construction), as TwoPaneUndoLaw builds its mounted panes.
	let built = popup;
	const inert = { field: () => undefined, doc: cm.doc, selection: cm.selection };
	let measuresAsked = 0;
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
		requestMeasure: () => void measuresAsked++,
	};
	const ov = new InkOverlayPlugin(view as never) as unknown as Overlay;
	const refusedAtMount = ov.container === null;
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
			// The pop-up's overlay gets the update CodeMirror gives every plugin.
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
	return { ov, view, state: () => cm, refusedAtMount, measuresAsked: () => measuresAsked };
}

type Editor = ReturnType<typeof editor>;

/** A mouse press into the editor, as the overlay's pointerdown and mousedown handlers see it. */
function press(e: Editor, clicks: number): void {
	e.ov.handleEditorPointerDown({ pointerType: "mouse" } as never);
	e.ov.handleEditorMouseDown({ detail: clicks } as never);
}

/** A paste of `clip` through the word edit handler; the editor's own text paste when the handler does not take it. */
function paste(e: Editor, clip: Clip): boolean {
	const took = wordEditHandler("paste")({ clipboardData: clip, preventDefault: noop }, e.view);
	if (!took) {
		const { from, to } = e.state().selection.main;
		(e.view.dispatch as (s: TransactionSpec) => void)({ changes: { from, to, insert: clip.getData("text/plain") }, userEvent: "input.paste" });
	}
	return took;
}

const targets = (l: readonly object[]) => (l as AttachmentRecord[]).map((a) => `${a.id}:${a.target.from}-${a.target.to}`);
const ids = () => inlineInk.strokes(NOTE).map((s) => s.id);

/** The note pane double-clicks the word and cuts it; what the session and the file hold after. */
async function cutInPane(written: PageData[]) {
	const pane = editor(NOTE_TEXT, WORD_FROM, false);
	press(pane, 2);
	(pane.view.dispatch as (s: TransactionSpec) => void)({ selection: EditorSelection.single(WORD_FROM, WORD_TO) });
	setTint(pane.ov, { path: NOTE, from: WORD_FROM, to: WORD_TO, ids: wordGroups(inlineInk.attachments(NOTE), WORD_FROM, WORD_TO, () => true) });
	const clip = new Clip();
	const cut = wordEditHandler("cut")({ clipboardData: clip, preventDefault: noop }, pane.view);
	await flush();
	return {
		pane, clip, cut,
		list: plain(inlineInk.attachments(NOTE) as AttachmentRecord[]), strokes: ids(),
		saved: written.at(-1) ? plain(written.at(-1)!.attachments ?? []) : null, saves: written.length,
	};
}

describe("a word with ink cut in the note, pasted into a section pop-up of the same note", () => {
	afterEach(() => {
		for (const p of [...instances]) if ((p as unknown as { filePath(): string | null }).filePath?.() === NOTE) instances.delete(p);
		inlineInk.handleDelete(NOTE);
		keepWordCut(null);
		clearInkClipboard();
		vi.restoreAllMocks();
	});

	it("the pop-up's overlay never mounted: the session's list, the saved groups and the strokes take nothing from the paste", async () => {
		const written = await loadNote();
		const c = await cutInPane(written);
		expect([c.cut, c.pane.state().doc.toString() === NOTE_CUT], "premise: the pane's cut took the word").toEqual([true, true]);
		expect([targets(c.list), c.strokes], "premise: the cut took the word's group and its stroke out of the session").toEqual([targets([fileGroups()[1]!]), ["out-a", "free"]]);
		expect(targets(c.saved ?? []), "premise: the file saved after the cut holds the other group only").toEqual(targets([fileGroups()[1]!]));
		const caret = WORD_FROM - SECTION_FROM;
		const pop = editor(SECTION_CUT, caret, true);
		const named = (pop.ov as unknown as { filePath(): string | null }).filePath();
		expect([pop.refusedAtMount, pop.ov.container, instances.has(pop.ov), named], "premise: never mounted, in the overlay set, names the note").toEqual([true, null, true, NOTE]);
		expect([pop.state().doc.toString() === SECTION_CUT, NOTE_CUT.includes(SECTION_CUT), SECTION_CUT !== NOTE_CUT], "premise: its text is the section alone").toEqual([true, true, true]);
		const held = new Set(inlineInk.recordIds(NOTE));
		expect(wordCutFor(WORD, c.clip.getData("application/x-handwriting-word-cut"), inkClipboardMarker(), held) !== null, "premise: the cut is kept for a paste of its clipboard in this note").toBe(true);
		press(pop, 1);
		const took = paste(pop, c.clip);
		await flush();
		const list = plain(inlineInk.attachments(NOTE) as AttachmentRecord[]);
		const saved = written.at(-1) ? plain(written.at(-1)!.attachments ?? []) : null;
		const added = list.filter((a) => !c.list.some((b) => b.id === a.id));
		console.log("[popup-paste arm] " + JSON.stringify({
			took, popupDoc: pop.state().doc.toString() === SECTION_CUT.slice(0, caret) + WORD + SECTION_CUT.slice(caret), section: [SECTION_FROM, SECTION_TO],
			listAfterCut: targets(c.list), listAfterPaste: targets(list), savesAfterCut: c.saves, saves: written.length, savedAfterPaste: saved ? targets(saved) : null,
			added: added.map((a) => ({ id: a.id, target: a.target, popupText: pop.state().doc.sliceString(a.target.from, a.target.to), noteText: NOTE_CUT.slice(a.target.from, a.target.to) })),
			strokesAfterCut: c.strokes, strokesAfterPaste: ids(), measuresAsked: pop.measuresAsked(),
		}));
		expect.soft(targets(list), "after the pop-up's paste: the session's group list is as the cut left it").toEqual(targets(c.list));
		expect.soft(saved ? targets(saved) : null, "after the pop-up's paste: the groups saved to the file are as the cut left them").toEqual(targets(c.saved ?? []));
		expect.soft(ids(), "after the pop-up's paste: the session's strokes are as the cut left them").toEqual(c.strokes);
	});

	it("control, the same paste in the note's own pane where the word was: its group and its stroke come back", async () => {
		const written = await loadNote();
		const c = await cutInPane(written);
		expect([c.cut, targets(c.list)], "premise: the pane's cut took the word and its group").toEqual([true, targets([fileGroups()[1]!])]);
		(c.pane.view.dispatch as (s: TransactionSpec) => void)({ selection: EditorSelection.cursor(WORD_FROM) });
		press(c.pane, 1);
		const took = paste(c.pane, c.clip);
		await flush();
		const list = plain(inlineInk.attachments(NOTE) as AttachmentRecord[]);
		const saved = written.at(-1) ? plain(written.at(-1)!.attachments ?? []) : null;
		const back = list.filter((a) => !c.list.some((b) => b.id === a.id));
		console.log("[popup-paste control] " + JSON.stringify({
			took, paneDocIsNote: c.pane.state().doc.toString() === NOTE_TEXT, listAfterPaste: targets(list), savedAfterPaste: saved ? targets(saved) : null,
			strokesAfterPaste: ids(),
		}));
		expect([took, c.pane.state().doc.toString() === NOTE_TEXT], "the paste took the word back into the pane").toEqual([true, true]);
		expect(back.map((a) => [a.target.from, a.target.to, NOTE_TEXT.slice(a.target.from, a.target.to)]), "the group comes back on the pasted word").toEqual([[WORD_FROM, WORD_TO, WORD]]);
		expect(saved ? targets(saved).sort() : null, "the file saves the group on the pasted word beside the other").toEqual(targets(list).sort());
		expect([ids().length, ids().filter((id) => !c.strokes.includes(id)).length], "one stroke comes back").toEqual([3, 1]);
	});
});
