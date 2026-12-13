// A word's line cut, then text pasted: the group comes back only on its whole old line, never on part of it.
import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { KNOWN_ATTACHMENT, targetAt, type AttachmentRecord } from "./InkAttachments";

const LINE = "The chemist wrote benzene here.";
const NOTE = `Intro of the note.\n${LINE}\nNext line stays.\n`;
const LEAD_LINE = "benzene here is the word.";
const LEAD = `Intro of the note.\n${LEAD_LINE}\nNext line stays.\n`;
const SECOND = "A second benzene line, kept short.";
const TWO = `Intro of the note.\n${LINE}\n${SECOND}\nNext line stays.\n`;
const LH = 30;

function record(id: string, doc: string, from: number): AttachmentRecord {
	const top = (Text.of(doc.split("\n")).lineAt(from).number - 1) * LH;
	return { v: 1, id, strokeIds: [`s-${id}`], target: targetAt(doc, from, from + 7, "range"), ref: { x: 0, y: top }, layout: { width: 600, font: 16 }, probe: { id: `s-${id}`, x: 1, y: top + 10 } };
}

/** The note open in one pane, its groups followed; each change goes through the overlay as the editor sends it. */
function rig(path: string, doc: string, records: AttachmentRecord[]) {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: records };
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const state = { doc: Text.of(doc.split("\n")) };
	const view = { scaleY: 1, state, lineBlockAt: (pos: number) => ({ top: state.doc.lineAt(pos).number * LH - LH, bottom: state.doc.lineAt(pos).number * LH }) };
	Object.assign(overlay, { view, fontZoom: 1, lineAnchorState: new LineAnchors(() => null), lineAnchorsMoved: () => {}, followMoved: () => {} });
	const follow = overlay.lineAnchors.follow;
	follow.setList(inlineInk.attachments(path));
	for (const r of records) follow.attached(r, r.ref.y);
	/** One editor change; returns its inverse against the document before it, as CodeMirror's undo builds it. */
	const apply = (changes: ChangeSet): ChangeSet => {
		const startState = { doc: state.doc };
		const inverse = changes.invert(state.doc);
		state.doc = changes.apply(state.doc);
		overlay.followDocChanged(path, { changes, startState, state: { doc: state.doc } } as unknown as ViewUpdate);
		return inverse;
	};
	const text = () => state.doc.toString();
	const stored = (id: string) => inlineInk.attachments(path).find((a) => a.id === id) as AttachmentRecord;
	const target = (id: string) => (follow.attachments.find((a) => a.id === id) as AttachmentRecord).target;
	return {
		apply,
		doc: text,
		stored,
		at: (id: string) => [target(id).from, target(id).to],
		/** The lines `from` to `to` (each with its break) cut. */
		cut: (from: string, to = from): ChangeSet => {
			const d = text(), a = d.indexOf(from), b = d.indexOf(to) + to.length + 1;
			return apply(ChangeSet.of({ from: a, to: b }, d.length));
		},
		pasteAtEnd: (paste: string) => apply(ChangeSet.of({ from: text().length, insert: paste }, text().length)),
	};
}

const CUT_AT = NOTE.indexOf(LINE);

describe("a word's line cut, then text pasted", () => {
	it("premise: the stored before runs past the word's line, and the cut collapses the target at the cut", () => {
		const a = record("g1", NOTE, NOTE.indexOf("benzene"));
		expect(a.target.before.endsWith(" The chemist wrote "), a.target.before).toBe(true);
		const r = rig("row27-premise.md", NOTE, [a]);
		r.cut(LINE);
		expect(r.at("g1")).toEqual([CUT_AT, CUT_AT]);
	});

	it("a. only \"benzene here.\" pasted on a line of its own: the group stays collapsed", () => {
		const r = rig("row27-a.md", NOTE, [record("g1", NOTE, NOTE.indexOf("benzene"))]);
		r.cut(LINE);
		const was = JSON.stringify(r.stored("g1"));
		r.pasteAtEnd("benzene here.\n");
		expect(r.at("g1"), "not taken on the pasted part-line").toEqual([CUT_AT, CUT_AT]);
		expect(JSON.stringify(r.stored("g1")), "the saved record as the cut left it").toBe(was);
	});

	it("a, other side: only \"The chemist wrote benzene\" pasted on a line of its own: the group stays collapsed", () => {
		const r = rig("row27-a-other.md", NOTE, [record("g1", NOTE, NOTE.indexOf("benzene"))]);
		r.cut(LINE);
		r.pasteAtEnd("The chemist wrote benzene\n");
		expect(r.at("g1"), "not taken on the pasted part-line").toEqual([CUT_AT, CUT_AT]);
	});

	it("b. the line pasted whole: found on it", () => {
		const r = rig("row27-b.md", NOTE, [record("g1", NOTE, NOTE.indexOf("benzene"))]);
		r.cut(LINE);
		r.pasteAtEnd(`${LINE}\n`);
		const at = r.doc().lastIndexOf("benzene");
		expect(r.at("g1")).toEqual([at, at + 7]);
	});

	it("c. a word stored at its line's start, that line pasted whole elsewhere: found on it", () => {
		const r = rig("row27-c.md", LEAD, [record("g1", LEAD, LEAD.indexOf("benzene"))]);
		r.cut(LEAD_LINE);
		r.pasteAtEnd(`${LEAD_LINE}\n`);
		const at = r.doc().lastIndexOf("benzene");
		expect(r.at("g1")).toEqual([at, at + 7]);
	});

	it("d. the cut undone: found where it was", () => {
		const r = rig("row27-d.md", NOTE, [record("g1", NOTE, NOTE.indexOf("benzene"))]);
		r.apply(r.cut(LINE));
		const at = NOTE.indexOf("benzene");
		expect(r.doc()).toBe(NOTE);
		expect(r.at("g1")).toEqual([at, at + 7]);
	});

	it("e. the saved record's fields: no new key on the record or its target", () => {
		for (const paste of ["benzene here.\n", `${LINE}\n`]) {
			const r = rig(`row27-e-${paste.length}.md`, NOTE, [record("g1", NOTE, NOTE.indexOf("benzene"))]);
			r.cut(LINE);
			r.pasteAtEnd(paste);
			const s = r.stored("g1");
			expect(Object.keys(s).every((k) => KNOWN_ATTACHMENT.has(k)), Object.keys(s).join()).toBe(true);
			expect(Object.keys(s.target).sort()).toEqual(["after", "before", "from", "kind", "text", "to"]);
		}
	});

	it("h. the line pasted whole with another indent, or with trailing spaces: found on it", () => {
		for (const [name, paste] of [["indent", `  ${LINE}\n`], ["trailing", `${LINE}   \n`]] as const) {
			const r = rig(`row27-h-${name}.md`, NOTE, [record("g1", NOTE, NOTE.indexOf("benzene"))]);
			r.cut(LINE);
			r.pasteAtEnd(paste);
			const at = r.doc().lastIndexOf("benzene");
			expect(r.at("g1"), name).toEqual([at, at + 7]);
		}
	});

	/** A group cut in a note under another name: its record comes to this note collapsed, with no old line kept here. */
	function cutElsewhere(path: string) {
		const r = rig(`${path}-before-rename.md`, NOTE, [record("g1", NOTE, NOTE.indexOf("benzene"))]);
		r.cut(LINE);
		const moved = r.stored("g1");
		expect([moved.target.from, moved.target.to], "premise: collapsed").toEqual([CUT_AT, CUT_AT]);
		return rig(`${path}.md`, r.doc(), [{ ...moved, target: { ...moved.target } }]);
	}

	it("i. a collapsed group with no old line kept, its whole old line pasted: stays collapsed", () => {
		const r = cutElsewhere("row27-i-paste");
		r.pasteAtEnd(`${LINE}\n`);
		expect(r.at("g1"), "the moved-line match is not run").toEqual([CUT_AT, CUT_AT]);
	});

	it("i. a collapsed group with no old line kept, its full context put back: found", () => {
		const r = cutElsewhere("row27-i-back");
		r.apply(ChangeSet.of({ from: CUT_AT, insert: `${LINE}\n` }, r.doc().length));
		const at = NOTE.indexOf("benzene");
		expect(r.doc()).toBe(NOTE);
		expect(r.at("g1")).toEqual([at, at + 7]);
	});

	it("j. two groups cut in one change, pasted back the other way round: each found on its own line", () => {
		const g1 = TWO.indexOf("benzene"), g2 = TWO.indexOf("benzene", g1 + 1);
		const r = rig("row27-j.md", TWO, [record("g1", TWO, g1), record("g2", TWO, g2)]);
		r.cut(LINE, SECOND);
		expect([r.at("g1"), r.at("g2")], "premise: both collapsed").toEqual([[CUT_AT, CUT_AT], [CUT_AT, CUT_AT]]);
		r.pasteAtEnd(`${SECOND}\n${LINE}\n`);
		const d = r.doc(), at1 = d.lastIndexOf(LINE) + LINE.indexOf("benzene"), at2 = d.lastIndexOf(SECOND) + SECOND.indexOf("benzene");
		expect(r.at("g1"), "g1 on its own line").toEqual([at1, at1 + 7]);
		expect(r.at("g2"), "g2 on its own line").toEqual([at2, at2 + 7]);
	});
});
