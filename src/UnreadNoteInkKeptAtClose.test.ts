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
import { PageStore } from "./persistence/PageStore";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { emptyPage, serializePage } from "./model/PageData";
import type { InkStroke } from "./ink/Stroke";

const noop = () => {};
const HOME = ".handwriting";
const ID_LINE = /handwriting-page-id: (\S+)/;
const TRANSIENT_NOTICE = "Handwriting: this note's ink file could not be read yet. New ink on it is not saved until it loads.";
const UNLOAD_NOTICE = "Handwriting: the newest ink may not have been saved. Open the note and check it before you close Obsidian.";

function tfile(path: string): TFile {
	const name = path.split("/").pop()!;
	return Object.assign(new TFile(), { path, name, extension: "md", basename: name.replace(/\.md$/, "") });
}

function stroke(id: string): InkStroke {
	return { id, tool: "pen", color: "#123456", width: 2, createdAt: 1,
		points: [{ x: 10, y: 20, pressure: .5, t: 0 }, { x: 30, y: 40, pressure: .7, t: 10 }],
		bbox: { x: 10, y: 20, width: 20, height: 20 } };
}

function page(id: string, ids: string[]): string {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = ids.map(stroke);
	return serializePage(p);
}

class Disk extends FakeAdapter {
	busy = new Set<string>();
	override async read(path: string): Promise<string> {
		if (this.busy.has(path)) throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: "EBUSY" });
		return super.read(path);
	}
	async list(path: string) {
		const prefix = path + "/";
		return { files: [...this.files.keys()].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")),
			folders: [...this.dirs].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")) };
	}
}

type Plugin = Record<string, unknown> & {
	onload(): Promise<void>;
	flushOnQuit(tasks: { add(run: () => Promise<void>): void }): void;
	flushOnHide(): void;
	finishPersistence(): Promise<void>;
};

async function load(path: string, id: string, fileText?: string) {
	const text = `---\nhandwriting-page-id: ${id}\n---\nbody\n`;
	const files = new Map<string, TFile>([[path, tfile(path)]]);
	const texts = new Map<string, string>([[path, text]]);
	const disk = new Disk();
	disk.dirs.add(HOME);
	const live = `${HOME}/${id}.json`;
	disk.files.set(live, fileText ?? page(id, ["s1"]));
	disk.mtimes.set(live, ++disk.clock);
	const metaOn = new Map<string, ((...a: unknown[]) => unknown)[]>();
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
			on: () => ({}),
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
			on: (n: string, h: (...a: unknown[]) => unknown) => { metaOn.set(n, [...(metaOn.get(n) ?? []), h]); return {}; },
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
	return { plugin, disk, live };
}

async function quit(plugin: Plugin): Promise<number> {
	const tasks: Array<() => Promise<void>> = [];
	plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	const all = Promise.all(tasks.map((run) => run()));
	await vi.advanceTimersByTimeAsync(5_000);
	await all;
	return tasks.length;
}

function filesHolding(disk: Disk, sid: string): string[] {
	const re = new RegExp(`"id"\\s*:\\s*"${sid}"`);
	return [...disk.files.entries()].filter(([, t]) => re.test(t)).map(([p]) => p).sort();
}

async function coldLoad(disk: Disk, id: string): Promise<string[] | null> {
	const copy = new FakeAdapter();
	copy.files = new Map(disk.files);
	copy.mtimes = new Map(disk.mtimes);
	copy.dirs = new Set(disk.dirs);
	copy.clock = disk.clock;
	const store = new PageStore({ vault: { adapter: copy } } as never, HOME, () => 5_000_000);
	const loading = store.load(id);
	await vi.advanceTimersByTimeAsync(2_000);
	const r = await loading;
	return r === null || r.damaged === true ? null : r.data.strokes.map((s) => s.id);
}

async function drawOnTransient(path: string, id: string, sid: string) {
	const r = await load(path, id);
	r.disk.busy.add(r.live);
	await inlineInk.ensureLoaded(path);
	inlineInk.commit(path, stroke(sid));
	await vi.advanceTimersByTimeAsync(3_000);
	expect(inlineInk.strokes(path).map(s => s.id), "precondition: the stroke is on the note").toContain(sid);
	expect(filesHolding(r.disk, sid), "precondition: the stroke is in no file before the close").toEqual([]);
	return r;
}

beforeEach(() => { vi.useFakeTimers(); said.notices.length = 0; vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("read throws, q2 drawn, desktop quit: q2 is in some file after the quit tasks", async () => {
	const path = "unread-quit.md", id = "rdquit00-0000-4000-8000-000000000001", sid = "q2";
	const r = await drawOnTransient(path, id, sid);
	const tasks = await quit(r.plugin);
	r.disk.busy.clear();
	const holding = filesHolding(r.disk, sid);
	const cold = await coldLoad(r.disk, id);
	expect(holding, `${sid} lifted on the note is in no file after the quit (quit tasks ${tasks}; notices ${JSON.stringify(said.notices)})`).not.toEqual([]);
});

it("read throws, u2 drawn, plugin unload: u2 is in some file, or the unload says the ink may not be saved", async () => {
	const path = "unread-unload.md", id = "rdunld00-0000-4000-8000-000000000002", sid = "u2";
	const r = await drawOnTransient(path, id, sid);
	const before = said.notices.length;
	const done = r.plugin.finishPersistence();
	await vi.advanceTimersByTimeAsync(10_000);
	await done;
	r.disk.busy.clear();
	const holding = filesHolding(r.disk, sid);
	const atUnload = said.notices.slice(before);
	expect(holding.length > 0 || atUnload.includes(UNLOAD_NOTICE), `${sid} in no file and no unload notice (notices ${JSON.stringify(said.notices)})`).toBe(true);
});

it("read throws, h2 drawn, phone hide then freeze: h2 is in some file", async () => {
	const path = "unread-hide.md", id = "rdhide00-0000-4000-8000-000000000003", sid = "h2";
	const r = await drawOnTransient(path, id, sid);
	r.plugin.flushOnHide();
	await vi.advanceTimersByTimeAsync(5_000);
	r.disk.busy.clear();
	const holding = filesHolding(r.disk, sid);
	expect(holding).not.toEqual([]);
});

it("notice: the stroke on the unreadable note told the user once that new ink is not saved until the file loads", async () => {
	const path = "unread-notice.md", id = "rdnote00-0000-4000-8000-000000000004";
	await drawOnTransient(path, id, "n2");
	expect(said.notices).toContain(TRANSIENT_NOTICE);
});

it("control: the same steps on a file that reads as damaged: the quit keeps d2 in a page of its own", async () => {
	const path = "unread-damaged.md", id = "rddmgd00-0000-4000-8000-000000000005", sid = "d2";
	const r = await load(path, id, "{ this is not a page");
	await inlineInk.ensureLoaded(path);
	inlineInk.commit(path, stroke(sid));
	await vi.advanceTimersByTimeAsync(3_000);
	expect(filesHolding(r.disk, sid), "precondition: the stroke is in no file before the close").toEqual([]);
	const tasks = await quit(r.plugin);
	const holding = filesHolding(r.disk, sid);
	expect(holding).not.toEqual([]);
});

it("control: the read throws, k2 drawn, the file reads again and the note is opened again before the quit: s1 and k2 load", async () => {
	const path = "unread-healed.md", id = "rdheal00-0000-4000-8000-000000000006", sid = "k2";
	const r = await drawOnTransient(path, id, sid);
	r.disk.busy.clear();
	await inlineInk.ensureLoaded(path);
	await vi.advanceTimersByTimeAsync(3_000);
	await quit(r.plugin);
	const cold = await coldLoad(r.disk, id);
	expect(cold).toEqual(expect.arrayContaining(["s1", sid]));
});
