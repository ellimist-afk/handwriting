import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { installFakeWindow } from "../../test/routerHarness";

vi.mock("obsidian", async original => ({ ...await original<object>(), Notice: class {} }));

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

import HandwritingPlugin from "../main";
import { inlineInk } from "./InkOverlay";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { emptyPage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const noop = () => {};
const HOME = ".handwriting";
const ID_LINE = /handwriting-page-id: (\S+)/;
const KEEP = "Plan.md";
const COPY = "Plan 1.md";
const INK = ["old", "new"];

function tfile(path: string): TFile {
	const name = path.split("/").pop()!;
	return Object.assign(new TFile(), { path, name, extension: "md", basename: name.replace(/\.md$/, "") });
}

function stroke(id: string): InkStroke {
	return { id, tool: "pen", color: "#123456", width: 2, createdAt: 1,
		points: [{ x: 10, y: 20, pressure: .5, t: 0 }, { x: 30, y: 40, pressure: .7, t: 10 }],
		bbox: { x: 10, y: 20, width: 20, height: 20 } };
}

function noted(id: string): InkStroke {
	return { ...stroke(id), lineAnchor: { line: 5, top: 96, y: 20, key: 7, width: 640, fontPx: 16, above: 11,
		kept: [{ line: 9, top: 180, y: 20, key: 7, width: 320, fontPx: 16, above: 11 }] } };
}

class Disk extends FakeAdapter {
	refused: string | null = null;
	async list(path: string) {
		const prefix = path + "/";
		return { files: [...this.files.keys()].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")),
			folders: [...this.dirs].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")) };
	}
	async write(path: string, data: string): Promise<void> {
		if (this.refused !== null && path.includes(this.refused)) throw new Error("EIO injected");
		return super.write(path, data);
	}
}

type Plugin = Record<string, unknown> & { store: PageStore; onload(): Promise<void> };

let n = 0;
async function noteWithInk(ink = stroke("old")) {
	const id = `f4eed000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
	const files = new Map<string, TFile>([[KEEP, tfile(KEEP)]]);
	const texts = new Map<string, string>([[KEEP, `---\nhandwriting-page-id: ${id}\n---\nbody\n`]]);
	const disk = new Disk();
	disk.dirs.add(HOME);
	disk.externalWrite(`${HOME}/${id}.json`, serializePage({ ...emptyPage(id), surface: "inline", strokes: [ink] }));
	type Handler = (...a: unknown[]) => unknown;
	const metaOn = new Map<string, Handler[]>();
	const cache = (p: string) => {
		const t = texts.get(p);
		if (t === undefined) return null;
		const found = ID_LINE.exec(t)?.[1];
		return { frontmatter: found === undefined ? undefined : { "handwriting-page-id": found }, sections: [] };
	};
	const changed = (p: string) => { for (const h of metaOn.get("changed") ?? []) h(files.get(p), texts.get(p), cache(p)); };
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
				const was = texts.get(f.path)!, after = fn(was);
				texts.set(f.path, after);
				if (after !== was) window.setTimeout(() => changed(f.path), 50);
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
			on: (name: string, h: Handler) => { metaOn.set(name, [...(metaOn.get(name) ?? []), h]); return {}; },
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
	await inlineInk.ensureLoaded(KEEP, true);
	expect(inlineInk.strokes(KEEP).map(s => s.id), "premise: the original shows its ink").toEqual(["old"]);
	const copyIt = async () => {
		files.set(COPY, tfile(COPY));
		texts.set(COPY, texts.get(KEEP)!);
		const opening = inlineInk.ensureLoaded(COPY, true);
		changed(COPY);
		await vi.advanceTimersByTimeAsync(200);
		await opening;
		await vi.advanceTimersByTimeAsync(15_000);
		const own = inlineInk.pageIdOf(COPY);
		expect(own !== null && own !== id && !inlineInk.isDuplicateLocked(COPY), "premise: the copy has a page id of its own and saves").toBe(true);
		for (const path of [KEEP, COPY]) expect(Object.keys(shown(path)).sort(), `premise: ${path} shows both strokes`).toEqual(["new", "old"]);
		return own!;
	};
	return { id, store: plugin.store, disk, copyIt };
}
type Notes = Awaited<ReturnType<typeof noteWithInk>>;

type Look = Record<string, number[]>;
const look = (strokes: readonly InkStroke[]): Look => Object.fromEntries(strokes.filter(s => INK.includes(s.id)).map((s) => {
	const a = s.points[0]!, b = s.points[s.points.length - 1]!;
	return [s.id, [a.x, a.y, b.x, b.y, s.width]];
}));
const shown = (path: string): Look => look(inlineInk.strokes(path));

const lineNotes = (strokes: readonly InkStroke[]) => Object.fromEntries(strokes.filter(s => INK.includes(s.id)).map(s => [s.id, structuredClone(s.lineAnchor)]));

async function readBack(r: Notes, id: string): Promise<readonly InkStroke[] | null> {
	const copy = new FakeAdapter();
	copy.files = new Map(r.disk.files);
	copy.mtimes = new Map(r.disk.mtimes);
	copy.dirs = new Set(r.disk.dirs);
	copy.clock = r.disk.clock;
	const loading = new PageStore({ vault: { adapter: copy } } as never, HOME, () => 5_000_000).load(id);
	await vi.advanceTimersByTimeAsync(2_000);
	const read = await loading;
	return read === null || read.damaged === true ? null : read.data.strokes;
}

async function onDisk(r: Notes, id: string): Promise<Look | null> {
	const read = await readBack(r, id);
	return read && look(read);
}

function move(path: string, dx: number, dy: number): void {
	inlineInk.moveStrokes(path, INK, dx, dy);
	inlineInk.save(path);
}

function resize(path: string): void {
	inlineInk.rewriteStrokes(path, inlineInk.strokes(path).filter(s => INK.includes(s.id)).map(s => ({ id: s.id, shape: {
		points: s.points.map(p => ({ ...p, x: p.x * 3, y: p.y * 3 })), width: s.width * 3,
		bbox: { x: s.bbox.x * 3, y: s.bbox.y * 3, width: s.bbox.width * 3, height: s.bbox.height * 3 } } })));
	inlineInk.save(path);
}

async function drawsOn(path: string, id: string): Promise<void> {
	inlineInk.commit(path, stroke(id));
	await vi.advanceTimersByTimeAsync(15_000);
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => {
	for (const p of [...inlineInk.byPath.keys()]) inlineInk.handleDelete(p);
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe.each([
	["its save still waits", 100, true],
	["its save has landed", 15_000, false],
] as const)("a stroke drawn in the original, %s", (_, wait, waits) => {
	async function drawn(make = stroke): Promise<Notes> {
		const r = await noteWithInk(make("old"));
		inlineInk.commit(KEEP, make("new"));
		await vi.advanceTimersByTimeAsync(wait);
		expect(r.store.latestUnlanded(r.id) !== null, "premise: the save waits, or not").toBe(waits);
		return r;
	}

	it("control, no copy: a lasso move in the note moves its ink once, on the screen, in its file and after its next save", async () => {
		const r = await drawn();
		move(KEEP, 100, 40);
		const screen = shown(KEEP);
		await vi.advanceTimersByTimeAsync(15_000);
		const file = await onDisk(r, r.id);
		await drawsOn(KEEP, "later");
		const want = { old: [110, 60, 130, 80, 2], new: [110, 60, 130, 80, 2] };
		expect({ screen, file, afterItsSave: await onDisk(r, r.id) }).toEqual({ screen: want, file: want, afterItsSave: want });
	});

	it.each([
		["a lasso move in the copy", COPY, (path: string) => move(path, 100, 40)],
		["a resize in the copy", COPY, resize],
		["a lasso move in the original", KEEP, (path: string) => move(path, 100, 40)],
	] as const)("then a copy of the note opened: %s leaves the other note's ink where it was", async (_what, path, act) => {
		const r = await drawn(), own = await r.copyIt();
		const [other, otherId] = path === COPY ? [KEEP, r.id] : [COPY, own];
		const before = shown(other), saved = await onDisk(r, otherId);
		act(path);
		const screen = shown(other);
		await vi.advanceTimersByTimeAsync(5_000);
		const file = await onDisk(r, otherId);
		await drawsOn(other, "later");
		expect({ screen, file, afterItsSave: await onDisk(r, otherId) }).toEqual({ screen: before, file: saved, afterItsSave: before });
	});

	it.each([
		["the copy", COPY],
		["the original", KEEP],
	] as const)("then a copy of the note opened: a line typed above the ink in %s leaves the line notes of the other note's ink as they were", async (_what, path) => {
		const r = await drawn(noted), own = await r.copyIt();
		const [other, otherId] = path === COPY ? [KEEP, r.id] : [COPY, own];
		const before = lineNotes(inlineInk.strokes(other));
		expect(before, "premise: both strokes hold their line note").toEqual({ old: noted("old").lineAnchor, new: noted("new").lineAnchor });
		for (const s of inlineInk.strokes(path)) {
			s.lineAnchor!.line += 1;
			s.lineAnchor!.top += 24;
		}
		const inMemory = lineNotes(inlineInk.strokes(other));
		await drawsOn(other, "later");
		const file = await readBack(r, otherId);
		expect({ inMemory, file: file && lineNotes(file) }).toEqual({ inMemory: before, file: before });
	});
});

describe("a copy opened while the original's save still waits", () => {
	it("a move in the copy, a save of the original, the move undone, a save of the original: the original's ink stays where it was each time", async () => {
		const r = await noteWithInk();
		inlineInk.commit(KEEP, stroke("new"));
		await vi.advanceTimersByTimeAsync(100);
		expect(r.store.latestUnlanded(r.id), "premise: the save waits").not.toBeNull();
		const own = await r.copyIt(), before = shown(KEEP), copyBefore = shown(COPY);
		move(COPY, 100, 40);
		await drawsOn(KEEP, "later");
		const afterTheMove = await onDisk(r, r.id);
		move(COPY, -100, -40);
		const screen = shown(KEEP);
		await drawsOn(KEEP, "last");
		expect({ afterTheMove, screen, afterTheUndo: await onDisk(r, r.id) }).toEqual({ afterTheMove: before, screen: before, afterTheUndo: before });
		expect({ screen: shown(COPY), file: await onDisk(r, own) }, "the copy's ink is not back where it was").toEqual({ screen: copyBefore, file: copyBefore });
	});

	it("the original's save fails, a move in the copy, the save tried again at the quit: the original's file has its ink where it was", async () => {
		const r = await noteWithInk();
		r.disk.refused = r.id;
		inlineInk.commit(KEEP, stroke("new"));
		await vi.advanceTimersByTimeAsync(100);
		await r.copyIt();
		const before = shown(KEEP);
		expect(await onDisk(r, r.id), "premise: the stroke is not in the file yet").toEqual({ old: before.old });
		move(COPY, 100, 40);
		r.disk.refused = null;
		const quit = r.store.flush();
		await vi.advanceTimersByTimeAsync(5_000);
		await quit;
		expect(await onDisk(r, r.id)).toEqual(before);
	});
});
