import { afterEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import { listTogether } from "../persistence/PageStorePaths";
import {
	addNote, blockIdsIn, endSessions, idOf, inTurn, inkFiles, listOf, start, stroke, strokesOf, vaultWith,
	type Session, type Shown, type Step, type Vault,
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

const OTHER = "Other.md", THEIRS = "0b670000-0000-4000-8000-00000000000b", INK = ".handwriting";
interface Pair { from: string; copy: string; id: string }
const pairs = (n: number): Pair[] => Array.from({ length: n }, (_, i) => ({ from: `Note ${i}.md`, copy: `Note ${i} 1.md`, id: `0c67${String(i).padStart(4, "0")}-0000-4000-8000-00000000000c` }));

async function vaultOf(n: number): Promise<Vault> {
	const [first, ...more] = pairs(n).map(({ from, id }) => ({ path: from, id, over: ["Second", "Third"] }));
	const v = await vaultWith(pane, first);
	for (const note of more) addNote(v, note);
	addNote(v, { id: THEIRS, path: OTHER, body: "Another note.\n", over: [], loose: ["old"] });
	const s = start(v, pane);
	for (const id of blockIdsIn(v)) s.p.store.schedule(id, (await s.p.store.load(id)).data);
	await s.settle();
	s.end();
	return v;
}
const cloneOf = (v: Vault): Vault => ({ files: new Map(v.files), mtimes: new Map(v.mtimes), texts: new Map(v.texts), storage: new Map(v.storage), owners: { ...v.owners } });

const bigFolder = (list: number): Step => inTurn(1, { takes: (op, path) => (op === "list" && path === INK ? list : undefined) });

async function copyAll(s: Session, all: Pair[], open: number, over = 0): Promise<void> {
	for (const { from, copy } of all) {
		s.put(copy, s.v.texts.get(from)!);
		if (over > 0) await vi.advanceTimersByTimeAsync(over / all.length);
	}
	await vi.advanceTimersByTimeAsync(21);
	for (const { copy } of all.slice(0, open)) s.openPane(copy);
}

const holds = (v: Vault, id: string): string[] => [...v.files].filter(([, bytes]) => bytes.includes(`"${id}"`)).map(([f]) => f);
const originals = (v: Vault, all: Pair[]): [string, string][] => [...v.files].filter(([f]) => all.some(({ id }) => f.startsWith(`${INK}/${id}.`))).sort();

describe("many notes with blocks copied at once, something drawn, and an ordinary close", () => {
	const LATER: [number, number][] = [[9900, 0], [9900, 300], [10_050, 0], [10_500, 300], [12_000, 0]];
	interface Scene { n: number; list: number; open?: number | "then"; over?: number; when: [number, number][] }
	const WALKS: [string, Scene][] = [
		["twenty copies nobody opens, 5,000 ink files", { n: 20, list: 208, when: LATER }],
		["ten copies nobody opens, 10,000 ink files", { n: 10, list: 416, when: LATER }],
		["twenty copies that come within a second, 5,000 ink files", { n: 20, list: 208, over: 1000, when: [[10_050, 0], [10_500, 0], [11_000, 0]] }],
		["twenty copies that come within three seconds, 5,000 ink files", { n: 20, list: 208, over: 3000, when: [[10_050, 0], [11_000, 0], [12_500, 0]] }],
		["twenty copies, one opened and drawn on, 5,000 ink files", { n: 20, list: 208, open: "then", when: LATER }],
		["twenty copies, all open, 5,000 ink files", { n: 20, list: 208, open: 20, when: [[30, 0], [300, 300]] }],
		["three copies, all open, 14,000 ink files", { n: 3, list: 583, open: 3, when: [[30, 0], [30, 300], [300, 0]] }],
	];
	it.each(WALKS)("%s: the stroke on an open copy and the one on another note are each in one place, never in an original, and every copy is whole at the next start", { timeout: 300_000 }, async (_what, { n, list, open = 0, over = 0, when }) => {
		const base = await vaultOf(n), all = pairs(n), { copy, id: was } = all[0]!;
		for (const [at, after] of when) {
			const v = cloneOf(base), s = start(v, pane), before = originals(v, all), say = `drawn after ${at}, closed ${after} later`;
			s.openPane(OTHER);
			await s.settle(3000);
			s.step = bigFolder(list);
			await copyAll(s, all, open === "then" ? 0 : open, over);
			await vi.advanceTimersByTimeAsync(at - over);
			if (open === "then") {
				s.openPane(copy);
				await vi.advanceTimersByTimeAsync(6);
			}
			const drawn = open === 0 ? 0 : 1;
			expect.soft(inlineInk.isDuplicateLocked(copy), `${say}: the copy can be drawn on`).toBe(false);
			if (drawn) inlineInk.commitGesture(copy, [stroke("mine", 300)]);
			inlineInk.commitGesture(OTHER, [stroke("theirs", 200)]);
			await vi.advanceTimersByTimeAsync(after);
			const from = s.trace.length, took = await s.quit(), lists = s.trace.slice(from).filter((line) => line === `list ${INK}`).length;
			expect.soft(lists, `${say}: listings asked in the close`).toBeLessThan(7 + over / list);
			if (drawn) expect.soft(holds(v, "mine"), `${say}: a file has the copy's stroke after a close of ${took} ms`).not.toEqual([]);
			expect.soft(holds(v, "mine").filter((f) => f.includes(was)), `${say}: and not the original's`).toEqual([]);
			expect.soft(holds(v, "theirs"), `${say}: a file has the other note's stroke after a close of ${took} ms`).not.toEqual([]);
			expect.soft(originals(v, all), `${say}: the originals' files`).toEqual(before);

			const again = start(v, pane);
			await again.settle();
			for (const path of [...all.map((p) => p.copy), OTHER]) again.openPane(path);
			await again.settle();
			const on = (strokesOf(v, idOf(v, copy)) ?? []).filter((x) => x === "mine"), rows = (await again.recover()).filter((f) => v.files.get(f)!.includes('"mine"'));
			expect.soft(on.length + rows.length, `${say}: on the copy ${on.length}, rows ${rows.length}`).toBe(drawn);
			expect.soft(strokesOf(v, THEIRS), `${say}: the other note`).toEqual(["old", "theirs"]);
			expect.soft(originals(v, all), `${say}: the originals after the start`).toEqual(before);
			for (const pair of all) {
				const id = idOf(v, pair.copy);
				expect.soft(id, `${say}: ${pair.copy} has an id of its own`).not.toBe(pair.id);
				expect.soft(listOf(v, pair.copy).map((e) => e.block), `${say}: ${pair.copy}, its list`).toEqual(["own.block1", "own.block2"]);
				expect.soft([1, 2].map((b) => strokesOf(v, `${id}.block${b}`)), `${say}: ${pair.copy}, its blocks`).toEqual([["ink1"], ["ink2"]]);
			}
			again.end();
		}
	});
});

describe("how often the ink folder is listed", () => {
	async function listed(n: number, opened: boolean): Promise<number> {
		const v = await vaultOf(n), s = start(v, pane), all = pairs(n);
		s.openPane(OTHER);
		await s.settle(3000);
		const from = s.trace.length;
		s.step = bigFolder(208);
		await copyAll(s, all, opened ? n : 0);
		for (let t = 0; t < 30_000 && all.every(({ copy, id }) => idOf(v, copy) === id); t += 5) await vi.advanceTimersByTimeAsync(5);
		expect.soft(all.some(({ copy, id }) => idOf(v, copy) !== id), `${n} notes: a copy is made`).toBe(true);
		const count = s.trace.slice(from).filter((line) => line === `list ${INK}`).length;
		s.end();
		return count;
	}

	it.each([true, false])("the number does not grow with the copies (all of them opened: %s)", { timeout: 300_000 }, async (opened) => {
		const few = await listed(3, opened), many = await listed(20, opened);
		expect(many, `${few} for 3 notes, ${many} for 20`).toBeLessThan(7);
		expect(many - few, `${few} for 3 notes, ${many} for 20`).toBeLessThan(3);
	});

	it("a note with blocks that is opened alone, and no copy, lists each ink folder once", async () => {
		const v = await vaultOf(1), s = start(v, pane);
		s.openPane(OTHER);
		await s.settle(3000);
		const from = s.trace.length;
		s.step = bigFolder(208);
		s.openPane(pairs(1)[0]!.from);
		await s.settle(3000);
		expect(s.trace.slice(from).filter((line) => line.startsWith("list "))).toEqual([`list ${INK}`, "list handwriting"]);
		expect(inkFiles(v)).toHaveLength(4);
	});
});

describe("one listing for all who ask at the same time", () => {
	type Listed = { files: string[]; folders: string[] };
	function vault() {
		const files = ["old.json"], runs: { folder: string; end: (err?: Error) => void; answer: Promise<Listed> }[] = [];
		const adapter = {
			list: (folder: string): Promise<Listed> => {
				const there = { files: [...files], folders: [] };
				let end = (_err?: Error): void => {};
				const answer = new Promise<Listed>((go, stop) => (end = (err) => (err ? stop(err) : go(there))));
				runs.push({ folder, end, answer });
				return answer;
			},
		} as unknown as Parameters<typeof listTogether>[0];
		const begun = (): string[] => runs.map((r) => r.folder);
		return { files, runs, adapter, begun, ask: (folder = INK): Promise<Listed> => listTogether(adapter, folder) };
	}
	const quiet = async (): Promise<void> => {
		for (let i = 0; i < 20; i++) await Promise.resolve();
	};

	it("asked alone it is the vault's own listing, begun at once", async () => {
		const v = vault(), asked = v.ask();
		expect(v.begun()).toEqual([INK]);
		expect(asked).toBe(v.runs[0]!.answer);
		v.runs[0]!.end();
		expect((await asked).files).toEqual(["old.json"]);
	});

	it("who asks while one runs gets the one that began after the ask, never the running one, and all of them the same", async () => {
		const v = vault(), first = v.ask();
		v.files.push("after-the-first-began.json");
		const second = v.ask(), third = v.ask();
		await quiet();
		expect(v.begun(), "nothing begins beside the running one").toEqual([INK]);
		v.runs[0]!.end();
		await quiet();
		expect(v.begun(), "one for both of them").toEqual([INK, INK]);
		v.files.push("after-the-second-began.json");
		const fourth = v.ask();
		v.runs[1]!.end();
		await quiet();
		v.runs[2]!.end();
		expect((await first).files).toEqual(["old.json"]);
		for (const asked of [second, third]) expect((await asked).files).toEqual(["old.json", "after-the-first-began.json"]);
		expect((await fourth).files).toEqual(["old.json", "after-the-first-began.json", "after-the-second-began.json"]);
		expect(v.begun()).toHaveLength(3);
	});

	it("a refused one is refused for each who shares it and for nobody else, and the next ask lists again", async () => {
		const v = vault(), said = (asked: Promise<Listed>): Promise<string> => asked.then((l) => l.files.join(), (err: Error) => err.message);
		const first = said(v.ask()), second = said(v.ask()), third = said(v.ask());
		v.runs[0]!.end(new Error("EBUSY 1"));
		await quiet();
		v.runs[1]!.end(new Error("EBUSY 2"));
		expect(await Promise.all([first, second, third])).toEqual(["EBUSY 1", "EBUSY 2", "EBUSY 2"]);
		const fourth = said(v.ask());
		expect(v.begun()).toHaveLength(3);
		v.runs[2]!.end();
		expect(await fourth).toBe("old.json");
	});

	it("no answer is kept, and neither another folder nor another vault waits", async () => {
		const v = vault(), w = vault(), first = v.ask();
		v.runs[0]!.end();
		await first;
		v.files.push("new.json");
		const second = v.ask();
		expect(v.begun(), "asked again after the answer").toEqual([INK, INK]);
		void v.ask("handwriting");
		void w.ask();
		expect(v.begun()).toEqual([INK, INK, "handwriting"]);
		expect(w.begun()).toEqual([INK]);
		v.runs[1]!.end();
		expect((await second).files).toEqual(["old.json", "new.json"]);
	});
});
