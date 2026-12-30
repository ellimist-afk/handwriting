import { afterEach, describe, expect, it, vi } from "vitest";
import { targetAt } from "../inline/InkAttachments";
import { inlineInk } from "../inline/InkOverlay";
import { parsePage, type PageData } from "../model/PageData";
import {
	A, B, BODY, ID, endSessions, idOf, inkFiles, listOf, page, start, stroke, strokesOf, vaultWith,
	type Session, type Shown, type Vault,
} from "./copiedBlocksRig.test.util";

const shown = vi.hoisted((): { file: unknown; notices: string[] } => ({ file: null, notices: [] }));
vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	class Notice {
		constructor(message: string) {
			shown.notices.push(message);
		}
	}
	return {
		...(await original<object>()),
		Notice,
		editorInfoField: StateField.define({ create: () => ({ file: shown.file }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
const pane = shown as Shown;

afterEach(() => {
	endSessions();
	shown.notices.length = 0;
	shown.file = null;
});

const WHOLE = [
	{ block: "own.block1", line: "Second paragraph." },
	{ block: "own.block2", line: "Third paragraph." },
	{ block: "own.block3", line: "end" },
];
const NOTES: [string, boolean][] = [["a note with blocks", true], ["a note without blocks", false]];
const vaultOf = (blocks: boolean): Promise<Vault> => vaultWith(pane, blocks ? {} : { over: [] });
const same = (v: Vault): Vault => ({ files: new Map(v.files), mtimes: new Map(v.mtimes), texts: new Map(v.texts), storage: new Map(v.storage), owners: { ...v.owners } });
const pass = async (ms: number): Promise<void> => {
	for (let i = 0; i < ms; i++) await vi.advanceTimersByTimeAsync(1);
};

function slowly(v: Vault): { s: Session; line: { asked: number } } {
	const s = start(v, pane, { lag: 200 }), line = { asked: 0 };
	const wait = (): Promise<void> => new Promise((go) => setTimeout(go, 5));
	s.step = wait;
	const vault = s.p.app.vault, write = vault.process, read = vault.read, cached = vault.cachedRead;
	vault.process = async (f: { path: string }, change: (data: string) => string) => {
		if (f.path === B) line.asked++;
		const text = await write(f, change);
		await wait();
		return text;
	};
	vault.read = async (f: { path: string }) => (await wait(), read(f));
	vault.cachedRead = async (f: { path: string }) => (await wait(), cached(f));
	return { s, line };
}

async function atItsIdLine(v: Vault, { open = true, original = false, before }: { open?: boolean; original?: boolean; before?: () => void } = {}): Promise<Session> {
	const { s, line } = slowly(v);
	if (original) {
		s.openPane(A);
		await s.settle(1000);
	}
	s.put(B, v.texts.get(A)!);
	if (open) {
		await pass(202);
		s.openPane(B);
		await pass(12);
		before?.();
	} else await s.settle(10000);
	for (let i = 0; i < 2000 && line.asked === 0; i++) await pass(1);
	expect(line.asked, "premise: the id line is asked for").toBe(1);
	return s;
}

async function quit(s: Session): Promise<void> {
	const tasks: Array<() => Promise<void>> = [];
	let done = false;
	s.p.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
	void Promise.all(tasks.map((task) => task())).finally(() => (done = true));
	for (let i = 0; i < 3000 && !done; i++) await vi.advanceTimersByTimeAsync(5);
	expect(done, "it closes").toBe(true);
	s.end();
}

const others = (v: Vault): string[] => {
	const own = [ID, idOf(v, B)].flatMap((id) => [page(id), ...[1, 2, 3].map((n) => page(`${id}.block${n}`))]);
	return inkFiles(v).filter((f) => !own.includes(f));
};
const holders = (v: Vault, id: string): string[] => inkFiles(v).filter((f) => v.files.get(f)!.includes(`"${id}"`));

async function expectNotes(v: Vault, blocks: boolean, want: { copy: string[]; original?: string[]; lines?: boolean }, say = ""): Promise<Session> {
	const seen = (list: { block: string; line: string }[]): unknown[] => (want.lines === false ? list.map((e) => e.block) : list);
	const s = start(v, pane);
	await s.settle();
	const id = idOf(v, B);
	expect.soft(id, `${say} the copy has an id of its own`).not.toBe(ID);
	expect.soft(idOf(v, A), `${say} the original keeps its id`).toBe(ID);
	expect.soft(strokesOf(v, ID), `${say} the original's ink`).toEqual(want.original ?? ["loose"]);
	expect.soft(strokesOf(v, id), `${say} the copy's ink`).toEqual(want.copy);
	expect.soft(others(v), `${say} no third file`).toEqual([]);
	expect.soft(seen(listOf(v, B).filter((e) => e.block !== "?")), `${say} each block's place, once`).toEqual(seen(blocks ? WHOLE : []));
	const drawn = await s.draws(B);
	expect.soft(seen(drawn), `${say} an editor draws the copy's blocks`).toEqual(seen(blocks ? WHOLE : []));
	expect.soft(inlineInk.isDuplicateLocked(B), `${say} locked`).toBe(false);
	expect.soft(inlineInk.strokes(B).map((x) => x.id), `${say} on the copy's screen`).toEqual(want.copy);
	return s;
}

const draw = (path = B): void => {
	inlineInk.commitGesture(path, [stroke("new", 300)]);
	expect(inlineInk.strokes(path).map((x) => x.id), "premise: it is drawn").toContain("new");
};

const attached = {
	v: 1 as const, id: "group", strokeIds: ["loose"], target: targetAt(BODY, 0, 5, "range"),
	ref: { x: 0, y: 10 }, layout: { width: 672, font: 19 }, probe: { id: "loose", x: 200, y: 10 },
};
const entries = (page: PageData): unknown[] => (page.unknownTop.blockPlaces ?? []) as unknown[];

const DEEDS: Record<string, { before?: () => void; run: () => void; copy: string[]; has?: (page: PageData) => unknown }> = {
	"a stroke": { run: draw, copy: ["loose", "new"] },
	"an erase": { run: () => expect(inlineInk.applyRemove(B, ["loose"]), "premise").toHaveLength(1), copy: [] },
	"an undo of a stroke drawn before": {
		before: () => inlineInk.commitGesture(B, [stroke("early", 260)]),
		run: () => expect(inlineInk.applyRemove(B, ["early"]), "premise").toHaveLength(1),
		copy: ["loose"],
	},
	"a choice of paper": { run: () => void inlineInk.setNoteChoice(B, "paper", "grid"), copy: ["loose"], has: (page) => page.notePaper === "grid" },
	"a choice of canvas": { run: () => void inlineInk.setNoteChoice(B, "canvas", true), copy: ["loose"], has: (page) => page.noteCanvas === true },
	"ink attached to words": { run: () => inlineInk.setAttachments(B, [attached], true), copy: ["loose"], has: (page) => page.attachments?.length === 1 && page.attachments[0]!.id === "group" },
	"a change in the list of its blocks": { run: () => void inlineInk.setBlockPlaces(B, (list) => [...list, { later: "kept" }]), copy: ["loose"], has: (page) => entries(page).filter((e) => (e as { later?: string }).later === "kept").length === 1 },
};
const MOMENTS = [7, 12];

describe("something done on the copy while its id line is written, and Obsidian closed 1.5 s later", () => {
	it.each(NOTES.flatMap(([what, blocks]) => Object.keys(DEEDS).flatMap((deed) => MOMENTS.map((ms): [string, string, number, boolean] => [what, deed, ms, blocks]))))("%s, %s %i ms after the line was asked for: in the copy's own file, the original as it was", async (_what, deed, ms, blocks) => {
		const v = await vaultOf(blocks), { before, run, copy, has } = DEEDS[deed]!, original = v.files.get(page(ID));
		const s = await atItsIdLine(v, { before });
		await pass(ms);
		run();
		await s.settle(1500);
		expect(others(v), "no third file while it runs").toEqual([]);
		await quit(s);
		expect(v.files.get(page(ID)), "the original's file").toBe(original);
		await expectNotes(v, blocks, { copy });
		if (has) expect(has(parsePage(v.files.get(page(idOf(v, B)))!, idOf(v, B)).data), "it is in the copy's file").toBe(true);
		expect(v.files.get(page(ID)), "the original's file").toBe(original);
	});
});

describe("the copy opened while its id line is written, and drawn on 100 ms later", () => {
	it.each(NOTES.flatMap(([what, blocks]) => [1500, 15000].map((ms): [string, number, boolean] => [what, ms, blocks])))("%s, closed %i ms after the stroke, opened at each moment until Obsidian knows the new line: the stroke is in the copy's file", async (_what, ms, blocks) => {
		const base = await vaultOf(blocks), original = base.files.get(page(ID));
		for (const at of [0, 2, 4, 6, 8, 10, 12, 14, 16, 20, 50, 100, 150, 190, 200, 206, 210, 230]) {
			const v = same(base), s = await atItsIdLine(v, { open: false });
			await pass(at);
			s.openPane(B);
			await pass(100);
			draw();
			await s.settle(ms);
			await quit(s);
			expect.soft(v.files.get(page(ID)), `opened ${at} ms after: the original's file`).toBe(original);
			(await expectNotes(v, blocks, { copy: ["loose", "new"] }, `opened ${at} ms after:`)).end();
		}
	});
});

describe("a word saved in the copy while the repair reads the id line it wrote", () => {
	const ENDS = [["closed", 1500], ["closed", 15000], ["ended by force", 1500], ["ended by force", 8000]] as const;
	const WALKS = NOTES.flatMap(([what, blocks]) => [6, 8, 10, 11, 12, 13, 14, 16, 20].flatMap((at) => ENDS.flatMap(([how, ms]) => [true, false].map((drawn): [string, number, string, string, number, boolean, boolean] =>
		[what, at, drawn ? "a stroke 50 ms later" : "no stroke", how, ms, blocks, drawn]))));
	it.each(WALKS)("%s, the word %i ms after the line was asked for, %s, %s %i ms after that: the copy's ink is in its own file, the original as it was", async (_what, at, _then, how, ms, blocks, drawn) => {
		const v = await vaultOf(blocks), original = v.files.get(page(ID)), s = await atItsIdLine(v);
		await pass(at);
		const editor = s.p.app.workspace.getLeavesOfType("markdown")[0].view.editor.cm;
		editor.dispatch({ changes: { from: editor.state.doc.toString().indexOf("First"), insert: "Typed. " } });
		v.texts.set(B, v.texts.get(B)!.replace("First", "Typed. First"));
		s.index(B);
		await pass(50);
		if (drawn) draw();
		await s.settle(ms);
		if (how === "closed") await quit(s);
		else s.end();
		expect(v.files.get(page(ID)), "the original's file").toBe(original);
		await expectNotes(v, blocks, { copy: drawn ? ["loose", "new"] : ["loose"], lines: !(at > 15 && ms === 1500 && how === "ended by force") });
		expect(v.texts.get(B)!.match(/Typed/g), "the word stands once").toHaveLength(1);
	});
});

describe("the id line taken out of the copy as its new one is asked for, with a stroke drawn before and one while the new line is written into the empty properties", () => {
	it.each(NOTES.flatMap(([what, blocks]) => [8, 22, 28].flatMap((at) => [1500, 15000].map((ms): [string, number, number, boolean] => [what, at, ms, blocks]))))("%s, drawn on %i ms after, closed %i ms after the stroke: every stroke is in the copy's own file", async (_what, at, ms, blocks) => {
		const v = await vaultOf(blocks), original = v.files.get(page(ID));
		const s = await atItsIdLine(v, { before: () => inlineInk.commitGesture(B, [stroke("early", 260)]) });
		const editor = s.p.app.workspace.getLeavesOfType("markdown")[0].view.editor.cm, text: string = editor.state.doc.toString();
		editor.dispatch({ changes: { from: 4, to: text.indexOf("\n", 4) + 1 } });
		v.texts.set(B, editor.state.doc.toString());
		expect(v.texts.get(B), "premise: empty properties").toBe(`---\n---\n${BODY}`);
		const cache = s.p.app.metadataCache, look = cache.getCache;
		cache.getCache = (path: string) => (path === B ? { sections: [{ type: "yaml" }, { type: "paragraph" }] } : look(path));
		await pass(at);
		draw();
		await pass(100);
		cache.getCache = look;
		s.index(B);
		await s.settle(ms);
		await quit(s);
		expect(v.files.get(page(ID)), "the original's file").toBe(original);
		await expectNotes(v, blocks, { copy: ["loose", "early", "new"] });
	});
});

describe("Obsidian ended at each step of the 10 s after a stroke drawn while the copy's id line is written", () => {
	const ROADS: Record<string, (s: Session) => Promise<void>> = {
		"open before": async () => (await pass(7), draw()),
		"opened while it is written": async (s) => {
			await pass(2);
			s.openPane(B);
			await pass(100);
			draw();
		},
	};
	async function stepsAfter(base: Vault, road: string): Promise<{ times: number[]; saved: number }> {
		const v = same(base), s = await atItsIdLine(v, { open: road === "open before" });
		await ROADS[road]!(s);
		const from = Date.now(), times = new Set([0]), step = s.step!;
		s.step = (op, path, to) => (times.add(Date.now() - from), step(op, path, to));
		let saved = -1;
		while (Date.now() - from < 10000) {
			await vi.advanceTimersByTimeAsync(1);
			if (saved < 0 && holders(v, "new").includes(page(idOf(v, B)))) saved = Date.now() - from;
		}
		s.end();
		return { times: [...times].filter((t) => t <= 10000).sort((a, b) => a - b), saved };
	}

	it.each(NOTES.flatMap(([what, blocks]) => Object.keys(ROADS).flatMap((road) => (["closed", "ended by force"] as const).map((how): [string, string, string, boolean] => [what, road, how, blocks]))))("%s, %s, %s: never in the original, never in two notes, never lost once it was saved", async (_what, road, how, blocks) => {
		const base = await vaultOf(blocks), { times, saved } = await stepsAfter(base, road);
		expect(times.length, "premise").toBeGreaterThan(5);
		expect(saved, "the stroke is saved as soon as any stroke is").toBeGreaterThan(0);
		expect(saved).toBeLessThan(3000);
		const ends = [...new Set([...times, ...times.map((t) => t + 3), saved, 1000, 2000, 3000, 4000, 6000, 8000, 10000])].sort((a, b) => a - b);
		for (const at of ends) {
			const v = same(base), s = await atItsIdLine(v, { open: road === "open before" });
			await ROADS[road]!(s);
			await vi.advanceTimersByTimeAsync(at);
			if (how === "closed") await quit(s);
			else s.end();
			const again = start(v, pane);
			await again.settle();
			const id = idOf(v, B), say = `${how} ${at} ms after:`;
			expect.soft(strokesOf(v, ID), `${say} the original's ink`).toEqual(["loose"]);
			expect.soft(id, `${say} the copy has an id of its own`).not.toBe(ID);
			expect.soft(holders(v, "new").filter((f) => !f.startsWith(`.handwriting/${id}`)), `${say} the stroke is in no other note's file`).toEqual([]);
			await inlineInk.ensureLoaded(B);
			await again.settle();
			const ink = inlineInk.strokes(B).map((x) => x.id), kept = how === "closed" || at >= saved || ink.includes("new");
			expect.soft(ink, `${say} on the copy's screen`).toEqual(kept ? ["loose", "new"] : ["loose"]);
			expect.soft(strokesOf(v, id), `${say} the copy's file`).toEqual(ink);
			again.end();
		}
	});
});

describe("a stroke on the original while its copy's id line is written", () => {
	it.each(NOTES.flatMap(([what, blocks]) => MOMENTS.flatMap((ms) => (["closed", "ended by force"] as const).map((how): [string, number, string, boolean] => [what, ms, how, blocks]))))("%s, %i ms after the line was asked for, %s 5 s later: in the original alone", async (_what, ms, how, blocks) => {
		const v = await vaultOf(blocks), s = await atItsIdLine(v, { original: true });
		await pass(ms);
		draw(A);
		await s.settle(5000);
		if (how === "closed") await quit(s);
		else s.end();
		await expectNotes(v, blocks, { copy: ["loose"], original: ["loose", "new"] });
		expect(holders(v, "new")).toEqual([page(ID)]);
	});
});
