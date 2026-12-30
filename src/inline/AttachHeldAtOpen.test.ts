import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, EditorState, Text } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors } from "./LineAnchor";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { targetAt, type AttachmentData, type AttachmentRecord } from "./InkAttachments";

const DOC = "One line of words.\nThe word benzene sits here, then toluene after it.\nLast line.";
const TYPED = "A line typed on the other device.\n";
const TYPED_DOC = TYPED + DOC;

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}
function record(word: string, text: string): AttachmentRecord {
	const from = text.indexOf(word);
	return { v: 1, id: "att-g", strokeIds: ["s1"], target: targetAt(text, from, from + word.length, "range"), ref: { x: 0, y: 40 }, layout: { width: 600, font: 16 }, probe: { id: "s1", x: 10, y: 45 } };
}
const page = (pageId: string, attachments: AttachmentData[]): PageData => ({ ...emptyPage(pageId), surface: "inline", strokes: [strokeAt("s1", 10, 41)], attachments });

let serial = 0;
const paths = new Set<string>();
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.unstubAllGlobals();
});

async function rig(atOpen: AttachmentData[]) {
	const path = `held-at-open-${++serial}.md`;
	paths.add(path);
	const pageId = `held-at-open-${serial}`;
	const disk = page(pageId, atOpen);
	let incoming: PageData | null = null;
	inlineInk.attachHost({
		readPageId: (p: string) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => ({ data: disk, recovered: false }),
		scheduleSidecar() {},
		prepareExternalAdoption: async () => ({ kind: "prepared", prepared: { pageId, data: incoming!, reused: false, mtime: 1, stamp: "s" } as never }),
		acceptExternalAdoption() {},
		notify() {},
	} as unknown as InlineInkHost);
	await inlineInk.ensureLoaded(path);
	inlineInk.setAttachments(path, inlineInk.attachments(path), false);
	const state = { doc: Text.of(DOC.split("\n")) };
	const anchors = new LineAnchors(() => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: (n) => (n - 1) * 40, pxPerWorld: 1 }));
	anchors.setSignature({ width: 600, fontPx: 16, charWidth: 9 });
	const win = { requestAnimationFrame: () => 1, cancelAnimationFrame: () => undefined };
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, {
		filePath: () => path,
		view: { state, scaleY: 1, lineBlockAt: (pos: number) => ({ top: (state.doc.lineAt(pos).number - 1) * 40 }), dom: { ownerDocument: { defaultView: win } } },
		fontZoom: 1, followMoved() {}, lineAnchorState: anchors, lineAnchorPassTimer: 0, lineDrawnAt: 0,
		selection: { clear: () => false }, adoptStoredFontRef() {}, scheduleRepaint() {},
	});
	overlay.lineAnchorInkLoaded(path);
	return {
		path, anchors,
		async adopt(next: AttachmentData[]) {
			incoming = page(pageId, next);
			expect((await inlineInk.adoptExternal(path, () => true)).outcome).toBe("adopted");
			overlay.noteExternallyReloaded(path);
		},
		hear(changes: ChangeSet, userEvent: string) {
			const tr = EditorState.create({ doc: state.doc }).update({ changes, userEvent });
			state.doc = tr.newDoc;
			overlay.followDocChanged(path, { changes: tr.changes, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: true } as unknown as ViewUpdate);
		},
		doc: () => state.doc,
	};
}

const typedAtTop = () => ChangeSet.of([{ from: 0, insert: TYPED }], DOC.length);
const storedG = (path: string) => (inlineInk.attachments(path).find((a) => a.id === "att-g") as AttachmentRecord).target;

describe("a note opened one text sync behind its ink file", () => {
	it("opened first, then its text arrives from the file: the group follows its words again, and a line typed above moves it", async () => {
		const r = await rig([record("benzene", TYPED_DOC)]);
		expect(r.anchors.follow.followsText("att-g"), "premise: at open the words are not in the old text: held").toBe(false);
		r.hear(typedAtTop(), "set");
		const from = TYPED_DOC.indexOf("benzene");
		expect(r.doc().sliceString(storedG(r.path).from, storedG(r.path).to), "premise: the stored target stands on its words").toBe("benzene");
		expect(storedG(r.path).from).toBe(from);
		expect(r.anchors.follow.followsText("att-g"), "the words stand where the record says: no hold").toBe(true);
		r.hear(ChangeSet.of([{ from: 0, insert: "x\n" }], r.doc().length), "input.type");
		expect(storedG(r.path).from, "a line typed above moves the target with its words").toBe(from + 2);
		expect(r.doc().sliceString(storedG(r.path).from, storedG(r.path).to)).toBe("benzene");
		expect(r.anchors.follow.followsText("att-g")).toBe(true);
	});

	it("CONTROL: the same ink file adopted while open, then the same text: the group follows", async () => {
		const r = await rig([record("benzene", DOC)]);
		await r.adopt([record("benzene", TYPED_DOC)]);
		r.hear(typedAtTop(), "set");
		expect(storedG(r.path).from).toBe(TYPED_DOC.indexOf("benzene"));
		expect(r.anchors.follow.followsText("att-g")).toBe(true);
	});

	it("CONTROL: words not in the text that comes from the file stay held", async () => {
		const r = await rig([record("benzene", TYPED_DOC)]);
		const at = DOC.indexOf("benzene");
		r.hear(ChangeSet.of([{ from: 0, insert: TYPED }, { from: at, to: at + 7, insert: "methane" }], DOC.length), "set");
		expect(r.doc().toString().includes("benzene"), "premise: the words are gone from the text").toBe(false);
		expect(r.anchors.follow.followsText("att-g"), "the record's words are not in this text: held").toBe(false);
	});
});
