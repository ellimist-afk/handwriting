/**
 * Attached ink and text that moves. A group attached to a whole line keeps to its own words when the line moves: a move
 * that replaces the target's whole range with other words (Obsidian's list-aware Move line up/down swaps two lines by
 * two replaces) takes the target off, the same as a delete, so the group is found again by its words or marked, and
 * never re-hooks onto the neighbour's words. A line moved to new neighbours, by that swap or by a cut and a paste, is
 * found again when exactly one whole line holds its words; two or more stay marked, and so does a line found for groups
 * of more than one source. The overlay's editor update on a bare overlay over a fake view; no DOM.
 */
import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { ATTACHMENT_CONTEXT, flatText, movedLineMatch, normalizeText, resolveAttachments, resolveTarget, targetAt, type AttachmentRecord, type AttachmentTarget, type FlatText, type InsertedText } from "./InkAttachments";

const LH = 30;

/** The whole of the line holding `line` in `doc`, as Attach takes a paragraph: no line break. */
function lineRange(doc: string, line: string): { from: number; to: number } {
	const from = doc.indexOf(line);
	if (from < 0 || (from > 0 && doc[from - 1] !== "\n")) throw new Error(`no line ${line}`);
	return { from, to: from + line.length };
}

function rig(path: string, DOC: string, line: string) {
	const { from, to } = lineRange(DOC, line);
	const lines = Text.of(DOC.split("\n"));
	const top = lines.lineAt(from).number * LH - LH;
	const record: AttachmentRecord = { v: 1, id: "att-1", strokeIds: ["s1"], target: targetAt(DOC, from, to, "paragraph"), ref: { x: 0, y: top }, layout: { width: 600, font: 16 }, probe: { id: "s1", x: 1, y: top + 10 } };
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [record] };
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const state = { doc: lines };
	const view = { scaleY: 1, state, lineBlockAt: (pos: number) => ({ top: state.doc.lineAt(pos).number * LH - LH, bottom: state.doc.lineAt(pos).number * LH }) };
	Object.assign(overlay, { view, fontZoom: 1, lineAnchorState: new LineAnchors(() => null), lineAnchorsMoved: () => {}, followMoved: () => {} });
	const follow = overlay.lineAnchors.follow;
	follow.setList(inlineInk.attachments(path));
	follow.attached(record, top);
	/** One editor change; returns its inverse against the document before it, as CodeMirror's undo builds it. */
	const apply = (changes: ChangeSet): ChangeSet => {
		const startState = { doc: state.doc };
		const inverse = changes.invert(state.doc);
		state.doc = changes.apply(state.doc);
		overlay.followDocChanged(path, { changes, startState, state: { doc: state.doc } } as unknown as ViewUpdate);
		return inverse;
	};
	const target = () => (follow.attachments.find((a) => a.id === "att-1") as AttachmentRecord).target;
	const stored = () => inlineInk.attachments(path)[0] as AttachmentRecord;
	const doc = () => state.doc.toString();
	/** What a reopen of the note as it is now resolves the stored record to: null when it needs reattachment. */
	const reopened = (): { from: number; to: number } | null => {
		const { list, status } = resolveAttachments(inlineInk.attachments(path).slice(), doc());
		if (status.get("att-1") !== "resolved") return null;
		const t = (list[0] as AttachmentRecord).target;
		return { from: t.from, to: t.to };
	};
	return { apply, follow, target, stored, doc, reopened };
}

/**
 * Obsidian's list-aware Move line up/down (Smart lists on): the two lines swap by two replaces in one change, each
 * line's range replaced by the other line's text.
 */
function swapLines(doc: string, upper: string, lower: string): ChangeSet {
	const u = lineRange(doc, upper), l = lineRange(doc, lower);
	return ChangeSet.of([{ from: u.from, to: u.to, insert: lower }, { from: l.from, to: l.to, insert: upper }], doc.length);
}

/** CodeMirror's Move line down for one line: the line below is deleted and put back above it. */
function moveLineDown(doc: string, line: string): ChangeSet {
	const at = lineRange(doc, line);
	const nextEnd = doc.indexOf("\n", at.to + 1);
	const next = doc.slice(at.to + 1, nextEnd < 0 ? doc.length : nextEnd);
	return ChangeSet.of([{ from: at.to, to: at.to + 1 + next.length }, { from: at.from, insert: next + "\n" }], doc.length);
}

describe("a moved line never hands its ink to the neighbour's words", () => {
	it("move an attached list item up: the group follows its own item, not the item now in its place", () => {
		// Defect: the swap replaces the target's range with the neighbour's text, the target keeps the range, and the
		// next refresh stores the neighbour's words as the target's; a reopen then resolves the group on them.
		const DOC = "- a\n- b\n- c\n";
		const r = rig("moved-swap-up.md", DOC, "- b");
		r.apply(swapLines(DOC, "- a", "- b"));
		expect(r.doc()).toBe("- b\n- a\n- c\n");
		expect(r.follow.followsText("att-1")).toBe(true);
		expect({ from: r.target().from, to: r.target().to }).toEqual({ from: 0, to: 3 });
		expect(r.stored().target.text).toBe("- b");
		expect(r.reopened()).toEqual({ from: 0, to: 3 });
	});

	it("move an attached list item down: the same", () => {
		const DOC = "- a\n- b\n- c\n";
		const r = rig("moved-swap-down.md", DOC, "- b");
		r.apply(swapLines(DOC, "- b", "- c"));
		expect(r.doc()).toBe("- a\n- c\n- b\n");
		expect(r.follow.followsText("att-1")).toBe(true);
		expect({ from: r.target().from, to: r.target().to }).toEqual({ from: 8, to: 11 });
		expect(r.stored().target.text).toBe("- b");
		expect(r.reopened()).toEqual({ from: 8, to: 11 });
	});

	it("control: moving a list item when another item has the same words leaves the group marked", () => {
		const DOC = "- a\n- b\n- c\n- b\n";
		const r = rig("moved-swap-twin.md", DOC, "- b");
		r.apply(swapLines(DOC, "- a", "- b"));
		expect(r.doc()).toBe("- b\n- a\n- c\n- b\n");
		expect(r.follow.followsText("att-1")).toBe(false);
		expect(r.target().text).toBe("- b");
	});

	it("control: a plain paragraph moved down by CodeMirror's move keeps its words and follows them", () => {
		const DOC = "First line here.\nThe attached line.\nThe line below.\nLast line.\n";
		const r = rig("moved-plain-down.md", DOC, "The attached line.");
		r.apply(moveLineDown(DOC, "The attached line."));
		const now = r.doc();
		expect(now).toBe("First line here.\nThe line below.\nThe attached line.\nLast line.\n");
		expect(r.follow.followsText("att-1")).toBe(true);
		expect(now.slice(r.target().from, r.target().to)).toBe("The attached line.");
	});

	it("control: rewriting the whole line with the same words finds it again where it is", () => {
		const DOC = "First line here.\nThe attached line.\nLast line.\n";
		const r = rig("moved-same-words.md", DOC, "The attached line.");
		const at = lineRange(DOC, "The attached line.");
		r.apply(ChangeSet.of([{ from: at.from, to: at.to, insert: "The attached line." }], DOC.length));
		expect(r.doc()).toBe(DOC);
		expect(r.follow.followsText("att-1")).toBe(true);
		expect({ from: r.target().from, to: r.target().to }).toEqual(at);
		expect(r.reopened()).toEqual(at);
	});

	it("control: typing a line above moves the target with its words", () => {
		const DOC = "First line here.\nThe attached line.\nLast line.\n";
		const r = rig("moved-typed-above.md", DOC, "The attached line.");
		r.apply(ChangeSet.of([{ from: 0, insert: "A new line.\n" }], DOC.length));
		const now = r.doc();
		expect(r.follow.followsText("att-1")).toBe(true);
		expect(r.target().from).toBe(now.indexOf("The attached line."));
		expect(now.slice(r.target().from, r.target().to)).toBe("The attached line.");
		expect(r.follow.groupOffset("att-1")?.dy).toBe(LH);
	});

	it("control: deleting the attached line then undoing it takes the line back", () => {
		const DOC = "First line here.\nThe attached line.\nLast line.\n";
		const r = rig("moved-delete-undo.md", DOC, "The attached line.");
		const at = lineRange(DOC, "The attached line.");
		const undo = r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], DOC.length));
		expect(r.follow.followsText("att-1"), "premise: deleted, marked").toBe(false);
		r.apply(undo);
		expect(r.doc()).toBe(DOC);
		expect(r.follow.followsText("att-1")).toBe(true);
		expect({ from: r.target().from, to: r.target().to }).toEqual(at);
	});
});

describe("an attached line moved to new neighbours is found again", () => {
	const DOC = "Intro line here.\nThe chemist wrote benzene.\nNext line one.\nNext line two.\nLast line.\n";
	const LINE = "The chemist wrote benzene.";

	it("cut the attached line and paste it two lines lower: the group follows the pasted line", () => {
		// Defect: the target's context is its neighbour lines, the pasted line has new ones, and the search for the
		// words with their old context finds nothing, so the group stays behind, marked.
		const r = rig("moved-cut-paste.md", DOC, LINE);
		const at = lineRange(DOC, LINE);
		r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], DOC.length));
		expect(r.follow.followsText("att-1"), "premise: cut, marked").toBe(false);
		const cut = r.doc();
		const here = cut.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: here, insert: LINE + "\n" }], cut.length));
		const now = r.doc();
		expect(now).toBe("Intro line here.\nNext line one.\nNext line two.\nThe chemist wrote benzene.\nLast line.\n");
		expect(r.follow.followsText("att-1")).toBe(true);
		expect({ from: r.target().from, to: r.target().to }).toEqual(lineRange(now, LINE));
		expect(r.reopened()).toEqual(lineRange(now, LINE));
	});

	it("delete the attached line, edit the line above outside the history, undo the delete: found again", () => {
		// Defect: the line above is within the stored context, so the words come back with context that no longer matches
		// and the group stays marked.
		const r = rig("moved-delete-edit-undo.md", DOC, LINE);
		const at = lineRange(DOC, LINE);
		const undo = r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], DOC.length));
		expect(r.follow.followsText("att-1"), "premise: deleted, marked").toBe(false);
		const deleted = r.doc();
		const edit = ChangeSet.of([{ from: deleted.indexOf("\n"), insert: " Edited" }], deleted.length);
		r.apply(edit);
		// The history maps the undo of the delete past a change it did not record.
		r.apply(undo.map(edit));
		const now = r.doc();
		expect(now).toBe("Intro line here. Edited\nThe chemist wrote benzene.\nNext line one.\nNext line two.\nLast line.\n");
		expect(r.follow.followsText("att-1")).toBe(true);
		expect({ from: r.target().from, to: r.target().to }).toEqual(lineRange(now, LINE));
	});

	it("control: cut and pasted while another line has the same words, the group stays marked", () => {
		const TWIN = "Intro line here.\nThe chemist wrote benzene.\nNext line one.\nThe chemist wrote benzene.\nLast line.\n";
		const r = rig("moved-cut-paste-twin.md", TWIN, LINE);
		const at = lineRange(TWIN, LINE);
		r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], TWIN.length));
		const cut = r.doc();
		const here = cut.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: here, insert: LINE + "\n" }], cut.length));
		expect(r.follow.followsText("att-1")).toBe(false);
		expect(r.target().text).toBe(LINE);
		expect(r.reopened()).toBeNull();
	});

	it("control: the words pasted inside a longer line are not a whole line, the group stays marked", () => {
		const r = rig("moved-cut-paste-part.md", DOC, LINE);
		const at = lineRange(DOC, LINE);
		r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], DOC.length));
		const cut = r.doc();
		const here = cut.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: here, insert: "Then " + LINE + " Still.\n" }], cut.length));
		expect(r.follow.followsText("att-1")).toBe(false);
	});

	it("guard: an attached line deleted while a twin line stays, its words pasted inside a longer line: the group stays marked, off the twin", () => {
		const TWIN = "Intro line here.\nSame words here.\nNext line one.\nSame words here.\nLast line.\n";
		const SAME = "Same words here.";
		const r = rig("moved-twin-delete.md", TWIN, SAME);
		const at = lineRange(TWIN, SAME);
		r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], TWIN.length));
		expect(r.follow.followsText("att-1"), "premise: deleted, marked").toBe(false);
		const cut = r.doc();
		const here = cut.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: here, insert: "Then " + SAME + " Still.\n" }], cut.length));
		expect(r.follow.followsText("att-1"), "the group never takes the twin line it was not on").toBe(false);
		expect(r.target().from).toBe(r.target().to);
	});
});

/** Groups att-1, att-2, ... on the given targets of DOC, over a bare overlay on a fake view. */
function rigTargets(path: string, DOC: string, targets: readonly AttachmentTarget[]) {
	const lines = Text.of(DOC.split("\n"));
	const records: AttachmentRecord[] = targets.map((target, i) => {
		const top = lines.lineAt(target.from).number * LH - LH;
		return { v: 1, id: `att-${i + 1}`, strokeIds: [`s${i + 1}`], target, ref: { x: 0, y: top }, layout: { width: 600, font: 16 }, probe: { id: `s${i + 1}`, x: 1, y: top + 10 } };
	});
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: records };
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const state = { doc: lines };
	const view = { scaleY: 1, state, lineBlockAt: (pos: number) => ({ top: state.doc.lineAt(pos).number * LH - LH, bottom: state.doc.lineAt(pos).number * LH }) };
	Object.assign(overlay, { view, fontZoom: 1, lineAnchorState: new LineAnchors(() => null), lineAnchorsMoved: () => {}, followMoved: () => {} });
	const follow = overlay.lineAnchors.follow;
	follow.setList(inlineInk.attachments(path));
	for (const r of records) follow.attached(r, r.ref.y);
	const apply = (changes: ChangeSet): void => {
		const startState = { doc: state.doc };
		state.doc = changes.apply(state.doc);
		overlay.followDocChanged(path, { changes, startState, state: { doc: state.doc } } as unknown as ViewUpdate);
	};
	const target = (id: string) => (follow.attachments.find((a) => a.id === id) as AttachmentRecord).target;
	const follows = (...ids: string[]) => ids.map((id) => follow.followsText(id));
	return { apply, target, follows, doc: () => state.doc.toString() };
}

/** The paragraph target Attach takes for the line starting at `from`. */
const para = (doc: string, from: number) => {
	const br = doc.indexOf("\n", from);
	return targetAt(doc, from, br < 0 ? doc.length : br, "paragraph");
};

describe("one pasted line, groups of more than one source", () => {
	it("two groups on twin lines with different neighbours, both deleted, one pasted back between new neighbours: both stay marked", () => {
		const LINE = "Same words here.";
		const DOC = `Alpha first line.\n${LINE}\nBravo second line.\nCharlie third line.\n${LINE}\nDelta fourth line.\nEcho fifth line.\nLast line.\n`;
		const one = DOC.indexOf(LINE), two = DOC.indexOf(LINE, one + 1);
		const r = rigTargets("moved-twin-sources.md", DOC, [para(DOC, one), para(DOC, two)]);
		r.apply(ChangeSet.of([{ from: one, to: one + LINE.length + 1 }, { from: two, to: two + LINE.length + 1 }], DOC.length));
		expect(r.follows("att-1", "att-2"), "premise: both deleted, marked").toEqual([false, false]);
		const collapsed = [r.target("att-1"), r.target("att-2")];
		const cut = r.doc();
		const here = cut.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: here, insert: LINE + "\n" }], cut.length));
		const now = r.doc();
		expect(collapsed.map((t) => resolveTarget(t, now)), "premise: words with their context found for neither").toEqual([null, null]);
		expect(r.follows("att-1", "att-2")).toEqual([false, false]);
		expect([r.target("att-1"), r.target("att-2")].map((t) => t.from === t.to), "neither moved").toEqual([true, true]);
	});

	it("guard: two groups on one line, cut and pasted between new neighbours: both follow", () => {
		const LINE = "The chemist wrote benzene.";
		const DOC = `Intro line here.\n${LINE}\nNext line one.\nNext line two.\nLast line.\n`;
		const at = lineRange(DOC, LINE);
		const r = rigTargets("moved-one-source.md", DOC, [para(DOC, at.from), para(DOC, at.from)]);
		r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], DOC.length));
		const cut = r.doc();
		const here = cut.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: here, insert: LINE + "\n" }], cut.length));
		const want = lineRange(r.doc(), LINE);
		expect(r.follows("att-1", "att-2")).toEqual([true, true]);
		expect([r.target("att-1"), r.target("att-2")].map((t) => ({ from: t.from, to: t.to }))).toEqual([want, want]);
	});
});

/** The range target Attach takes for the `nth` (0 the first) `word` of `doc`. */
function wordTarget(doc: string, word: string, nth = 0): AttachmentTarget {
	let at = doc.indexOf(word);
	for (let k = 0; k < nth; k++) at = doc.indexOf(word, at + 1);
	if (at < 0) throw new Error(`no ${word} ${nth}`);
	return targetAt(doc, at, at + word.length, "range");
}

const span = (t: { from: number; to: number }) => ({ from: t.from, to: t.to });

/** Cut the line `line` with its break, then paste it before the line `before`. The marks after the cut, the two changes, the docs before each. */
function cutAndPaste(r: ReturnType<typeof rigTargets>, line: string, before: string, ids: readonly string[]) {
	const d0 = r.doc(), at = lineRange(d0, line);
	const cut = ChangeSet.of([{ from: at.from, to: at.to + 1 }], d0.length);
	r.apply(cut);
	const marked = r.follows(...ids), d1 = r.doc(), here = d1.indexOf(before);
	const paste = ChangeSet.of([{ from: here, insert: line + "\n" }], d1.length);
	r.apply(paste);
	return { marked, cut, paste, d0, d1 };
}

describe("a word on a line moved whole to new neighbours", () => {
	const LINE = "The chemist wrote benzene.";
	const DOC = `Intro line here.\n${LINE}\nNext line one.\nNext line two.\nLast line.\n`;

	it("a word on a short line, the line cut and pasted two lines lower: the group follows the word", () => {
		const t = wordTarget(DOC, "benzene"), at = lineRange(DOC, LINE);
		expect([t.before.length > t.from - at.from, t.after.length > at.to - t.to], "premise: the stored context runs past the line on both sides").toEqual([true, true]);
		const r = rigTargets("moved-word.md", DOC, [t]);
		const m = cutAndPaste(r, LINE, "Last line.", ["att-1"]);
		expect(m.marked, "premise: cut, marked").toEqual([false]);
		expect(resolveTarget(t, r.doc()), "premise: the word with its stored context is found nowhere").toBeNull();
		expect(r.follows("att-1")).toEqual([true]);
		expect(span(r.target("att-1"))).toEqual(span(wordTarget(r.doc(), "benzene")));
	});

	it("a long line: the side inside the line matches in full, the side past it up to the line's edge; the group follows", () => {
		const LONG = "In the lab notebook for the long week the chemist finally wrote benzene.";
		const D = `Intro line here.\n${LONG}\nNext line one.\nNext line two.\nLast line.\n`;
		const t = wordTarget(D, "benzene"), at = lineRange(D, LONG);
		expect([t.from - at.from >= ATTACHMENT_CONTEXT, t.after.length > at.to - t.to], "premise: before inside the line, after past it").toEqual([true, true]);
		const r = rigTargets("moved-word-long.md", D, [t]);
		expect(cutAndPaste(r, LONG, "Last line.", ["att-1"]).marked, "premise: cut, marked").toEqual([false]);
		expect(r.follows("att-1")).toEqual([true]);
		expect(span(r.target("att-1"))).toEqual(span(wordTarget(r.doc(), "benzene")));
	});

	it("the line pasted back with its words spread by spaces: the side before the word lies inside the line and does not match in full; the group stays marked", () => {
		const SPREAD = "The      chemist      wrote      benzene.";
		const t = wordTarget(DOC, "benzene"), at = lineRange(DOC, LINE);
		const r = rigTargets("moved-word-spread.md", DOC, [t]);
		r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], DOC.length));
		expect(r.follows("att-1"), "premise: cut, marked").toEqual([false]);
		const d = r.doc(), here = d.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: here, insert: SPREAD + "\n" }], d.length));
		const now = r.doc(), word = now.indexOf("benzene"), ls = now.lastIndexOf("\n", word - 1) + 1;
		expect(
			[word - ls >= ATTACHMENT_CONTEXT, normalizeText(now.slice(word - ATTACHMENT_CONTEXT, word)) === t.before, t.before.endsWith(" " + normalizeText(now.slice(ls, word)))],
			"premise: the side before lies inside the line, does not match in full, and its words end the stored side",
		).toEqual([true, false, true]);
		expect(r.follows("att-1")).toEqual([false]);
		expect(r.target("att-1").from === r.target("att-1").to, "not moved").toBe(true);
	});

	it("an indented list line cut and pasted two lines lower: the break and the indent read as one space; the group follows", () => {
		const IND = "  - The chemist wrote benzene.";
		const D = `Intro line here.\n- Parent item.\n${IND}\nNext line one.\nNext line two.\nLast line.\n`;
		const t = wordTarget(D, "benzene"), at = lineRange(D, IND), left = normalizeText(D.slice(at.from, t.from));
		expect([t.from - at.from < ATTACHMENT_CONTEXT, left.startsWith(" "), t.before.length > left.length], "premise: the line starts inside the side before, its indent reads as a space, the side runs past it").toEqual([true, true, true]);
		const r = rigTargets("moved-word-indent.md", D, [t]);
		expect(cutAndPaste(r, IND, "Last line.", ["att-1"]).marked, "premise: cut, marked").toEqual([false]);
		expect(resolveTarget(t, r.doc()), "premise: the word with its stored context is found nowhere").toBeNull();
		expect(r.follows("att-1")).toEqual([true]);
		expect(span(r.target("att-1"))).toEqual(span(wordTarget(r.doc(), "benzene")));
	});

	it("a line holding the word after other words cut, a shorter line ending in the same letters pasted: the group stays marked", () => {
		const BRAND = "We bought the brand benzene.";
		const D = `Intro line here.\n${BRAND}\nNext line one.\nNext line two.\nLast line.\n`;
		const t = wordTarget(D, "benzene"), at = lineRange(D, BRAND);
		expect([t.before.endsWith("and "), t.before.endsWith(" and ")], "premise: the stored side ends in the pasted line's letters, not its word").toEqual([true, false]);
		const r = rigTargets("moved-word-brand.md", D, [t]);
		r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], D.length));
		expect(r.follows("att-1"), "premise: cut, marked").toEqual([false]);
		const d = r.doc(), here = d.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: here, insert: "and benzene.\n" }], d.length));
		expect(r.follows("att-1")).toEqual([false]);
		expect(r.target("att-1").from === r.target("att-1").to, "not moved").toBe(true);
	});

	it("trailing spaces after the word at its line's end, the line cut and pasted: the spaces and the break read as one space; the group follows", () => {
		const TR = "The chemist wrote benzene   ";
		const D = `Intro line here.\n${TR}\nNext line one.\nNext line two.\nLast line.\n`;
		const t = wordTarget(D, "benzene"), at = lineRange(D, TR), right = normalizeText(D.slice(t.to, at.to));
		expect([right, t.after.startsWith(" Next"), t.after.length > right.length], "premise: the spaces read as one, and the stored side runs past them into the next line").toEqual([" ", true, true]);
		const r = rigTargets("moved-word-trailing.md", D, [t]);
		expect(cutAndPaste(r, TR, "Last line.", ["att-1"]).marked, "premise: cut, marked").toEqual([false]);
		expect(resolveTarget(t, r.doc()), "premise: the word with its stored context is found nowhere").toBeNull();
		expect(r.follows("att-1")).toEqual([true]);
		expect(span(r.target("att-1"))).toEqual(span(wordTarget(r.doc(), "benzene")));
	});

	it("the word twice on its line, the second attached: the group follows the second", () => {
		const TWICE = "benzene, then more benzene.";
		const D = `Intro line here.\n${TWICE}\nNext line one.\nNext line two.\nLast line.\n`;
		const r = rigTargets("moved-word-twice.md", D, [wordTarget(D, "benzene", 1)]);
		expect(cutAndPaste(r, TWICE, "Last line.", ["att-1"]).marked, "premise: cut, marked").toEqual([false]);
		expect(r.follows("att-1")).toEqual([true]);
		expect(span(r.target("att-1"))).toEqual(span(wordTarget(r.doc(), "benzene", 1)));
	});

	it("the same line still standing elsewhere: the group stays marked", () => {
		const D = `Intro line here.\n${LINE}\nNext line one.\nMiddle words.\n${LINE}\nNext line two.\nLast line.\n`;
		const r = rigTargets("moved-word-standing.md", D, [wordTarget(D, "benzene")]);
		expect(cutAndPaste(r, LINE, "Last line.", ["att-1"]).marked, "premise: cut, marked").toEqual([false]);
		expect(r.doc().split(LINE).length - 1, "premise: the line now stands twice").toBe(2);
		expect(r.follows("att-1")).toEqual([false]);
		expect(r.target("att-1").from === r.target("att-1").to, "not moved").toBe(true);
	});

	it("a line holding nothing but the word: the group stays marked", () => {
		const ONLY = "Benzene";
		const D = `Intro line here.\n${ONLY}\nNext line one.\nNext line two.\nLast line.\n`;
		const r = rigTargets("moved-word-only.md", D, [wordTarget(D, ONLY)]);
		expect(cutAndPaste(r, ONLY, "Last line.", ["att-1"]).marked, "premise: cut, marked").toEqual([false]);
		expect(r.follows("att-1")).toEqual([false]);
		expect(r.target("att-1").from === r.target("att-1").to, "not moved").toBe(true);
	});

	it("two groups on the word of twin lines with different neighbours, both lines deleted, one pasted back: both stay marked", () => {
		const D = `Alpha first line.\n${LINE}\nBravo second line.\nCharlie third line.\n${LINE}\nDelta fourth line.\nEcho fifth line.\nLast line.\n`;
		const one = D.indexOf(LINE), two = D.indexOf(LINE, one + 1);
		const r = rigTargets("moved-word-twin-sources.md", D, [wordTarget(D, "benzene", 0), wordTarget(D, "benzene", 1)]);
		r.apply(ChangeSet.of([{ from: one, to: one + LINE.length + 1 }, { from: two, to: two + LINE.length + 1 }], D.length));
		expect(r.follows("att-1", "att-2"), "premise: both deleted, marked").toEqual([false, false]);
		const cut = r.doc(), here = cut.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: here, insert: LINE + "\n" }], cut.length));
		expect(r.follows("att-1", "att-2")).toEqual([false, false]);
		expect([r.target("att-1"), r.target("att-2")].map((t) => t.from === t.to), "neither moved").toEqual([true, true]);
	});

	it("guard: two groups on one word, the line cut and pasted: both follow", () => {
		const t = wordTarget(DOC, "benzene");
		const r = rigTargets("moved-word-one-source.md", DOC, [t, t]);
		expect(cutAndPaste(r, LINE, "Last line.", ["att-1", "att-2"]).marked, "premise: cut, marked").toEqual([false, false]);
		const want = span(wordTarget(r.doc(), "benzene"));
		expect(r.follows("att-1", "att-2")).toEqual([true, true]);
		expect([span(r.target("att-1")), span(r.target("att-2"))]).toEqual([want, want]);
	});

	it("the words pasted inside a line that already held text: the group stays marked", () => {
		const r = rigTargets("moved-word-inside.md", DOC, [wordTarget(DOC, "benzene")]);
		const at = lineRange(DOC, LINE);
		r.apply(ChangeSet.of([{ from: at.from, to: at.to + 1 }], DOC.length));
		const typed = r.doc(), last = typed.indexOf("Last line.");
		r.apply(ChangeSet.of([{ from: last, insert: "The \n" }], typed.length));
		const d = r.doc(), here = d.indexOf("The \n") + "The ".length;
		r.apply(ChangeSet.of([{ from: here, insert: "chemist wrote benzene." }], d.length));
		expect(r.doc(), "premise: the line reads as before, between new neighbours").toBe(`Intro line here.\nNext line one.\nNext line two.\n${LINE}\nLast line.\n`);
		expect(r.follows("att-1")).toEqual([false]);
		expect(r.target("att-1").from === r.target("att-1").to, "not moved").toBe(true);
	});

	it("undo of the paste, then undo of the cut: marked, then on the word where it was", () => {
		const r = rigTargets("moved-word-undo.md", DOC, [wordTarget(DOC, "benzene")]);
		const m = cutAndPaste(r, LINE, "Last line.", ["att-1"]);
		expect(r.follows("att-1"), "after the paste").toEqual([true]);
		r.apply(m.paste.invert(Text.of(m.d1.split("\n"))));
		expect(r.follows("att-1"), "after the paste's undo").toEqual([false]);
		r.apply(m.cut.invert(Text.of(m.d0.split("\n"))));
		expect(r.doc(), "premise: back as it was").toBe(DOC);
		expect(r.follows("att-1"), "after the cut's undo").toEqual([true]);
		expect(span(r.target("att-1"))).toEqual(span(wordTarget(DOC, "benzene")));
	});
});

/** The match as it read each place's whole line before its sides were bounded: the answer the bounded read must give. */
function fullReadMatch(target: AttachmentTarget, doc: string, flat: FlatText, inserted: readonly InsertedText[]): AttachmentTarget | null {
	const text = normalizeText(target.text), before = normalizeText(target.before), after = normalizeText(target.after);
	if (text === "" || text.trim() !== text) return null;
	let found: AttachmentTarget | null = null, line = { from: 0, to: 0 };
	for (let i = flat.flat.indexOf(text); i !== -1; i = flat.flat.indexOf(text, i + 1)) {
		const from = flat.starts[i]!, to = flat.ends[i + text.length - 1]!;
		if (doc.slice(from, to).includes("\n")) continue;
		const ls = doc.lastIndexOf("\n", from - 1) + 1, br = doc.indexOf("\n", to), le = br === -1 ? doc.length : br;
		const left = normalizeText(doc.slice(ls, from)), right = normalizeText(doc.slice(to, le));
		if ((left + right).trim() === "") continue;
		const edgeL = left.startsWith(" ") ? left : " " + left, edgeR = right.endsWith(" ") ? right : right + " ";
		const okL = normalizeText(doc.slice(Math.max(0, from - ATTACHMENT_CONTEXT), from)) === before || (from - ls < ATTACHMENT_CONTEXT && before.length > left.length && before.endsWith(edgeL));
		const okR = normalizeText(doc.slice(to, to + ATTACHMENT_CONTEXT)) === after || (le - to < ATTACHMENT_CONTEXT && after.length > right.length && after.startsWith(edgeR));
		if (!okL || !okR) continue;
		if (found) return null;
		found = { ...target, from, to };
		line = { from: ls, to: le };
	}
	return found && inserted.some((t) => t.from <= line.from && line.to <= t.to) ? found : null;
}

/** A seeded stream of numbers in [0, 1). */
function seeded(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = Math.imul(s ^ (s >>> 15), s | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const SEED_WORDS = ["the", "a", "and", "brand", "chemist", "wrote", "lab", "notebook", "for", "week", "We", "bought", "x", "benzene"];

/** One seeded line: no indent, a list or tab indent, or more spaces than a side reaches; short or long; words spread or not; trailing spaces or not; `word` among them. */
function seedLine(rnd: () => number, word: string | null): string {
	const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
	const indent = pick(["", "", "", "  ", "\t", "  - ", "- ", " ".repeat(ATTACHMENT_CONTEXT + 2)]);
	const words = Array.from({ length: rnd() < 0.5 ? 1 + Math.floor(rnd() * 4) : 8 + Math.floor(rnd() * 14) }, () => pick(SEED_WORDS));
	if (word !== null) words.splice(Math.floor(rnd() * (words.length + 1)), 0, word);
	return indent + words.join(rnd() < 0.15 ? "   " : " ") + pick(["", "", "", " ", "   "]);
}

describe("reading each side no further than its stored context finds what the whole-line read found", () => {
	it("seeded notes: short and long lines, indents, trailing spaces, the word at a line's edge and the note's start and end, repeated words; the same answer for every seed", () => {
		const diffs: string[] = [];
		const seen = { found: 0, none: 0, edgeBefore: 0, edgeAfter: 0, noteStart: 0, noteEnd: 0 };
		for (let seed = 1; seed <= 4000; seed++) {
			const rnd = seeded(seed);
			const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
			const word = pick(["benzene", "a", "and", "wrote", "wrote benzene"]);
			const lines = Array.from({ length: 3 + Math.floor(rnd() * 8) }, () => seedLine(rnd, null));
			const k = Math.floor(rnd() * lines.length);
			lines[k] = rnd() < 0.1 ? pick(["", "  ", "- "]) + word + pick(["", "  "]) : seedLine(rnd, word);
			const tail = rnd() < 0.5 ? "\n" : "";
			const doc0 = lines.join("\n") + tail, ls0 = lines.slice(0, k).reduce((n, l) => n + l.length + 1, 0);
			const hits: number[] = [];
			for (let j = lines[k]!.indexOf(word); j !== -1; j = lines[k]!.indexOf(word, j + 1)) hits.push(ls0 + j);
			const at0 = pick(hits), target = targetAt(doc0, at0, at0 + word.length, "range");
			// Cut the line and paste it at another line's start: as it was, re-indented, trailing spaces changed, spread, or another line with the word.
			const v = rnd(), was = lines[k]!;
			const moved = v < 0.15 ? pick(["", "  ", "\t", "- "]) + was.trimStart() : v < 0.3 ? was.trimEnd() + pick(["", " ", "   "]) : v < 0.4 ? was.replace(/ /g, "   ") : v < 0.5 ? seedLine(rnd, word) : was;
			const rest = lines.filter((_, j) => j !== k);
			if (rnd() < 0.1) rest.splice(Math.floor(rnd() * (rest.length + 1)), 0, was);
			const p = Math.floor(rnd() * (rest.length + 1)), out = [...rest.slice(0, p), moved, ...rest.slice(p)];
			const doc = out.join("\n") + (p === rest.length && rnd() < 0.5 ? "" : tail), from = out.slice(0, p).reduce((n, l) => n + l.length + 1, 0);
			const inserted: InsertedText[] = [rnd() < 0.85 ? { from, to: from + moved.length, text: moved } : { from: from + 1, to: from + moved.length, text: moved.slice(1) }];
			const flat = flatText(doc);
			const want = fullReadMatch(target, doc, flat, inserted), got = movedLineMatch(target, doc, flat, inserted);
			if (JSON.stringify(got) !== JSON.stringify(want)) diffs.push(JSON.stringify({ seed, doc, target, want: want && span(want), got: got && span(got) }));
			if (!want) {
				seen.none++;
				continue;
			}
			seen.found++;
			const nearL = doc.slice(Math.max(0, want.from - ATTACHMENT_CONTEXT), want.from), nearR = doc.slice(want.to, want.to + ATTACHMENT_CONTEXT);
			if (normalizeText(nearL) !== target.before) {
				seen.edgeBefore++;
				if (!nearL.includes("\n") && want.from < ATTACHMENT_CONTEXT) seen.noteStart++;
			}
			if (normalizeText(nearR) !== target.after) {
				seen.edgeAfter++;
				if (!nearR.includes("\n") && nearR.length < ATTACHMENT_CONTEXT) seen.noteEnd++;
			}
		}
		console.log(`seeds ${JSON.stringify(seen)}`);
		expect(diffs.slice(0, 3), `${diffs.length} seeds differ`).toEqual([]);
		expect([seen.found >= 200, seen.none >= 200, seen.edgeBefore >= 20, seen.edgeAfter >= 20, seen.noteStart >= 1, seen.noteEnd >= 1], `premise: the seeds reach every road ${JSON.stringify(seen)}`).toEqual([true, true, true, true, true, true]);
	});
});
