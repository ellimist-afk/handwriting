import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { A, B, rig, setUpRig, tearDownRig, type Rig } from "../blocks/blockDuplicateMoveRig.test.util";
import { NoteDisk, type NoteView } from "./typedNote.test.util";

const WORDS = "Lecture one";
const RENAMED = "Renamed.md";

let r: Rig;
let disk: NoteDisk;

const stroke = (id: string): InkStroke => {
	const points = [{ x: 10, y: 10, pressure: 0.5, t: 0 }, { x: 20, y: 20, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
};
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const draw = (id: string, path = A) => inlineInk.commitGesture(path, [stroke(id)]);
const claim = (path: string, id: string): Promise<{ pageId: string }> => r.plugin.claimNotePageId(path, id);
const idIn = (path: string): string | null => /^handwriting-page-id: (.+)$/m.exec(r.texts.get(path) ?? "")?.[1] ?? null;

function allThere(words: string, ink: string[] | null, views: NoteView[], path = A): void {
	const id = idIn(path), note = `---\nhandwriting-page-id: ${id}\n---\n${words}`;
	expect({ file: r.texts.get(path), views: views.map((v) => v.getViewData()), ink: id && r.onDisk(id) }).toEqual({ file: note, views: views.map(() => note), ink });
}

async function allThereNowAndLater(words: string, ink: string[], views: NoteView[], path = A): Promise<void> {
	await wait(200);
	allThere(words, ink, views, path);
	await wait(60_000);
	allThere(words, ink, views, path);
}

beforeEach(async () => {
	setUpRig();
	r = rig([A, B]);
	r.texts.set(A, "");
	r.texts.set(B, "");
	disk = new NoteDisk(r.texts, (path) => r.plugin.checkPageIdentity(path));
	const file = (path: string) => disk.files.get(path) ?? null;
	Object.assign(r.plugin.app.vault, {
		getFileByPath: file,
		getAbstractFileByPath: file,
		getMarkdownFiles: () => [...disk.files.values()],
		process: disk.process.bind(disk),
	});
	r.plugin.app.vault.adapter = Object.assign(Object.create(r.fake) as object, { stat: disk.stat.bind(disk) });
	r.plugin.app.workspace.getLeavesOfType = () => disk.views.map((view) => ({ view }));
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	await inlineInk.ensureLoaded(A);
});

afterEach(() => {
	inlineInk.handleDelete(RENAMED);
	tearDownRig();
});

async function open(count = 1): Promise<NoteView[]> {
	const opening = Promise.all(Array.from({ length: count }, () => disk.open(A)));
	await wait(20);
	return opening;
}

describe("words typed into a new empty note, then the first stroke at once", () => {
	it("the words stay on the page and are in the file under the id, and the ink is saved", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		draw("s1");
		await allThereNowAndLater(WORDS, ["s1"], views);
	});

	it("one Undo right after it: the words as typed", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		draw("s1");
		await wait(200);
		views[0]!.undo();
		expect(views[0]!.getViewData()).toBe(WORDS);
	});

	it("more is typed while the write waits and after it: every letter stays", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		draw("s1");
		await wait(5);
		views[0]!.type(", part");
		await wait(4);
		views[0]!.type(" two");
		await wait(60_000);
		allThere(`${WORDS}, part two`, ["s1"], views);
	});

	it.each([[0], [1]])("two panes on the note, typed in pane %i, the last letters not in the other one yet: the words stay in both", async (at) => {
		const views = await open(2);
		views[at]!.type("Lecture");
		await wait(50);
		views[at]!.type(" one");
		draw("s1");
		await allThereNowAndLater(WORDS, ["s1"], views);
	});

	it("typed in a view that is no pane, a Canvas card: the pane that shows the words saves them", async () => {
		const [pane, card] = await open(2);
		r.plugin.app.workspace.getLeavesOfType = () => [{ view: pane }];
		card!.type(WORDS);
		await wait(50);
		draw("s1");
		await allThereNowAndLater(WORDS, ["s1"], [pane!, card!]);
	});

	it("a second stroke while the write waits: one id, both strokes saved, the words saved once", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		draw("s1");
		await wait(2);
		draw("s2");
		await allThereNowAndLater(WORDS, ["s1", "s2"], views);
		expect(disk.asked).toEqual([`save ${A}`, `process ${A}`]);
	});

	it.each([[1], [2]])("a stroke and a new block ask for the id in one turn, %i pane(s): one id for both", async (count) => {
		const views = await open(count);
		const typed = views.at(-1)!;
		typed.type("Lecture");
		await wait(50);
		typed.type(" one");
		draw("s1");
		const block = claim(A, "for-the-block");
		await allThereNowAndLater(WORDS, ["s1"], views);
		expect((await block).pageId).toBe(idIn(A));
	});

	it("Obsidian's own save of the words has just begun: the id is not written over by it", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		await wait(2000);
		expect([views[0]!.saving, r.texts.get(A)], "precondition: the save runs, the file is still empty").toEqual([true, ""]);
		draw("s1");
		await allThereNowAndLater(WORDS, ["s1"], views);
	});

	it("the note is renamed while the write waits: the id and the ink go with it", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		draw("s1");
		await wait(1);
		disk.rename(A, RENAMED);
		r.plugin.pageIds.handleRename(A, RENAMED);
		inlineInk.handleRename(A, RENAMED);
		await allThereNowAndLater(WORDS, ["s1"], views, RENAMED);
	});

	it("the note is closed while the write waits: the words, the id and the ink are saved", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		draw("s1");
		await wait(1);
		const closing = views[0]!.close();
		await allThereNowAndLater(WORDS, ["s1"], []);
		await closing;
	});
});

describe("the save of the words does not go through", () => {
	it.each([["save"], ["look"]])("the disk refuses the %s: the id is written and the ink saved at once, as before", async (refused) => {
		const views = await open();
		disk.refuses = (road) => road === refused;
		views[0]!.type(WORDS);
		draw("s1");
		await wait(200);
		expect(r.onDisk(idIn(A)!)).toEqual(["s1"]);
	});

	it("it never ends: the id is written and the ink saved a second later", async () => {
		const views = await open();
		disk.hang = true;
		views[0]!.type(WORDS);
		draw("s1");
		await wait(900);
		expect(idIn(A)).toBeNull();
		await wait(300);
		expect(r.onDisk(idIn(A)!)).toEqual(["s1"]);
	});

	it("the whole file is locked for a while: the words and the ink stay on the page, and both are saved at the next try", async () => {
		const views = await open();
		disk.refuses = () => true;
		views[0]!.type(WORDS);
		draw("s1");
		await wait(10_000);
		expect([r.texts.get(A), views[0]!.getViewData(), inlineInk.strokes(A).map((s) => s.id)]).toEqual(["", WORDS, ["s1"]]);
		disk.refuses = () => false;
		await wait(60_000);
		allThere(WORDS, ["s1"], views);
	});
});

describe("something else holds the disk when the first ink asks for the id", () => {
	const asks = (proposed: string) => (): (() => string | null) => {
		let got: string | null = null;
		void claim(A, proposed).then(({ pageId }) => { got = pageId; });
		return () => got;
	};
	const ASK: Record<string, () => () => string | null> = {
		"a stroke": () => { draw("s1"); return () => inlineInk.pageIdOf(A); },
		"a block alone": asks("asked-by-a-block"),
		"a slide alone": asks("asked-by-a-slide"),
	};

	it.each([1500, 3000].flatMap((ms) => Object.keys(ASK).map((who) => [ms, who] as const)))("for %i ms, %s: the words stay on the page, and the note holds the id from when it is told", async (ms, who) => {
		const views = await open();
		views[0]!.type(WORDS);
		disk.hold(ms);
		const told = ASK[who]!();
		let without = 0, wordsOff = 0;
		for (let at = 0; at < 30_000; at += 10) {
			await wait(10);
			if (told() !== null && idIn(A) !== told()) without += 10;
			if (!views[0]!.getViewData().endsWith(WORDS)) wordsOff += 10;
		}
		expect({ told: told(), without, wordsOff }).toEqual({ told: idIn(A), without: 0, wordsOff: 0 });
		allThere(WORDS, who === "a stroke" ? ["s1"] : null, views);
	});

	it("for 1.5 s, and the app is closed at once: the note on the disk points at its ink", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		disk.hold(1500);
		draw("s1");
		let settled: boolean | null = null;
		void inlineInk.settle().then((ok) => { settled = ok; });
		await wait(1600);
		expect(settled).toBe(true);
		allThere(WORDS, ["s1"], views);
	});

	it("and never lets go: the wait ends, nothing goes off the page, and all is saved when the disk is free after all", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		let free = (): void => undefined;
		disk.hold(new Promise<void>((done) => { free = done; }));
		draw("s1");
		let ended = false;
		claim(A, "asked-by-a-block").catch(() => { ended = true; });
		await wait(95_000);
		expect([ended, r.texts.get(A), views[0]!.getViewData(), inlineInk.strokes(A).map((s) => s.id)]).toEqual([true, "", WORDS, ["s1"]]);
		free();
		await wait(120_000);
		allThere(WORDS, ["s1"], views);
	});
});

describe("a text with a header of its own is put into a new note, and the first stroke comes at once", () => {
	let notices: string[];

	const read = (text = "") => {
		const rows = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1]!.split("\n").map((row) => row.split(": "));
		if (!rows) return { sections: [{ type: "paragraph" }] };
		return { ...(rows.every((row) => row.length === 2) ? { frontmatter: Object.fromEntries(rows) as object } : {}), sections: [{ type: "yaml" }, { type: "paragraph" }] };
	};

	beforeEach(() => {
		notices = [];
		inlineInk.host!.notify = (message) => void notices.push(message);
		const known = new Map(r.texts);
		const check = r.plugin.checkPageIdentity.bind(r.plugin);
		r.plugin.checkPageIdentity = (path: string) => {
			known.set(path, r.texts.get(path)!);
			check(path);
		};
		Object.assign(r.plugin.app.metadataCache, { getCache: (path: string) => read(known.get(path)), getFileCache: (file: { path: string }) => read(known.get(file.path)) });
	});

	it("all is saved, and nobody is told that Obsidian cannot read the header", async () => {
		const views = await open();
		views[0]!.type(`---\ntags: lecture\n---\n${WORDS}`);
		draw("s1");
		await wait(60_000);
		const id = idIn(A)!, note = `---\ntags: lecture\nhandwriting-page-id: ${id}\n---\n${WORDS}`;
		expect({ notices, file: r.texts.get(A), view: views[0]!.getViewData(), ink: r.onDisk(id) }).toEqual({ notices: [], file: note, view: note, ink: ["s1"] });
	});

	it("a header Obsidian cannot read: said once, as before, and the words and the ink stay on the page", async () => {
		const text = `---\ntags lecture\n---\n${WORDS}`;
		const views = await open();
		views[0]!.type(text);
		draw("s1");
		await wait(3000);
		expect(notices).toEqual([expect.stringContaining("cannot read this note's frontmatter")]);
		expect([r.texts.get(A), views[0]!.getViewData(), inlineInk.strokes(A).map((s) => s.id)]).toEqual([text, text, ["s1"]]);
	});
});

describe("every other note is written as before: the write is asked for in the same turn, and no view is made to save", () => {
	const askedAtOnce = (): string[] => {
		disk.asked.length = 0;
		void claim(A, "first-id");
		return [...disk.asked];
	};

	it("the words are saved already", async () => {
		const views = await open();
		views[0]!.type(WORDS);
		await wait(3000);
		expect(askedAtOnce()).toEqual([`process ${A}`]);
		await wait(200);
		expect(disk.asked).toEqual([`process ${A}`]);
		expect(views[0]!.getViewData()).toBe(`---\nhandwriting-page-id: first-id\n---\n${WORDS}`);
	});

	it("a note with text in its file and more typed over it: Obsidian merges the words in", async () => {
		const views = await open();
		views[0]!.type("Lecture");
		await wait(3000);
		views[0]!.type(" one");
		expect(askedAtOnce()).toEqual([`process ${A}`]);
		await wait(200);
		expect(views[0]!.getViewData()).toBe(`---\nhandwriting-page-id: first-id\n---\n${WORDS}`);
	});

	it("an empty note nobody typed in, and one that is not open", async () => {
		expect(askedAtOnce()).toEqual([`process ${A}`]);
		await wait(200);
		r.texts.set(A, "");
		disk.files.get(A)!.stat = { size: 0 };
		await open();
		expect(askedAtOnce()).toEqual([`process ${A}`]);
	});

	it("the words typed are in another empty note", async () => {
		await open();
		const opening = disk.open(B);
		await wait(20);
		(await opening).type(WORDS);
		expect(askedAtOnce()).toEqual([`process ${A}`]);
		await wait(200);
		expect(r.texts.get(B)).toBe("");
	});
});
