/** The first stroke on a note with no page id, and the note then shows no id line. Real onload over a fake vault; its own metadata handlers are fired. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { installFakeWindow } from "../test/routerHarness";

const said = vi.hoisted(() => ({ notices: [] as string[] }));
vi.mock("obsidian", async original => ({ ...await original<object>(), Notice: class { constructor(m: string) { said.notices.push(m); } } }));

installFakeWindow();
const classSink = { add: () => {}, remove: () => {}, contains: () => false, toggle: () => false };
(globalThis as Record<string, unknown>).document = {
	body: { classList: classSink, querySelector: () => null, querySelectorAll: () => [], appendChild: () => {} },
	documentElement: { classList: classSink },
	head: { appendChild: () => {} },
	createElement: () => ({ classList: classSink, style: {}, appendChild: () => {}, setAttribute: () => {} }),
	addEventListener: () => {},
	removeEventListener: () => {},
	querySelector: () => null,
	querySelectorAll: () => [],
};
(globalThis as Record<string, unknown>).MutationObserver = class {
	observe() {}
	disconnect() {}
	takeRecords() { return []; }
};
Object.assign(window, {
	setInterval: () => 0,
	clearInterval: () => {},
	document: (globalThis as Record<string, unknown>).document,
	matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
	getComputedStyle: () => ({ getPropertyValue: () => "" }),
});

import HandwritingPlugin from "./main";
import { inlineInk } from "./inline/InkOverlay";
import { FakeAdapter } from "./persistence/FakeAdapter";
import type { InkStroke } from "./ink/Stroke";

const noop = () => {};
const BODY = "asd\nfa\nsdf\nasdf\nfdsdfd\n";
const ID_LINE = /handwriting-page-id: (\S+)/;
const INK_FILE = /[0-9a-f]{8}-[0-9a-f-]{27}\.json/;
const NOT_SAVED = "Handwriting: could not write the page id into this note, so its ink is not being saved.";
const NEWER = "---\nhandwriting-version: 999\n---\n";

function tfile(path: string): TFile {
	const name = path.split("/").pop()!;
	return Object.assign(new TFile(), { path, name, extension: "md", basename: name.replace(/\.md$/, "") });
}

function stroke(id: string): InkStroke {
	return { id, tool: "pen", color: "#123456", width: 2, createdAt: 1,
		points: [{ x: 10, y: 20, pressure: .5, t: 0 }, { x: 30, y: 40, pressure: .7, t: 10 }],
		bbox: { x: 10, y: 20, width: 20, height: 20 } };
}

class Disk extends FakeAdapter {
	async list(path: string) {
		const prefix = path + "/";
		return { files: [...this.files.keys()].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")),
			folders: [...this.dirs].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")) };
	}
}

/** What the vault does with a page id write: keep it, run our function and drop its text, or never run it. */
type Write = "keep" | "drop" | "skip";

async function load(path: string, text = BODY, other?: string) {
	const files = new Map<string, TFile>([[path, tfile(path)]]);
	const texts = new Map<string, string>([[path, text]]);
	if (other !== undefined) { files.set(other, tfile(other)); texts.set(other, BODY); }
	const disk = new Disk();
	const vaultOn = new Map<string, ((...a: unknown[]) => unknown)[]>();
	const metaOn = new Map<string, ((...a: unknown[]) => unknown)[]>();
	/** lookupLate: Obsidian's lookup has not caught up with the note's file, and shows no block yet ("none") or the block as it was before the id ("older"). */
	/** failing: how many of the next id writes fail before the note is read. tried: id writes asked for. */
	const state = { write: "keep" as Write, kept: 0, lookupLate: "" as "" | "none" | "older", failing: 0, tried: 0 };
	const cache = (p: string) => {
		const t = texts.get(p);
		if (t === undefined) return null;
		if (state.lookupLate === "older") return { frontmatter: { tags: "old" }, sections: [] };
		const id = state.lookupLate === "none" ? undefined : ID_LINE.exec(t)?.[1];
		if (id === undefined && t.startsWith(NEWER)) return { frontmatter: { "handwriting-version": 999 }, sections: [] };
		return { frontmatter: id === undefined ? undefined : { "handwriting-page-id": id }, sections: [] };
	};
	const app = {
		loadLocalStorage: () => null,
		saveLocalStorage: noop,
		vault: {
			adapter: disk,
			on: (n: string, h: (...a: unknown[]) => unknown) => { vaultOn.set(n, [...(vaultOn.get(n) ?? []), h]); return {}; },
			getFileByPath: (p: string) => files.get(p) ?? null,
			getMarkdownFiles: () => [...files.values()],
			getFiles: () => [...files.values()],
			getAbstractFileByPath: (p: string) => files.get(p) ?? null,
			cachedRead: async (f: TFile) => texts.get(f.path) ?? "",
			read: async (f: TFile) => texts.get(f.path) ?? "",
			process: async (f: TFile, fn: (data: string) => string): Promise<string> => {
				const before = texts.get(f.path)!;
				state.tried++;
				if (state.failing > 0) { state.failing--; throw new Error("EBUSY: resource busy or locked"); }
				if (state.write === "skip") return before;
				const after = fn(before);
				if (state.write === "drop") return before;
				if (after !== before) state.kept++;
				texts.set(f.path, after);
				return after;
			},
			configDir: ".obsidian",
		},
		workspace: {
			layoutReady: true,
			on: () => ({}),
			onLayoutReady: (fn: () => void) => fn(),
			getLeavesOfType: () => [],
			getActiveFile: () => null,
			getActiveViewOfType: () => null,
			activeLeaf: null,
			iterateAllLeaves: noop,
			trigger: noop,
		},
		metadataCache: {
			on: (n: string, h: (...a: unknown[]) => unknown) => { metaOn.set(n, [...(metaOn.get(n) ?? []), h]); return {}; },
			getFileCache: (f: TFile) => cache(f.path),
			getCache: (p: string) => cache(p),
		},
		keymap: { pushScope: noop, popScope: noop },
		scope: {},
		fileManager: { processFrontMatter: async () => {} },
	};
	const plugin = new (HandwritingPlugin as unknown as new (a: unknown, m: unknown) => Record<string, unknown> & { onload(): Promise<void> })(app, {});
	Object.assign(plugin, {
		app,
		manifest: { id: "handwriting", version: "0.0.0-test", dir: ".obsidian/plugins/handwriting" },
		addCommand: (c: unknown) => c, registerView: noop, addSettingTab: noop, addRibbonIcon: () => ({ addClass: noop }),
		registerEvent: noop, registerDomEvent: noop, registerInterval: noop, registerEditorExtension: noop,
		registerMarkdownPostProcessor: noop, registerObsidianProtocolHandler: noop, register: noop,
		addStatusBarItem: () => ({ addClass: noop, setText: noop, toggleClass: noop }),
		loadData: async () => ({}), saveData: async () => {},
	});
	await plugin.onload();
	const changed = async () => { for (const h of metaOn.get("changed") ?? []) await h(files.get(path), "", cache(path)); };
	/** The note's text as it was before any id line, as a sync download leaves it; the cache follows. */
	const putBack = async () => { texts.set(path, text); await changed(); };
	const idInNote = () => ID_LINE.exec(texts.get(path)!)?.[1] ?? null;
	const inkFiles = () => [...disk.files.keys()].filter(p => INK_FILE.test(p));
	/** The ids the ownership ledger holds for the note. */
	const ledger = () => (plugin.pageIds as { idsOf(p: string): string[] }).idsOf(path);
	return { state, texts, disk, changed, putBack, idInNote, inkFiles, ledger };
}

/** One stroke on the open note, then time for the claim and the first save. */
async function firstStroke(path: string): Promise<void> {
	await inlineInk.ensureLoaded(path);
	inlineInk.commit(path, stroke("s1"));
	await vi.advanceTimersByTimeAsync(3_000);
}

const held = (path: string) => inlineInk.strokes(path).map(s => s.id);

beforeEach(() => { vi.useFakeTimers(); said.notices.length = 0; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("the note's old text put back after the id write: the stroke stays and the same id is written back", async () => {
	const path = "put-back.md";
	const r = await load(path);
	await firstStroke(path);
	const id = inlineInk.pageIdOf(path);
	expect(id, "no id was claimed, so this cell proves nothing").not.toBeNull();
	expect(r.idInNote(), "the claim's write never reached the note, so this cell proves nothing").toBe(id);
	expect(r.inkFiles().some(p => p.includes(id!)), "the ink file was never written, so this cell proves nothing").toBe(true);

	await r.putBack();
	await vi.advanceTimersByTimeAsync(6_000);

	expect(held(path), "the stroke left the note").toEqual(["s1"]);
	expect(inlineInk.pageIdOf(path), "the note's ink moved to another id").toBe(id);
	expect(r.idInNote(), "the note does not name its ink file").toBe(id);
});

it("a note seen with no id just before the stroke, and the id write not kept: the stroke stays and the id is written at the check", async () => {
	const path = "not-kept.md";
	const r = await load(path);
	// The note's own save, a moment before the pen: the 5 s check is armed.
	await r.changed();
	r.state.write = "drop";
	await firstStroke(path);
	const id = inlineInk.pageIdOf(path);
	expect(id, "no id was claimed, so this cell proves nothing").not.toBeNull();
	expect(r.idInNote(), "the write was kept, so this cell proves nothing").toBeNull();
	r.state.write = "keep";

	await vi.advanceTimersByTimeAsync(6_000);

	expect(held(path), "the stroke left the note").toEqual(["s1"]);
	expect(r.idInNote(), "the note does not name its ink file").toBe(id);
});

it("the id write not kept and nothing else touching the note: the id is written at the check and the stroke is saved under it", async () => {
	const path = "not-kept-quiet.md";
	const r = await load(path);
	r.state.write = "drop";
	await firstStroke(path);
	const id = inlineInk.pageIdOf(path);
	expect(id, "no id was claimed, so this cell proves nothing").not.toBeNull();
	expect(r.idInNote(), "the write was kept, so this cell proves nothing").toBeNull();
	r.state.write = "keep";

	await vi.advanceTimersByTimeAsync(6_000);

	expect(r.idInNote(), "the note does not name its ink file").toBe(id);
	expect(held(path), "the stroke left the note").toEqual(["s1"]);
	expect(r.inkFiles().some(p => p.includes(id!)), "no ink file under the note's id").toBe(true);
});

it("control: the id line moved into another note is not written back, and the note is given up after the grace", async () => {
	const path = "line-moved.md", other = "took-the-line.md";
	const declaimed = vi.spyOn(inlineInk, "handleDeclaimed");
	const r = await load(path, BODY, other);
	await firstStroke(path);
	const id = inlineInk.pageIdOf(path);
	expect(r.idInNote(), "the claim's write never reached the note, so this cell proves nothing").toBe(id);
	const writes = r.state.kept;

	r.texts.set(other, r.texts.get(path)!);
	await r.putBack();
	await vi.advanceTimersByTimeAsync(6_000);

	expect(declaimed.mock.calls.map(c => c[0])).toContain(path);
	expect(r.state.kept, "the id was written into two notes").toBe(writes);
	expect(r.idInNote()).toBeNull();
});

it("an id write whose function never ran is not a claim: no ink file under an id the note does not hold", async () => {
	const path = "never-ran.md";
	const r = await load(path);
	r.state.write = "skip";
	await firstStroke(path);

	expect(r.idInNote(), "the write ran, so this cell proves nothing").toBeNull();
	expect(r.inkFiles(), "an ink file was written under an id no note holds").toEqual([]);
	expect(r.ledger(), "the ledger holds an id the note was never given").toEqual([]);
	expect(held(path), "the stroke left the note").toEqual(["s1"]);
	expect(said.notices, "nothing said the ink is not being saved").toContain(NOT_SAVED);
});

it("a note whose id is put back out every time: three writes back, then the stroke stays and the words are shown once", async () => {
	const path = "every-time.md";
	const r = await load(path);
	await firstStroke(path);
	const id = inlineInk.pageIdOf(path);
	expect(r.idInNote(), "the claim's write never reached the note, so this cell proves nothing").toBe(id);
	const claimed = r.state.kept;

	for (let round = 0; round < 8; round++) {
		if (r.idInNote() !== null) await r.putBack();
		await vi.advanceTimersByTimeAsync(6_000);
	}

	expect(r.state.kept - claimed, "the id was written back more or fewer times than three").toBe(3);
	expect(held(path), "the stroke left the note").toEqual(["s1"]);
	expect(said.notices.filter(m => m === NOT_SAVED), "the words were not shown once").toHaveLength(1);
});

for (const [late, title] of [
	["older", "the id in the note's file all along and only the lookup late: no write back is spent and nothing is said"],
	["none", "the id in the note's file and Obsidian not reading the block yet: no write back is spent and nothing is said"],
] as const) it(title, async () => {
	const path = `lookup-${late}.md`;
	const r = await load(path);
	await firstStroke(path);
	const id = inlineInk.pageIdOf(path);
	expect(r.idInNote(), "the claim's write never reached the note, so this cell proves nothing").toBe(id);
	const claimed = r.state.kept;

	r.state.lookupLate = late;
	for (let round = 0; round < 5; round++) {
		await r.changed();
		await vi.advanceTimersByTimeAsync(6_000);
	}

	expect(held(path), "the stroke left the note").toEqual(["s1"]);
	expect(r.state.kept, "the id was written again though the file held it").toBe(claimed);
	expect(said.notices, "the words were shown though the file held the id").not.toContain(NOT_SAVED);
});

it("a write back that fails once, with nothing else touching the note: it is tried again and the id is in the note", async () => {
	const path = "fails-once.md";
	const r = await load(path);
	r.state.write = "drop";
	await firstStroke(path);
	const id = inlineInk.pageIdOf(path);
	expect(id, "no id was claimed, so this cell proves nothing").not.toBeNull();
	expect(r.idInNote(), "the write was kept, so this cell proves nothing").toBeNull();
	r.state.write = "keep";

	r.state.failing = 1;
	await vi.advanceTimersByTimeAsync(6_000);
	expect(r.state.failing, "no write back was tried, so this cell proves nothing").toBe(0);
	expect(r.idInNote(), "the failed write reached the note, so this cell proves nothing").toBeNull();
	await vi.advanceTimersByTimeAsync(6_000);

	expect(r.idInNote(), "the note does not name its ink file").toBe(id);
	expect(held(path), "the stroke left the note").toEqual(["s1"]);
	expect(said.notices, "the words were shown though the id was written").not.toContain(NOT_SAVED);
});

it("a write back that fails every time, with nothing else touching the note: three tries, then the stroke stays and the words are shown once", async () => {
	const path = "fails-every-time.md";
	const r = await load(path);
	r.state.write = "drop";
	await firstStroke(path);
	expect(inlineInk.pageIdOf(path), "no id was claimed, so this cell proves nothing").not.toBeNull();
	expect(r.idInNote(), "the write was kept, so this cell proves nothing").toBeNull();
	const claimed = r.state.tried;

	r.state.failing = 99;
	await vi.advanceTimersByTimeAsync(40_000);

	expect(r.state.tried - claimed, "the id write was tried more or fewer times than three").toBe(3);
	expect(held(path), "the stroke left the note").toEqual(["s1"]);
	expect(said.notices.filter(m => m === NOT_SAVED), "the words were not shown once").toHaveLength(1);
});

it("a note that lost its id and now says a newer format: nothing is written into it, and after three tries the words are shown once", async () => {
	const path = "newer-format.md";
	const r = await load(path);
	await firstStroke(path);
	expect(r.idInNote(), "the claim's write never reached the note, so this cell proves nothing").toBe(inlineInk.pageIdOf(path));
	const claimed = r.state.tried, writes = r.state.kept;

	r.texts.set(path, NEWER + BODY);
	await r.changed();
	await vi.advanceTimersByTimeAsync(40_000);

	expect(r.state.tried - claimed, "the id write was tried more or fewer times than three").toBe(3);
	expect(r.state.kept, "an id was written into a note of a newer format").toBe(writes);
	expect(held(path), "the stroke left the note").toEqual(["s1"]);
	expect(said.notices.filter(m => m === NOT_SAVED), "the words were not shown once").toHaveLength(1);
});

it("control: an id given to a note with no ink on it, then lost, is given up after the grace as before", async () => {
	const path = "no-ink.md";
	const declaimed = vi.spyOn(inlineInk, "handleDeclaimed");
	const r = await load(path);
	await inlineInk.ensureLoaded(path);
	const id = await inlineInk.claimNoteId(path);
	expect(id, "no id was claimed, so this cell proves nothing").not.toBeNull();
	expect(r.idInNote(), "the claim's write never reached the note, so this cell proves nothing").toBe(id);
	const writes = r.state.kept;

	await r.putBack();
	await vi.advanceTimersByTimeAsync(6_000);

	expect(declaimed.mock.calls.map(c => c[0])).toContain(path);
	expect(r.state.kept, "an id with no ink under it was written back").toBe(writes);
	expect(inlineInk.pageIdOf(path), "the note still holds the id it lost").toBeNull();
});

it("control: a note whose id was in its file all along but not shown at the first stroke, then loses the line, is given up after the grace", async () => {
	const path = "id-not-shown.md";
	const ID = "a1b2c3d4-0000-4000-8000-0000000000cc";
	const declaimed = vi.spyOn(inlineInk, "handleDeclaimed");
	const r = await load(path, `---\ntags: old\nhandwriting-page-id: ${ID}\n---\n${BODY}`);
	r.state.lookupLate = "older";
	await firstStroke(path);
	expect(inlineInk.pageIdOf(path), "the id in the file was not taken up, so this cell proves nothing").toBe(ID);
	r.state.lookupLate = "";
	const writes = r.state.kept;

	// The user deletes the handwriting-page-id line.
	r.texts.set(path, BODY);
	await r.changed();
	await vi.advanceTimersByTimeAsync(6_000);

	expect(declaimed.mock.calls.map(c => c[0])).toContain(path);
	expect(r.state.kept, "an id the session did not make was written back").toBe(writes);
	expect(r.idInNote()).toBeNull();
});

it("control: a note that came with its id and loses the line is still given up after the grace", async () => {
	const path = "came-with-id.md";
	const ID = "a1b2c3d4-0000-4000-8000-0000000000bb";
	const declaimed = vi.spyOn(inlineInk, "handleDeclaimed");
	const r = await load(path, `---\nhandwriting-page-id: ${ID}\n---\n${BODY}`);
	await firstStroke(path);
	expect(inlineInk.pageIdOf(path), "the note's id was not read, so this cell proves nothing").toBe(ID);
	const writes = r.state.kept;

	// The user deletes the handwriting-page-id line.
	r.texts.set(path, BODY);
	await r.changed();
	await vi.advanceTimersByTimeAsync(6_000);

	expect(declaimed.mock.calls.map(c => c[0])).toContain(path);
	expect(r.state.kept, "an id the session did not write was written back").toBe(writes);
	expect(r.idInNote()).toBeNull();
});
