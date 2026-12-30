import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, EditorState, Text } from "@codemirror/state";
import { BlockType, type ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { instances } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { SelectionModel } from "../objects/SelectionModel";
import { setLinkLookup, targetAt, type AttachmentData, type AttachmentRecord } from "./InkAttachments";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";

const P = "Note.md";
const X = "note-id";
const FOLDER = ".handwriting";
const FILE = `${FOLDER}/${X}.json`;
const LH = 30;

const DOC = "One line.\nThe word benzene here.\nLast line.\n";
const FAR_DOC = "A first line long enough to keep the word below apart from the top.\nThe word benzene here.\nLast line.\n";
const TYPED = "A line typed on the other device.\n";

function stroke(id: string, x: number, y: number): InkStroke {
	return {
		id, color: "#000", width: 2, tool: "pen",
		points: [
			{ x, y, pressure: 0.5, t: 0 },
			{ x: x + 10, y: y + 10, pressure: 0.5, t: 8 },
		],
		bbox: { x: x - 2, y: y - 2, width: 16, height: 16 },
		createdAt: 1,
	} as InkStroke;
}

const ids = (list: readonly { id: string }[]): string[] => list.map((s) => s.id);

function g0(text = DOC, shown?: { dx: number; dy: number }): AttachmentRecord {
	const from = text.indexOf("benzene"), col = DOC.indexOf("benzene") - DOC.indexOf("The word");
	return {
		v: 1, id: "g0", strokeIds: ["p0"], target: targetAt(text, from, from + 7, "range"), ref: { x: col * 8, y: LH + 7 },
		layout: { width: 600, font: 16 }, probe: { id: "p0", x: 5, y: 40 }, ...(shown ? { shown } : {}),
	};
}

function inkFile(strokes: InkStroke[], attachments: AttachmentData[]): string {
	const page = emptyPage(X);
	page.surface = "inline";
	page.strokes = strokes;
	page.attachments = attachments;
	return serializePage(page);
}

function deviceB(file: string) {
	const fake = new FakeAdapter();
	fake.files.set(FILE, file);
	const store = new PageStore({ vault: { adapter: fake } } as never);
	store.useDeviceId("device-b");
	let writes = 0;
	const host: InlineInkHost = {
		readPageId: (path) => (path === P ? X : null),
		claimId: async () => ({ pageId: X }),
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => {
			writes++;
			store.schedule(pageId, page);
		},
		scheduleSidecarNow: (pageId, page) => {
			writes++;
			return store.saveNow(pageId, page);
		},
		prepareExternalAdoption: (pageId, outgoing) => store.prepareExternalAdoption(pageId, outgoing),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
		notify: () => undefined,
	} as InlineInkHost;
	inlineInk.attachHost(host);
	const live = (): PageData | null => {
		const t = fake.files.get(FILE);
		return t === undefined ? null : parsePage(t, X).data;
	};
	return {
		fake,
		writes: () => writes,
		async close(): Promise<void> {
			for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);
			await store.flush();
			for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(2000);
		},
		live,
		folder: (): string[] => [...fake.files.keys()].filter((p) => p.startsWith(`${FOLDER}/`)).sort(),
	};
}

function pane(text = DOC) {
	const state = { doc: Text.of(text.split("\n")) };
	const block = (n: number) => {
		const l = state.doc.line(n);
		return { from: l.from, to: l.to, top: (n - 1) * LH, bottom: n * LH, height: LH, type: BlockType.Text };
	};
	const win = { requestAnimationFrame: () => 1, cancelAnimationFrame: () => undefined, setTimeout: () => 1, clearTimeout: () => undefined };
	const view = {
		scaleY: 1, defaultLineHeight: LH, state, dom: { ownerDocument: { defaultView: win } },
		get viewport() {
			return { from: 0, to: state.doc.length };
		},
		lineBlockAt: (pos: number) => block(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => block(Math.min(state.doc.lines, Math.max(1, Math.floor(h / LH) + 1))),
		coordsAtPos: (pos: number) => {
			const l = state.doc.lineAt(pos), x = (pos - l.from) * 8, top = (l.number - 1) * LH + 7;
			return { left: x, right: x, top, bottom: top + 16 };
		},
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
	};
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: (n) => (n - 1) * LH, pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature({ width: 600, fontPx: 16, charWidth: 8 });
	anchors.drawn(1, state.doc.lines);
	anchors.drawn(1, state.doc.lines, true, true);
	anchors.tracks(P, inlineInk.strokes(P));
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, {
		view, filePath: () => P, fontZoom: 1, lineAnchorState: anchors, selection: new SelectionModel(), selectionBounds: () => null,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) },
		inkInputPanX: () => 0, inkInputPanY: () => 0, cssScale: 1, scale: 1, pinchScaleNow: 1, pinchRefScale: null, pinchPreview: false,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		lineAnchorsMoved() {}, followMoved() {}, retakeLineAnchors() {}, redrawSelectionUI() {},
		dispatchInk() {}, endLiveGestureForHistory() {}, scheduleRepaint() {}, repaintPath() {}, adoptStoredFontRef() {},
		frame: { locked: false }, refFontPx: 0, handleResize() {}, lineAnchorPassTimer: 0, lineDrawnAt: 0,
	});
	instances.add(overlay);
	opened.push(overlay);
	overlay.lineAnchorInkLoaded(P);
	const measure = (): void => InkOverlayPlugin.prototype.requestFollowMeasure.call(overlay);
	const change = (insert: string, userEvent: string, from = 0, to = from): void => {
		const tr = EditorState.create({ doc: state.doc }).update({ changes: ChangeSet.of([{ from, to, insert }], state.doc.length), userEvent });
		state.doc = tr.newDoc;
		overlay.followDocChanged(P, { changes: tr.changes, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: true } as unknown as ViewUpdate);
	};
	return { measure, change, follow: anchors.follow, overlay };
}

const opened: InkOverlayPlugin[] = [];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});

afterEach(() => {
	for (const o of opened.splice(0)) instances.delete(o);
	vi.useRealTimers();
	inlineInk.handleDelete(P);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function openOnB(text = DOC, group = g0(text)) {
	const b = deviceB(inkFile([stroke("p0", 5, 40), stroke("s1", 60, 70)], [group]));
	await inlineInk.ensureLoaded(P);
	expect(ids(inlineInk.strokes(P)), "premise: the note's ink loaded").toEqual(["p0", "s1"]);
	const p = pane(text);
	p.measure();
	expect(p.follow.followsText("g0"), "premise: the group follows its words").toBe(true);
	expect(p.follow.offsetOf("p0"), "premise: the group is read where its word is").toEqual({ dx: 0, dy: 0 });
	expect(b.writes(), "premise: opening the note writes nothing").toBe(0);
	return { b, p };
}

describe("attached ink and a text change that came from the file", () => {
	it("a line from the file above attached ink: the group moves with its word, and no ink write is queued, now or at a close", async () => {
		const { b, p } = await openOnB(FAR_DOC);
		const before = b.fake.files.get(FILE);
		p.change(TYPED, "set");
		expect(p.follow.offsetOf("p0"), "the group moves with its word on screen").toEqual({ dx: 0, dy: LH });
		const target = (inlineInk.attachments(P).find((a) => a.id === "g0") as AttachmentRecord).target;
		expect(target.from, "the note's list follows the words").toBe(TYPED.length + FAR_DOC.indexOf("benzene"));
		expect(target.before, "premise: the line is outside the text kept around the word").toBe(g0(FAR_DOC).target.before);
		expect(b.writes(), "the move alone queued an ink write").toBe(0);
		await b.close();
		expect(b.writes(), "the move alone wrote at the close").toBe(0);
		expect(b.fake.files.get(FILE), "the ink file was rewritten").toBe(before);
		expect(b.folder(), "a copy was set aside").toEqual([FILE]);
	});

	it("CONTROL: a line typed here above attached ink writes the moved group", async () => {
		const { b, p } = await openOnB();
		p.change("A line typed here.\n", "input.type");
		expect(p.follow.offsetOf("p0")).toEqual({ dx: 0, dy: LH });
		expect(b.writes(), "the moved group is written").toBeGreaterThan(0);
		await b.close();
		const g = b.live()?.attachments?.find((a) => a.id === "g0") as AttachmentRecord | undefined;
		expect(g?.target.from, "the file holds the group's words where they are now").toBe("A line typed here.\n".length + DOC.indexOf("benzene"));
		expect(g?.shown, "the file holds where the group is shown").toEqual({ dx: 0, dy: LH });
	});

	it("CONTROL: free ink writes nothing at a text change, from the file or typed here", async () => {
		const b = deviceB(inkFile([stroke("s1", 60, 70)], []));
		await inlineInk.ensureLoaded(P);
		const p = pane();
		p.measure();
		p.change(TYPED, "set");
		p.change("A line typed here.\n", "input.type");
		await b.close();
		expect(b.writes()).toBe(0);
		expect(b.folder()).toEqual([FILE]);
	});

	it("two devices: an erase made on the first beside a line typed above attached ink stays erased on both when the text syncs before the ink file", async () => {
		const typedDoc = TYPED + FAR_DOC;
		const fileA = inkFile([stroke("p0", 5, 40)], [g0(typedDoc, { dx: 0, dy: LH })]);
		const diskA = new FakeAdapter();
		diskA.files.set(FILE, fileA);
		const storeA = new PageStore({ vault: { adapter: diskA } } as never);
		storeA.useDeviceId("device-a");
		const openedA = await storeA.load(X);
		expect(ids(openedA?.data.strokes ?? []), "premise: A shows its erase").toEqual(["p0"]);

		const { b, p } = await openOnB(FAR_DOC);
		p.change(TYPED, "set");
		expect(p.follow.offsetOf("p0"), "premise: B's group moves with its word").toEqual({ dx: 0, dy: LH });
		b.fake.externalWrite(FILE, fileA);
		await b.close();
		expect(b.folder(), "B set A's ink file aside").toEqual([FILE]);
		expect(ids(b.live()?.strokes ?? []), "B's ink file brought the erased stroke back").toEqual(["p0"]);
		await inlineInk.adoptExternal(P, () => true);
		expect(ids(inlineInk.strokes(P)), "the erased stroke shows on B").toEqual(["p0"]);

		diskA.externalWrite(FILE, b.fake.files.get(FILE)!);
		const prep = await storeA.prepareExternalAdoption(X, openedA!.data);
		const shownA = prep.kind === "prepared" ? (prep as { prepared: { data: PageData } }).prepared.data.strokes : openedA!.data.strokes;
		expect(ids(shownA), "the erased stroke came back on A").toEqual(["p0"]);
	});
});

function attachedIn(text: string): AttachmentRecord {
	const from = text.indexOf("benzene"), above = text.slice(0, from), line = above.split("\n").length - 1;
	return {
		v: 1, id: "g0", strokeIds: ["p0"], target: targetAt(text, from, from + 7, "range"),
		ref: { x: (from - (above.lastIndexOf("\n") + 1)) * 8, y: line * LH + 7 },
		layout: { width: 600, font: 16 }, probe: { id: "p0", x: 5, y: line * LH + 10 },
	};
}

describe("a sync that changed the note far above and far below an attached word, put in the editor as one change over it", () => {
	const kept = "A long line, so that the word below stands apart from the top.\nThe word benzene here.\nA long line, so that the word above stands apart from the end.\nLast line.";
	const was = `---\nupdated: 10:01\n---\n${kept}\n`, now = `---\nupdated: 10:02\n---\nTyped above, there.\n${kept}\nTyped below, there.\n`;

	async function hearBoth() {
		const { b, p } = await openOnB(was, attachedIn(was));
		const w = attachedIn(was).target, n = attachedIn(now).target, first = was.indexOf("updated");
		expect([n.text, n.before, n.after], "premise: the word and the text kept around it are the same").toEqual([w.text, w.before, w.after]);
		p.change(now.slice(first, -1), "set", first, was.length - 1);
		p.measure();
		expect(p.follow.followsText("g0"), "the group follows its word").toBe(true);
		expect(p.follow.offsetOf("p0"), "the group moves with its word on screen").toEqual({ dx: 0, dy: LH });
		return b;
	}

	it("no ink write is queued, now or at a close", async () => {
		const b = await hearBoth();
		const target = (inlineInk.attachments(P).find((a) => a.id === "g0") as AttachmentRecord).target;
		expect(target.from, "the note's list follows the words").toBe(now.indexOf("benzene"));
		expect(b.writes(), "the move alone queued an ink write").toBe(0);
		await b.close();
		expect(b.writes(), "the move alone wrote at the close").toBe(0);
		expect(b.folder(), "a copy was set aside").toEqual([FILE]);
	});

	it("two devices: an erase made on the first with those lines stays erased when the text syncs before the ink file", async () => {
		const b = await hearBoth();
		b.fake.externalWrite(FILE, inkFile([stroke("p0", 5, 40)], [{ ...attachedIn(was), target: attachedIn(now).target, shown: { dx: 0, dy: LH } }]));
		await b.close();
		expect(b.folder(), "B set A's ink file aside").toEqual([FILE]);
		expect(ids(b.live()?.strokes ?? []), "B's ink file brought the erased stroke back").toEqual(["p0"]);
		await inlineInk.adoptExternal(P, () => true);
		expect(ids(inlineInk.strokes(P)), "the erased stroke shows on B").toEqual(["p0"]);
	});
});

async function throughReopen(was: string, changes: readonly { insert: string; from: number; to?: number }[], group = attachedIn(was)): Promise<{ writes: number; follows: boolean; at: number }> {
	const b = deviceB(inkFile([stroke("p0", 5, 40)], [group]));
	await inlineInk.ensureLoaded(P);
	const p = pane(was);
	p.measure();
	expect(p.follow.followsText("g0"), "premise: attached at open").toBe(true);
	let text = was;
	for (const { insert, from, to = from } of changes) {
		p.change(insert, "set", from, to);
		p.measure();
		expect(p.follow.followsText("g0"), "premise: still attached in this session").toBe(true);
		text = text.slice(0, from) + insert + text.slice(to);
	}
	await b.close();
	const writes = b.writes(), file = b.fake.files.get(FILE)!;
	for (const o of opened.splice(0)) instances.delete(o);
	inlineInk.handleDelete(P);
	deviceB(file);
	await inlineInk.ensureLoaded(P);
	const again = pane(text);
	again.measure();
	return { writes, follows: again.follow.followsText("g0"), at: (inlineInk.attachments(P).find((a) => a.id === "g0") as AttachmentRecord).target.from };
}

const followsAfterReopen = async (was: string, insert: string, from: number, to = from): Promise<boolean> => (await throughReopen(was, [{ insert, from, to }])).follows;

describe("the text beside an attached word changed from the file, then the note closed and opened again", () => {
	it("a property added above a first line: the ink is still attached to its word", async () => {
		const was = "---\npage: 0123456789abcdef0123456789\n---\nThe benzene notes.\nLast line.\n";
		expect(await followsAfterReopen(was, "tags: lab\n", was.indexOf("---\nThe")), "the ink needs reattachment").toBe(true);
	});

	it("a task box ticked in the file: the ink is still attached to its word", async () => {
		const was = "One line of words to start.\n- [ ] benzene run here.\nLast line.\n", at = was.indexOf("[ ]") + 1;
		expect(await followsAfterReopen(was, "x", at, at + 1), "the ink needs reattachment").toBe(true);
	});
});

describe("a note of lines written alike, moved by the file's text far from the attached word, then closed and opened again", () => {
	const LINE = "- [ ] Every morning before breakfast take the benzene sample and write the reading down in the book.\n";
	const HEAD = "---\npage: 0123456789abcdef\n---\n", TAIL = "Last line.\n", PROPERTY = "tags: lab\n";
	const top = HEAD.lastIndexOf("---");

	function onThird(text: string): AttachmentRecord {
		const from = text.indexOf(LINE) + 2 * LINE.length + LINE.indexOf("benzene");
		const record = attachedIn(text);
		return { ...record, target: targetAt(text, from, from + 7, "range"), ref: { x: record.ref.x, y: record.ref.y + 2 * LH } };
	}

	it("a property added above five of them: the ink is still attached, to the same line", async () => {
		const was = HEAD + LINE.repeat(5) + TAIL, group = onThird(was);
		const r = await throughReopen(was, [{ insert: PROPERTY, from: top }], group);
		expect(r.follows, "the ink needs reattachment").toBe(true);
		expect(r.at, "the ink is on another line").toBe(group.target.from + PROPERTY.length);
	});

	it("a property exactly as long as one of the lines: the ink is not on the line that now stands at its old place", async () => {
		const was = HEAD + LINE.repeat(5) + TAIL, group = onThird(was), property = `${"tags: ".padEnd(LINE.length - 1, "x")}\n`;
		expect(property.length, "premise: the word above comes to stand at the old place").toBe(LINE.length);
		const r = await throughReopen(was, [{ insert: property, from: top }], group);
		expect(r.follows, "the ink needs reattachment").toBe(true);
		expect(r.at, "the ink is on another line").toBe(group.target.from + property.length);
	});

	it("the line stood once when a property moved it, and a copy of it comes below later: the ink is still attached, to the same line", async () => {
		const was = HEAD + LINE + TAIL, from = was.length + PROPERTY.length;
		const r = await throughReopen(was, [{ insert: PROPERTY, from: top }, { insert: LINE, from }]);
		expect(r.follows, "the ink needs reattachment").toBe(true);
		expect(r.at, "the ink is on another line").toBe(was.indexOf("benzene") + PROPERTY.length);
	});

	it("CONTROL: the line stands once: nothing is written, and the ink is still attached to it", async () => {
		const was = HEAD + LINE + TAIL;
		const r = await throughReopen(was, [{ insert: PROPERTY, from: top }, { insert: "One more line.\n", from: was.length + PROPERTY.length }]);
		expect(r).toEqual({ writes: 0, follows: true, at: was.indexOf("benzene") + PROPERTY.length });
	});
});

const placeIn = (text: string, part: string, row = part): number => text.indexOf(part, text.lastIndexOf("\n", text.indexOf(row)) + 1);

function attachedTo(text: string, words: string): AttachmentRecord {
	const from = placeIn(text, words), above = text.slice(0, from), line = above.split("\n").length - 1;
	return {
		v: 1, id: "g0", strokeIds: ["p0"], target: targetAt(text, from, from + words.length, "range"),
		ref: { x: (from - (above.lastIndexOf("\n") + 1)) * 8, y: line * LH + 7 },
		layout: { width: 600, font: 16 }, probe: { id: "p0", x: 5, y: line * LH + 10 },
	};
}

describe("ink attached to words with a link, and a like row with another link in the text", () => {
	const JO = "ask [[Jo]]", BO = "ask [[Bo]]";
	const row = (link: string) => `- Before the long meeting on Monday morning: ${link}\n`, cells = (link: string) => `| Before the long meeting on Monday morning | ${link} |\n`;
	const LIST_HEAD = "Calls to make this week.\n", LIST_TAIL = "Then lunch at noon with everyone, and home.\n";
	const TABLE_HEAD = "| When | Who |\n| --- | --- |\n", TABLE_TAIL = "\nThen lunch at noon with everyone, and home.\n";
	const BELOW: [string, string, string][] = [
		["a list", LIST_HEAD + row(JO) + LIST_TAIL, LIST_HEAD + row(JO) + row(BO) + LIST_TAIL],
		["a table", TABLE_HEAD + cells(JO) + TABLE_TAIL, TABLE_HEAD + cells(JO) + cells(BO) + TABLE_TAIL],
	];
	const INK = [stroke("p0", 5, 40), stroke("s1", 60, 70)];

	async function fileAfterAStroke(b: ReturnType<typeof deviceB>, text: string): Promise<{ target: AttachmentRecord["target"]; at: string; row: string }> {
		const s2 = stroke("s2", 200, 5);
		inlineInk.commit(P, s2);
		await b.close();
		expect(b.writes(), "premise: the stroke is written").toBeGreaterThan(0);
		const page = b.live()!, { target } = page.attachments!.find((a) => a.id === "g0") as AttachmentRecord;
		expect(page.strokes.map((s) => [s.id, s.points]), "every stroke stands where it was drawn").toEqual([...INK, s2].map((s) => [s.id, s.points]));
		expect(b.folder(), "a copy was set aside").toEqual([FILE]);
		return { target, at: text.slice(target.from, target.to), row: text.slice(text.lastIndexOf("\n", target.from - 1) + 1).split("\n")[0]! };
	}

	async function openedOn(was: string, words: string, now: string) {
		const group = attachedTo(was, words), b = deviceB(inkFile(INK, [group]));
		await inlineInk.ensureLoaded(P);
		const p = pane(now);
		p.measure();
		return { group, follows: p.follow.followsText("g0"), file: await fileAfterAStroke(b, now), bytes: b.fake.files.get(FILE)! };
	}
	const held = (r: Awaited<ReturnType<typeof openedOn>>) => {
		expect(r.file.at, "the ink file has the ink on the other row").not.toContain("Bo");
		expect([r.follows, r.file.target], "the ink is held where it was").toEqual([false, r.group.target]);
	};

	it("a copy of the table with another link put in below while the note was closed, the first one's heading changed: the ink is not on the copy", async () => {
		const table = "| Who |\n| --- |\n| Ask [[Jo]] |", now = `${table.replace("Who", "Now")}\n\n${table.replace("Jo", "Bo")}`;
		const r = await openedOn(table, "Ask [[Jo]]", now);
		expect([r.group.target.from, r.group.target.to], "premise: the whole cell").toEqual([18, 28]);
		held(r);
		expect(r.file.at, "the place it had is the old row's").toBe("Ask [[Jo]]");
	});

	it.each(BELOW)("a like row put in right below it in %s while the note was closed: the ink is not on that row", async (_where, was, now) => {
		const w = attachedTo(was, JO).target, jo = attachedTo(now, JO).target, bo = attachedTo(now, BO).target;
		expect([jo.before === w.before, jo.after === w.after, bo.before === w.before, bo.after === w.after], "premise: the text behind the old row is another one, and the like row has the old one's on both sides").toEqual([true, false, true, true]);
		held(await openedOn(was, JO, now));
	});

	it.each(BELOW)("a like row put in right below it in %s, all of its row put in anew by the file with the note open: the ink is on its own row", async (_where, was, now) => {
		const b = deviceB(inkFile(INK, [attachedTo(was, JO)]));
		await inlineInk.ensureLoaded(P);
		const p = pane(was);
		p.measure();
		expect(p.follow.followsText("g0"), "premise: the group follows its words").toBe(true);
		const first = was.lastIndexOf("\n", was.indexOf(JO)) + 1, last = was.indexOf("\n", first) + 1;
		p.change(now.slice(first, last + now.length - was.length), "set", first, last);
		p.measure();
		const file = await fileAfterAStroke(b, now);
		expect(file.row, "the ink file has the ink on the other row").not.toContain("Bo");
		expect([file.at, file.target.text], "the ink file has the ink on its own words").toEqual([JO, JO]);
	});

	it("its own row edited while the note was closed, the link still in it, and a like row below: the ink is held, not on that row", async () => {
		held(await openedOn(LIST_HEAD + row(JO) + LIST_TAIL, JO, LIST_HEAD + row("ask our dear [[Jo]]") + row(BO) + LIST_TAIL));
	});

	it("CONTROL: the linked note renamed while this one was closed, no old link left: the ink is on its row", async () => {
		const was = LIST_HEAD + row(JO) + LIST_TAIL, r = await openedOn(was, JO, was.replaceAll("[[Jo]]", "[[Joanna]]"));
		expect([r.follows, r.file.at], "the ink needs reattachment").toEqual([true, "ask [[Joanna]]"]);
	});

	it.each([
		["elsewhere in the text", "An old link, to [[Jo|him]].\n"], ["in a block of code", "```\n[[Jo]]\n```\n"],
	])("the linked note renamed, one old link left %s: the ink is held and asks to be attached again", async (_where, left) => {
		const was = LIST_HEAD + row(JO) + LIST_TAIL + left, r = await openedOn(was, JO, was.replace("[[Jo]]", "[[Joanna]]"));
		expect(was.replace("[[Jo]]", "[[Joanna]]").endsWith(left), "premise: the old link is left").toBe(true);
		expect([r.follows, r.file.target], "the ink is held where it was").toEqual([false, r.group.target]);
	});

	it("the linked note moved to another folder, a short link to it left in the text: the ink is held and asks to be attached again", async () => {
		const was = LIST_HEAD + row("ask [[People/Jo]]") + LIST_TAIL + "An old link, to [[Jo]].\n", r = await openedOn(was, "ask [[People/Jo]]", was.replace("[[People/Jo]]", "[[Archive/Jo]]"));
		expect([r.follows, r.file.target], "the ink is held where it was").toEqual([false, r.group.target]);
	});

	const vault = (...notes: string[]) => setLinkLookup((name) => notes.find((n) => n === name) ?? null);
	afterEach(() => setLinkLookup(null));

	it("its own row taken out while the note was closed, a like row in the text, both linked notes in the vault: the ink is held, not on that row", async () => {
		vault("Jo", "Bo");
		held(await openedOn(LIST_HEAD + row(JO) + LIST_TAIL, JO, `${LIST_HEAD}One line more on top.\n${row(BO)}${LIST_TAIL}`));
	});

	it("the linked note renamed, not in the vault under its new name yet: the ink is held, and after a stroke it is on its row at the next opening, the note there by then", async () => {
		const was = LIST_HEAD + row(JO) + LIST_TAIL, now = was.replace("[[Jo]]", "[[Joanna]]");
		vault();
		const r = await openedOn(was, JO, now);
		expect([r.follows, r.file.target], "the ink is held where it was").toEqual([false, r.group.target]);
		for (const o of opened.splice(0)) instances.delete(o);
		inlineInk.handleDelete(P);
		vault("Joanna");
		deviceB(r.bytes);
		await inlineInk.ensureLoaded(P);
		const p = pane(now), { target } = inlineInk.attachments(P).find((a) => a.id === "g0") as AttachmentRecord;
		p.measure();
		expect([p.follow.followsText("g0"), now.slice(target.from, target.to)], "the ink is on its row").toEqual([true, "ask [[Joanna]]"]);
	});
});
