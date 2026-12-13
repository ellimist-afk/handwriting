/**
 * Where the automatic svg copy meets the plugin: which saves mark a page owed, the leave and opening hooks, the hide
 * hooks and the quit task. The copier itself is AutoSvgCopy.test.ts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";

vi.mock("../slides/SlidesInkSurface", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	settleSlidesInk: vi.fn(async () => true),
	slidesParkedInk: vi.fn(() => false),
}));

import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { notifyInkChanged } from "../inline/InkEvents";
import { inkToSvg, readSvgCopyMarker } from "../ink/SvgExport";
import { findInkOffPage } from "../recover/FindInk";
import { AutoSvgCopy, type AutoSvgCopyHost } from "./AutoSvgCopy";
import { isNotePageId, markOwedOnSaves, svgCopyHost, tellInkReads } from "./AutoSvgCopyHost";

const ID = "page-wired";
const NOTE = "Wired.md";
const COPY = "Wired.ink.svg";
const QUIT_CAP_MS = 3000;
const QUIT_COPY_CAP_MS = 2000;

const src = (p: string): string => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");

function stroke(id: string): InkStroke {
	const points = [{ x: 10, y: 20, pressure: 0.5, t: 0 }, { x: 20, y: 30, pressure: 0.6, t: 4 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 7, points, bbox: computeBBox(points, 4) };
}

function pageWith(id: string, strokeId: string) {
	const page = emptyPage(id);
	page.strokes = [stroke(strokeId)];
	return page;
}

/** A copier over one note and a vault in memory, on. */
function copierRig() {
	const files = new Map<string, string>();
	const writes: string[] = [];
	const host: AutoSvgCopyHost = {
		enabled: () => true,
		pathForPageId: (id) => (id === ID ? NOTE : null),
		pageIdForPath: (path) => (path === NOTE ? ID : null),
		noteExists: (path) => path === NOTE,
		strokes: () => [stroke("s1")],
		noteInk: () => [stroke("s1")],
		landedStamp: () => "stamp-1",
		hasQueuedWrite: () => false,
		watchPens: () => {},
		pensDown: () => false,
		untilPensUp: async () => {},
		exists: async (p) => files.has(p),
		read: async (p) => files.get(p)!,
		stat: async (p) => (files.has(p) ? { mtime: 1, size: files.get(p)!.length } : null),
		create: async (p, t) => {
			files.set(p, t);
			writes.push(p);
		},
		modify: async (p, t) => {
			files.set(p, t);
			writes.push(p);
		},
		loadOwed: () => null,
		saveOwed: () => {},
	};
	return { copier: new AutoSvgCopy(host), files, writes };
}

/** A page store stand-in holding the two save calls. */
function storeDouble() {
	const schedule = vi.fn((_id: string, _data: unknown, _writer?: unknown) => {});
	const saveNow = vi.fn(async (_id: string, _data: unknown, _writer?: unknown) => {});
	const store = { schedule, saveNow } as unknown as PageStore;
	return { store, schedule, saveNow };
}

async function run(ms = 0): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("document", {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(inlineInk, "settle").mockResolvedValue(true);
	vi.spyOn(inlineInk, "parkedInk").mockReturnValue(false);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("which saves mark a page owed", () => {
	it("a note's save marks it, by schedule and by saveNow; another device's ink taken up marks nothing", async () => {
		const { copier } = copierRig();
		const { store } = storeDouble();
		markOwedOnSaves(store, copier);
		notifyInkChanged(NOTE);
		expect(copier.hasOwed()).toBe(false);
		store.schedule(ID, pageWith(ID, "a"));
		expect(copier.isOwed(ID)).toBe(true);
		expect(isNotePageId(ID)).toBe(true);
		const other = copierRig();
		const second = storeDouble();
		markOwedOnSaves(second.store, other.copier);
		await second.store.saveNow(ID, pageWith(ID, "b"));
		expect(other.copier.isOwed(ID)).toBe(true);
	});

	it("a deck's save marks nothing, by schedule or by saveNow, with the writer the deck sends", async () => {
		const { copier } = copierRig();
		const { store, schedule, saveNow } = storeDouble();
		markOwedOnSaves(store, copier);
		const deck = "page-deck.slides";
		const writer = { id: "deck" };
		store.schedule(deck, emptyPage(deck), writer as never);
		await store.saveNow(deck, emptyPage(deck), writer as never);
		expect(schedule).toHaveBeenCalledTimes(1);
		expect(saveNow).toHaveBeenCalledTimes(1);
		expect(isNotePageId(deck)).toBe(false);
		expect(copier.hasOwed()).toBe(false);
	});

	it("a PDF's save marks nothing, by schedule or by saveNow, on any of its pages", async () => {
		const { copier } = copierRig();
		const { store, schedule, saveNow } = storeDouble();
		markOwedOnSaves(store, copier);
		store.schedule("pdf-0a1b2c", emptyPage("pdf-0a1b2c"));
		await store.saveNow("pdf-0a1b2c-2", emptyPage("pdf-0a1b2c-2"));
		expect(schedule).toHaveBeenCalledTimes(1);
		expect(saveNow).toHaveBeenCalledTimes(1);
		expect(isNotePageId("pdf-0a1b2c")).toBe(false);
		expect(isNotePageId("pdf-0a1b2c-2")).toBe(false);
		expect(copier.hasOwed()).toBe(false);
	});

	it("the copy listens to no ink-changed event, and the take-up of another device's page asks no save", () => {
		for (const f of ["./AutoSvgCopy.ts", "./AutoSvgCopyHost.ts"]) expect(src(f)).not.toMatch(/InkEvents|onInkChanged|onInkReread/);
		const onload = src("../PluginOnload.ts");
		for (const m of onload.matchAll(/onInkChanged\(/g)) expect(onload.slice(m.index!, m.index! + 400)).not.toContain("svgCopy");
		expect(src("../persistence/PageStoreAdopt.ts")).not.toMatch(/\b(this|store)\.(schedule|saveNow)\(/);
		expect(src("../PluginOnloadReload.ts")).not.toMatch(/\.(schedule|saveNow)\(/);
	});

	it("a save of a closed note's page asked of the store by any caller: owed, and one copy at its opening", async () => {
		const { copier, writes, files } = copierRig();
		const { store, saveNow } = storeDouble();
		markOwedOnSaves(store, copier);
		await store.saveNow(ID, pageWith(ID, "kept"));
		expect(saveNow).toHaveBeenCalledTimes(1);
		expect(copier.isOwed(ID)).toBe(true);
		copier.opened(NOTE);
		await run();
		expect(writes).toEqual([COPY]);
		expect(readSvgCopyMarker(files.get(COPY)!)).toEqual({ pageId: ID, stamp: "stamp-1" });
		copier.opened(NOTE);
		await run();
		expect(writes).toEqual([COPY]);
	});

	it("the mark comes before the save is asked, in the same call; every argument goes through and the store's own answer comes back", () => {
		const { store, schedule, saveNow } = storeDouble();
		const order: string[] = [];
		schedule.mockImplementation(() => void order.push("schedule"));
		const answer = Promise.resolve();
		saveNow.mockImplementation(() => {
			order.push("saveNow");
			return answer;
		});
		const copier = { markOwed: (id: string) => void order.push(`mark ${id}`) } as unknown as AutoSvgCopy;
		markOwedOnSaves(store, copier);
		const page = pageWith(ID, "a");
		const writer = { id: "w" };
		expect(store.schedule(ID, page, writer as never)).toBeUndefined();
		expect(schedule).toHaveBeenCalledWith(ID, page, writer);
		expect(order).toEqual([`mark ${ID}`, "schedule"]);
		expect(store.saveNow(ID, page, writer as never)).toBe(answer);
		expect(saveNow).toHaveBeenCalledWith(ID, page, writer);
		expect(order).toEqual([`mark ${ID}`, "schedule", `mark ${ID}`, "saveNow"]);
	});

	it("a save call reads no stroke: nothing is compared, keyed or counted on the pen's path", async () => {
		const { copier } = copierRig();
		const { store, schedule, saveNow } = storeDouble();
		markOwedOnSaves(store, copier);
		let reads = 0;
		const page = pageWith(ID, "a");
		const list = page.strokes;
		page.strokes = new Proxy(list, {
			get(target, key, receiver) {
				reads++;
				return Reflect.get(target, key, receiver);
			},
		});
		for (let i = 0; i < 50; i++) store.schedule(ID, page);
		for (let i = 0; i < 50; i++) await store.saveNow(ID, page);
		expect(schedule).toHaveBeenCalledTimes(50);
		expect(saveNow).toHaveBeenCalledTimes(50);
		expect(copier.isOwed(ID)).toBe(true);
		expect(reads, "strokes read inside the save calls").toBe(0);
	});

	it("a mark that throws stops nothing: the save is still asked, with the same arguments and the same answer", () => {
		const { store, schedule, saveNow } = storeDouble();
		const answer = Promise.resolve();
		saveNow.mockReturnValue(answer);
		const throwing = { markOwed: () => { throw new Error("copier broke"); } } as unknown as AutoSvgCopy;
		markOwedOnSaves(store, throwing);
		const page = pageWith(ID, "a");
		const writer = { id: "w" };
		store.schedule(ID, page, writer as never);
		expect(schedule).toHaveBeenCalledWith(ID, page, writer);
		expect(store.saveNow(ID, page, writer as never)).toBe(answer);
		expect(saveNow).toHaveBeenCalledWith(ID, page, writer);
		expect(vi.mocked(console.error).mock.calls.filter(([m]) => String(m).includes("svg copy"))).toHaveLength(2);
	});
});

describe("which reads tell the copier the ink read", () => {
	function readRig(answer: unknown) {
		const answerPromise = Promise.resolve(answer);
		const load = vi.fn((_id: string, _options?: unknown) => answerPromise);
		const accept = vi.fn();
		const store = { load, acceptExternalAdoption: accept } as unknown as PageStore;
		const told: Array<[string, string[]]> = [];
		const copier = { inkRead: (id: string, strokes: readonly InkStroke[]) => void told.push([id, strokes.map((s) => s.id)]) } as unknown as AutoSvgCopy;
		tellInkReads(store, copier);
		return { store, load, accept, told, answerPromise };
	}
	const adopted = (id: string) => ({ pageId: id, data: pageWith(id, "a"), reused: false, mtime: 1, stamp: "s" });
	const readable = { data: pageWith(ID, "r"), recovered: false };

	it("a readable read of a note's page tells the ink read; the read's own answer comes back, with every argument", async () => {
		const { store, load, told, answerPromise } = readRig(readable);
		const options = { restore: false };
		expect(store.load(ID, options)).toBe(answerPromise);
		expect(load).toHaveBeenCalledWith(ID, options);
		await run();
		expect(told).toEqual([[ID, ["r"]]]);
	});

	it("a deck's, a PDF's, a damaged, a busy, a newer-version or a missing read tells nothing", async () => {
		const cases: Array<[string, unknown]> = [
			["page-deck.slides", readable],
			["pdf-0a1b2c", readable],
			[ID, { ...readable, damaged: true }],
			[ID, { ...readable, transient: true }],
			[ID, { ...readable, futureVersion: 9999 }],
			[ID, null],
		];
		for (const [id, answer] of cases) {
			const { store, told } = readRig(answer);
			await store.load(id);
			await run();
			expect(told, `${id} ${JSON.stringify(answer && Object.keys(answer as object))}`).toEqual([]);
		}
	});

	it("a copier that throws at the read stops nothing: the read's answer comes back as it is", async () => {
		const answerPromise = Promise.resolve(readable);
		const store = { load: vi.fn(() => answerPromise), acceptExternalAdoption: vi.fn() } as unknown as PageStore;
		tellInkReads(store, { inkRead: () => { throw new Error("copier broke"); } } as unknown as AutoSvgCopy);
		await expect(store.load(ID)).resolves.toBe(readable);
		await run();
		expect(vi.mocked(console.error).mock.calls.filter(([m]) => String(m).includes("svg copy"))).toHaveLength(1);
	});

	it("an adoption of a note's page tells the ink taken in, once the store took it; a deck's or a PDF's tells nothing", () => {
		for (const id of [ID, "page-deck.slides", "pdf-0a1b2c"]) {
			const { store, accept, told } = readRig(null);
			accept.mockImplementation(() => expect(told, "nothing told before the store took it").toEqual([]));
			const prepared = adopted(id);
			store.acceptExternalAdoption(prepared);
			expect(accept).toHaveBeenCalledWith(prepared);
			expect(told, id).toEqual(id === ID ? [[ID, ["a"]]] : []);
		}
	});

	it("a copier that throws at an adoption stops nothing: the store took it and nothing is thrown", () => {
		const accept = vi.fn();
		const store = { load: vi.fn(), acceptExternalAdoption: accept } as unknown as PageStore;
		tellInkReads(store, { inkRead: () => { throw new Error("copier broke"); } } as unknown as AutoSvgCopy);
		const prepared = adopted(ID);
		expect(() => store.acceptExternalAdoption(prepared)).not.toThrow();
		expect(accept).toHaveBeenCalledWith(prepared);
		expect(vi.mocked(console.error).mock.calls.filter(([m]) => String(m).includes("svg copy"))).toHaveLength(1);
	});
});

describe("what the copy draws and where it is read", () => {
	it("the copy takes the strokes the export takes (attached ink where shown), and none while the note is not read", () => {
		const shown = [stroke("moved-with-its-word")];
		const plugin = { app: { vault: {} }, exportedStrokes: vi.fn(() => shown), store: {} } as unknown as HandwritingPlugin;
		const host = svgCopyHost(plugin, () => true);
		vi.spyOn(inlineInk, "isLoaded").mockReturnValue(false);
		expect(host.strokes(NOTE)).toBeNull();
		vi.mocked(inlineInk.isLoaded).mockReturnValue(true);
		expect(host.strokes(NOTE)).toBe(shown);
		expect(plugin.exportedStrokes).toHaveBeenCalledWith(NOTE);
		expect(inkToSvg(shown)).not.toBe("");
	});

	it("an svg copy is never read as ink, and Find orphaned ink does not list it", async () => {
		const adapter = {
			exists: async () => true,
			list: async (p: string) => (p === ".handwriting" ? { files: [".handwriting/Wired.ink.svg", ".handwriting/x.svg"], folders: [] } : { files: [], folders: [] }),
			stat: async () => ({ mtime: 1, size: 10 }),
			read: async () => inkToSvg([stroke("s")], undefined, { pageId: ID, stamp: "1" }),
		};
		const found = await findInkOffPage(adapter, [".handwriting"], { censusReady: true, notesFor: () => [], pdfHeadAt: async () => null });
		expect(found.rows).toEqual([]);
		for (const f of ["../persistence/PageStoreLoad.ts", "../inline/InlineInkStoreLoad.ts", "../persistence/PageStore.ts"]) expect(src(f)).not.toContain(".svg");
	});
});

describe("the files the copy's host writes", () => {
	it("only an .svg: a .pdf or .md path is refused before anything is written", async () => {
		const calls: string[] = [];
		const plugin = {
			app: {
				vault: {
					// Every path is a file the vault lists, so a write that is not refused goes through vault.modify.
					getAbstractFileByPath: (path: string) => Object.assign(new TFile(), { path }),
					create: vi.fn(async (path: string) => void calls.push(`create ${path}`)),
					modify: vi.fn(async (file: { path: string }) => void calls.push(`modify ${file.path}`)),
					adapter: { write: vi.fn(async (path: string) => void calls.push(`write ${path}`)) },
				},
			},
			store: {},
		} as unknown as HandwritingPlugin;
		const host = svgCopyHost(plugin, () => true);
		for (const path of ["Paper.pdf", NOTE]) {
			await expect(host.create(path, "<svg/>"), `create ${path}`).rejects.toThrow();
			await expect(host.modify(path, "<svg/>"), `modify ${path}`).rejects.toThrow();
		}
		expect(calls).toEqual([]);
		await host.create(COPY, "<svg/>");
		await host.modify(COPY, "<svg/>");
		expect(calls).toEqual([`create ${COPY}`, `modify ${COPY}`]);
	});
});

type Handler = (...args: unknown[]) => unknown;

/** Obsidian's Tasks: add calls the callback at once and keeps its promise. */
class TasksDouble {
	readonly list: Promise<unknown>[] = [];
	add(callback: () => Promise<unknown>): void {
		this.list.push(callback());
	}
	promise(): Promise<unknown[]> {
		return Promise.all(this.list);
	}
}

function device(copier: Partial<AutoSvgCopy> | undefined) {
	const adapter = new FakeAdapter();
	const store = new PageStore({ vault: { adapter } } as never);
	const handlers = new Map<string, Handler[]>();
	const domHandlers = new Map<string, Handler[]>();
	// Fires every handler for the event, in the order they were registered, as the DOM does.
	const dom = { fire: (name: string) => (domHandlers.get(name) ?? []).forEach((h) => h()) };
	const workspace = {
		on(name: string, callback: Handler) {
			handlers.set(name, [...(handlers.get(name) ?? []), callback]);
			return { name, callback };
		},
		onLayoutReady() {},
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: { workspace },
		store,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		flushSettings: vi.fn(async () => {}),
		registerEvent: () => {},
		registerDomEvent: (_target: unknown, name: string, cb: Handler) => domHandlers.set(name, [...(domHandlers.get(name) ?? []), cb]),
		register: () => {},
		svgCopy: copier,
	});
	plugin.onloadFlushAndForeground();
	const quit = (): TasksDouble => {
		const tasks = new TasksDouble();
		for (const h of handlers.get("quit") ?? []) h(tasks);
		return tasks;
	};
	return { adapter, store, plugin, dom, quit };
}

function watch(p: Promise<unknown>) {
	const state = { resolved: false };
	void p.then(() => {
		state.resolved = true;
	});
	return state;
}

describe("leaving and closing the app", () => {
	it("a hide starts the owed copies after the ink's writes, and waits on none", () => {
		const order: string[] = [];
		const copier = { hidden: vi.fn(() => void order.push("copies")) };
		const d = device(copier as never);
		d.plugin.flushOnHide = vi.fn(() => void order.push("ink"));
		vi.stubGlobal("document", { visibilityState: "visible" });
		d.dom.fire("visibilitychange");
		expect(order).toEqual([]);
		vi.stubGlobal("document", { visibilityState: "hidden" });
		d.dom.fire("visibilitychange");
		d.dom.fire("pagehide");
		expect(order).toEqual(["ink", "copies", "ink", "copies"]);
	});

	it("leaving and opening a note reach the copier from the workspace events", () => {
		const onload = src("../PluginOnload.ts");
		expect(onload).toContain('this.app.workspace.on("active-leaf-change", () => this.svgCopy?.activeChanged(this.app.workspace.getActiveFile()?.path ?? null))');
		expect(onload).toContain('this.app.workspace.on("file-open", (file) => this.svgCopy?.opened(file?.path ?? null))');
		expect(onload).toMatch(/markOwedOnSaves\(this\.store, svgCopy\)/);
		expect(onload).toMatch(/tellInkReads\(this\.store, svgCopy\)/);
	});

	it("the fork command, Restore and New note on the Recover ink list write through the plugin's store, the one the marks wrap", () => {
		const onload = src("../PluginOnload.ts");
		expect(onload.match(/this\.store = /g) ?? [], "the plugin's store is made once").toHaveLength(1);
		expect(onload.indexOf("this.store = new PageStore(")).toBeLessThan(onload.indexOf("markOwedOnSaves(this.store, svgCopy)"));
		const commands = src("../commands/RegisterCommands.ts");
		const fork = commands.indexOf('id: "resolve-ink-fork"');
		expect(fork, "the fork command is registered").toBeGreaterThan(-1);
		expect(commands.slice(fork, fork + 400)).toMatch(/forkHostFor\(\{\s*adapter: this\.app\.vault\.adapter,\s*store: this\.store,/);
		expect(src("../recover/ReplaceInkHost.ts")).toMatch(/export function replaceHostFor\([^)]*\): ReplaceHost \{\s*return \{\s*adapter: plugin\.app\.vault\.adapter,\s*store: plugin\.store,/);
		expect(src("../recover/ReplaceInkHost.ts")).toContain("replaceRow(row, replaceHostFor(plugin, lookups))");
		expect(src("../recover/FindInkModal.ts")).toContain("recoverRow(row, recoverHostFor(plugin, replaceHostFor(plugin, findInkLookups(plugin))))");
		expect(src("../recover/RecoverInk.ts")).toMatch(/return \{\s*\.\.\.sources,/);
	});

	it("quit: the copies' task starts after the ink's saves land, with its own cap", async () => {
		let release = (): void => undefined;
		const quitCopies = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
		const d = device({ hasOwed: () => true, quit: quitCopies } as never);
		let open = (): void => undefined;
		d.adapter.writeGate = new Promise<void>((resolve) => (open = resolve));
		d.store.schedule("page-q", pageWith("page-q", "q"));
		const tasks = d.quit();
		expect(tasks.list).toHaveLength(2);
		const state = watch(tasks.promise());
		await run(1000);
		expect(quitCopies).not.toHaveBeenCalled();
		open();
		await run();
		expect(quitCopies).toHaveBeenCalledTimes(1);
		expect(state.resolved).toBe(false);
		release();
		await run();
		expect(state.resolved).toBe(true);
	});

	it("quit: copies that never finish hold the window no longer than their cap after the saves", async () => {
		const quitCopies = vi.fn(() => new Promise<void>(() => {}));
		const d = device({ hasOwed: () => true, quit: quitCopies } as never);
		const tasks = d.quit();
		expect(tasks.list, "no ink pending: only the copies' task").toHaveLength(1);
		const state = watch(tasks.promise());
		await run();
		expect(quitCopies).toHaveBeenCalledTimes(1);
		await run(QUIT_COPY_CAP_MS - 10);
		expect(state.resolved).toBe(false);
		await run(10);
		expect(state.resolved).toBe(true);
	});

	it("quit: saves that never land start the copies at their own cap", async () => {
		const quitCopies = vi.fn(async () => {});
		const d = device({ hasOwed: () => true, quit: quitCopies } as never);
		d.adapter.writeGate = new Promise<void>(() => {});
		d.store.schedule("page-q", pageWith("page-q", "q"));
		d.quit();
		await run(QUIT_CAP_MS - 10);
		expect(quitCopies).not.toHaveBeenCalled();
		await run(10);
		expect(quitCopies).toHaveBeenCalledTimes(1);
	});

	it("quit: nothing owed and nothing pending adds no task; nothing owed with ink pending adds only the ink's", async () => {
		const idle = device({ hasOwed: () => false, quit: vi.fn() } as never);
		expect(idle.quit().list).toHaveLength(0);
		const none = device(undefined);
		none.store.schedule("page-q", pageWith("page-q", "q"));
		const tasks = none.quit();
		expect(tasks.list).toHaveLength(1);
		// The ink's task settles inside the cell, before the window it clears its timer on is gone.
		const state = watch(tasks.promise());
		await run(QUIT_CAP_MS);
		expect(state.resolved).toBe(true);
	});
});
