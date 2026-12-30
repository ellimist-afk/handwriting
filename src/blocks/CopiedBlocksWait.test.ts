import { afterEach, describe, expect, it, vi } from "vitest";
import { changeFolder, migrateInkFolder } from "../persistence/InkFolder";
import { inlineInk } from "../inline/InkOverlay";
import { resumeCopySaves } from "../inline/InlineInkStorePersist";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { findInkOffPage, plainLook, restoreDoes, rowLine, rowName } from "../recover/FindInk";
import { findInkLookups } from "../recover/FindInkModal";
import { REPLACE_WORDS, replaceRow } from "../recover/ReplaceInk";
import { replaceHostFor } from "../recover/ReplaceInkHost";
import { canRecover } from "../recover/RecoverInk";
import {
	A, B, BODY, ID, addNote, blockPage, endSessions, idOf, inTurn, inkFiles, listOf, page, start, stroke, strokesOf, vaultWith, withId,
	type NoteWith, type Session, type Shown, type Vault,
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

const locks = (): string[] => shown.notices.filter((m) => /carry the same handwriting-page-id/.test(m));
const DECK = `${ID}.slides`;
const OTHER = "Other.md", THEIRS = "0b670000-0000-4000-8000-00000000000b";

type Rule = (op: string, path: string) => boolean;
const ofTheOriginal = (path: string): boolean => path.includes(ID);
const asks = (who: string): boolean => (new Error().stack ?? "").includes(who);
const THINGS: [string, Rule][] = [
	["the read of a block's page", (op, path) => op === "read" && path === page(`${ID}.block1`) && asks("PageStoreRemove")],
	["the read of the Slides page", (op, path) => op === "read" && path === page(DECK)],
	["the write of the copy's block", (op, path) => op === "write" && !ofTheOriginal(path) && path.includes(".block1.")],
	["the write of the copy's own page", (op, path) => op === "write" && /^\.handwriting\/[0-9a-f-]{36}\.json/.test(path) && !ofTheOriginal(path)],
];
const LIST: [string, Rule] = ["the ink folder's list", (op) => op === "list" && asks("copyPages")];
const DISKS: [string, number, number, boolean][] = [
	["5 ms a step", 5, 0, true],
	["5 ms a step, every third somebody else's", 5, 2, true],
	["20 ms a step, every second somebody else's", 20, 1, false],
];

async function deckVault(note: NoteWith = {}): Promise<Vault> {
	const v = await vaultWith(pane, note);
	v.files.set(page(DECK), serializePage({ ...emptyPage(DECK), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 }, slides: [{ index: 0, hash: "1a2b3c4d" }], strokes: [stroke("on-the-deck")] }));
	return v;
}
const FIFTY = Array.from({ length: 50 }, (_, i) => `Line ${i + 1}.`);
const fiftyVault = (): Promise<Vault> => vaultWith(pane, { body: `${FIFTY.join("\n\n")}\n`, over: FIFTY });
const cloneOf = (v: Vault): Vault => ({ files: new Map(v.files), mtimes: new Map(v.mtimes), texts: new Map(v.texts), storage: new Map(v.storage), owners: { ...v.owners } });

const holders = (v: Vault, id: string): string[] =>
	inkFiles(v).filter((f) => v.files.get(f)!.includes(`"${id}"`)).map((f) => f.replace(".handwriting/", "").replace(ID, "OLD").replace(v.texts.has(B) ? idOf(v, B) : ID, "COPY").replace(/^[0-9a-f-]{36}/, "own"));
const originalFiles = (v: Vault): [string, string][] => [...v.files].filter(([f]) => f.startsWith(`.handwriting/${ID}.`)).sort();
const pictures = (v: Vault): string[] => [...v.files.keys()].filter((f) => /^Original 1\.block[0-9]+\.svg$/.test(f) && v.files.get(f) !== "");

type Strokes = PageData["strokes"];
const asSaved = (...strokes: Strokes): Strokes => parsePage(serializePage({ ...emptyPage("x"), surface: "inline", strokes }), "x").data.strokes;
async function rowsWith(s: Session, ids: string[]): Promise<[Strokes, boolean][]> {
	const turn = s.step;
	s.step = null;
	const { rows } = await findInkOffPage(s.disk as never, s.p.store.inkFolders(), { ...findInkLookups(s.p), censusReady: true }).finally(() => (s.step = turn));
	return rows.filter((r) => ids.some((id) => s.v.files.get(r.path)!.includes(`"${id}"`))).map((r): [Strokes, boolean] => [parsePage(s.v.files.get(r.path)!, r.pageId!).data.strokes, canRecover(r)]);
}

function expectWhole(v: Vault, more: string[] = [], blocks = [["ink1"], ["ink2"], ["ink3"]]): void {
	const id = idOf(v, B);
	expect.soft(id, "an id of its own").not.toBe(ID);
	expect.soft(listOf(v, B).map((e) => e.block), "its list").toEqual(["own.block1", "own.block2", "own.block3"]);
	expect.soft([1, 2, 3].map((n) => strokesOf(v, `${id}.block${n}`)), "its blocks").toEqual(blocks);
	expect.soft(strokesOf(v, `${id}.slides`), "its Slides ink").toEqual(["on-the-deck"]);
	expect.soft(strokesOf(v, id), "its loose ink").toEqual(["loose", ...more]);
}

async function copied(s: Session): Promise<ReturnType<Session["openPane"]>> {
	s.put(B, s.v.texts.get(A)!);
	await vi.advanceTimersByTimeAsync(21);
	return s.openPane(B);
}
function failing(rule: Rule, after: number, forGood = false): { fails: (op: string, path: string) => number | undefined; hits: () => number } {
	let hits = 0;
	return { hits: () => hits, fails: (op, path) => (rule(op, path) && (++hits === 1 || forGood) ? after : undefined) };
}

async function turnedOff(s: Session): Promise<void> {
	let done = false;
	s.p.unloaded = true;
	void (s.p.finishPersistence() as Promise<void>).finally(() => (done = true));
	for (let i = 0; i < 4000 && !done; i++) await vi.advanceTimersByTimeAsync(5);
	s.end();
}

interface Walk { ms: number; every?: number; fails?: (op: string, path: string) => number | undefined; at: number[]; after: number; onCopy?: boolean; end?: (s: Session) => Promise<unknown> }
async function walk(base: Vault, { ms, every = 0, fails, at, after, onCopy = false, end = (s) => s.quit() }: Walk): Promise<void> {
	const v = cloneOf(base), s = start(v, pane), before = originalFiles(v), say = `strokes at ${at.join(" and ")} ms, the end ${after} ms later`;
	s.openPane(A);
	await s.settle(3000);
	s.step = inTurn(ms, { every, fails });
	await copied(s);
	const drawn: string[] = [];
	for (const [i, when] of at.entries()) {
		await vi.advanceTimersByTimeAsync(when - (at[i - 1] ?? 0));
		if (inlineInk.isDuplicateLocked(B)) continue;
		drawn.push(`mine${i + 1}`);
		inlineInk.commitGesture(B, [stroke(`mine${i + 1}`, 300 + 20 * i)]);
	}
	await vi.advanceTimersByTimeAsync(after);
	await end(s);
	await expectOnePlace(v, before, drawn, say, onCopy);
}

async function expectOnePlace(v: Vault, before: [string, string][], drawn: string[], say: string, onCopy: boolean, spare = false): Promise<void> {
	for (const id of drawn) {
		const files = holders(v, id).filter((f) => f.endsWith(".json"));
		if (spare) expect.soft(files.sort(), `${say}: the copy and one page of its own have ${id}`).toEqual(["COPY.json", "own.json"]);
		else expect.soft(files, `${say}: one file has ${id}`).toHaveLength(1);
		expect.soft(holders(v, id).join(" "), `${say}: not the original's`).not.toMatch(/OLD/);
	}
	expect.soft(originalFiles(v), `${say}: the original's files`).toEqual(before);
	const again = start(v, pane);
	await again.settle();
	again.openPane(A);
	again.openPane(B);
	await again.settle();
	const on = strokesOf(v, idOf(v, B))!.filter((x) => x.startsWith("mine")), rows = (await again.recover()).filter((f) => v.files.get(f)!.includes('"mine'));
	if (spare) expect.soft([on, await rowsWith(again, drawn)], `${say}: on the copy once, and whole in one row that holds nothing else`).toEqual([drawn, [[asSaved(...drawn.map((id) => stroke(id, 300))), true]]]);
	else if (onCopy || on.length > 0) expect.soft([on, rows], `${say}: on the copy, and nowhere else`).toEqual([drawn, []]);
	else expect.soft(rows, `${say}: one row in Ink recovery`).toHaveLength(drawn.length > 0 ? 1 : 0);
	expect.soft(originalFiles(v), `${say}: the original after the start`).toEqual(before);
	expectWhole(v, on);
	again.end();
}

describe("a step of the repair fails", () => {
	it.each(THINGS)("%s fails after a minute: the copy is locked and says so once, nothing is written after that, its strokes are in a page of their own; opened again it is whole, with them", async (_what, rule) => {
		const v = await deckVault(), s = start(v, pane), before = originalFiles(v), failed = failing(rule, 60_000);
		s.openPane(A).close();
		await s.settle(2000);
		s.step = inTurn(5, { every: 2, fails: failed.fails });
		const copy = await copied(s);
		await s.settle(10);
		inlineInk.commitGesture(B, [stroke("mine", 300)]);
		await s.settle(59_000);
		expect(failed.hits(), "premise").toBe(1);
		expect(inlineInk.isDuplicateLocked(B), "it still waits").toBe(false);
		expect(locks()).toEqual([]);
		await s.settle(5000);
		expect(inlineInk.isDuplicateLocked(B), "locked").toBe(true);
		expect(locks(), "and it says so").toHaveLength(1);
		expect(holders(v, "mine"), "the stroke is in a page of its own").toEqual(["own.json"]);
		const then = new Map(v.files);
		copy.close();
		await s.settle(30_000);
		expect(v.files, "no file is written after that").toEqual(then);
		expect(idOf(v, B)).toBe(ID);
		s.openPane(B).close();
		await s.settle();
		expectWhole(v, ["mine"]);
		expect(inlineInk.isDuplicateLocked(B)).toBe(false);
		expect(originalFiles(v), "the original").toEqual(before);
	});

	it("the ink folder's list fails after a minute, once: it is asked again, and the copy is whole with its stroke, with no lock and no message", async () => {
		const v = await deckVault(), s = start(v, pane), before = originalFiles(v), failed = failing(LIST[1], 60_000);
		s.step = inTurn(5, { every: 2, fails: failed.fails });
		await copied(s);
		await s.settle(10);
		inlineInk.commitGesture(B, [stroke("mine", 300)]);
		await s.settle(59_000);
		expect([failed.hits(), idOf(v, B)], "premise: it waits").toEqual([1, ID]);
		await s.settle(20_000);
		expectWhole(v, ["mine"]);
		expect(locks()).toEqual([]);
		expect(originalFiles(v), "the original").toEqual(before);
	});

	it.each([...THINGS, LIST])("%s refused, and a normal close: the copy's two strokes are in one place, never in the original, and the next start makes the copy whole", async (_what, rule) => {
		const base = await deckVault();
		for (const at of [[0, 30], [10, 60]]) for (const after of [15, 100, 1000, 5000]) await walk(base, { ms: 5, every: 2, fails: failing(rule, 5, true).fails, at, after });
		await walk(base, { ms: 5, every: 2, fails: failing(rule, 60_000).fails, at: [10, 60], after: 60_500 });
	});

	async function closedInTheSave(v: Vault, rule: Rule, hang: number): Promise<[string, string][]> {
		const s = start(v, pane), before = originalFiles(v), refused = failing(rule, 5, true);
		let hung = 0;
		s.step = inTurn(5, { fails: refused.fails, takes: (op, path) => (op === "write" && !ofTheOriginal(path) && refused.hits() > 0 && !rule(op, path) && ++hung === 1 ? hang : undefined) });
		await copied(s);
		await s.settle(40);
		inlineInk.commitGesture(B, [stroke("mine", 300)]);
		for (let i = 0; i < 2000 && hung === 0; i++) await vi.advanceTimersByTimeAsync(5);
		expect(hung, "premise: that save is on its way").toBe(1);
		await vi.advanceTimersByTimeAsync(50);
		await s.quit();
		return before;
	}

	it.each([...THINGS, LIST].flatMap(([what, rule]) => [200, 2000].map((hang): [string, number, Rule] => [what, hang, rule])))("%s refused, the save of the copy's stroke takes %i ms and the close comes in between: the stroke is in one page of its own as the window goes, and in no second", async (_what, hang, rule) => {
		const v = await deckVault(), before = await closedInTheSave(v, rule, hang);
		expect(holders(v, "mine")).toEqual(["own.json"]);
		expect(originalFiles(v)).toEqual(before);
	});

	it.each([[200, ["OLD.json", "own.json"]], [500, ["own.json", "own.json"]], [2000, ["own.json", "own.json"]]])("no blocks, the original's Slides page refused, the save of the copy's stroke takes %i ms and the close comes in between: the close does not wait for it, and when it is slow the original's files stay as they were", async (hang, files) => {
		const v = await deckVault({ over: [] }), before = await closedInTheSave(v, THINGS[1]![1], hang);
		expect(holders(v, "mine").sort()).toEqual(files);
		if (hang > 200) expect(originalFiles(v)).toEqual(before);
	});
});

describe("Obsidian closed, or the plugin turned off, in the middle of the repair", () => {
	it.each(DISKS)("a normal close at each moment of the repair, %s: the copy's stroke is in one file, on the copy if there is time for it, the original's files are byte for byte the same, and the next start makes the copy whole", async (_what, ms, every, onCopy) => {
		const base = await deckVault();
		for (let after = 0; after <= (every ? 45 : 60) * ms * (every === 1 ? 2 : 1); after += 3 * ms) await walk(base, { ms, every, at: [2 * ms], after, onCopy });
	});

	it.each([true, false])("the first or the second write of the copy's own page after the stroke takes up to two seconds, and a normal close comes at each moment of it (the copy opened at once: %s): the stroke is in one place, on the copy when that write is through in a second", async (atOnce) => {
		const base = await deckVault();
		for (const open of [true, false]) for (const nth of [1, 2]) for (const hold of [200, 500, 1000, 2000]) for (const after of [0, 50, 150, 400, 900, 1900].filter((x) => x <= hold + 50)) {
			const v = cloneOf(base), s = start(v, pane), before = originalFiles(v), say = `write ${nth} takes ${hold} ms, closed after ${after}, the original ${open ? "open" : "closed"}`;
			if (open) s.openPane(A);
			await s.settle(3000);
			let drawn = false, seen = 0;
			s.step = inTurn(5, { takes: (op, path) => (drawn && op === "write" && /^\.handwriting\/[0-9a-f-]{36}(\+save-local)?\.json/.test(path) && !ofTheOriginal(path) && ++seen === nth ? hold : undefined) });
			s.put(B, v.texts.get(A)!);
			if (!atOnce) await vi.advanceTimersByTimeAsync(21);
			s.openPane(B);
			await vi.advanceTimersByTimeAsync(6);
			inlineInk.commitGesture(B, [stroke("mine1", 300)]);
			drawn = true;
			for (let i = 0; i < 4000 && seen < nth; i++) await vi.advanceTimersByTimeAsync(1);
			expect.soft(seen, `${say}: premise, it was asked`).toBe(nth);
			await vi.advanceTimersByTimeAsync(after);
			await s.quit();
			await expectOnePlace(v, before, ["mine1"], say, hold <= 1000);
		}
	});

	it.each([[true, true], [true, false], [false, true], [false, false]])("closed before the repair begins, by a close that another note's save holds for two seconds (the copy opened at once: %s, by a quit: %s): the stroke is in one place and never in the original", async (atOnce, byQuit) => {
		const base = await deckVault();
		for (const list of [5, 100, 200, 300, 400]) for (const after of [0, 5, 10, 15, 20, 40]) {
			const v = cloneOf(base), s = start(v, pane), before = originalFiles(v);
			await s.settle(3000);
			s.step = inTurn(1, { takes: (op) => (op === "list" ? list : undefined) });
			s.put(B, v.texts.get(A)!);
			if (!atOnce) await vi.advanceTimersByTimeAsync(21);
			s.openPane(B);
			await vi.advanceTimersByTimeAsync(6);
			inlineInk.commitGesture(B, [stroke("mine1", 300)]);
			await vi.advanceTimersByTimeAsync(after);
			inlineInk.trackPersist(new Promise(() => {}), "another note's save");
			await (byQuit ? s.quit() : turnedOff(s));
			await expectOnePlace(v, before, ["mine1"], `a list ${list} ms, closed after ${after}`, false);
		}
	});

	async function closedEarly(base: Vault, { ms, list, lag, at = 6, after, hang = 0, quit = true, now = async () => {} }: { ms: number; list: number; lag: number; at?: number; after: number; hang?: number; quit?: boolean; now?: (s: Session) => Promise<void> }): Promise<{ v: Vault; took: number }> {
		const v = cloneOf(base), s = start(v, pane, { lag });
		s.openPane(OTHER);
		await s.settle(3000);
		let hung = 0, n = 0;
		s.step = inTurn(ms, { takes: (op, path) => (op === "list" ? list : hang > 0 && op === "write" && path.includes(THEIRS) && ++hung === 1 ? hang : ms === 0 ? ++n % 2 : undefined) });
		s.put(B, v.texts.get(A)!);
		s.openPane(B);
		await vi.advanceTimersByTimeAsync(at);
		inlineInk.commitGesture(B, [stroke("mine1", 300)]);
		await vi.advanceTimersByTimeAsync(after);
		inlineInk.commitGesture(OTHER, [stroke("theirs", 200)]);
		await now(s);
		const from = Date.now();
		await (quit ? s.quit() : turnedOff(s));
		return { v, took: Date.now() - from };
	}
	const EARLY: [string, number, number, number][] = [
		["a quiet disk, 20 ink files", 0, 1, 0], ["a quiet disk, 700 ink files", 0, 28, 0], ["a quiet disk, 5,000 ink files, another save hangs for two seconds", 0, 210, 2000],
		["5 ms a step, a list 300 ms", 5, 300, 0], ["20 ms a step, a list 300 ms", 20, 300, 0],
	];
	it.each(EARLY.flatMap(([what, ms, list, hang]) => [20, 200].flatMap((lag) => [true, false].map((quit): [string, number, boolean, number, number, number] => [what, lag, quit, ms, list, hang]))))("closed just after a stroke on a copy opened at once, %s, Obsidian reads the copy %i ms late (a quit: %s): the stroke is never in the original, on the copy or in one row when the repair had begun, in both when it begins as the close goes on, and the other note's is in its note", async (_what, lag, quit, ms, list, hang) => {
		const base = await deckVault();
		addNote(base, { id: THEIRS, path: OTHER, body: "Another note.\n", over: [], loose: ["old"] });
		for (const after of [0, 5, 10, 15, 30, 100, 200, 400]) {
			const { v } = await closedEarly(base, { ms, list, lag, after, hang, quit }), before = originalFiles(base), say = `closed after ${after}`;
			expect.soft(originalFiles(v), `${say}: the original's files`).toEqual(before);
			expect.soft(holders(v, "mine1").join(" "), `${say}: not the original's`).not.toMatch(/OLD/);
			const known = lag <= after + 6;
			const again = start(v, pane);
			await again.settle();
			for (const path of [A, B, OTHER]) again.openPane(path);
			await again.settle();
			const on = strokesOf(v, idOf(v, B))!.filter((x) => x === "mine1").length, rows = (await again.recover()).filter((f) => v.files.get(f)!.includes('"mine1"')).length;
			if (known) expect.soft(on + rows, `${say}: in one place`).toBe(1);
			else if (quit && lag === 20 && ms === 0 && hang === 0) expect.soft([on, holders(v, "mine1").sort(), await rowsWith(again, ["mine1"])], `${say}: on the copy once, and whole in one row that holds nothing else`).toEqual([1, ["COPY.json", "own.json"], [[asSaved(stroke("mine1", 300)), true]]]);
			else expect.soft(on + rows, `${say}: in one place at most`).toBeLessThan(2);
			expect.soft(originalFiles(v), `${say}: the original after the start`).toEqual(before);
			expect.soft(strokesOf(v, THEIRS), `${say}: the other note's stroke`).toEqual(["old", "theirs"]);
			expectWhole(v, on > 0 ? ["mine1"] : []);
			again.end();
		}
	});

	it.each([20, 200].flatMap((lag) => [["renamed", 20, 300, lag], ["trashed", 20, 300, lag], ["renamed", 0, 1, lag], ["trashed", 0, 1, lag]] as [string, number, number, number][]))("closed just after a stroke on the copy, and the original %s in that moment (%i ms a step, a list %i ms, the copy read %i ms late): the stroke is on the copy or in one row, and never in the original", async (what, ms, list, lag) => {
		const base = await deckVault(), renamed = "Renamed.md";
		addNote(base, { id: THEIRS, path: OTHER, body: "Another note.\n", over: [], loose: ["old"] });
		for (const wait of [0, 5, 30]) for (const after of [0, 10, 30, 100, 200, 400]) {
			const now = async (s: Session): Promise<void> => {
				if (what === "renamed") s.rename(A, renamed);
				else void s.trash(A);
				await vi.advanceTimersByTimeAsync(wait);
			};
			const { v } = await closedEarly(base, { ms, list, lag, after, now }), say = `closed ${wait} after that, ${after} after the stroke`, known = lag <= after + 6;
			const again = start(v, pane);
			await again.settle();
			for (const path of [renamed, B].filter((p) => v.texts.has(p))) again.openPane(path);
			await again.settle();
			const id = idOf(v, B), on = (strokesOf(v, id) ?? []).filter((x) => x === "mine1").length, rows = (await again.recover()).filter((f) => v.files.get(f)!.includes('"mine1"')).length;
			if (known) expect.soft(on + rows, `${say}: on the copy ${on}, rows ${rows}`).toBeGreaterThan(0);
			expect.soft([on, rows].every((n) => n < 2), `${say}: on the copy ${on}, rows ${rows}`).toBe(true);
			if (what === "renamed") {
				expect.soft(id, `${say}: an id of its own`).not.toBe(ID);
				expect.soft(strokesOf(v, idOf(v, renamed)), `${say}: the original's own ink`).toEqual(["loose"]);
			}
			expect.soft(strokesOf(v, id), `${say}: the copy has the note's ink`).toContain("loose");
			expect.soft(listOf(v, B), `${say}: and its blocks`).toHaveLength(3);
			again.end();
		}
	});

	it("closed while the repair has read nothing yet and no record lists the blocks: a page of its own, never the original's", async () => {
		const base = await deckVault();
		for (const after of [50, 300, 1000, 2500]) {
			const v = cloneOf(base), s = start(v, pane), before = originalFiles(v), say = `closed after ${after}`, turn = inTurn(5);
			await s.settle(3000);
			let own = 0, copying = 0;
			s.step = (op, path, to) => {
				if (op === "read" && path === page(ID) && asks("PageStoreRemove")) return copying++ === 0 ? new Promise((go) => void setTimeout(go, 6000)) : turn(op, path, to);
				if (op === "read" && path === page(ID) && own++ === 0) throw new Error("EBUSY");
				return turn(op, path, to);
			};
			await copied(s);
			await vi.advanceTimersByTimeAsync(40);
			inlineInk.commitGesture(B, [stroke("mine1", 300)]);
			await vi.advanceTimersByTimeAsync(after);
			expect.soft([copying, own > 0, inlineInk.isDuplicateLocked(B)], `${say}: premise, it hangs in its first read and is not locked`).toEqual([1, true, false]);
			await s.quit();
			expect.soft(holders(v, "mine1"), say).toEqual(["own.json"]);
			await expectOnePlace(v, before, ["mine1"], say, false);
		}
	});

	it("a note with blocks that is only held while Obsidian loads, no copy: at a close its stroke goes into its own page, as ever", async () => {
		const v = await deckVault(), s = start(v, pane), blocks = listOf(v, A);
		s.p.pageIdWatchReady = false;
		(s.p.settings as { pageOwners: Record<string, string> }).pageOwners = {};
		s.openPane(A);
		await s.settle(1000);
		inlineInk.commitGesture(A, [stroke("mine1", 300)]);
		await s.settle(3000);
		expect(strokesOf(v, ID), "premise: it is held").toEqual(["loose"]);
		await s.quit();
		expect(strokesOf(v, ID)).toEqual(["loose", "mine1"]);
		expect(listOf(v, A)).toEqual(blocks);
		expect(inkFiles(v).filter((f) => v.files.get(f)!.includes('"mine1"'))).toEqual([page(ID)]);
	});

	it.each([[1, 1], [1, 28], [5, 28]])("the repair begins as the close's wait for it runs out, %i ms a step, a list %i ms, another save hangs for two seconds: ended in good time, the stroke in one place and never in the original", async (ms, list) => {
		const base = await deckVault();
		addNote(base, { id: THEIRS, path: OTHER, body: "Another note.\n", over: [], loose: ["old"] });
		for (const lag of [900, 1100, 1150, 1180, 1190, 1195, 1200, 1205, 1210, 1220, 1250, 1500]) {
			const { v, took } = await closedEarly(base, { ms, list, lag, after: 0, hang: 2000 }), say = `Obsidian reads the copy ${lag} ms late`;
			expect.soft(took, `${say}: how long the close took`).toBeLessThan(2900);
			await expectOnePlace(v, originalFiles(base), ["mine1"], say, false);
			expect.soft(strokesOf(v, THEIRS), `${say}: the other note's stroke`).toEqual(["old", "theirs"]);
		}
	});

	it.each([["write", true], ["rename", true], ["write", false]])("the close's wait runs out in each %s of the copying, one after the other (a quit: %s): the original byte for byte as it was, the stroke in one row and no second, the copy whole at the next start", async (step, quit) => {
		const base = await deckVault();
		let last = 0;
		for (let nth = 1; nth <= 12; nth++) {
			const v = cloneOf(base), s = start(v, pane), before = originalFiles(v);
			await s.settle(3000);
			let seen = 0;
			s.step = inTurn(2, { takes: (op, path) => (op === step && !ofTheOriginal(path) && asks("PageStoreRemove") && ++seen === nth ? 1300 : undefined) });
			await copied(s);
			inlineInk.commitGesture(B, [stroke("mine1", 300)]);
			for (let i = 0; i < 2000 && seen < nth; i++) await vi.advanceTimersByTimeAsync(1);
			if (seen < nth) break;
			last = nth;
			await (quit ? s.quit() : turnedOff(s));
			await expectOnePlace(v, before, ["mine1"], `${step} ${nth}`, false);
		}
		expect(last, "premise: three blocks, the Slides page and the note's own page").toBe(5);
	});

	it.each([[20, 1], [20, 28], [200, 1], [200, 28]])("a stroke in the last ms before Obsidian reads the copy %i ms late, or just after, a quiet disk, a list %i ms, and closed at once: never in the original, and on the copy when it was read; closed before that, on the copy once and in one row of Ink recovery", async (lag, list) => {
		const base = await deckVault();
		addNote(base, { id: THEIRS, path: OTHER, body: "Another note.\n", over: [], loose: ["old"] });
		for (const at of [lag - 10, lag - 5, lag - 1, lag, lag + 5]) for (const after of [0, 2, 5, 8, 10, 15]) {
			const { v } = await closedEarly(base, { ms: 0, list, lag, at, after }), say = `drawn at ${at}, closed ${after} later`;
			const none = holders(v, "mine1").length === 0, early = at + after < lag - 1;
			if (at + after > lag || early) expect.soft(none, `${say}: in a file`).toBe(false);
			await expectOnePlace(v, originalFiles(base), none ? [] : ["mine1"], say, false, early);
		}
	});

	async function restoreRefused(s: Session, say: string): Promise<void> {
		const { v } = s, lookups = findInkLookups(s.p);
		s.step = null;
		const rows = (await findInkOffPage(s.disk as never, s.p.store.inkFolders(), lookups)).rows.filter((r) => v.files.get(r.path)!.includes('"mine1"'));
		expect(rows.map((r) => [rowName(r), rowLine(r), canRecover(r)]), `${say}: one row`).toEqual([["Missing note", "1 stroke", true]]);
		const host = replaceHostFor(s.p, lookups), files = new Map(v.files);
		host.openNote = () => ({ path: B, pageId: idOf(v, B) });
		for (const press of ["pressed", "pressed again"]) {
			expect(await replaceRow(rows[0]!, host), `${say}, ${press}`).toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
			await s.settle();
			expect(inlineInk.strokes(B).map((x) => x.id), `${say}, ${press}: once on the screen`).toEqual(["loose", "mine1"]);
			expect(v.files, `${say}, ${press}: nothing is saved`).toEqual(files);
		}
		expectWhole(v, ["mine1"]);
	}

	it.each(["the app put away", "Obsidian closed"])("a copy drawn on, %s before Obsidian has read it, and read then: the stroke is on the copy, and in one row of Ink recovery; Restore with the copy open, in that session and after a new start, says that the note has ink and neither draws nor saves it a second time", async (end) => {
		const base = await deckVault(), before = originalFiles(base);
		addNote(base, { id: THEIRS, path: OTHER, body: "Another note.\n", over: [], loose: ["old"] });
		let v = cloneOf(base);
		if (end === "Obsidian closed") ({ v } = await closedEarly(base, { ms: 0, list: 1, lag: 20, at: 10, after: 5 }));
		else {
			const s = start(v, pane, { lag: 200 });
			await s.settle(3000);
			s.put(B, v.texts.get(A)!);
			s.openPane(B);
			await vi.advanceTimersByTimeAsync(40);
			inlineInk.commitGesture(B, [stroke("mine1", 300)]);
			await vi.advanceTimersByTimeAsync(40);
			s.p.flushOnHide();
			await s.settle(20_000);
			expect(holders(v, "mine1").sort(), "premise: on the copy and on a page of its own").toEqual(["COPY.json", "own.json"]);
			await restoreRefused(s, "the same session");
			await s.quit();
		}
		expect(holders(v, "mine1").sort(), "on the copy and on a page of its own").toEqual(["COPY.json", "own.json"]);
		const again = start(v, pane);
		await again.settle();
		again.openPane(B);
		await again.settle();
		await restoreRefused(again, "a new start");
		expect(originalFiles(v), "the original's files").toEqual(before);
	});

	it("the folder's list hangs in the repair, Obsidian closed and the plugin turned off after it: they wait for the copy once, 1.2 seconds in all", async () => {
		const v = await deckVault(), s = start(v, pane), before = originalFiles(v), turn = inTurn(1), tasks: (() => Promise<void>)[] = [];
		s.step = (op, path, to) => (op === "list" && asks("copyPages") ? new Promise(() => {}) : turn(op, path, to));
		await copied(s);
		await vi.advanceTimersByTimeAsync(40);
		inlineInk.commitGesture(B, [stroke("mine1", 300)]);
		await vi.advanceTimersByTimeAsync(100);
		const took = async (work: () => Promise<unknown>): Promise<number> => {
			const from = Date.now();
			let done = false;
			void work().finally(() => (done = true));
			for (let i = 0; i < 2000 && !done; i++) await vi.advanceTimersByTimeAsync(5);
			return Date.now() - from;
		};
		s.p.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
		const quit = await took(() => Promise.all(tasks.map((task) => task())));
		expect(quit, "the close").toBeGreaterThan(1190);
		expect(quit, "the close").toBeLessThan(1400);
		expect(holders(v, "mine1")).toEqual(["own.json"]);
		expect(await took(() => s.p.finishPersistence() as Promise<void>), "turned off after it").toBeLessThan(150);
		s.end();
		await expectOnePlace(v, before, ["mine1"], "closed", false);
	});

	it("the folder's list hangs in the repair and another note's save never ends, Obsidian closed: both are waited for at the same time, and the copy's stroke is in a page of its own before the window goes", async () => {
		const v = await deckVault(), s = start(v, pane), before = originalFiles(v), turn = inTurn(1);
		s.step = (op, path, to) => (op === "list" && asks("copyPages") ? new Promise(() => {}) : turn(op, path, to));
		await copied(s);
		await vi.advanceTimersByTimeAsync(40);
		inlineInk.commitGesture(B, [stroke("mine1", 300)]);
		await vi.advanceTimersByTimeAsync(100);
		inlineInk.trackPersist(new Promise(() => {}), "another note's save");
		expect(await s.quit(), "the close").toBeLessThan(2900);
		await expectOnePlace(v, before, ["mine1"], "closed", false);
	});

	it("fifty blocks at 20 ms a step, a normal close all through the repair: before the window goes the stroke is in one file, on the copy when the repair ends in the close's wait, else in a page of its own that Ink recovery lists", async () => {
		const base = await fiftyVault();
		let first = -1;
		for (const after of [400, 2800, 6000, 8400, 9200, 10_000, 10_800, 11_600]) {
			const v = cloneOf(base), s = start(v, pane), before = originalFiles(v);
			await s.settle(3000);
			s.step = inTurn(20);
			await copied(s);
			await vi.advanceTimersByTimeAsync(60);
			inlineInk.commitGesture(B, [stroke("mine", 300)]);
			await vi.advanceTimersByTimeAsync(after);
			const was = idOf(v, B) !== ID, from = Date.now();
			await s.quit();
			const there = idOf(v, B) !== ID;
			if (there && first < 0) first = after;
			expect.soft(holders(v, "mine"), `closed after ${after}`).toEqual([there ? "COPY.json" : "own.json"]);
			if (!was) expect.soft(Date.now() - from, `closed after ${after}: how long`).toBeLessThan(2500);
			expect.soft(originalFiles(v)).toEqual(before);
			const again = start(v, pane);
			await again.settle();
			again.openPane(B);
			await again.settle();
			const rows = (await again.recover()).filter((f) => v.files.get(f)!.includes('"mine"'));
			expect.soft([strokesOf(v, idOf(v, B)), rows.length], `closed after ${after}, then started`).toEqual(there ? [["loose", "mine"], 0] : [["loose"], 1]);
			expect.soft(listOf(v, B), `closed after ${after}, then started`).toHaveLength(50);
			again.end();
		}
		expect(first, "the first close with the stroke on the copy").toBeGreaterThan(9000);
		expect(first).toBeLessThan(11_200);
	});

	it("the plugin turned off in the middle: the same", async () => {
		const base = await deckVault();
		for (const after of [0, 50, 150, 250]) {
			await walk(base, { ms: 5, every: 2, at: [10], after, end: turnedOff });
		}
	});

	it("ended after the copy's save and before its pictures: the next start draws every block and writes the missing pictures, and no ink file changes by it", async () => {
		const base = await deckVault();
		let without = 0;
		for (let more = 0; more <= 400; more += 40) {
			const v = cloneOf(base), s = start(v, pane);
			s.step = inTurn(5);
			await copied(s);
			await s.settle(40);
			inlineInk.commitGesture(B, [stroke("mine", 300)]);
			for (let i = 0; i < 2000 && holders(v, "mine").join() !== "COPY.json"; i++) await vi.advanceTimersByTimeAsync(5);
			await vi.advanceTimersByTimeAsync(more);
			if (pictures(v).length < 3) without++;
			s.end();
			const ink = new Map(inkFiles(v).map((f) => [f, v.files.get(f)])), again = start(v, pane);
			await again.settle(1000);
			const copy = again.openPane(B);
			await again.settle();
			expect.soft(copy.blocks().map((b) => b.block), `${more} ms after the save: the open copy`).toEqual(["own.block1", "own.block2", "own.block3"]);
			expect.soft(pictures(v), `${more} ms after the save: the pictures`).toHaveLength(3);
			expect.soft(new Map(inkFiles(v).map((f) => [f, v.files.get(f)])), `${more} ms after the save: the ink files`).toEqual(ink);
			expectWhole(v, ["mine"]);
			again.end();
		}
		expect(without, "premise: some ends came before the last picture").toBeGreaterThan(3);
	});
});

describe("the app hidden while the copy is made", () => {
	async function hidden(base: Vault, { ms, every = 0, after, open = true, fails }: { ms: number; every?: number; after: number; open?: boolean; fails?: (op: string, path: string) => number | undefined }): Promise<{ v: Vault; s: Session }> {
		const v = cloneOf(base), s = start(v, pane);
		if (open) s.openPane(A);
		s.openPane(OTHER);
		await s.settle(3000);
		s.step = inTurn(ms, { every, fails });
		await copied(s);
		await vi.advanceTimersByTimeAsync(6);
		inlineInk.commitGesture(B, [stroke("mine1", 300)]);
		await vi.advanceTimersByTimeAsync(after);
		inlineInk.commitGesture(OTHER, [stroke("theirs", 200)]);
		s.p.flushOnHide();
		return { v, s };
	}
	const withOther = async (): Promise<Vault> => {
		const base = await deckVault();
		addNote(base, { id: THEIRS, path: OTHER, body: "Another note.\n", over: [], loose: ["old"] });
		return base;
	};
	const rowsOf = async (s: Session): Promise<string[]> => (await s.recover()).filter((f) => s.v.files.get(f)!.includes('"mine1"'));

	it.each([[5, 0, true], [5, 0, false], [5, 2, true], [20, 0, true], [20, 0, false]])("the app goes on, %i ms a step, foreign after %i, the original open: %s: the copy is made all the same, whole, with the stroke once and no message, and the original's files are as they were; at most one more row holds that stroke, and nothing else", async (ms, every, open) => {
		const base = await withOther();
		let spare = 0;
		for (let after = 0; after <= 60 * ms; after += 3 * ms) {
			const { v, s } = await hidden(base, { ms, every, after, open }), say = `hidden after ${after}`;
			await s.settle(20_000);
			expectWhole(v, ["mine1"]);
			expect.soft([locks(), originalFiles(v)], say).toEqual([[], originalFiles(base)]);
			const rows = await rowsOf(s);
			expect.soft(rows.map((f) => strokesOf(v, f.slice(".handwriting/".length, -".json".length))), say).toEqual(rows.length ? [["mine1"]] : []);
			spare += rows.length;
			s.end();
		}
		expect(spare, "premise: some hides came while the blocks were copied").toBeGreaterThan(3);
	});

	it.each([[5, 0], [5, 2], [20, 0]])("the app ended by force some steps after the hide, %i ms a step, foreign after %i: the other note's stroke is in a file four steps later, the copy's too once its ink file was read before the hide, else after that read, never in the original, and the next start makes the copy whole", async (ms, every) => {
		const base = await withOther(), foreign = every ? 2 : 1;
		for (let after = 0; after <= 48 * ms; after += 4 * ms) for (const steps of [0, 1, 4, 10, 30]) {
			const { v, s } = await hidden(base, { ms, every, after }), say = `hidden after ${after}, ended ${steps} steps later`;
			const read = inlineInk.byPath.get(B)?.load === "yes";
			for (let i = 0; !read && steps > 0 && i < 1000 && inlineInk.byPath.get(B)?.load !== "yes"; i++) await vi.advanceTimersByTimeAsync(1);
			await vi.advanceTimersByTimeAsync((steps + (read ? 0 : 4)) * ms * foreign);
			s.end();
			expect.soft(originalFiles(v), `${say}: the original's files`).toEqual(originalFiles(base));
			if (steps >= 4) expect.soft([holders(v, "mine1").length > 0, inkFiles(v).some((f) => v.files.get(f)!.includes('"theirs"'))], `${say}: in a file`).toEqual([true, true]);
			const again = start(v, pane);
			await again.settle();
			for (const path of [A, B, OTHER]) again.openPane(path);
			await again.settle();
			const on = strokesOf(v, idOf(v, B))!.filter((x) => x === "mine1");
			if (steps >= 4) expect.soft(on.length + (await rowsOf(again)).length, `${say}: on the copy or in a row`).toBeGreaterThan(0);
			expect.soft(originalFiles(v), `${say}: the original after the start`).toEqual(originalFiles(base));
			expectWhole(v, on);
			again.end();
		}
	});

	it("the row the hide leaves in Ink recovery: a missing note with one stroke; Restore, with the copy open, lays nothing on it a second time and says that it has ink; New note is there", async () => {
		const base = await withOther(), { v, s } = await hidden(base, { ms: 5, after: 80 });
		await s.settle(20_000);
		s.step = null;
		const lookups = findInkLookups(s.p), found = await findInkOffPage(s.disk as never, s.p.store.inkFolders(), lookups);
		const row = found.rows.find((r) => v.files.get(r.path)!.includes('"mine1"'))!;
		expect([rowName(row), rowLine(row), restoreDoes(row, plainLook(row)), canRecover(row)]).toEqual(["Missing note", "1 stroke", "Open a note first. Then this puts the ink on it.", true]);
		const host = replaceHostFor(s.p, lookups), files = new Map(v.files);
		host.openNote = () => ({ path: B, pageId: idOf(v, B) });
		expect(await replaceRow(row, host)).toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		await s.settle();
		expect(v.files).toEqual(files);
		expectWhole(v, ["mine1"]);
	});

	it.each([...THINGS, LIST])("%s refused after the hide, the app closed later: the hide's page is the stroke's one page", async (_what, rule) => {
		const base = await withOther();
		for (const after of [0, 10, 25, 40, 60]) for (const wait of [0, 40, 2000]) {
			const { v, s } = await hidden(base, { ms: 5, after, fails: failing(rule, 5, true).fails }), say = `hidden after ${after}, closed ${wait} later`;
			await vi.advanceTimersByTimeAsync(wait);
			await s.quit();
			await expectOnePlace(v, originalFiles(base), ["mine1"], say, false);
		}
	});

	it("hidden while the repair has read nothing yet and no record lists the blocks: never in the original's page, and on the copy once it is made", async () => {
		const base = await withOther(), v = cloneOf(base), s = start(v, pane), turn = inTurn(5);
		await s.settle(3000);
		let own = 0, copying = 0;
		s.step = (op, path, to) => {
			if (op === "read" && path === page(ID) && asks("PageStoreRemove")) return copying++ === 0 ? new Promise((go) => void setTimeout(go, 9000)) : turn(op, path, to);
			if (op === "read" && path === page(ID) && own++ === 0) throw new Error("EBUSY");
			return turn(op, path, to);
		};
		await copied(s);
		await vi.advanceTimersByTimeAsync(40);
		inlineInk.commitGesture(B, [stroke("mine1", 300)]);
		await vi.advanceTimersByTimeAsync(100);
		s.p.flushOnHide();
		await s.settle(7000);
		expect([copying, own > 0], "premise: it hangs in its first read").toEqual([1, true]);
		expect(holders(v, "mine1")).toEqual(["own.json"]);
		expect(originalFiles(v)).toEqual(originalFiles(base));
		await s.settle(20_000);
		expectWhole(v, ["mine1"]);
		expect([locks(), originalFiles(v)]).toEqual([[], originalFiles(base)]);
	});

	it.each([80, 120])("hidden %i ms after the stroke, and another note's ink file never answers: the copy's stroke is in a file a few steps later, it does not wait for that read", async (after) => {
		const base = await withOther(), v = cloneOf(base), s = start(v, pane), turn = inTurn(5);
		s.openPane(A);
		await s.settle(3000);
		s.step = (op, path, to) => (op === "read" && path === page(THEIRS) ? new Promise(() => {}) : turn(op, path, to));
		await copied(s);
		await vi.advanceTimersByTimeAsync(6);
		inlineInk.commitGesture(B, [stroke("mine1", 300)]);
		await vi.advanceTimersByTimeAsync(after);
		s.openPane(OTHER);
		await vi.advanceTimersByTimeAsync(1);
		s.p.flushOnHide();
		await vi.advanceTimersByTimeAsync(50);
		expect(idOf(v, B), "premise: the blocks are still copied").toBe(ID);
		expect(holders(v, "mine1")).toEqual(["own.json"]);
		await s.settle(20_000);
		expectWhole(v, ["mine1"]);
		expect([locks(), originalFiles(v)]).toEqual([[], originalFiles(base)]);
	});

	it("a sync brings the original's blocks after the open copy has read the ink file and before the repair reads it, and the app is hidden while they are copied: the copy's stroke goes into a page of its own, and the copy is not locked but made whole", async () => {
		const base = await deckVault(), v = cloneOf(base), bytes = v.files.get(page(ID))!, without = JSON.parse(bytes) as { blockPlaces?: unknown };
		delete without.blockPlaces;
		v.files.set(page(ID), JSON.stringify(without));
		const s = start(v, pane), wait = (ms: number): Promise<void> => new Promise((go) => void setTimeout(go, ms));
		await s.settle(3000);
		s.step = (op, path) => (op === "read" && path === page(ID) && asks("PageStoreRemove") ? wait(100) : LIST[1](op, path) ? wait(1500) : undefined);
		await copied(s);
		await vi.advanceTimersByTimeAsync(40);
		inlineInk.commitGesture(B, [stroke("mine1", 300)]);
		v.files.set(page(ID), bytes);
		await vi.advanceTimersByTimeAsync(100);
		s.p.flushOnHide();
		await vi.advanceTimersByTimeAsync(200);
		expect([idOf(v, B), holders(v, "mine1"), inlineInk.isDuplicateLocked(B)], "while the blocks are copied").toEqual([ID, ["own.json"], false]);
		await s.settle(20_000);
		expectWhole(v, ["mine1"]);
		expect([locks(), originalFiles(v)]).toEqual([[], originalFiles(base)]);
	});
});

describe("a quit that another plugin's failed task stops: Obsidian stays open", () => {
	async function stayedOpen(): Promise<{ v: Vault; s: Session; before: [string, string][] }> {
		const v = await deckVault(), tasks: (() => Promise<void>)[] = [];
		addNote(v, { id: THEIRS, path: OTHER, body: "Another note.\n", over: [], loose: ["old"] });
		const s = start(v, pane), before = originalFiles(v);
		s.openPane(OTHER);
		await s.settle(3000);
		s.step = inTurn(5);
		inlineInk.commitGesture(OTHER, [stroke("theirs", 200)]);
		s.p.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
		await vi.advanceTimersByTimeAsync(100);
		let done = false;
		void Promise.all(tasks.map((task) => task())).finally(() => (done = true));
		await vi.advanceTimersByTimeAsync(200);
		expect([tasks.length, done, strokesOf(v, THEIRS)], "premise: a quit with its saves done").toEqual([1, true, ["old", "theirs"]]);
		return { v, s, before };
	}
	const copyPages = (v: Vault): string[] => inkFiles(v).filter((f) => !ofTheOriginal(f) && f.includes(".block"));

	it.each([false, true])("a copy made 20 seconds later is whole with its stroke, with no lock and no message (Obsidian closed in the middle of its repair: %s; that close waits for it again)", async (closed) => {
		const { v, s, before } = await stayedOpen();
		await s.settle(20_000);
		await copied(s);
		await vi.advanceTimersByTimeAsync(10);
		inlineInk.commitGesture(B, [stroke("mine", 300)]);
		await vi.advanceTimersByTimeAsync(100);
		expect(idOf(v, B), "premise: in the middle of it").toBe(ID);
		if (closed) await s.quit();
		else await s.settle(20_000);
		expectWhole(v, ["mine"]);
		expect([locks(), holders(v, "mine"), originalFiles(v)]).toEqual([[], ["COPY.json"], before]);
	});

	it("a copy made two seconds later is locked and says so, and whole when it is opened again ten seconds on", async () => {
		const { v, s, before } = await stayedOpen();
		await s.settle(2000);
		const copy = await copied(s);
		await s.settle(2000);
		expect([inlineInk.isDuplicateLocked(B), locks().length > 0, idOf(v, B), copyPages(v)]).toEqual([true, true, ID, []]);
		copy.close();
		await s.settle(10_000);
		s.openPane(B);
		await s.settle();
		expectWhole(v);
		expect([inlineInk.isDuplicateLocked(B), originalFiles(v)]).toEqual([false, before]);
	});

	it("a copy made two seconds later, whose repair waits twelve seconds for a save of the original's block: that repair stays ended and writes nothing, and the next opening makes the copy whole", async () => {
		const { v, s } = await stayedOpen(), turn = s.step!;
		let held = 0;
		s.openPane(A);
		await s.settle(2000);
		s.step = (op, path, to) => (op === "write" && path.includes(`${ID}.block1`) && ++held === 1 ? new Promise((go) => void setTimeout(go, 12_000)) : turn(op, path, to));
		s.inBlock(A, `${ID}.block1`, (list) => [...list, stroke("late")]);
		const copy = await copied(s);
		await s.settle(4000);
		expect([held, inlineInk.isDuplicateLocked(B)], "premise: it waits for that save, and is locked").toEqual([1, true]);
		await s.settle(16_000);
		expect([strokesOf(v, `${ID}.block1`), idOf(v, B), copyPages(v)]).toEqual([["ink1", "late"], ID, []]);
		copy.close();
		s.openPane(B);
		await s.settle();
		expectWhole(v, [], [["ink1", "late"], ["ink2"], ["ink3"]]);
	});

	it.each([1500, 2500])("no quit called off, a close that another note's save holds to its last second, and Obsidian reads the copy %i ms late: no new time for it, none of its pages is written", async (lag) => {
		const v = await deckVault();
		addNote(v, { id: THEIRS, path: OTHER, body: "Another note.\n", over: [], loose: ["old"] });
		const s = start(v, pane, { lag }), before = originalFiles(v), turn = inTurn(2);
		s.openPane(OTHER);
		await s.settle(3000);
		s.step = (op, path, to) => (op === "write" && path.includes(THEIRS) ? new Promise(() => {}) : turn(op, path, to));
		s.put(B, v.texts.get(A)!);
		s.openPane(B);
		await vi.advanceTimersByTimeAsync(6);
		inlineInk.commitGesture(B, [stroke("mine1", 300)]);
		inlineInk.commitGesture(OTHER, [stroke("theirs", 200)]);
		const took = await s.quit();
		expect(took, "premise: to the end of its time").toBeGreaterThan(2900);
		expect(took).toBeLessThan(3100);
		expect([idOf(v, B), copyPages(v), originalFiles(v)]).toEqual([ID, [], before]);
		await expectOnePlace(v, before, holders(v, "mine1").length > 0 ? ["mine1"] : [], `read ${lag} ms late`, false);
	});
});

describe("Obsidian starts, and the notes are not counted yet or were counted with the original not read", () => {
	const GOES_ON = "hidden, and Obsidian goes on till the copy is made";
	const ENDS = ["closed", "hidden, and nothing more", GOES_ON];
	async function starting(base: Vault, { unread = false, remembered = true, copy = true } = {}) {
		const v = cloneOf(base), s = start(v, pane), p = s.p, cache = p.app.metadataCache, unseen = new Set(unread ? [A] : []);
		await s.settle(1000);
		const { getCache, getFileCache } = cache, check = p.checkPageIdentity, keep = Object.getPrototypeOf(p).persistOwners;
		cache.getCache = (path: string) => (unseen.has(path) ? null : getCache(path));
		cache.getFileCache = (file: { path: string }) => (unseen.has(file.path) ? null : getFileCache(file));
		p.checkPageIdentity = (path: string) => void (p.pageIdWatchReady && check.call(p, path));
		p.persistOwners = () => (keep.call(p), (v.owners = { ...p.settings.pageOwners }));
		p.pageIdWatchReady = false;
		p.pageIds.rebuild([]);
		v.owners = remembered ? { [ID]: A } : {};
		p.settings.pageOwners = { ...v.owners };
		if (copy) s.put(B, v.texts.get(A)!);
		await vi.advanceTimersByTimeAsync(21);
		return {
			v, s, before: originalFiles(v),
			count: (): void => {
				p.pageIdWatchReady = true;
				p.buildPageIdIndex();
				resumeCopySaves(inlineInk);
			},
			seen: (): void => unseen.clear(),
			read: (path = A): void => {
				unseen.clear();
				s.index(path);
			},
			renamed: (from: string, to: string): void => {
				let told: ((file: unknown, from: string) => void) | undefined;
				const { on } = p.app.vault;
				cache.on = () => ({});
				p.app.vault.on = (name: string, run: typeof told) => (name === "rename" && (told = run), {});
				p.onloadPageIdWatch();
				p.app.vault.on = on;
				if (unseen.delete(from)) unseen.add(to);
				s.rename(from, to);
				told!(s.file(to), from);
			},
		};
	}
	async function drawnOn(s: Session, path: string, ms = 5, id = "mine1"): Promise<void> {
		s.openPane(path);
		await vi.advanceTimersByTimeAsync(40);
		s.step = inTurn(ms);
		inlineInk.commitGesture(path, [stroke(id, 300)]);
		await vi.advanceTimersByTimeAsync(40);
	}
	async function ended(s: Session, end: string, then: () => void, after: "" | "waits" | "on the copy" | "on the note" = ""): Promise<void> {
		if (end === "closed") return void (await s.quit());
		s.p.flushOnHide();
		await vi.advanceTimersByTimeAsync(400);
		if (end === GOES_ON) {
			then();
			await s.settle(20_000);
		}
		if (after !== "") {
			expect.soft(holders(s.v, "mine1").sort(), "after the hide: its files").toEqual({ waits: ["own.json"], "on the copy": ["COPY.json", "own.json"], "on the note": ["OLD.json", "own.json"] }[after]);
			expect.soft(await rowsWith(s, ["mine1"]), "after the hide: whole in one row that holds nothing else").toEqual([[asSaved(stroke("mine1", 300)), true]]);
		}
		if (after !== "waits") return s.end();
		await s.quit();
	}

	it.each(ENDS.flatMap((end) => [
		["not counted", true, false, ""], ["not counted, and no original remembered", false, false, ""],
		["counted after the stroke with the original not read", true, true, "after"], ["counted before the stroke with the original not read", true, true, "before"],
	].map(([what, remembered, unread, counted]) => [what, end, remembered, unread, counted] as [string, string, boolean, boolean, string])))("a copy drawn on, %s, %s: the stroke is never in the original, in one page of its own, and on the copy once that is made", async (_what, end, remembered, unread, counted) => {
		const { v, s, before, count, read } = await starting(await deckVault(), { unread, remembered });
		if (counted === "before") count();
		await drawnOn(s, B);
		if (counted === "after") count();
		await vi.advanceTimersByTimeAsync(40);
		expect([holders(v, "mine1"), idOf(v, B)], "premise: it is held, and no repair runs").toEqual([[], ID]);
		await ended(s, end, counted ? read : count);
		expect(originalFiles(v), "the original's files").toEqual(before);
		const made = end === GOES_ON && remembered;
		expect(holders(v, "mine1").sort()).toEqual(made ? ["COPY.json", "own.json"] : ["own.json"]);
		expect(locks().length > 0, "a message").toBe(end === GOES_ON && !remembered);
		if (made) expectWhole(v, ["mine1"]);
		else if (remembered) await expectOnePlace(v, before, ["mine1"], end, false);
	});

	it.each(ENDS)("a copy drawn on, counted with the original not read, the original read after that and the end in the middle of the repair, %s: never in the original", async (end) => {
		const base = await deckVault();
		for (const after of [21, 40, 80, 160]) {
			const { v, s, before, count, read } = await starting(base, { unread: true }), say = `${after} ms after it was read`;
			await drawnOn(s, B, 20);
			count();
			read();
			await vi.advanceTimersByTimeAsync(after);
			expect.soft(idOf(v, B), `${say}: premise, in the middle of it`).toBe(ID);
			await ended(s, end, () => {});
			expect.soft(originalFiles(v), `${say}: the original's files`).toEqual(before);
			if (end === "closed") await expectOnePlace(v, before, ["mine1"], say, false);
			else expect.soft(holders(v, "mine1").join(" "), `${say}: in a file, and not the original's`).toMatch(/^(?!.*OLD).*\.json/);
			if (end === GOES_ON) expectWhole(v, ["mine1"]);
		}
	});

	it.each(ENDS)("the original itself drawn on, not counted, or counted with it read and not told yet, %s: the stroke goes into its own page, as soon as Obsidian has told of the note, and at the close where the note waits till then", async (end) => {
		const base = await deckVault(), places = listOf(base, A);
		for (const counted of [false, true]) {
			const { v, s, count, seen, read } = await starting(base, { unread: counted }), say = counted ? "counted" : "not counted";
			if (counted) count();
			seen();
			await drawnOn(s, A);
			if (counted) expect.soft(holders(v, "mine1"), `${say}: premise, it is held`).toEqual([]);
			await ended(s, end, counted ? read : count, !counted ? "" : end === GOES_ON ? "on the note" : "waits");
			expect.soft([strokesOf(v, ID), listOf(v, A)], say).toEqual([["loose", "mine1"], places]);
		}
		expect(locks()).toEqual([]);
	});

	it.each(ENDS)("a copy without blocks, not counted, or counted with the original not read, %s: at a close the stroke goes into the page both notes name, as ever, and once the copy is made it is on the copy alone", async (end) => {
		const base = await deckVault({ over: [] });
		for (const counted of [false, true]) {
			const { v, s, count, read } = await starting(base, { unread: counted }), say = counted ? "counted" : "not counted";
			await drawnOn(s, B);
			if (counted) count();
			await ended(s, end, counted ? read : count, end === GOES_ON ? "on the copy" : "waits");
			expect.soft([strokesOf(v, ID), strokesOf(v, idOf(v, B))], say).toEqual([end === GOES_ON ? ["loose"] : ["loose", "mine1"], ["loose", "mine1"]]);
			expect.soft(holders(v, "mine1").sort(), say).toEqual(end === "closed" ? ["OLD.json"] : [end === GOES_ON ? "COPY.json" : "OLD.json", "own.json"]);
		}
		expect(locks()).toEqual([]);
	});

	it("no original remembered: the count locks both notes, and at the close the copy's stroke goes into a page of its own", async () => {
		const { v, s, before, count } = await starting(await deckVault(), { remembered: false });
		await drawnOn(s, B);
		count();
		await s.settle(1000);
		expect([A, B].map((path) => inlineInk.isDuplicateLocked(path)), "premise: both are locked").toEqual([true, true]);
		await s.quit();
		expect(originalFiles(v)).toEqual(before);
		expect(holders(v, "mine1")).toEqual(["own.json"]);
	});

	const UNREADABLE = `---\ntags: [x\n---\n${BODY}`;
	it.each([
		[100, "closed", false], [100, "closed", true], [9000, "closed", false], [9000, "closed", true], [9000, ENDS[1]!, false], [9000, ENDS[1]!, true],
	])("the copy's header cannot be read since before the count, %i ms after that %s, the original not read: %s: the stroke is in one page of its own, not in the original and not lost", async (after, end, unread) => {
		const { v, s, before, count } = await starting(await deckVault(), { unread });
		await drawnOn(s, B);
		v.texts.set(B, UNREADABLE);
		s.index(B);
		await vi.advanceTimersByTimeAsync(40);
		count();
		s.index(B);
		await vi.advanceTimersByTimeAsync(after);
		expect([inlineInk.pageIdOf(B), inlineInk.isDuplicateLocked(B), holders(v, "mine1")], "premise: held, after five seconds under no id").toEqual([after < 5000 ? ID : null, false, []]);
		await ended(s, end, () => {});
		expect(originalFiles(v)).toEqual(before);
		expect(holders(v, "mine1")).toEqual(["own.json"]);
		if (end !== "closed") expect(shown.notices).toEqual([expect.stringMatching(/cannot read this note's frontmatter/)]);
	});

	it.each([false, true])("the original's id line is gone for a moment and it is still counted as the owner (it was not read at the count: %s), closed then: the copy's stroke goes into a page of its own", async (unread) => {
		const { v, s, before, count, read } = await starting(await deckVault(), { unread });
		await drawnOn(s, B);
		v.texts.set(B, UNREADABLE);
		s.index(B);
		await vi.advanceTimersByTimeAsync(40);
		count();
		await vi.advanceTimersByTimeAsync(1000);
		if (unread) read();
		await vi.advanceTimersByTimeAsync(40);
		v.texts.set(A, BODY);
		s.index(A);
		await vi.advanceTimersByTimeAsync(40);
		expect([s.p.pageIds.owner(ID), s.p.recentPageIdFor(s.file(A)!), inlineInk.pageIdOf(B), holders(v, "mine1")], "premise").toEqual([A, undefined, ID, []]);
		await s.quit();
		expect(originalFiles(v)).toEqual(before);
		expect(holders(v, "mine1")).toEqual(["own.json"]);
	});

	it.each(ENDS.slice(0, 2))("a copy drawn on, counted with the original not read, whose header cannot be read either once Obsidian comes to it, %s: never in the original", async (end) => {
		const { v, s, before, count, read } = await starting(await deckVault(), { unread: true });
		await drawnOn(s, B);
		count();
		v.texts.set(A, UNREADABLE);
		read();
		await vi.advanceTimersByTimeAsync(40);
		await ended(s, end, () => {});
		expect([originalFiles(v), holders(v, "mine1"), locks()]).toEqual([before, ["own.json"], []]);
	});

	it.each(ENDS)("a copy drawn on, the original thrown away before Obsidian has read it, %s: the copy is the note now, and at the close the stroke goes into the page it names", async (end) => {
		const { v, s, count } = await starting(await deckVault(), { unread: true }), places = listOf(v, B);
		await drawnOn(s, B);
		count();
		await s.trash(A);
		await vi.advanceTimersByTimeAsync(40);
		expect(holders(v, "mine1"), "premise: it is held").toEqual([]);
		await ended(s, end, () => {}, "waits");
		expect([strokesOf(v, ID), listOf(v, B), locks()]).toEqual([["loose", "mine1"], places, []]);
	});

	it.each([true, false].flatMap((blocks) => [true, false].flatMap((first) => ENDS.map((end): [string, string, string, boolean, boolean] => [blocks ? "blocks" : "no blocks", first ? "read then and " : "", end, blocks, first]))))("both drawn on, %s, the original renamed inside Obsidian before Obsidian has read it, %s%s: the row follows it, the copy is made and each stroke is on its own note", async (_what, _read, end, blocks, first) => {
		const base = await deckVault(blocks ? {} : { over: [] }), places = listOf(base, A), C = "Renamed.md";
		for (const early of [true, false]) {
			const { v, s, before, count, read, renamed } = await starting(base, { unread: true }), say = `drawn on ${early ? "before" : "after"} the rename`;
			count();
			if (!early) renamed(A, C);
			await drawnOn(s, B);
			await drawnOn(s, early ? A : C, 5, "theirs");
			if (early) renamed(A, C);
			if (first) {
				read(C);
				await s.settle(20_000);
			}
			await ended(s, end, first ? () => {} : () => read(C), blocks || first ? "" : end === GOES_ON ? "on the copy" : "waits");
			const made = first || end === GOES_ON;
			expect.soft([v.owners[ID], idOf(v, C), idOf(v, B) !== ID], `${say}: whose page it is, and the copy has an id of its own`).toEqual([C, ID, made]);
			if (blocks && made) {
				expect.soft([strokesOf(v, ID), listOf(v, C)], `${say}: the original`).toEqual([["loose", "theirs"], places]);
				expectWhole(v, ["mine1"]);
			} else if (blocks) {
				expect.soft([originalFiles(v), holders(v, "mine1")], say).toEqual([before, ["own.json"]]);
			} else {
				const original = made ? ["loose", "theirs"] : ["loose", "mine1"];
				expect.soft([strokesOf(v, ID), strokesOf(v, idOf(v, B))], say).toEqual([original, ["loose", "mine1"]]);
			}
		}
		expect(locks()).toEqual([]);
	});

	it.each(["the copy", "a new note"].flatMap((who) => ENDS.map((end): [string, string] => [who, end])))("the original renamed inside Obsidian before Obsidian has read it, and %s takes its old name, %s: the original keeps its id and its ink and the copy is made, at the next start at the latest", async (who, end) => {
		const base = await deckVault(), places = listOf(base, A), C = "Renamed.md", copy = who === "the copy" ? A : B;
		for (const first of [true, false]) {
			const { v, s, count, read, renamed } = await starting(base, { unread: true }), say = first ? "read before the end" : "not read before the end";
			count();
			await drawnOn(s, B);
			renamed(A, C);
			if (copy === A) renamed(B, A);
			else s.put(A, "a new note\n");
			await vi.advanceTimersByTimeAsync(40);
			if (first) {
				read(C);
				await s.settle(20_000);
			}
			await ended(s, end, first ? () => {} : () => read(C));
			const made = first || end === GOES_ON, onCopy = made ? ["loose", "mine1"] : ["loose"];
			const now = (): unknown[] => [idOf(v, C), idOf(v, copy) !== ID, strokesOf(v, ID), listOf(v, C), strokesOf(v, idOf(v, copy)), locks()];
			expect.soft(now(), say).toEqual([ID, made, ["loose"], places, onCopy, []]);
			const again = start(v, pane);
			await again.settle();
			expect.soft(now(), `${say}, the next start`).toEqual([ID, true, ["loose"], places, onCopy, []]);
			again.end();
		}
	});

	it.each(ENDS)("no copy: the note was renamed while Obsidian was closed and a new note without a page id has its old name, %s: its stroke goes into its own page, as ever", async (end) => {
		const base = await deckVault(), places = listOf(base, A);
		for (const counted of [true, false]) {
			const { v, s, count, read } = await starting(base, { unread: true }), say = counted ? "counted with the new note not read, and read then" : "read, and not counted";
			v.texts.set(A, "a new note\n");
			if (counted) count();
			read();
			await vi.advanceTimersByTimeAsync(40);
			await drawnOn(s, B);
			await ended(s, end, counted ? () => {} : count, end === GOES_ON ? "" : "waits");
			expect.soft([strokesOf(v, ID), listOf(v, B)], say).toEqual([["loose", "mine1"], places]);
		}
		expect(locks()).toEqual([]);
	});

	it.each(ENDS)("the same, and Obsidian has not read the new note by then, %s: nothing tells that it is no copy, the stroke is in one page of its own, and on the note too once Obsidian has read the new one", async (end) => {
		const { v, s, before, count, read } = await starting(await deckVault(), { unread: true });
		v.texts.set(A, "a new note\n");
		count();
		await drawnOn(s, B);
		await ended(s, end, read);
		if (end === GOES_ON) expect([strokesOf(v, ID), holders(v, "mine1").sort(), locks()]).toEqual([["loose", "mine1"], ["OLD.json", "own.json"], []]);
		else expect([originalFiles(v), holders(v, "mine1"), locks()]).toEqual([before, ["own.json"], []]);
	});

	it("the noted note renamed inside Obsidian before Obsidian has read it, and read then without a page id: the wait ends by itself five seconds later, under the new name", async () => {
		const { v, s, count, read, renamed } = await starting(await deckVault(), { unread: true }), C = "Renamed.md";
		v.texts.set(A, "a new note\n");
		count();
		await drawnOn(s, B);
		renamed(A, C);
		read(C);
		await vi.advanceTimersByTimeAsync(4000);
		expect(holders(v, "mine1"), "premise: it is held till then").toEqual([]);
		await vi.advanceTimersByTimeAsync(4000);
		expect([strokesOf(v, ID), holders(v, "mine1"), locks()]).toEqual([["loose", "mine1"], ["OLD.json"], []]);
	});

	it("the ledger still names the original and its file is gone: closed then, the copy's stroke goes into a page of its own", async () => {
		const { v, s, before, count } = await starting(await deckVault());
		await drawnOn(s, B);
		v.texts.set(B, UNREADABLE);
		s.index(B);
		await vi.advanceTimersByTimeAsync(40);
		count();
		v.texts.delete(A);
		expect([s.p.pageIds.owner(ID), s.file(A), holders(v, "mine1")], "premise").toEqual([A, null, []]);
		await s.quit();
		expect(originalFiles(v)).toEqual(before);
		expect(holders(v, "mine1")).toEqual(["own.json"]);
	});

	it("no copy: a note with blocks nobody remembers, its header not to be read since before the count, closed after five seconds and one more stroke: both strokes go into its own page once, as ever, with no lock, and into one page of their own that Ink recovery lists", async () => {
		const { v, s, count } = await starting(await deckVault(), { remembered: false, copy: false }), places = listOf(v, A);
		await drawnOn(s, A);
		v.texts.set(A, UNREADABLE);
		s.index(A);
		await vi.advanceTimersByTimeAsync(40);
		count();
		s.index(A);
		await vi.advanceTimersByTimeAsync(9000);
		inlineInk.commitGesture(A, [stroke("mine2", 320)]);
		await vi.advanceTimersByTimeAsync(40);
		expect([inlineInk.pageIdOf(A), s.p.pageIds.owner(ID), holders(v, "mine1")], "premise: held under no id, and nobody owns the page").toEqual([null, undefined, []]);
		await s.quit();
		expect([holders(v, "mine1").sort(), holders(v, "mine2").sort(), locks()]).toEqual([["OLD.json", "own.json"], ["OLD.json", "own.json"], []]);
		v.texts.set(A, withId(BODY));
		expect([strokesOf(v, ID), listOf(v, A)]).toEqual([["loose", "mine1", "mine2"], places]);
		const again = start(v, pane);
		await again.settle();
		again.openPane(A);
		await again.settle();
		expect(await rowsWith(again, ["mine1", "mine2"]), "both whole in one row").toEqual([[asSaved(stroke("mine1", 300), stroke("mine2", 320)), true]]);
		expect([inlineInk.strokes(A).map((x) => x.id), strokesOf(v, ID)], "once on the note after a new start").toEqual([["loose", "mine1", "mine2"], ["loose", "mine1", "mine2"]]);
	});
});

describe("the rest of the vault while a copy is made", () => {
	it("the disk busy with other steps for thirty seconds: the copy waits, with no lock and no message, and its stroke is on it after a normal close", async () => {
		const v = await deckVault(), s = start(v, pane), before = originalFiles(v);
		await s.settle(2000);
		const disk = (s.step = inTurn(20));
		for (let i = 0; i < 1500; i++) void disk("read", "Elsewhere.md");
		await copied(s);
		await s.settle(500);
		inlineInk.commitGesture(B, [stroke("mine", 300)]);
		await s.settle(29_000);
		expect(idOf(v, B), "premise: it waits").toBe(ID);
		expect(inlineInk.isDuplicateLocked(B)).toBe(false);
		await s.settle(6000);
		expect(locks()).toEqual([]);
		await s.quit();
		expect(holders(v, "mine")).toEqual(["COPY.json"]);
		expectWhole(v, ["mine"]);
		expect(originalFiles(v)).toEqual(before);
	});

	it("fifty blocks at 20 ms a step: strokes on the original and in its block are saved within two seconds, and one on the copy within a second of its new id", async () => {
		const v = await fiftyVault(), s = start(v, pane), first = s.openPane(A);
		await s.settle(5000);
		s.step = inTurn(20);
		await copied(s);
		await s.settle(2000);
		const from = Date.now(), at: Record<string, number> = {};
		inlineInk.commitGesture(A, [stroke("on-the-original", 300)]);
		s.inBlock(A, `${ID}.block40`, (list) => [...list, stroke("in-its-block")]);
		inlineInk.commitGesture(B, [stroke("mine", 300)]);
		for (let i = 0; i < 6000 && Object.keys(at).length < 4; i++) {
			await vi.advanceTimersByTimeAsync(5);
			const seen = (what: string, there: boolean): void => void (there && (at[what] ??= Date.now() - from));
			seen("id", idOf(v, B) !== ID);
			seen("original", strokesOf(v, ID)?.includes("on-the-original") ?? false);
			seen("block", strokesOf(v, `${ID}.block40`)?.includes("in-its-block") ?? false);
			seen("copy", holders(v, "mine").includes("COPY.json"));
		}
		expect(at.original, `the original's: ${JSON.stringify(at)}`).toBeLessThan(2000);
		expect(at.block, "its block's").toBeLessThan(2000);
		expect(at.copy! - at.id!, "the copy's, after its id").toBeLessThan(1000);
		first.close();
	});

	it("fifty blocks at 20 ms a step, the copy not opened: a stroke on the original while the copy's pictures are written is saved within two seconds", async () => {
		const v = await fiftyVault(), s = start(v, pane);
		s.openPane(A);
		await s.settle(5000);
		s.step = inTurn(20);
		s.put(B, v.texts.get(A)!);
		for (let i = 0; i < 10_000 && idOf(v, B) === ID; i++) await vi.advanceTimersByTimeAsync(5);
		await vi.advanceTimersByTimeAsync(500);
		inlineInk.commitGesture(A, [stroke("on-the-original", 300)]);
		await vi.advanceTimersByTimeAsync(2000);
		expect(strokesOf(v, ID)).toContain("on-the-original");
		expect(pictures(v).length, "premise: they are being written").toBeLessThan(50);
	});

	it.each([5, 20])("a word typed in the open copy after its id line is written and before its blocks are shown, %i ms a step: each block stands over its line, in the pane and in the file", async (ms) => {
		const base = await deckVault();
		for (let wait = 0; wait <= 60; wait += 4) {
			const v = cloneOf(base), s = start(v, pane);
			s.step = inTurn(ms);
			const copy = await copied(s);
			for (let i = 0; i < 5000 && idOf(v, B) === ID; i++) await vi.advanceTimersByTimeAsync(1);
			await vi.advanceTimersByTimeAsync(wait);
			copy.type("First", "Typed. ");
			await s.settle();
			const lines = ["Second paragraph.", "Third paragraph.", "end"];
			expect.soft(v.texts.get(B), `${wait} ms after`).toContain("\nTyped. First");
			expect.soft(copy.blocks().map((b) => b.line), `${wait} ms after: the pane`).toEqual(lines);
			expect.soft(listOf(v, B).map((e) => e.line), `${wait} ms after: the file`).toEqual(lines);
			s.end();
		}
	});

	it.each([[5, 0], [5, 2], [20, 0], [20, 1]])("the original opened with a save of its block cut short, and copied while that save is brought in, %i ms a step, foreign after %i: nothing waits for itself", async (ms, every) => {
		const base = await deckVault(), first = start(base, pane);
		first.openPane(A);
		await first.settle(3000);
		first.step = inTurn(5);
		first.inBlock(A, `${ID}.block1`, (list) => [...list, stroke("late")]);
		await first.settle(100);
		first.p.flushOnHide();
		await first.settle(40);
		first.end();
		expect([...base.files.keys()], "premise: the cut save").toContain(`${page(`${ID}.block1`)}.flush`);
		base.storage.delete("handwriting-block-pictures-owed");
		for (let gap = 0; gap <= 40 * ms; gap += 2 * ms) {
			const v = cloneOf(base), s = start(v, pane);
			await s.settle(3000);
			s.step = inTurn(ms, { every });
			s.openPane(A);
			await s.settle(gap);
			s.put(B, v.texts.get(A)!);
			s.openPane(B);
			await s.settle(600 * ms);
			expect.soft(idOf(v, B), `${gap} ms: repaired in the usual time`).not.toBe(ID);
			expect.soft(locks(), `${gap} ms`).toEqual([]);
			await s.settle();
			expectWhole(v, [], [["ink1", "late"], ["ink2"], ["ink3"]]);
			s.end();
		}
	});

	it("a save of a block cut short with the page set aside and the new one not in place: the copy has the block, and the original's files are those an opening leaves", async () => {
		const base = await deckVault(), block = `${ID}.block1`, whole = base.files.get(page(block))!;
		base.files.set(`.handwriting/${block}.conflict-1700000000000.json`, whole);
		base.files.set(`${page(block)}.tmp`, blockPage(block, ["ink1", "last"]));
		base.files.delete(page(block));
		base.storage.delete("handwriting-block-pictures-owed");
		const opened = cloneOf(base), plain = start(opened, pane);
		plain.openPane(A);
		await plain.settle();
		plain.end();
		const v = cloneOf(base), s = start(v, pane);
		s.step = inTurn(5, { every: 2 });
		s.put(B, v.texts.get(A)!);
		await s.settle();
		expect(locks()).toEqual([]);
		expectWhole(v, [], [["ink1", "last"], ["ink2"], ["ink3"]]);
		expect(originalFiles(v)).toEqual(originalFiles(opened));
	});

	it("the ink folder moved while the repair is at each of its steps: the copy's pages are all in the new folder", async () => {
		const base = await deckVault();
		for (let n = 1; ; n++) {
			const v = cloneOf(base), s = start(v, pane), { store } = s.p, to = "Ink", disk = inTurn(5);
			let steps = 0, moved: Promise<unknown> | null = null;
			s.step = (op, path, dest) => {
				if (++steps === n) moved = changeFolder({
					settle: async () => (await store.flush(), !store.busy),
					holdWrites: () => store.holdWrites(),
					releaseWrites: () => store.releaseWrites(),
					migrate: (from, into) => migrateInkFolder(s.p.app.vault.adapter, from, into),
					repoint: (into) => store.useInkFolder(into),
					persist: async () => {},
				}, store.inkFolder(), to);
				return disk(op, path, dest);
			};
			s.put(B, v.texts.get(A)!);
			await s.settle(5000);
			if (!moved) break;
			s.openPane(B).close();
			s.index(B);
			await s.settle();
			const id = idOf(v, B), at = `step ${n}`;
			expect.soft(await moved, at).toMatchObject({ kind: "moved" });
			expect.soft(id, at).not.toBe(ID);
			expect.soft([...v.files.keys()].filter((f) => f.includes(id) && f.endsWith(".json")).sort(), at).toEqual(["", ".block1", ".block2", ".block3", ".slides"].map((x) => `${to}/${id}${x}.json`).sort());
			s.end();
			expect(n, "it comes to an end").toBeLessThan(200);
		}
	});
});
