import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { PageStore } from "./persistence/PageStore";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { emptyPage, parsePage, serializePage, type PageData } from "./model/PageData";
import type { InkStroke } from "./ink/Stroke";

const noop = () => {};
const HOME = ".handwriting", MOVED_HOME = "handwriting";
const ID_LINE = /handwriting-page-id: (\S+)/;
const SAVES_AGAIN = "Handwriting: duplicate resolved. Ink on this note saves again.";
const DAMAGED = "Handwriting cannot read the saved ink for this note";
const DAMAGED_GONE = "Handwriting: this note's damaged ink file is gone. The note starts fresh, and saving is back on.";

function tfile(path: string): TFile {
	const name = path.split("/").pop()!;
	return Object.assign(new TFile(), { path, name, extension: "md", basename: name.replace(/\.md$/, "") });
}

function stroke(id: string): InkStroke {
	return { id, tool: "pen", color: "#123456", width: 2, createdAt: 1,
		points: [{ x: 10, y: 20, pressure: .5, t: 0 }, { x: 30, y: 40, pressure: .7, t: 10 }],
		bbox: { x: 10, y: 20, width: 20, height: 20 } };
}

function page(id: string, ids: string[], surface: PageData["surface"] = "inline"): string {
	const p = emptyPage(id);
	p.surface = surface;
	p.strokes = ids.map(stroke);
	return serializePage(p);
}

class Disk extends FakeAdapter {
	async list(path: string) {
		const prefix = path + "/";
		return { files: [...this.files.keys()].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")),
			folders: [...this.dirs].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")) };
	}
}

type Plugin = Record<string, unknown> & {
	store: PageStore;
	onload(): Promise<void>;
	flushOnQuit(tasks: { add(run: () => Promise<void>): void }): void;
	flushOnHide(): void;
};

async function twoNotesOneId(id: string, keep: string, gone: string, ink: Record<string, string> = {}) {
	const paths = [keep, gone];
	const files = new Map<string, TFile>(paths.map(p => [p, tfile(p)]));
	const texts = new Map<string, string>(paths.map(p => [p, `---\nhandwriting-page-id: ${id}\n---\nbody\n`]));
	const disk = new Disk();
	disk.dirs.add(HOME);
	for (const [name, text] of Object.entries(ink)) disk.externalWrite(`${HOME}/${name}.json`, text);
	type Handler = (...a: unknown[]) => unknown;
	const vaultOn = new Map<string, Handler[]>(), metaOn = new Map<string, Handler[]>();
	const cache = (p: string) => {
		const t = texts.get(p);
		if (t === undefined) return null;
		const found = ID_LINE.exec(t)?.[1];
		return { frontmatter: found === undefined ? undefined : { "handwriting-page-id": found }, sections: [] };
	};
	const app = {
		loadLocalStorage: () => null,
		saveLocalStorage: noop,
		vault: {
			adapter: disk,
			on: (n: string, h: Handler) => { vaultOn.set(n, [...(vaultOn.get(n) ?? []), h]); return {}; },
			getFileByPath: (p: string) => files.get(p) ?? null,
			getMarkdownFiles: () => [...files.values()],
			getFiles: () => [...files.values()],
			getAbstractFileByPath: (p: string) => files.get(p) ?? null,
			cachedRead: async (f: TFile) => texts.get(f.path) ?? "",
			read: async (f: TFile) => texts.get(f.path) ?? "",
			process: async (f: TFile, fn: (data: string) => string): Promise<string> => {
				const after = fn(texts.get(f.path)!);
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
			on: (n: string, h: Handler) => { metaOn.set(n, [...(metaOn.get(n) ?? []), h]); return {}; },
			getFileCache: (f: TFile) => cache(f.path),
			getCache: (p: string) => cache(p),
		},
		keymap: { pushScope: noop, popScope: noop },
		scope: {},
		fileManager: { processFrontMatter: async () => {} },
	};
	const plugin = new (HandwritingPlugin as unknown as new (a: unknown, m: unknown) => Plugin)(app, {});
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
	for (const p of paths) await inlineInk.ensureLoaded(p, true);
	expect(inlineInk.isDuplicateLocked(keep), "premise: the note is locked as a duplicate").toBe(true);

	const deleteOther = async (path = gone) => {
		const f = files.get(path)!;
		files.delete(path);
		texts.delete(path);
		for (const h of vaultOn.get("delete") ?? []) h(f);
		await vi.advanceTimersByTimeAsync(15_000);
	};
	const takeIdLineOut = async () => {
		texts.set(gone, "body\n");
		for (const h of metaOn.get("changed") ?? []) h(files.get(gone), "body\n", cache(gone));
		await vi.advanceTimersByTimeAsync(15_000);
	};
	const moveOther = async (to: string) => {
		const f = Object.assign(files.get(gone)!, { path: to });
		files.delete(gone);
		files.set(to, f);
		texts.set(to, texts.get(gone)!);
		texts.delete(gone);
		for (const h of vaultOn.get("rename") ?? []) h(f, gone);
		await vi.advanceTimersByTimeAsync(1_000);
	};
	const live = `${HOME}/${id}.json`;
	return { id, keep, gone, plugin, disk, live, deleteOther, takeIdLineOut, moveOther };
}
type Notes = Awaited<ReturnType<typeof twoNotesOneId>>;

async function quit(plugin: Plugin): Promise<void> {
	const tasks: Array<() => Promise<void>> = [];
	plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	const all = Promise.all(tasks.map((run) => run()));
	await vi.advanceTimersByTimeAsync(5_000);
	await all;
}

async function afterAKill(r: Notes, folder = HOME): Promise<string[] | null> {
	const copy = new FakeAdapter();
	copy.files = new Map(r.disk.files);
	copy.mtimes = new Map(r.disk.mtimes);
	copy.dirs = new Set(r.disk.dirs);
	copy.clock = r.disk.clock;
	const store = new PageStore({ vault: { adapter: copy } } as never, folder, () => 5_000_000);
	const loading = store.load(r.id);
	await vi.advanceTimersByTimeAsync(2_000);
	const read = await loading;
	return read === null || read.damaged === true ? null : read.data.strokes.map((s) => s.id);
}

const filesHolding = (r: Notes, sid: string): string[] =>
	[...r.disk.files.entries()].filter(([, t]) => new RegExp(`"id"\\s*:\\s*"${sid}"`).test(t)).map(([p]) => p).sort();

let n = 0;
const nextId = () => `f4eed000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

beforeEach(() => { vi.useFakeTimers(); said.notices.length = 0; vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => {
	for (const p of [...inlineInk.byPath.keys()]) inlineInk.handleDelete(p);
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("no ink file for the id yet, and the note is freed", () => {
	interface Case { name: string; keep?: string; gone?: string; ink?: (id: string) => Record<string, string>; free?: (r: Notes) => Promise<void>; then?: (r: Notes) => Promise<void> }
	const CASES: Case[] = [
		{ name: "a copy with no ink, its original deleted", keep: "Plan 1.md", gone: "Plan.md" },
		{ name: "the original, its copy deleted" },
		{ name: "a note, the double a sync made of it deleted", gone: "Plan (conflict 2026-12-22).md" },
		{ name: "handwriting in a block only", ink: (id) => ({ [`${id}.block1`]: page(`${id}.block1`, ["in-block"], "block") }) },
		{ name: "ink on the slides only", ink: (id) => ({ [`${id}.slides`]: page(`${id}.slides`, ["on-slide"], "slides") }) },
		{ name: "the id line taken out of the other note", free: (r) => r.takeIdLineOut() },
		{ name: "the copy moved to another folder, then deleted", free: async (r) => { await r.moveOther("Old/Plan 1.md"); await r.deleteOther("Old/Plan 1.md"); } },
		{ name: "the app hidden and shown again before the stroke", then: async (r) => { r.plugin.flushOnHide(); await vi.advanceTimersByTimeAsync(30_000); } },
	];

	async function freed(c: Case): Promise<Notes> {
		const id = nextId();
		const r = await twoNotesOneId(id, c.keep ?? "Plan.md", c.gone ?? "Plan 1.md", c.ink?.(id));
		expect(r.disk.files.has(r.live), "premise: the id has no ink file").toBe(false);
		said.notices.length = 0;
		await (c.free ? c.free(r) : r.deleteOther());
		expect(inlineInk.isDuplicateLocked(r.keep), "premise: the lock is off").toBe(false);
		await c.then?.(r);
		return r;
	}

	it.each(CASES)("$name: the first stroke is there after a kill a minute later", async (c) => {
		const r = await freed(c);
		const others = [...r.disk.files];
		inlineInk.commit(r.keep, stroke("first"));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(await afterAKill(r)).toEqual(["first"]);
		for (const [path, text] of others) expect(r.disk.files.get(path), `${path} changed`).toBe(text);
	});

	it.each(CASES)("$name: it says once that ink saves again, and a quit says nothing more", async (c) => {
		const r = await freed(c);
		inlineInk.commit(r.keep, stroke("first"));
		await quit(r.plugin);
		expect(said.notices).toEqual([SAVES_AGAIN]);
		expect(await afterAKill(r)).toEqual(["first"]);
	});

	it.each([["after", 5_000], ["before", 0]])("another device's ink file comes %s the first save: neither ink is lost", async (_, wait) => {
		const r = await freed(CASES[1]!);
		inlineInk.commit(r.keep, stroke("near-1"));
		await vi.advanceTimersByTimeAsync(wait);
		r.disk.externalWrite(r.live, page(r.id, ["far"]));
		inlineInk.commit(r.keep, stroke("near-2"));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(filesHolding(r, "far"), "the other device's ink was written over").not.toEqual([]);
		expect(filesHolding(r, "near-1"), "the first stroke is in no file").not.toEqual([]);
		expect(filesHolding(r, "near-2"), "the second stroke is in no file").not.toEqual([]);
	});
});

describe("a file this session has seen is missing as the note is freed", () => {
	async function freedWhileMissing(): Promise<Notes> {
		const id = nextId();
		const r = await twoNotesOneId(id, "Plan.md", "Plan 1.md", { [id]: page(id, ["old"]) });
		expect(inlineInk.strokes(r.keep).map(s => s.id), "premise: the note shows its ink").toEqual(["old"]);
		said.notices.length = 0;
		r.disk.files.delete(r.live);
		await r.deleteOther();
		expect(inlineInk.isDuplicateLocked(r.keep), "premise: the lock is off").toBe(false);
		inlineInk.commit(r.keep, stroke("own"));
		await vi.advanceTimersByTimeAsync(1_000);
		return r;
	}

	it("a sync puts the new file in: nothing is written over it, and all three strokes are in the note", async () => {
		const r = await freedWhileMissing();
		expect(r.disk.files.has(r.live), "the note was saved over a file on its way").toBe(false);
		r.disk.externalWrite(r.live, page(r.id, ["old", "far"]));
		await inlineInk.ensureLoaded(r.keep, true);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(await afterAKill(r)).toEqual(["old", "far", "own"]);
		expect([...r.disk.files.keys()]).toEqual([r.live]);
	});

	it("the file never comes back: a quit keeps the ink", async () => {
		const r = await freedWhileMissing();
		await quit(r.plugin);
		expect(await afterAKill(r)).toEqual(["old", "own"]);
	});

	it.each([["comes back", true], ["never comes back", false]])("the file %s: it says once that ink saves again, and no word of a damaged or repaired file", async (_, back) => {
		const r = await freedWhileMissing();
		expect(said.notices, "it said that ink saves again while nothing is saved").toEqual([]);
		if (back) {
			r.disk.externalWrite(r.live, page(r.id, ["old", "far"]));
			await inlineInk.ensureLoaded(r.keep, true);
		}
		await quit(r.plugin);
		expect(said.notices).toEqual([SAVES_AGAIN]);
	});

	it.each([["before the note was freed", true], ["as the note was freed", false]])("the file really was damaged, read so %s, and is then removed: it says that the damaged file is gone", async (_, early) => {
		const id = nextId();
		const r = await twoNotesOneId(id, "Plan.md", "Plan 1.md", { [id]: early ? "{ this is not a page" : page(id, ["old"]) });
		if (!early) r.disk.externalWrite(r.live, "{ this is not a page");
		await r.deleteOther();
		expect(inlineInk.isDamagedLocked(r.keep), "premise: the file was read as damaged").toBe(true);
		if (!early) expect(said.notices.filter(m => m.startsWith(DAMAGED)), "premise: the user was told so").toHaveLength(1);
		said.notices.length = 0;
		r.disk.files.delete(r.live);
		await inlineInk.ensureLoaded(r.keep, true);
		await inlineInk.ensureLoaded(r.keep, true);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(said.notices).toEqual([DAMAGED_GONE]);
	});

	it("only the other note had saved it: the ink of both is in the note once the file is back", async () => {
		const id = nextId();
		const r = await twoNotesOneId(id, "Plan.md", "Plan 1.md");
		const saved = page(id, ["theirs"]);
		await r.plugin.store.saveNow(id, parsePage(saved, id).data);
		const bytes = r.disk.files.get(r.live)!;
		expect(filesHolding(r, "theirs"), "premise: the other note's save landed").toEqual([r.live]);
		r.disk.files.delete(r.live);
		await r.deleteOther();
		inlineInk.commit(r.keep, stroke("own"));
		await vi.advanceTimersByTimeAsync(5_000);
		expect(r.disk.files.has(r.live), "the note was saved over a file on its way").toBe(false);
		r.disk.externalWrite(r.live, bytes);
		await inlineInk.ensureLoaded(r.keep, true);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(await afterAKill(r)).toEqual(["theirs", "own"]);
	});

	it("the ink folder was changed since the file was read: it is still waited for", async () => {
		const id = nextId();
		const r = await twoNotesOneId(id, "Plan.md", "Plan 1.md", { [id]: page(id, ["old"]) });
		r.disk.dirs.add(MOVED_HOME);
		r.disk.files.delete(r.live);
		r.plugin.store.useInkFolder(MOVED_HOME);
		await r.deleteOther();
		inlineInk.commit(r.keep, stroke("own"));
		await vi.advanceTimersByTimeAsync(5_000);
		expect(filesHolding(r, "own"), "the note was saved over a file on its way").toEqual([]);
		r.disk.externalWrite(`${MOVED_HOME}/${id}.json`, page(id, ["old", "far"]));
		await inlineInk.ensureLoaded(r.keep, true);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(await afterAKill(r, MOVED_HOME)).toEqual(["old", "far", "own"]);
	});

	it("this session put the file in the ink trash and the trash was emptied: the first stroke is there after a kill", async () => {
		const id = nextId();
		const r = await twoNotesOneId(id, "Plan.md", "Plan 1.md", { [id]: page(id, ["old"]) });
		await r.plugin.store.remove(id);
		expect(r.disk.files.has(r.live), "premise: the file is in the trash").toBe(false);
		r.disk.files.clear();
		await r.deleteOther();
		inlineInk.commit(r.keep, stroke("own"));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(await afterAKill(r)).toEqual(["old", "own"]);
	});
});
