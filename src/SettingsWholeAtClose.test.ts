import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Platform, TFile } from "obsidian";

import HandwritingPlugin from "./main";
import { computeBBox, type InkStroke } from "./ink/Stroke";
import { inlineInk } from "./inline/InkOverlayRegistry";
import { emptyPage, serializePage } from "./model/PageData";
import { resetForks } from "./persistence/ForkResolution";
import { findInkLookups } from "./recover/FindInkModal";
import { ListingAdapter, listed, rowFor, runFind } from "../test/recover/findHarness";

const DIR = ".obsidian/plugins/handwriting";
const NOTE = "Note.md";
const BOARD = "Board.canvas";
const CHOICES = { inkFolder: ".handwriting", hideStatusBarOnInkedNotes: true, toolbarCorner: "bottom-left", inkColors: { pen: "#aa3300" }, inkSizes: { pen: 2 }, noteZoomControls: "hide" };

const wait = (ms: number): Promise<void> => new Promise((done) => window.setTimeout(done, ms));

class Disk {
	begun = 0;
	order: string[] = [];
	left = Infinity;
	private turn: Promise<unknown> = Promise.resolve();

	constructor(public text: string) {}

	private async step(ms: number, act: () => void): Promise<void> {
		await wait(ms);
		if (this.left <= 0) return new Promise<void>(() => {});
		this.left--;
		act();
	}

	private queue<T>(work: () => Promise<T>): Promise<T> {
		const mine = this.turn.then(work, work);
		this.turn = mine.catch(() => undefined);
		return mine;
	}

	share(on: Record<string, any>, names: string[]): void {
		for (const name of names) {
			const act = on[name].bind(on) as (...args: unknown[]) => Promise<unknown>;
			on[name] = (...args: unknown[]) => this.queue(async () => {
				await this.step(1, () => void this.order.push(`${name} ${args[0] as string}`));
				return act(...args);
			});
		}
	}

	read(): Promise<unknown> {
		return this.queue(async () => {
			let text = "";
			await this.step(1, () => (text = this.text));
			try {
				return JSON.parse(text) as unknown;
			} catch {
				return undefined;
			}
		});
	}

	write(data: unknown): Promise<void> {
		const body = JSON.stringify(data);
		return this.queue(async () => {
			this.begun++;
			await this.step(1, () => (this.text = ""));
			await this.step(20, () => (this.text = body));
		});
	}
}

type Handler = (...args: unknown[]) => unknown;

function launch(text = JSON.stringify(CHOICES), id = "note-1", files = new Map([[".handwriting/note-1.json", inkFile("note-1")]])) {
	const disk = new Disk(text);
	const adapter = new ListingAdapter();
	for (const [path, body] of files) adapter.externalWrite(path, body);
	disk.share(adapter as unknown as Record<string, any>, ["exists", "read", "write", "rename", "remove", "stat", "mkdir", "list"]);
	const handlers = new Map<string, Handler[]>();
	const on = (name: string, run: Handler): object => {
		handlers.set(name, [...(handlers.get(name) ?? []), run]);
		return {};
	};
	const fire = (name: string, ...args: unknown[]): void => {
		for (const run of handlers.get(name) ?? []) run(...args);
	};
	const none = (): void => {};
	const held = { id };
	const note = Object.assign(new TFile(), { path: NOTE, name: NOTE, basename: "Note", extension: "md" });
	const board = Object.assign(new TFile(), { path: BOARD, name: BOARD, basename: "Board", extension: "canvas" });
	const byPath = (path: string): TFile | null => [note, board].find((file) => file.path === path) ?? null;
	const cache = (): object => ({ frontmatter: { "handwriting-page-id": held.id }, sections: [{ type: "yaml" }, { type: "paragraph" }] });
	const body = async (): Promise<string> => `---\nhandwriting-page-id: ${held.id}\n---\nThe page\n`;
	const ready: (() => void)[] = [];
	const app = {
		loadLocalStorage: () => null, saveLocalStorage: none, scope: {}, keymap: { pushScope: none, popScope: none },
		workspace: {
			layoutReady: false, on, trigger: none, activeLeaf: null, onLayoutReady: (run: () => void) => void ready.push(run),
			getLeavesOfType: () => [], getActiveFile: () => null, getActiveViewOfType: () => null, iterateAllLeaves: none,
		},
		vault: {
			adapter, on: () => ({}), configDir: ".obsidian", getFileByPath: byPath, getAbstractFileByPath: byPath,
			getMarkdownFiles: () => [note], getFiles: () => [note, board], cachedRead: body, read: body,
		},
		metadataCache: { on, getFileCache: cache, getCache: cache },
		fileManager: { processFrontMatter: async () => {} },
	};
	const manifest = { id: "handwriting", version: "0.0.0-test", dir: DIR };
	const p = new (HandwritingPlugin as unknown as new (app: unknown, manifest: unknown) => Record<string, any>)(app, manifest);
	Object.assign(p, {
		app, manifest, register: none, registerEvent: none, registerInterval: none, registerView: none, registerEditorExtension: none,
		registerMarkdownPostProcessor: none, registerObsidianProtocolHandler: none, addSettingTab: none, addCommand: (command: unknown) => command,
		addRibbonIcon: () => ({ addClass: none }), addStatusBarItem: () => ({ addClass: none, setText: none, toggleClass: none }),
		registerDomEvent: (_on: unknown, name: string, run: Handler) => on(name, run),
		loadData: () => disk.read(), saveData: (data: unknown) => disk.write(data),
	});
	return { p, disk, adapter, fire, held, layout: () => ready.splice(0).forEach((run) => run()), loading: p.onload() as Promise<void> };
}
type App = ReturnType<typeof launch>;

async function indexed(...over: Parameters<typeof launch>): Promise<App> {
	const d = launch(...over);
	await vi.advanceTimersByTimeAsync(1000);
	await d.loading;
	expect(d.p.settingsDirty, "premise: onload owes no save by itself").toBe(false);
	d.fire("resolved");
	return d;
}

async function open(...over: Parameters<typeof launch>): Promise<App> {
	const d = await indexed(...over);
	d.layout();
	await vi.advanceTimersByTimeAsync(10_000);
	expect(d.p.settingsDirty, "premise: nothing is owed").toBe(false);
	expect(saved(d).pageOwners, "premise: the note's row is saved").toEqual({ [d.held.id]: NOTE });
	return d;
}

async function goes(d: App, { cut, heard }: { cut: number; heard: boolean }): Promise<void> {
	const tasks: Promise<unknown>[] = [];
	const go = (): void => {
		d.disk.left = cut;
		d.fire("pagehide", { persisted: false });
		d.fire("visibilitychange");
	};
	if (heard) d.fire("quit", { add: (run: () => Promise<unknown>) => void tasks.push(run()) });
	if (tasks.length === 0) go();
	else void Promise.all(tasks).then(go);
	await vi.advanceTimersByTimeAsync(20_000);
}

async function lastSession(): Promise<string> {
	const d = await open();
	const text = JSON.stringify({ ...saved(d), pageOwners: {} });
	ended();
	return text;
}

function saved(d: App): Record<string, unknown> {
	expect(d.disk.text, "data.json has bytes").not.toBe("");
	return JSON.parse(d.disk.text) as Record<string, unknown>;
}

function oweRow(d: App): void {
	d.p.pageIds.register("Other.md", "note-2");
	d.p.persistOwners();
	expect(d.p.settingsDirty, "premise: a save is owed").toBe(true);
}

function pick(d: App): void {
	d.p.settings.toolbarCorner = "top-left";
	d.p.saveSettingsNow();
}

function drawOnBoard(d: App): void {
	d.layout();
	d.p.boardStore.commit(BOARD, [strokeOf("b1")]);
}

function strokeOf(id: string): InkStroke {
	const points = [{ x: 10, y: 20, pressure: 0.5, t: 0 }, { x: 20, y: 30, pressure: 0.6, t: 4 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 7, points, bbox: computeBBox(points, 4), page: 1 };
}

function inkFile(id: string): string {
	return serializePage({ ...emptyPage(id), surface: "inline", strokes: [strokeOf("s1")] });
}

function ended(): void {
	vi.clearAllTimers();
	inlineInk.handleDelete(NOTE);
	(inlineInk as unknown as { host: unknown }).host = null;
	resetForks();
}

beforeEach(() => {
	vi.useFakeTimers();
	const classList = { add: () => {}, remove: () => {}, toggle: () => false, contains: () => false };
	const element = () => ({ classList, style: {}, dataset: {}, appendChild: () => {}, setAttribute: () => {}, querySelector: () => null, querySelectorAll: () => [] });
	const listen = { addEventListener: () => {}, removeEventListener: () => {} };
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("document", { ...element(), ...listen, visibilityState: "hidden", body: element(), documentElement: element(), head: element(), createElement: element });
	vi.stubGlobal("addEventListener", listen.addEventListener);
	vi.stubGlobal("removeEventListener", listen.removeEventListener);
	vi.stubGlobal("matchMedia", () => ({ matches: false, ...listen }));
	vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
	vi.stubGlobal("MutationObserver", class {
		observe() {}
		disconnect() {}
		takeRecords() { return []; }
	});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	ended();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("the window goes and no quit was sent", () => {
	it.each<{ name: string; from: typeof indexed; ms?: number; act?: (d: App) => void; later?: number }>([
		{ name: "0 ms after the note index was done", from: indexed },
		{ name: "500 ms after the note index was done", from: indexed, ms: 500 },
		{ name: "1000 ms after the note index was done", from: indexed, ms: 1000 },
		{ name: "just after a first stroke on a board of Obsidian's Canvas", from: indexed, ms: 300, act: drawOnBoard },
		{ name: "just after an option was picked, soon after the start", from: indexed, ms: 300, act: pick },
		{ name: "the window is loaded again, a save owed", from: open, act: oweRow },
		{ name: "the window is loaded again, an option just picked", from: open, act: pick },
		{ name: "a save comes due just after", from: open, act: oweRow, later: 1999 },
	])("$name: no write of data.json begins, and it is as it was wherever the process ends", async ({ from, ms = 0, act, later = 0 }) => {
		const text = await lastSession();
		const left: string[] = [];
		for (const cut of [0, 1, 2, 3, 4, 5]) {
			const d = await from(text);
			await vi.advanceTimersByTimeAsync(ms);
			act?.(d);
			await vi.advanceTimersByTimeAsync(later);
			const before = d.disk.text, begun = d.disk.begun;
			await goes(d, { cut, heard: false });
			left.push(d.disk.text === "" ? "empty" : d.disk.text !== before ? "written" : d.disk.begun > begun ? "a write began" : "as it was");
			ended();
		}
		expect(left).toEqual(Array(6).fill("as it was"));
	});

	it.each([2, Infinity])("just after a first stroke on a board, the process ends %d disk steps later: the board shows the stroke at the next start, its row not in data.json", async (cut) => {
		const d = await indexed(await lastSession());
		await vi.advanceTimersByTimeAsync(300);
		drawOnBoard(d);
		await goes(d, { cut, heard: false });
		expect(Object.values(saved(d).boardOwners as object), "the row is not saved").toEqual([]);
		ended();
		const next = await indexed(d.disk.text, "note-1", new Map(d.adapter.files));
		next.layout();
		const opening = next.p.boardStore.open(BOARD) as Promise<InkStroke[]>;
		await vi.advanceTimersByTimeAsync(10_000);
		expect((await opening).map((s) => s.id)).toEqual(["b1"]);
	});

	it.each([1, Infinity])("ink and a row both owed, the process ends %d disk steps later: the ink's write is the first step", async (cut) => {
		const d = await open();
		d.p.store.schedule("note-1", { ...emptyPage("note-1"), surface: "inline", strokes: [strokeOf("s1"), strokeOf("s2")] });
		oweRow(d);
		const from = d.disk.order.length, before = d.disk.text;
		await goes(d, { cut, heard: false });
		expect(d.disk.order[from]).toMatch(/^write \.handwriting\/note-1/);
		expect([...d.adapter.files].filter(([, text]) => text.includes('"s2"')).length, "files that hold the new stroke").toBeGreaterThan(0);
		expect(d.disk.text).toBe(before);
	});

	it("the page id of a note was edited by hand and its ink file could not be copied to the new id yet: the ink is whole under the old id, and Recover ink lists it at the next start", async () => {
		const d = await open();
		d.adapter.failRenameTimes = Infinity;
		d.held.id = "note-9";
		d.p.checkPageIdentity(NOTE);
		for (let i = 0; i < 100 && !d.p.settings.partDoneFollows[NOTE]; i++) await vi.advanceTimersByTimeAsync(100);
		expect(d.p.settings.partDoneFollows[NOTE], "premise: the move is part done").toMatchObject({ held: "note-1", id: "note-9" });
		expect(d.p.settingsDirty, "premise: its row is owed").toBe(true);
		const before = d.disk.text;

		await goes(d, { cut: 3, heard: false });

		expect(d.disk.text).toBe(before);
		expect(d.adapter.files.get(".handwriting/note-1.json")).toBe(inkFile("note-1"));
		ended();

		const next = await indexed(before, "note-9", new Map(d.adapter.files));
		next.layout();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(next.adapter.files.has(".handwriting/note-9.json"), "the note itself has ink").toBe(false);
		const view = new ListingAdapter();
		for (const [path, text] of next.adapter.files) view.externalWrite(path, text);
		const list = await runFind(view, next.p.store.inkFolders() as string[], findInkLookups(next.p as never));
		expect(listed(list)).toContain(".handwriting/note-1.json");
		expect(rowFor(list, ".handwriting/note-1.json")).toMatchObject({ kind: "live", where: "none-found", readable: true, strokes: 1, canPutBack: true });
	});
});

describe("on each side of the window's end", () => {
	it.each([0, 500, 1000])("an ordinary close %i ms after the layout, nothing done: data.json has every choice", async (ms) => {
		const d = await indexed(await lastSession());
		d.layout();
		await vi.advanceTimersByTimeAsync(ms);
		expect(d.p.settingsDirty, "premise: the count of the page ids owes a save").toBe(true);
		await goes(d, { cut: 1, heard: true });
		expect(saved(d)).toMatchObject(CHOICES);
	});

	it("a quit that gave up on ink, and a row owed at its end: data.json has every choice", async () => {
		const d = await open();
		vi.spyOn(inlineInk, "parkedInk").mockReturnValue(true);
		vi.spyOn(inlineInk, "settle").mockImplementation(() => new Promise(() => {}));
		void wait(2900).then(() => oweRow(d));
		await goes(d, { cut: 1, heard: true });
		expect(saved(d)).toMatchObject(CHOICES);
	});

	async function halfWritten(): Promise<App> {
		const d = await open();
		pick(d);
		await vi.advanceTimersByTimeAsync(5);
		expect(d.disk.text, "premise: the write has emptied the file").toBe("");
		return d;
	}

	it("a write that began before the window went, and no quit sent: nothing is sent behind it, and it is whole once its bytes are in", async () => {
		const d = await halfWritten();
		const begun = d.disk.begun;
		await goes(d, { cut: 1, heard: false });
		expect(saved(d)).toMatchObject({ ...CHOICES, toolbarCorner: "top-left" });
		expect(d.disk.begun).toBe(begun);
	});

	it.fails("known limit: the process ends between the two halves of that write: data.json is not empty", async () => {
		const d = await halfWritten();
		await goes(d, { cut: 0, heard: false });
		expect(d.disk.text).not.toBe("");
	});

	it.each([
		{ name: "a window only minimised or covered", events: [["visibilitychange"]] },
		{ name: "a page the browser keeps for later", events: [["pagehide", { persisted: true }], ["visibilitychange"]] },
	])("$name: the settings owed are saved at that hide, and at the next one", async ({ events }) => {
		const d = await open();
		for (const id of ["note-2", "note-3"]) {
			d.p.pageIds.register(`${id}.md`, id);
			d.p.persistOwners();
			for (const [name, event] of events) d.fire(name as string, event);
			await vi.advanceTimersByTimeAsync(100);
			expect(saved(d).pageOwners).toHaveProperty(id);
		}
	});

	it("a close that is called off, then an option changed, then an ordinary close: the option is saved", async () => {
		const d = await open();
		d.fire("quit", { add: (run: () => Promise<unknown>) => void run() });
		await vi.advanceTimersByTimeAsync(5000);
		pick(d);
		await goes(d, { cut: 1, heard: true });
		expect(saved(d)).toMatchObject({ ...CHOICES, toolbarCorner: "top-left" });
	});

	it("a phone or tablet: the page's end saves the settings owed, as before", async () => {
		Platform.isDesktopApp = false;
		try {
			const d = await open();
			oweRow(d);
			d.fire("pagehide", { persisted: false });
			await vi.advanceTimersByTimeAsync(100);
			expect(saved(d).pageOwners).toHaveProperty("note-2");
		} finally {
			Platform.isDesktopApp = true;
		}
	});
});
