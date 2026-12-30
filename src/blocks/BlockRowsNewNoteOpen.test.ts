import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { parsePage } from "../model/PageData";
import { PageStore } from "../persistence/PageStore";
import { RECOVER_WORDS } from "../recover/RecoverInk";
import { expectAtTextEdge } from "../../test/recover/blockPlace";
import {
	blockFile, blockId, coldOpen, blue, doc, expectBlockHolds, line, liveFile, mount, note, owner, picture, pictureOf,
	records, rigAfter, rigBefore, ui, until, type Mounted, type Pane,
} from "./blockDirectWriteRig.test.util";

vi.mock("obsidian", async (original) => (await import("./blockDirectWriteDialog.test.util")).rigObsidian(original as never));

beforeEach(rigBefore);
afterEach(rigAfter);

const B = blockFile([line("b", 75, 24, "#ba3d18")]);
const older = blockFile([line("older", 200, 60, blue)]);
const newNote = "Deck.recover.md";

const idLineIn = (text: string): string | null => /^handwriting-page-id:\s*"?([^"\r\n]+)"?\s*$/m.exec(text)?.[1] ?? null;
const filesOf = (run: Mounted): Map<string, string> => new Map([...run.disk.files].map(([p, t]) => [p, `${run.disk.mtimes.get(p)} ${t}`]));

async function draw(ed: Pane): Promise<string | null> {
	ed.pen.down();
	await ed.pen.moves();
	return ed.pen.up();
}

async function expectWarmAndCold(run: Mounted, want: string[]): Promise<void> {
	await run.settle();
	await expectBlockHolds(run, want, "warm");
	const cold = await coldOpen(run);
	await expectBlockHolds(cold, want, "after a cold open");
	expect(cold.disk.files.get(note)).toBe(doc);
	cold.close();
}

function blockLoads(): { from(): void; since(): unknown[][] } {
	const own = vi.spyOn(PageStore.prototype, "load");
	let from = 0;
	return {
		from: () => void (from = own.mock.calls.length),
		since: () => own.mock.calls.slice(from).filter(([id]) => id === blockId),
	};
}

function newNoteVault(run: Mounted) {
	const app = run.plugin.app as unknown as {
		vault: Record<string, (...args: never[]) => unknown>;
		metadataCache: Record<string, (...args: never[]) => unknown>;
		workspace: Record<string, (...args: never[]) => unknown>;
	};
	const made = new Map<string, TFile>();
	const opened: string[] = [];
	const create = app.vault.create as (p: string, data: string) => Promise<void>;
	const byPath = app.vault.getFileByPath as (p: string) => TFile | null;
	const cacheOf = app.metadataCache.getFileCache as (f: TFile) => unknown;
	const madeCache = (path: string) => {
		const id = idLineIn(run.disk.files.get(path) ?? "");
		return id === null ? {} : { frontmatter: { "handwriting-page-id": id } };
	};
	Object.assign(app.vault, {
		create: async (p: string, data: string) => {
			await create(p, data);
			const base = p.slice(0, -".md".length);
			const file = Object.assign(new TFile(), { path: p, name: p, basename: base, extension: "md" });
			made.set(p, file);
			return file;
		},
		getFileByPath: (p: string) => made.get(p) ?? byPath(p),
		getAbstractFileByPath: (p: string) => made.get(p) ?? byPath(p),
		process: async (f: TFile, fn: (data: string) => string) => {
			const out = fn(await run.disk.read(f.path));
			await run.disk.write(f.path, out);
			return out;
		},
	});
	Object.assign(app.metadataCache, {
		getFileCache: (f: TFile) => (made.has(f.path) ? madeCache(f.path) : cacheOf(f)),
		on: () => ({}),
		offref: () => {},
	});
	Object.assign(app.workspace, {
		getLeaf: () => ({ openFile: async (f: TFile) => void opened.push(f.path) }),
	});
	Object.assign(run.plugin, { flushSettings: async () => {} });
	return { opened };
}

describe("New note in Recover ink with the block open", () => {
	const copies: Array<[string, string]> = [
		["a decided .conflict-resolved- copy", ".handwriting/" + blockId + ".conflict-resolved-123.json"],
		["a block trash copy", ".handwriting/trash/" + blockId + ".deleted-123.json"],
	];

	it.each(copies)("control: New note on %s writes a new note under a fresh id; the open block and the copy are as they were", async (_kind, copy) => {
		const loads = blockLoads();
		const run = await mount(new Map([[note, doc], [liveFile, B], [copy, older], [picture, await pictureOf(B)]]));
		await run.settle();
		await expectBlockHolds(run, records(B), "as opened");
		const vault = newNoteVault(run);
		const before = filesOf(run);
		const svg = run.disk.files.get(picture);
		loads.from();

		run.commands.get("find-orphaned-ink")!.callback();
		await until(() => ui.open, "the list opens");
		expect(ui.text.filter((t) => t === "Deck"), "the copy is listed once, under the note's name").toHaveLength(1);
		const press = ui.buttons.filter((b) => b.text === RECOVER_WORDS.newNote);
		expect(press, "the copy's row has New note").toHaveLength(1);
		expect(press[0]!.disabled).toBe(false);
		press[0]!.click();
		await until(() => !ui.open, "New note finishes and the list closes", 4000);
		expect.soft(ui.notices, "New note shows no refusal and no not-opened line").toEqual([]);
		for (let i = 0; i < 160; i++) await vi.advanceTimersByTimeAsync(50);

		const text = run.disk.files.get(newNote);
		expect(text, "the new note is made").toBeDefined();
		const id = idLineIn(text ?? "");
		expect.soft(id === null || id === blockId || id === owner, `the new note's id is fresh, not the block's or its note's: ${id}`).toBe(false);
		const inkPath = await run.store.resolvePath(id ?? "none");
		const ink = run.disk.files.get(inkPath);
		expect.soft(ink, "the new note's ink file is written").toBeDefined();
		expectAtTextEdge(older, ink!);
		const cold = id === null ? null : await new PageStore({ vault: { adapter: run.disk } }, ".handwriting", () => Date.now()).load(id);
		expect.soft(!!cold && !cold.damaged, "a cold read of the new note's page reads it whole").toBe(true);
		expect.soft(cold?.data.strokes, "a cold read of the new note's page shows the strokes as written").toEqual(parsePage(ink!, id ?? "none").data.strokes);
		expect.soft(cold?.data.surface === "block" || cold?.data.blockBox !== undefined, "the new note's page is a note's, not a block's").toBe(false);
		expect.soft([...run.disk.files.keys()].filter((p) => !before.has(p)).sort(), "only the new note and its ink are new").toEqual([newNote, inkPath].sort());
		expect.soft(vault.opened, "the new note is opened").toEqual([newNote]);

		expect.soft(filesOf(run).get(liveFile), "the open block's file, to the byte and its time").toBe(before.get(liveFile));
		expect.soft(run.disk.files.get(picture), "the open block's picture, to the byte").toBe(svg);
		expect.soft(loads.since(), "the open block's file is not read again").toEqual([]);
		await expectBlockHolds(run, records(B), "after New note");

		expect.soft(filesOf(run).get(copy), "the copy's file, to the byte and its time").toBe(before.get(copy));
		for (const [p, was] of before) expect.soft(filesOf(run).get(p), `${p} is as it was`).toBe(was);

		await run.settle();
		const C = await draw(run.ed);
		expect(C, "the block takes the stroke").not.toBeNull();
		await expectWarmAndCold(run, [...records(B), C!]);
	});
});
