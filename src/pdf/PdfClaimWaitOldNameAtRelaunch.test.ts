/** A PDF moved by a sync while its claim waits, then a quit: a file put at the old name while the app is closed opens on its own, not on the moved PDF's ink. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: string) {
			notices.push(String(message));
		}
	},
}));

import HandwritingPlugin from "../main";
import { TFile, Notice } from "obsidian";
import pluginSettingsSource from "../settings/PluginSettings.ts?raw";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { SYNCED_INK_FOLDER } from "../persistence/InkFolder";
import { PdfInkStore } from "./PdfInkStore";
import { parsePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const OLD = "Old.pdf";
const NEW = "New.pdf";

// The production host registration, run as written.
const source = pluginSettingsSource.replace(/\r\n/g, "\n");
const hostStart = "\t\tthis.pdfStore.attachHost({";
expect(source.split(hostStart)).toHaveLength(2);
const hostAt = source.indexOf(hostStart);
const hostEnd = source.indexOf("\n\t\t});", hostAt);
expect(hostEnd).toBeGreaterThan(hostAt);
const installPdfHost = new Function("Notice", "blockNotice", source.slice(hostAt, hostEnd + "\n\t\t});".length));

function stroke(x: number, id: string): InkStroke {
	return {
		id,
		page: 1,
		tool: "pen",
		color: "#111111",
		width: 2,
		createdAt: 0,
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x, y: 10, width: 10, height: 10 },
	};
}

/** The bytes of one small document. */
function doc(tag: string): Uint8Array {
	return new TextEncoder().encode(`%PDF-1.4\n% ${tag}\n1 0 obj << /Type /Catalog >> endobj\n` + "x".repeat(5000) + "\n%%EOF\n");
}

type RetireSpy = { mock: { results: { value: unknown }[] } };
let retirements: RetireSpy;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	notices.length = 0;
	retirements = vi.spyOn(PdfInkStore.prototype as never as { retireDeletedPath(...a: unknown[]): Promise<void> }, "retireDeletedPath");
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

type Vault = ReturnType<typeof vault>;

/** One device's vault: its PDFs, its ink folder `ink` and its local storage. */
function vault(ink: string) {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	const inFolder = (folder: string) =>
		[...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/"));
	adapter.list = async (folder: string) => {
		const files = inFolder(folder);
		if (files.length === 0 && !adapter.dirs.has(folder)) {
			throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${folder}'`), { code: "ENOENT" });
		}
		return { files, folders: [] };
	};
	const exists = adapter.exists.bind(adapter);
	adapter.exists = async (p: string) => (await exists(p)) || inFolder(p).length > 0;
	const files = new Map<string, Uint8Array>();
	const local = new Map<string, unknown>();
	const stat = (path: string) => ({ size: files.get(path)?.length ?? 0, mtime: 1, ctime: 0 });
	/** Every file in the ink folder, trash and recovery copies too, that holds `strokeId`. */
	function holding(strokeId: string): string[] {
		const out: string[] = [];
		for (const [p, text] of adapter.files) {
			if (!p.startsWith(ink + "/") || !p.endsWith(".json")) continue;
			const rest = p.slice(ink.length + 1);
			if (parsePage(text, rest).data.strokes.some((s) => s.id === strokeId)) out.push(rest);
		}
		return out.sort();
	}
	/** The strokes and the names one ink file holds. */
	function page(file: string): string {
		const text = adapter.files.get(file);
		if (text === undefined) return "no file";
		const data = parsePage(text, file).data;
		return `[${data.strokes.map((s) => s.id).join(",")}] claims ${[...(data.pdfPaths ?? [])].sort().join(" + ") || "no name"}`;
	}
	return { ink, adapter, files, local, stat, holding, page };
}

function pdfFile(v: Vault, path: string) {
	return Object.assign(new TFile(), {
		path,
		extension: path.split(".").pop(),
		name: path.split("/").pop(),
		basename: path.replace(/\.[^.]+$/, ""),
		stat: v.stat(path),
	});
}

/** A turn of the event loop, on the fake clock while it runs. */
async function tick() {
	if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
	else await new Promise((r) => setTimeout(r, 0));
}

/** One plugin session over a device's vault, with the plugin's own vault events, opens and closes; `late`: the layout waits for layout(). */
function session(v: Vault, late = false) {
	const store = new PageStore({ vault: { adapter: v.adapter } } as never, v.ink);
	const atLayout: (() => void)[] = [];
	const workspace = { layoutReady: !late, onLayoutReady: (f: () => void) => (workspace.layoutReady ? f() : void atLayout.push(f)) };
	function layout() {
		workspace.layoutReady = true;
		for (const f of atLayout.splice(0)) f();
	}
	const pdfStore = new PdfInkStore({ afterLayout: (start) => workspace.onLayoutReady(start) });
	const vaultOn = new Map<string, ((...a: unknown[]) => unknown)[]>();
	const app = {
		vault: {
			adapter: v.adapter,
			getFiles: () => [...v.files.keys()].map((path) => ({ path, extension: "pdf", stat: v.stat(path) })),
			readBinary: async (file: { path: string }) => {
				const bytes = v.files.get(file.path);
				if (!bytes) throw new Error(`no file at ${file.path}`);
				return bytes.slice().buffer;
			},
			getFileByPath: (p: string) => (v.files.has(p) ? { path: p, extension: "pdf", stat: v.stat(p) } : null),
			on: (name: string, handler: (...a: unknown[]) => unknown) => {
				vaultOn.set(name, [...(vaultOn.get(name) ?? []), handler]);
				return {};
			},
		},
		workspace,
		loadLocalStorage: (key: string) => v.local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => {
			if (value === null) v.local.delete(key);
			else v.local.set(key, value);
		},
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, {
		app,
		store,
		pdfStore,
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfFiles: new Map(),
		registerEvent: () => {},
		register: () => {},
	});
	installPdfHost.call(plugin, Notice, (m: string) => new Notice(m));
	plugin.onloadVaultEvents();
	plugin.attachPdfPendingDeletes();
	workspace.onLayoutReady(() => plugin.notePdfPathsListed());
	/** Background saves and let-goes run to their end. */
	async function drain() {
		for (let i = 0; i < 5; i++) {
			await tick();
			await pdfStore.settle();
			await store.flush();
		}
	}
	async function open(path: string) {
		expect(v.files.has(path), `precondition: ${path} exists in the vault`).toBe(true);
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, idle: true };
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		let failed = false;
		await plugin.resolvePdfId({ view: { file: { path } } }, root, controller).catch(() => {
			failed = true;
		});
		await store.flush();
		return { root, id: plugin.pdfIds.get(root) as string | undefined, failed };
	}
	/** The pane closes as main.ts closes one. */
	async function close(root: HTMLElement) {
		(root as unknown as { isConnected: boolean }).isConnected = false;
		const id = plugin.pdfIds.get(root) as string | undefined;
		plugin.pdfInk.delete(root);
		plugin.pdfIds.delete(root);
		plugin.pdfFiles.delete(root);
		if (id) plugin.releasePdfId(id);
		await drain();
	}
	function draw(id: string, s: InkStroke) {
		pdfStore.replaceAll(id, [...pdfStore.strokes(id), s]);
	}
	async function deleteFile(path: string) {
		v.files.delete(path);
		for (const handler of vaultOn.get("delete") ?? []) await handler(pdfFile(v, path));
	}
	async function createFile(path: string, bytes: Uint8Array) {
		v.files.set(path, bytes);
		for (const handler of vaultOn.get("create") ?? []) await handler(pdfFile(v, path));
	}
	/** Open `path`, read the ink it shows, close it. */
	async function inkAt(path: string): Promise<string> {
		const o = await open(path);
		const strokes = o.id === undefined ? [] : pdfStore.strokes(o.id).map((x) => x.id);
		await close(o.root);
		return o.failed ? "open failed" : strokes.length ? `ink [${strokes.join(",")}]` : "blank";
	}
	/** Quit, as the plugin's unload does for PDF ink: the timers stop, the saved deletions stay. */
	function unload() {
		plugin.unloaded = true;
		pdfStore.cancelPendingDeletes();
	}
	return { store, pdfStore, plugin, open, close, draw, deleteFile, createFile, inkAt, drain, unload, layout };
}

type Session = ReturnType<typeof session>;

/** The fake clock runs `ms` on; each retirement it started is waited for, and the store flushed. */
async function clock(s: Session, ms: number) {
	const seen = retirements.mock.results.length;
	await vi.advanceTimersByTimeAsync(ms);
	for (let i = 0; i < 10; i++) {
		const n = retirements.mock.results.length;
		await Promise.allSettled(retirements.mock.results.slice(seen).map((r) => r.value as Promise<void>));
		await vi.advanceTimersByTimeAsync(0);
		await s.store.flush();
		if (retirements.mock.results.length === n) break;
	}
}

/** Ink-0 saved on OLD; a sync moves OLD to NEW; quit 38 s on in the wait; `atOld` put at OLD while closed; relaunch, open both names inside the restored wait. */
async function restartRoad(label: string, atOld: Uint8Array | null) {
	const v = vault(SYNCED_INK_FOLDER);
	v.files.set(OLD, doc("notes"));
	const s = session(v);
	const o = await s.open(OLD);
	const id = o.id ?? "no id";
	const file = `${SYNCED_INK_FOLDER}/${id}.json`;
	s.draw(id, stroke(10, "ink-0"));
	await s.store.flush();
	await s.close(o.root);
	const beforeMove = v.page(file);
	vi.useFakeTimers();
	await s.deleteFile(OLD);
	await clock(s, 2_000);
	await s.createFile(NEW, doc("notes"));
	await clock(s, 38_000);
	const atQuit = v.page(file);
	s.unload();
	if (atOld) v.files.set(OLD, atOld);
	const after = session(v);
	notices.length = 0;
	await clock(after, 5_000);
	const old = atOld ? await after.inkAt(OLD) : "no file";
	const renamed = await after.inkAt(NEW);
	const said = [...notices];
	const fileAfterOpens = v.page(file);
	await clock(after, 150_000);
	vi.useRealTimers();
	await after.drain();
	const live = file.slice(SYNCED_INK_FOLDER.length + 1);
	const seen = { beforeMove, atQuit, old, renamed, said, fileAfterOpens, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

describe("a PDF moved by a sync in its claim wait, then a quit and a relaunch inside the wait", () => {
	it("control: no file at the old name while closed; the new name opens on the ink, which ends claiming the new name only, in one file", async () => {
		const seen = await restartRoad("OLD-NAME-EMPTY", null);
		expect(seen).toEqual({
			beforeMove: `[ink-0] claims ${OLD}`,
			atQuit: `[ink-0] claims ${OLD}`,
			old: "no file",
			renamed: "ink [ink-0]",
			said: [],
			fileAfterOpens: `[ink-0] claims ${OLD}`,
			kept: [seen.live],
			end: `[ink-0] claims ${NEW}`,
			live: seen.live,
		});
	});

	it("a blank same-bytes copy put at the old name while closed opens blank; the new name keeps the ink, in one file, which claims the new name only", async () => {
		const seen = await restartRoad("OLD-NAME-SAME-BYTES", doc("notes"));
		expect({ old: seen.old, renamed: seen.renamed, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ old: "blank", renamed: "ink [ink-0]", said: [], kept: [seen.live], end: `[ink-0] claims ${NEW}` });
	});

	it("a PDF of other bytes put at the old name while closed opens blank and is carried nothing; the new name keeps the ink, in one file, which claims the new name only", async () => {
		const seen = await restartRoad("OLD-NAME-OTHER-BYTES", doc("other"));
		expect({ old: seen.old, renamed: seen.renamed, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ old: "blank", renamed: "ink [ink-0]", said: [], kept: [seen.live], end: `[ink-0] claims ${NEW}` });
	});
});

const MID = "Mid.pdf";
const LAST = "Last.pdf";

/** A sync move of `from` to `to`: a delete, a create of the same bytes 2 s later, then `ms` more. */
async function syncMove(s: Session, from: string, to: string, ms: number) {
	await s.deleteFile(from);
	await clock(s, 2_000);
	await s.createFile(to, doc("notes"));
	await clock(s, ms);
}

/** Ink-0 saved on OLD and closed in a first session: the vault, the session, the ink file's path. */
async function inkedOld() {
	const v = vault(SYNCED_INK_FOLDER);
	v.files.set(OLD, doc("notes"));
	const s = session(v);
	const o = await s.open(OLD);
	const id = o.id ?? "no id";
	const file = `${SYNCED_INK_FOLDER}/${id}.json`;
	s.draw(id, stroke(10, "ink-0"));
	await s.store.flush();
	await s.close(o.root);
	return { v, s, id, file, live: file.slice(SYNCED_INK_FOLDER.length + 1) };
}

/** No restart: the new name open in a pane, a file made at the old name, and the old name opened inside the save delay. */
async function saveDelayRoad(label: string, atOld: Uint8Array) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, NEW, 28_000);
	const pane = await s.open(NEW);
	const inPane = pane.id === undefined ? [] : s.pdfStore.strokes(pane.id).map((x) => x.id);
	const inWait = s.pdfStore.claimWaiting(id);
	notices.length = 0;
	await s.createFile(OLD, atOld);
	await vi.advanceTimersByTimeAsync(100);
	const atOpen = v.page(file);
	const waitAtOpen = s.pdfStore.claimWaiting(id);
	const saveOut = s.store.hasQueuedWrite(id);
	const old = await s.inkAt(OLD);
	const said = [...notices];
	await s.close(pane.root);
	await clock(s, 150_000);
	vi.useRealTimers();
	await s.drain();
	const seen = { inPane, inWait, atOpen, waitAtOpen, saveOut, old, said, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** OLD to MID, then MID to LAST, both in one wait; quit; `atOld` put at `name` while closed; relaunch, open `name` then LAST. */
async function secondMoveRoad(label: string, name: string, atOld: Uint8Array) {
	const { v, s, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 18_000);
	await syncMove(s, MID, LAST, 18_000);
	const atQuit = v.page(file);
	s.unload();
	v.files.set(name, atOld);
	const after = session(v);
	notices.length = 0;
	await clock(after, 5_000);
	const old = await after.inkAt(name);
	const renamed = await after.inkAt(LAST);
	const said = [...notices];
	await clock(after, 150_000);
	vi.useRealTimers();
	await after.drain();
	const seen = { atQuit, old, renamed, said, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** The restart road, then ink-1 drawn on the old name inside the restored wait; the wait ends; a second relaunch opens both names. */
async function drawnOnOldRoad(label: string, atOld: Uint8Array) {
	const { v, s, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, NEW, 38_000);
	s.unload();
	v.files.set(OLD, atOld);
	const after = session(v);
	notices.length = 0;
	await clock(after, 5_000);
	const o = await after.open(OLD);
	const oldId = o.id ?? "no id";
	if (o.id !== undefined) after.draw(o.id, stroke(30, "ink-1"));
	await after.store.flush();
	await after.close(o.root);
	const renamed = await after.inkAt(NEW);
	const said = [...notices];
	await clock(after, 150_000);
	vi.useRealTimers();
	await after.drain();
	after.unload();
	const again = session(v);
	const oldAgain = await again.inkAt(OLD);
	const renamedAgain = await again.inkAt(NEW);
	await again.drain();
	const ownFile = `${SYNCED_INK_FOLDER}/${oldId}.json`;
	const seen = {
		sameId: oldId === file.slice(SYNCED_INK_FOLDER.length + 1, -".json".length),
		renamed,
		said,
		oldAgain,
		renamedAgain,
		kept0: v.holding("ink-0"),
		kept1: v.holding("ink-1"),
		end: v.page(file),
		own: v.page(ownFile),
		live,
		ownLive: ownFile.slice(SYNCED_INK_FOLDER.length + 1),
	};
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** The restart road with the new name gone while closed and `atOld` at the old name; relaunch, open the old name. */
async function newGoneRoad(label: string, atOld: Uint8Array) {
	const { v, s, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, NEW, 38_000);
	const atQuit = v.page(file);
	s.unload();
	v.files.delete(NEW);
	v.files.set(OLD, atOld);
	const after = session(v);
	notices.length = 0;
	await clock(after, 5_000);
	const old = await after.inkAt(OLD);
	const said = [...notices];
	const fileAfterOpen = v.page(file);
	await clock(after, 150_000);
	vi.useRealTimers();
	await after.drain();
	const seen = { atQuit, old, said, fileAfterOpen, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

const CARRIED = "Handwriting: this PDF changed on disk. Your ink was carried over to its new version.";

/** The save-delay road's row: the preconditions, then the old name blank and the ink in one file claiming the new name only. */
async function saveDelayCell(label: string, bytes: string) {
	const seen = await saveDelayRoad(label, doc(bytes));
	expect(
		{ inPane: seen.inPane, inWait: seen.inWait, atOpen: seen.atOpen, waitAtOpen: seen.waitAtOpen, saveOut: seen.saveOut },
		"precondition: the new name open on the ink in the wait; at the open the wait's write is made and out, the old name still on disk"
	).toEqual({ inPane: ["ink-0"], inWait: true, atOpen: `[ink-0] claims ${OLD}`, waitAtOpen: false, saveOut: true });
	expect({ old: seen.old, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ old: "blank", said: [], kept: [seen.live], end: `[ink-0] claims ${NEW}` });
}

describe("a moved PDF's old name opened inside the save delay of its claim move, no restart, the new name open", () => {
	it("a same-bytes copy made at the old name and opened at once opens blank; the ink stays in one file, which claims the new name only", async () => {
		await saveDelayCell("SAVE-DELAY-SAME-BYTES", "notes");
	});

	it("a PDF of other bytes made at the old name and opened at once opens blank; the ink stays in one file, which claims the new name only", async () => {
		await saveDelayCell("SAVE-DELAY-OTHER-BYTES", "other");
	});
});

/** The second-move road's row: the old name blank, the last name on the ink, in one file claiming the last name only. */
async function secondMoveCell(label: string, name: string, bytes: string) {
	const seen = await secondMoveRoad(label, name, doc(bytes));
	expect(seen.atQuit, "precondition: the move not yet written at the quit").toBe(`[ink-0] claims ${OLD}`);
	expect({ old: seen.old, renamed: seen.renamed, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({
		old: "blank",
		renamed: "ink [ink-0]",
		said: [],
		kept: [seen.live],
		end: `[ink-0] claims ${LAST}`,
	});
}

describe("a PDF moved twice by a sync in one claim wait, then a quit and a relaunch inside the wait", () => {
	it("a same-bytes copy put at the first name while closed opens blank; the last name opens on the ink, in one file, which claims the last name only", async () => {
		await secondMoveCell("SECOND-MOVE-FIRST-NAME-SAME-BYTES", OLD, "notes");
	});

	it("a PDF of other bytes put at the first name while closed opens blank; the last name opens on the ink, in one file, which claims the last name only", async () => {
		await secondMoveCell("SECOND-MOVE-FIRST-NAME-OTHER-BYTES", OLD, "other");
	});

	it("a same-bytes copy put at the middle name while closed opens blank; the last name opens on the ink, in one file, which claims the last name only", async () => {
		await secondMoveCell("SECOND-MOVE-MID-NAME-SAME-BYTES", MID, "notes");
	});

	it("a PDF of other bytes put at the middle name while closed opens blank; the last name opens on the ink, in one file, which claims the last name only", async () => {
		await secondMoveCell("SECOND-MOVE-MID-NAME-OTHER-BYTES", MID, "other");
	});
});

/** The drawn-on road's row: the blank's ink under its own id, in its own file claiming the old name, never in the moved PDF's file. */
async function drawnOnOldCell(label: string, bytes: string) {
	const seen = await drawnOnOldRoad(label, doc(bytes));
	expect(seen).toEqual({
		sameId: false,
		renamed: "ink [ink-0]",
		said: [],
		oldAgain: "ink [ink-1]",
		renamedAgain: "ink [ink-0]",
		kept0: [seen.live],
		kept1: [seen.ownLive],
		end: `[ink-0] claims ${NEW}`,
		own: `[ink-1] claims ${OLD}`,
		live: seen.live,
		ownLive: seen.ownLive,
	});
}

describe("ink drawn on a file at a moved PDF's old name inside the restored wait", () => {
	it("on a same-bytes copy the ink saves under its own id, opens there after a second relaunch, and never reaches the moved PDF's file", async () => {
		await drawnOnOldCell("DRAWN-ON-OLD-SAME-BYTES", "notes");
	});

	it("on a PDF of other bytes the ink saves under its own id, opens there after a second relaunch, and never reaches the moved PDF's file", async () => {
		await drawnOnOldCell("DRAWN-ON-OLD-OTHER-BYTES", "other");
	});
});

describe("control: the moved PDF's new name gone while closed, a file at the old name, a relaunch inside the wait", () => {
	it("moved back: a same-bytes copy at the old name opens on the ink, in one file", async () => {
		const seen = await newGoneRoad("NEW-GONE-SAME-BYTES", doc("notes"));
		expect(seen).toEqual({
			atQuit: `[ink-0] claims ${OLD}`,
			old: "ink [ink-0]",
			said: [],
			fileAfterOpen: `[ink-0] claims ${NEW} + ${OLD}`,
			kept: [seen.live],
			end: `[ink-0] claims ${NEW} + ${OLD}`,
			live: seen.live,
		});
	});

	it("replaced: a PDF of other bytes at the old name is carried the ink, with the notice", async () => {
		const seen = await newGoneRoad("NEW-GONE-OTHER-BYTES", doc("other"));
		const carried = seen.kept.filter((k) => k !== seen.live);
		expect({ ...seen, kept: seen.kept.includes(seen.live), carried: carried.length }).toEqual({
			atQuit: `[ink-0] claims ${OLD}`,
			old: "ink [ink-0]",
			said: [CARRIED],
			fileAfterOpen: `[ink-0] claims ${OLD}`,
			kept: true,
			carried: 1,
			end: `[ink-0] claims ${NEW}`,
			live: seen.live,
		});
	});
});

/** The restart road up to the relaunch: ink-0 on OLD moved to NEW by a sync, quit 38 s in, `put` done while closed. */
async function relaunchedInWait(put: (v: Vault) => void, late = false) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, NEW, 38_000);
	s.unload();
	put(v);
	const after = session(v, late);
	notices.length = 0;
	return { v, id, file, live, after };
}

/** The end of a road: the clock past every wait, real timers, drained. */
async function settled(s: Session) {
	await clock(s, 150_000);
	vi.useRealTimers();
	await s.drain();
}

/**
 * Restored wait run to its end with no open, the disk slow: while the wait's write is still out, open the old name.
 * `landAfterRead`: the write lands just after the carry check's read of the ink's claim returns, before the check counts it.
 * `sameTick`: that write lands inside the ink file's time stamp tick, the file keeping the time stamp it had at that read.
 */
async function waitEndHoleRoad(label: string, atOld: Uint8Array, acrossCarry: boolean, landAfterRead = false, sameTick = false) {
	const { v, id, file, live, after } = await relaunchedInWait((v) => v.files.set(OLD, atOld));
	// The ink file's first write lands only when let, the old file still in place till then.
	const rename = v.adapter.rename.bind(v.adapter);
	let land = () => {};
	const landed = new Promise<void>((r) => (land = r));
	let held = false;
	v.adapter.rename = async (from: string, to: string) => {
		if ((from === file || to === file) && !held) {
			held = true;
			await landed;
		}
		return rename(from, to);
	};
	await vi.advanceTimersByTimeAsync(89_900);
	for (let i = 0; i < 40 && after.pdfStore.claimWaiting(id); i++) await vi.advanceTimersByTimeAsync(25);
	const atOpen = { file: v.page(file), wait: after.pdfStore.claimWaiting(id), saveOut: after.store.hasQueuedWrite(id), held };
	// The open's id may take real time (a digest); the road waits for the id set on the pane, or the open's end without one.
	const ids = after.plugin.pdfIds as Map<unknown, string>;
	const setId = ids.set.bind(ids);
	let chose = () => {};
	const chosen = new Promise<void>((r) => (chose = r));
	ids.set = (root: unknown, pdfId: string) => {
		const out = setId(root, pdfId);
		chose();
		return out;
	};
	const resolve = after.plugin.resolvePdfId;
	let ended: Promise<unknown> = chosen;
	after.plugin.resolvePdfId = (...a: unknown[]) => {
		const run = resolve.apply(after.plugin, a);
		ended = run.catch(() => {});
		return run;
	};
	// The old-version carry check counts the ink's claims after the id is set; whether the write was still out then.
	const lessMovedOff = after.pdfStore.claimsLessMovedOff.bind(after.pdfStore);
	let carryCountedWhileOut: boolean | null = null;
	let carryCounted = () => {};
	const countedByCarry = new Promise<void>((r) => (carryCounted = r));
	after.pdfStore.claimsLessMovedOff = async (...a: Parameters<typeof lessMovedOff>) => {
		const out = after.store.hasQueuedWrite(id);
		const counted = await lessMovedOff(...a);
		if (a[0] === id && after.plugin.pdfIds.size > 0) {
			carryCountedWhileOut ??= out;
			carryCounted();
		}
		return counted;
	};
	// The first read of the ink's claim after the id is set: what it read, and whether the write was still out when it returned.
	let readThenLanded: { read: string[] | null | undefined; out: boolean } | null = null;
	// `sameTick`: the ink file's time stamp the landing write keeps, and whether it landed with that time stamp and size.
	let tickStamp: number | undefined;
	let sameTickLanded: { mtime: boolean; size: boolean } | null = null;
	if (sameTick) {
		const setMtime = v.adapter.mtimes.set.bind(v.adapter.mtimes);
		v.adapter.mtimes.set = (p: string, m: number) => setMtime(p, p === file && tickStamp !== undefined ? tickStamp : m);
	}
	// The ink's claim reads from the id's set on, each one's paths, till the open ends.
	const claimReads: (string[] | null | undefined)[] = [];
	let opened = false;
	if (landAfterRead) {
		const readClaim = after.store.readPdfClaim.bind(after.store);
		after.store.readPdfClaim = async (cid: string) => {
			const c = await readClaim(cid);
			if (cid === id && after.plugin.pdfIds.size > 0 && !opened) claimReads.push(c?.paths);
			if (cid === id && after.plugin.pdfIds.size > 0 && readThenLanded === null) {
				const size = v.adapter.files.get(file)?.length;
				if (sameTick) tickStamp = v.adapter.mtimes.get(file);
				land();
				for (let i = 0; i < 20 && after.store.hasQueuedWrite(id); i++) await tick();
				readThenLanded = { read: c?.paths, out: after.store.hasQueuedWrite(id) };
				if (sameTick) {
					sameTickLanded = { mtime: tickStamp !== undefined && v.adapter.mtimes.get(file) === tickStamp, size: v.adapter.files.get(file)?.length === size };
					tickStamp = undefined;
				}
			}
			return c;
		};
	}
	const opening = after.inkAt(OLD);
	await Promise.race([chosen, ended]);
	const choseWhileOut = after.plugin.pdfIds.size > 0 && after.store.hasQueuedWrite(id);
	// The write held past that count too, or the open's end without one.
	if (acrossCarry) await Promise.race([countedByCarry, ended]);
	land();
	const old = await opening;
	opened = true;
	const said = [...notices];
	await settled(after);
	const seen = { atOpen, choseWhileOut, carryCountedWhileOut, readThenLanded, sameTickLanded, claimReads, old, said, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/**
 * Restored wait run to its end with no open: the ink's claim read while the wait's write is out, then that write lands
 * in the file's time stamp tick and size and is held before it ends; the claim read again then, and after the write ends.
 */
async function writeOutReadRoad(label: string) {
	const { v, id, file, after } = await relaunchedInWait((v) => v.files.set(OLD, doc("other")));
	const rename = v.adapter.rename.bind(v.adapter);
	let land = () => {};
	const landed = new Promise<void>((r) => (land = r));
	let held = false;
	v.adapter.rename = async (from: string, to: string) => {
		if ((from === file || to === file) && !held) {
			held = true;
			await landed;
		}
		return rename(from, to);
	};
	await vi.advanceTimersByTimeAsync(89_900);
	for (let i = 0; i < 40 && after.pdfStore.claimWaiting(id); i++) await vi.advanceTimersByTimeAsync(25);
	const atRead = { file: v.page(file), saveOut: after.store.hasQueuedWrite(id), held };
	const first = (await after.store.readPdfClaim(id))?.paths;
	// The write lands keeping the file's time stamp, and its own look at the file after the rename is held.
	let tickStamp = v.adapter.mtimes.get(file);
	const size = v.adapter.files.get(file)?.length;
	const setMtime = v.adapter.mtimes.set.bind(v.adapter.mtimes);
	v.adapter.mtimes.set = (p: string, m: number) => setMtime(p, p === file && tickStamp !== undefined ? tickStamp : m);
	const stat = v.adapter.stat.bind(v.adapter);
	let parked = false;
	let release = () => {};
	v.adapter.stat = async (p: string) => {
		if (p === file && !parked) {
			parked = true;
			await new Promise<void>((r) => (release = r));
		}
		return stat(p);
	};
	land();
	for (let i = 0; i < 20 && !parked; i++) await tick();
	const landedOut = { file: v.page(file), out: after.store.hasQueuedWrite(id), mtime: v.adapter.mtimes.get(file) === tickStamp, size: v.adapter.files.get(file)?.length === size };
	const during = (await after.store.readPdfClaim(id))?.paths;
	tickStamp = undefined;
	release();
	for (let i = 0; i < 20 && after.store.hasQueuedWrite(id); i++) await tick();
	const ended = !after.store.hasQueuedWrite(id);
	const afterEnd = (await after.store.readPdfClaim(id))?.paths;
	await settled(after);
	const seen = { atRead, first, landedOut, during, ended, afterEnd };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/**
 * Restored wait run to its end with no open: the ink's claim read while the wait's write is out; a second read starts,
 * and inside its look at the ink file that write lands in the file's time stamp tick and size and ends.
 */
async function writeEndsInStatRoad(label: string) {
	const { v, id, file, after } = await relaunchedInWait((v) => v.files.set(OLD, doc("other")));
	const rename = v.adapter.rename.bind(v.adapter);
	let land = () => {};
	const landed = new Promise<void>((r) => (land = r));
	let held = false;
	v.adapter.rename = async (from: string, to: string) => {
		if ((from === file || to === file) && !held) {
			held = true;
			await landed;
		}
		return rename(from, to);
	};
	await vi.advanceTimersByTimeAsync(89_900);
	for (let i = 0; i < 40 && after.pdfStore.claimWaiting(id); i++) await vi.advanceTimersByTimeAsync(25);
	const atRead = { file: v.page(file), saveOut: after.store.hasQueuedWrite(id), held };
	const first = (await after.store.readPdfClaim(id))?.paths;
	// The write lands keeping the file's time stamp, and ends while the second read's look at the file is held.
	const tickStamp = v.adapter.mtimes.get(file);
	const size = v.adapter.files.get(file)?.length;
	const setMtime = v.adapter.mtimes.set.bind(v.adapter.mtimes);
	v.adapter.mtimes.set = (p: string, m: number) => setMtime(p, p === file && tickStamp !== undefined ? tickStamp : m);
	const stat = v.adapter.stat.bind(v.adapter);
	let inStat: { outAtStart: boolean; ended: boolean; mtime: boolean; size: boolean; file: string } | null = null;
	let entered = false;
	v.adapter.stat = async (p: string) => {
		if (p === file && !entered) {
			entered = true;
			const outAtStart = after.store.hasQueuedWrite(id);
			land();
			for (let i = 0; i < 40 && after.store.hasQueuedWrite(id); i++) await tick();
			inStat = { outAtStart, ended: !after.store.hasQueuedWrite(id), mtime: v.adapter.mtimes.get(file) === tickStamp, size: v.adapter.files.get(file)?.length === size, file: v.page(file) };
		}
		return stat(p);
	};
	const during = (await after.store.readPdfClaim(id))?.paths;
	const afterEnd = (await after.store.readPdfClaim(id))?.paths;
	await settled(after);
	const seen = { atRead, first, inStat, during, afterEnd };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/**
 * Restored wait run to its end with no open: the ink's claim read while the wait's write is out, its read of the ink
 * file taking the old bytes and held while that write lands in the file's time stamp tick and size and ends; then the
 * claim read again.
 */
async function readHeldWriteEndsRoad(label: string) {
	const { v, id, file, after } = await relaunchedInWait((v) => v.files.set(OLD, doc("other")));
	const rename = v.adapter.rename.bind(v.adapter);
	let land = () => {};
	const landed = new Promise<void>((r) => (land = r));
	let held = false;
	v.adapter.rename = async (from: string, to: string) => {
		if ((from === file || to === file) && !held) {
			held = true;
			await landed;
		}
		return rename(from, to);
	};
	await vi.advanceTimersByTimeAsync(89_900);
	for (let i = 0; i < 40 && after.pdfStore.claimWaiting(id); i++) await vi.advanceTimersByTimeAsync(25);
	const atRead = { file: v.page(file), saveOut: after.store.hasQueuedWrite(id), held };
	// The write lands keeping the file's time stamp, and ends while the claim read's read of the file is held.
	const tickStamp = v.adapter.mtimes.get(file);
	const size = v.adapter.files.get(file)?.length;
	const setMtime = v.adapter.mtimes.set.bind(v.adapter.mtimes);
	v.adapter.mtimes.set = (p: string, m: number) => setMtime(p, p === file && tickStamp !== undefined ? tickStamp : m);
	const read = v.adapter.read.bind(v.adapter);
	let inRead: { outAtStart: boolean; ended: boolean; mtime: boolean; size: boolean; file: string } | null = null;
	let entered = false;
	v.adapter.read = async (p: string) => {
		const text = await read(p);
		if (p === file && !entered) {
			entered = true;
			const outAtStart = after.store.hasQueuedWrite(id);
			land();
			for (let i = 0; i < 40 && after.store.hasQueuedWrite(id); i++) await tick();
			inRead = { outAtStart, ended: !after.store.hasQueuedWrite(id), mtime: v.adapter.mtimes.get(file) === tickStamp, size: v.adapter.files.get(file)?.length === size, file: v.page(file) };
		}
		return text;
	};
	const first = (await after.store.readPdfClaim(id))?.paths;
	const next = (await after.store.readPdfClaim(id))?.paths;
	await settled(after);
	const seen = { atRead, inRead, first, next };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** OLD to MID to LAST in one wait; quit; same-bytes copies at OLD and MID while closed; relaunch, open all three. */
async function bothOldNamesRoad(label: string) {
	const { v, s, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 18_000);
	await syncMove(s, MID, LAST, 18_000);
	s.unload();
	v.files.set(OLD, doc("notes"));
	v.files.set(MID, doc("notes"));
	const after = session(v);
	notices.length = 0;
	await clock(after, 5_000);
	const old = await after.inkAt(OLD);
	const mid = await after.inkAt(MID);
	const renamed = await after.inkAt(LAST);
	const said = [...notices];
	await settled(after);
	const seen = { old, mid, renamed, said, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** NEW replaced by other bytes while closed, or its read failing, and a same-bytes copy at OLD; relaunch, open OLD. */
async function newNotStandingRoad(label: string, how: "replaced" | "unread") {
	const { v, file, live, after } = await relaunchedInWait((v) => {
		v.files.set(OLD, doc("notes"));
		if (how === "replaced") v.files.set(NEW, doc("other"));
	});
	if (how === "unread") {
		const read = after.plugin.app.vault.readBinary;
		after.plugin.app.vault.readBinary = async (f: { path: string }) => {
			if (f.path === NEW) throw new Error("read failed");
			return read(f);
		};
	}
	await clock(after, 5_000);
	const old = await after.inkAt(OLD);
	const said = [...notices];
	const fileAfterOpen = v.page(file);
	await settled(after);
	const seen = { old, said, fileAfterOpen, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** Restart road; OLD opened (and drawn on, when `draw`); then NEW deleted in the restored wait, as a sync moving the PDF back does. */
async function movedBackAfterOpenRoad(label: string, draw: boolean) {
	const { v, file, live, after } = await relaunchedInWait((v) => v.files.set(OLD, doc("notes")));
	await clock(after, 5_000);
	const o = await after.open(OLD);
	const oldId = o.id ?? "no id";
	const first = o.id === undefined ? [] : after.pdfStore.strokes(o.id).map((x) => x.id);
	if (draw && o.id !== undefined) after.draw(o.id, stroke(30, "ink-1"));
	await after.store.flush();
	await after.close(o.root);
	await after.deleteFile(NEW);
	await settled(after);
	after.unload();
	const again = session(v);
	const oldAgain = await again.inkAt(OLD);
	await again.drain();
	const seen = { first, oldAgain, kept0: v.holding("ink-0"), kept1: v.holding("ink-1"), end: v.page(file), own: v.page(`${SYNCED_INK_FOLDER}/${oldId}.json`), live, ownLive: `${oldId}.json` };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** Restart road with the layout late: OLD opened before the vault is listed, then after; `newGone`: NEW gone while closed. */
async function beforeListRoad(label: string, newGone: boolean) {
	const { v, file, live, after } = await relaunchedInWait((v) => {
		v.files.set(OLD, doc("notes"));
		if (newGone) v.files.delete(NEW);
	}, true);
	await vi.advanceTimersByTimeAsync(1_000);
	const early = await after.inkAt(OLD);
	const fileAtEarly = v.page(file);
	after.layout();
	await clock(after, 5_000);
	const listed = await after.inkAt(OLD);
	const said = [...notices];
	await settled(after);
	const seen = { early, fileAtEarly, listed, said, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** Restart road; ink-1 drawn on OLD; `order` of the opens; a quit and relaunch inside the restored wait, then one after it. */
async function drawnRestartsRoad(label: string, order: "old-first" | "new-first") {
	const { v, id, file, live, after } = await relaunchedInWait((v) => v.files.set(OLD, doc("notes")));
	await clock(after, 5_000);
	const renamedFirst = order === "new-first" ? await after.inkAt(NEW) : "not opened";
	const o = await after.open(OLD);
	const oldId = o.id ?? "no id";
	if (o.id !== undefined) after.draw(o.id, stroke(30, "ink-1"));
	await after.store.flush();
	await after.close(o.root);
	await clock(after, 10_000);
	const atSecondQuit = { wait: after.pdfStore.claimWaiting(id), file: v.page(file) };
	after.unload();
	const inWait = session(v);
	await clock(inWait, 5_000);
	const oldInWait = await inWait.inkAt(OLD);
	const newInWait = await inWait.inkAt(NEW);
	await settled(inWait);
	inWait.unload();
	const last = session(v);
	const oldAfter = await last.inkAt(OLD);
	const newAfter = await last.inkAt(NEW);
	await last.drain();
	const seen = {
		renamedFirst,
		atSecondQuit,
		oldInWait,
		newInWait,
		oldAfter,
		newAfter,
		kept0: v.holding("ink-0"),
		kept1: v.holding("ink-1"),
		end: v.page(file),
		own: v.page(`${SYNCED_INK_FOLDER}/${oldId}.json`),
		live,
		ownLive: `${oldId}.json`,
	};
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** Another device's save of ink-0's file: ink-2 added, the names it claims kept. */
function otherDeviceSave(v: Vault, file: string) {
	const page = JSON.parse(v.adapter.files.get(file)!) as { strokes: InkStroke[]; pdfPaths?: string[] };
	page.strokes = [...page.strokes, { ...page.strokes[0]!, id: "ink-2" }];
	v.adapter.files.set(file, JSON.stringify(page));
}

/** Restart road: another device rewrites ink-0's file in the restored wait; then quit, a copy at OLD, relaunch. */
async function otherDeviceRoad(label: string, how: "open-after" | "pane-through", copyAtOld = true) {
	const { v, id, file, live, after } = await relaunchedInWait(() => {});
	await clock(after, 5_000);
	const pane = how === "pane-through" ? await after.open(NEW) : null;
	await clock(after, 5_000);
	otherDeviceSave(v, file);
	const rewritten = v.page(file);
	let adoption = "no pane";
	let inPane: string[] = [];
	if (pane) {
		// The live-reload poll's steps for a PDF a pane shows.
		const changed = await after.store.externallyChanged(id);
		adoption = !changed ? "not seen changed" : after.store.hasQueuedWrite(id) ? "save out" : (await after.pdfStore.adoptExternal(id, () => !after.store.hasQueuedWrite(id))).outcome;
		inPane = after.pdfStore.strokes(id).map((x) => x.id);
	}
	const opened = how === "open-after" ? await after.inkAt(NEW) : "pane";
	const waitAfterOpen = after.pdfStore.claimWaiting(id);
	await clock(after, 150_000);
	const waitAtEnd = after.pdfStore.claimWaiting(id);
	if (pane) await after.close(pane.root);
	await settled(after);
	const end = v.page(file);
	after.unload();
	if (copyAtOld) v.files.set(OLD, doc("notes"));
	const again = session(v);
	const old = copyAtOld ? await again.inkAt(OLD) : "no file";
	const renamed = await again.inkAt(NEW);
	await again.drain();
	const seen = { rewritten, adoption, inPane, opened, waitAfterOpen, waitAtEnd, end, old, renamed, ...(copyAtOld ? {} : { endAfter: v.page(file) }), kept0: v.holding("ink-0"), kept2: v.holding("ink-2"), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

describe("a restored wait run to its end with no pane, the old name opened while the wait's write is still out", () => {
	for (const [label, bytes, what, acrossCarry] of [
		["WAIT-END-HOLE-SAME-BYTES", "notes", "a same-bytes copy", false],
		["WAIT-END-HOLE-OTHER-BYTES", "other", "a PDF of other bytes", true],
	] as const) {
		it(`${what} at the old name opens blank, says nothing; the ink stays in one file, which claims the new name only`, async () => {
			const seen = await waitEndHoleRoad(label, doc(bytes), acrossCarry);
			expect(
				{ atOpen: seen.atOpen, choseWhileOut: seen.choseWhileOut, ...(acrossCarry ? { carryCountedWhileOut: seen.carryCountedWhileOut } : {}) },
				"precondition: the wait over, its write out, the old name still on disk when the open chose (and when its carry check counted the ink's claims)"
			).toEqual({ atOpen: { file: `[ink-0] claims ${OLD}`, wait: false, saveOut: true, held: true }, choseWhileOut: true, ...(acrossCarry ? { carryCountedWhileOut: true } : {}) });
			expect({ old: seen.old, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ old: "blank", said: [], kept: [seen.live], end: `[ink-0] claims ${NEW}` });
		});
	}
	it("a PDF of other bytes at the old name, the write landing between the carry check's read of the ink's claim and its count, opens blank, says nothing; the ink stays in one file", async () => {
		const seen = await waitEndHoleRoad("WAIT-END-HOLE-LANDS-AFTER-READ", doc("other"), true, true);
		expect(
			{ atOpen: seen.atOpen, choseWhileOut: seen.choseWhileOut, readThenLanded: seen.readThenLanded, carryCountedWhileOut: seen.carryCountedWhileOut },
			"precondition: the write out when the open chose, the carry check's read returned the old name, and the write landed before the check counted it"
		).toEqual({ atOpen: { file: `[ink-0] claims ${OLD}`, wait: false, saveOut: true, held: true }, choseWhileOut: true, readThenLanded: { read: [OLD], out: false }, carryCountedWhileOut: false });
		expect({ old: seen.old, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ old: "blank", said: [], kept: [seen.live], end: `[ink-0] claims ${NEW}` });
	});
	it("a PDF of other bytes at the old name, the write landing in the ink file's time stamp tick between the carry check's read of the ink's claim and its count, opens blank, says nothing; the ink stays in one file", async () => {
		const seen = await waitEndHoleRoad("WAIT-END-HOLE-LANDS-SAME-TICK", doc("other"), true, true, true);
		expect(
			{ atOpen: seen.atOpen, choseWhileOut: seen.choseWhileOut, readThenLanded: seen.readThenLanded, sameTickLanded: seen.sameTickLanded, carryCountedWhileOut: seen.carryCountedWhileOut },
			"precondition: the write out when the open chose, the carry check's read returned the old name, and the write landed before the check counted it, with the ink file's time stamp and size unchanged"
		).toEqual({ atOpen: { file: `[ink-0] claims ${OLD}`, wait: false, saveOut: true, held: true }, choseWhileOut: true, readThenLanded: { read: [OLD], out: false }, sameTickLanded: { mtime: true, size: true }, carryCountedWhileOut: false });
		expect({ old: seen.old, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ old: "blank", said: [], kept: [seen.live], end: `[ink-0] claims ${NEW}` });
	});
	it("the ink's claim read while the wait's write is out, that write landed in the file's time stamp tick and size: the claim read before the write ends, and after, is the new name", async () => {
		const seen = await writeOutReadRoad("WRITE-OUT-READ-SAME-TICK");
		expect(
			{ atRead: seen.atRead, first: seen.first, landedOut: seen.landedOut, ended: seen.ended },
			"precondition: the claim read the old name with the write out, then the write's bytes landed with the file's time stamp and size and the write was still out"
		).toEqual({ atRead: { file: `[ink-0] claims ${OLD}`, saveOut: true, held: true }, first: [OLD], landedOut: { file: `[ink-0] claims ${NEW}`, out: true, mtime: true, size: true }, ended: true });
		expect({ during: seen.during, afterEnd: seen.afterEnd }).toEqual({ during: [NEW], afterEnd: [NEW] });
	});
	it("the ink's claim read while the wait's write is out, then read again, that write landing in the file's time stamp tick and size and ending inside the second read's look at the file: the second read is the new name", async () => {
		const seen = await writeEndsInStatRoad("WRITE-ENDS-IN-STAT-SAME-TICK");
		expect(
			{ atRead: seen.atRead, first: seen.first, inStat: seen.inStat },
			"precondition: the claim read the old name with the write out; inside the second read's look at the file the write's bytes landed with the file's time stamp and size and the write ended"
		).toEqual({ atRead: { file: `[ink-0] claims ${OLD}`, saveOut: true, held: true }, first: [OLD], inStat: { outAtStart: true, ended: true, mtime: true, size: true, file: `[ink-0] claims ${NEW}` } });
		expect({ during: seen.during, afterEnd: seen.afterEnd }).toEqual({ during: [NEW], afterEnd: [NEW] });
	});
	it("the ink's claim read while the wait's write is out, its read of the file taking the old bytes and held while that write lands in the file's time stamp tick and size and ends: the next read is the new name", async () => {
		const seen = await readHeldWriteEndsRoad("READ-HELD-WRITE-ENDS-SAME-TICK");
		expect(
			{ atRead: seen.atRead, inRead: seen.inRead, first: seen.first },
			"precondition: the claim read took the old name's bytes with the write out, and while that read was held the write's bytes landed with the file's time stamp and size and the write ended"
		).toEqual({ atRead: { file: `[ink-0] claims ${OLD}`, saveOut: true, held: true }, inRead: { outAtStart: true, ended: true, mtime: true, size: true, file: `[ink-0] claims ${NEW}` }, first: [OLD] });
		expect({ next: seen.next }).toEqual({ next: [NEW] });
	});
});

describe("a PDF moved twice in one claim wait, same-bytes copies at both earlier names while closed", () => {
	it("both earlier names open blank; the last name opens on the ink, in one file, which claims the last name only", async () => {
		const seen = await bothOldNamesRoad("BOTH-OLD-NAMES");
		expect(seen).toEqual({ old: "blank", mid: "blank", renamed: "ink [ink-0]", said: [], kept: [seen.live], end: `[ink-0] claims ${LAST}`, live: seen.live });
	});
});

describe("control: the moved PDF's new name not standing in its own bytes at the relaunch, a same-bytes copy at the old name", () => {
	for (const [label, how, what] of [
		["NEW-REPLACED", "replaced", "the new name holds other bytes"],
		["NEW-UNREAD", "unread", "the new name's read fails"],
	] as const) {
		it(`${what}: the old name opens on the ink, in one file, which claims both names`, async () => {
			const seen = await newNotStandingRoad(label, how);
			expect(seen).toEqual({
				old: "ink [ink-0]",
				said: [],
				fileAfterOpen: `[ink-0] claims ${NEW} + ${OLD}`,
				kept: [seen.live],
				end: `[ink-0] claims ${NEW} + ${OLD}`,
				live: seen.live,
			});
		});
	}
});

describe("the moved PDF's new name deleted inside the restored wait, after the old name was opened", () => {
	it("the old name opened blank, nothing drawn: the ink follows the file to the old name, in one live file", async () => {
		const seen = await movedBackAfterOpenRoad("MOVED-BACK-BLANK", false);
		expect({ first: seen.first, oldAgain: seen.oldAgain, kept0: seen.kept0, kept1: seen.kept1, end: seen.end }).toEqual({
			first: [],
			oldAgain: "ink [ink-0]",
			kept0: [seen.live],
			kept1: [],
			end: `[ink-0] claims ${OLD}`,
		});
	});

	it("ink drawn on the old name's blank stays there in its own file; the moved PDF's ink goes where a deleted PDF's ink goes", async () => {
		const seen = await movedBackAfterOpenRoad("MOVED-BACK-INKED", true);
		expect({
			first: seen.first,
			oldAgain: seen.oldAgain,
			kept1: seen.kept1,
			own: seen.own,
			end: seen.end,
			live0: seen.kept0.includes(seen.live),
			copies0: seen.kept0.length,
		}).toEqual({ first: [], oldAgain: "ink [ink-1]", kept1: [seen.ownLive], own: `[ink-1] claims ${OLD}`, end: "no file", live0: false, copies0: 1 });
	});
});

describe("the old name opened before the vault is listed, inside the restored wait, then after", () => {
	it("new name standing: the early open takes no ink and writes no claim; after the list the old name opens blank and the ink claims the new name only", async () => {
		const seen = await beforeListRoad("BEFORE-LIST-STANDING", false);
		expect(seen).toEqual({
			early: "blank",
			fileAtEarly: `[ink-0] claims ${OLD}`,
			listed: "blank",
			said: [],
			kept: [seen.live],
			end: `[ink-0] claims ${NEW}`,
			live: seen.live,
		});
	});

	it("new name gone while closed: the early open takes no ink and writes no claim; after the list the old name opens on the ink, which claims both names", async () => {
		const seen = await beforeListRoad("BEFORE-LIST-NEW-GONE", true);
		expect(seen).toEqual({
			early: "blank",
			fileAtEarly: `[ink-0] claims ${OLD}`,
			listed: "ink [ink-0]",
			said: [],
			kept: [seen.live],
			end: `[ink-0] claims ${NEW} + ${OLD}`,
			live: seen.live,
		});
	});
});

describe("ink drawn on a same-bytes copy at the old name, then a relaunch inside the restored wait and one after it", () => {
	for (const [label, order, what] of [
		["DRAWN-RESTARTS-OLD-FIRST", "old-first", "old name opened first"],
		["DRAWN-RESTARTS-NEW-FIRST", "new-first", "new name opened first"],
	] as const) {
		it(`${what}: each relaunch opens the old name on its own ink only and the new name on the moved PDF's ink only, one file each`, async () => {
			const seen = await drawnRestartsRoad(label, order);
			expect(seen).toEqual({
				renamedFirst: order === "new-first" ? "ink [ink-0]" : "not opened",
				atSecondQuit: { wait: true, file: `[ink-0] claims ${OLD}` },
				oldInWait: "ink [ink-1]",
				newInWait: "ink [ink-0]",
				oldAfter: "ink [ink-1]",
				newAfter: "ink [ink-0]",
				kept0: [seen.live],
				kept1: [seen.ownLive],
				end: `[ink-0] claims ${NEW}`,
				own: `[ink-1] claims ${OLD}`,
				live: seen.live,
				ownLive: seen.ownLive,
			});
		});
	}
});

describe("another device saves the moved PDF's ink file inside the restored wait, still naming the old name", () => {
	it("nothing holds the ink, the new name opened after the save: the old name comes off the file, and a same-bytes copy there opens blank at the next launch", async () => {
		const seen = await otherDeviceRoad("OTHER-DEVICE-OPEN-AFTER", "open-after");
		expect({ ...seen, waitAfterOpen: undefined }).toEqual({
			rewritten: `[ink-0,ink-2] claims ${OLD}`,
			adoption: "no pane",
			inPane: [],
			opened: "ink [ink-0,ink-2]",
			waitAfterOpen: undefined,
			waitAtEnd: false,
			end: `[ink-0,ink-2] claims ${NEW}`,
			old: "blank",
			renamed: "ink [ink-0,ink-2]",
			kept0: [seen.live],
			kept2: [seen.live],
			live: seen.live,
		});
	});

	it("the new name open through the wait, the save taken in by the live reload: the old name comes off the file, and a same-bytes copy there opens blank at the next launch", async () => {
		const seen = await otherDeviceRoad("OTHER-DEVICE-PANE-THROUGH", "pane-through");
		expect(seen).toEqual({
			rewritten: `[ink-0,ink-2] claims ${OLD}`,
			adoption: "adopted",
			inPane: ["ink-0", "ink-2"],
			opened: "pane",
			waitAfterOpen: true,
			waitAtEnd: false,
			end: `[ink-0,ink-2] claims ${NEW}`,
			old: "blank",
			renamed: "ink [ink-0,ink-2]",
			kept0: [seen.live],
			kept2: [seen.live],
			live: seen.live,
		});
	});

	it("control: the new name open through the wait, the save taken in, no file at the old name at the relaunch: the new name opens on all the ink", async () => {
		const seen = await otherDeviceRoad("OTHER-DEVICE-NO-OLD-FILE", "pane-through", false);
		expect({ ...seen, end: undefined, endAfter: undefined }).toEqual({
			rewritten: `[ink-0,ink-2] claims ${OLD}`,
			adoption: "adopted",
			inPane: ["ink-0", "ink-2"],
			opened: "pane",
			waitAfterOpen: true,
			waitAtEnd: false,
			end: undefined,
			old: "no file",
			renamed: "ink [ink-0,ink-2]",
			endAfter: undefined,
			kept0: [seen.live],
			kept2: [seen.live],
			live: seen.live,
		});
		expect(seen.endAfter, "the ink file names the new name after the relaunch").toMatch(new RegExp(`^\\[ink-0,ink-2\\] claims ${NEW.replace(".", "\\.")}`));
	});
});

/** The claim wait of `id` as saved for the next session: its claims and gone names. */
function savedWait(v: Vault, id: string): { claims: string[]; gone: string[] } | "none saved" {
	for (const value of v.local.values()) {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		if (!text.includes("claimWait")) continue;
		const entries = JSON.parse(text) as { claimWait?: { id: string; claims: string[]; gone: string[] } }[];
		const wait = entries.find((e) => e.claimWait?.id === id)?.claimWait;
		if (wait) return { claims: [...wait.claims].sort(), gone: [...wait.gone].sort() };
	}
	return "none saved";
}

/** OLD to MID, then back onto a name the wait took off (MID by way of LAST, or OLD), all in one wait; quit; a same-bytes copy at OLD while closed when OLD is free; relaunch, open OLD then the name the PDF stands at. `late`: the layout comes late, OLD opened once before it. */
async function pairedBackRoad(label: string, back: "mid" | "old", late = false) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	if (back === "mid") {
		await syncMove(s, MID, LAST, 10_000);
		await syncMove(s, LAST, MID, 10_000);
	} else await syncMove(s, MID, OLD, 10_000);
	const inSession = { wait: s.pdfStore.claimWaiting(id), file: v.page(file) };
	s.unload();
	const saved = savedWait(v, id);
	const standing = back === "mid" ? MID : OLD;
	if (back === "mid") v.files.set(OLD, doc("notes"));
	const after = session(v, late);
	notices.length = 0;
	let early: { old: string; file: string } | undefined;
	if (late) {
		await vi.advanceTimersByTimeAsync(1_000);
		early = { old: await after.inkAt(OLD), file: v.page(file) };
		after.layout();
	}
	await clock(after, 5_000);
	const reader = (after.pdfStore as any).claimMovedOff as ((i: string) => { gone: ReadonlySet<string>; to: readonly string[] } | null) | undefined;
	const off = reader ? reader.call(after.pdfStore, id) : "no reader at this build";
	const movedOff = off === null || typeof off === "string" ? off : { gone: [...off.gone].sort(), to: [...off.to] };
	const old = back === "mid" ? await after.inkAt(OLD) : "the PDF itself";
	const atStanding = await after.inkAt(standing);
	const said = [...notices];
	const fileAfterOpens = v.page(file);
	await settled(after);
	const seen = { inSession, saved, movedOff, early, old, atStanding, said, fileAfterOpens, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** OLD to MID to LAST and back to MID in one wait, no quit and no copy: MID opened inside the wait, then after it. */
async function pairedBackNoQuitRoad(label: string) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	await syncMove(s, MID, LAST, 10_000);
	await syncMove(s, LAST, MID, 10_000);
	const wait = s.pdfStore.claimWaiting(id);
	notices.length = 0;
	const inWait = await s.inkAt(MID);
	await clock(s, 150_000);
	const afterWait = await s.inkAt(MID);
	const said = [...notices];
	vi.useRealTimers();
	await s.drain();
	const seen = { wait, inWait, afterWait, said, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

describe("a moved PDF paired back onto a name its claim wait took off", () => {
	it("by way of a third name back onto the middle name, a same-bytes copy at the first name, a relaunch in the wait: the middle name opens on the ink, the copy opens blank, and the ink file ends claiming the middle name only", async () => {
		const seen = await pairedBackRoad("PAIRED-BACK-MID", "mid");
		expect({ old: seen.old, atStanding: seen.atStanding, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ old: "blank", atStanding: "ink [ink-0]", said: [], kept: [seen.live], end: `[ink-0] claims ${MID}` });
	});

	it("the same with the layout late: the early open of the copy takes no ink and writes no claim; after the list the middle name opens on the ink, the copy blank, and the ink file ends claiming the middle name only", async () => {
		const seen = await pairedBackRoad("PAIRED-BACK-MID-LATE", "mid", true);
		expect({ early: seen.early, old: seen.old, atStanding: seen.atStanding, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({
			early: { old: "blank", file: `[ink-0] claims ${OLD}` },
			old: "blank",
			atStanding: "ink [ink-0]",
			said: [],
			kept: [seen.live],
			end: `[ink-0] claims ${MID}`,
		});
	});

	it("the same renames with no quit and no copy: the middle name opens on the ink inside the wait and after it, and the ink file ends claiming the middle name only", async () => {
		const seen = await pairedBackNoQuitRoad("PAIRED-BACK-MID-NO-QUIT");
		expect({ wait: seen.wait, inWait: seen.inWait, afterWait: seen.afterWait, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ wait: true, inWait: "ink [ink-0]", afterWait: "ink [ink-0]", said: [], kept: [seen.live], end: `[ink-0] claims ${MID}` });
	});

	it("control: straight back onto the first name, a relaunch in the wait: the first name opens on the ink, which ends claiming the first name only", async () => {
		const seen = await pairedBackRoad("PAIRED-BACK-OLD", "old");
		expect({ old: seen.old, atStanding: seen.atStanding, said: seen.said, fileAfterOpens: seen.fileAfterOpens, kept: seen.kept, end: seen.end }).toEqual({
			old: "the PDF itself",
			atStanding: "ink [ink-0]",
			said: [],
			fileAfterOpens: `[ink-0] claims ${MID}`,
			kept: [seen.live],
			end: `[ink-0] claims ${OLD}`,
		});
	});
});

/** The opens of `id` that adopted its ink, by path: each claimPath an open makes for ink it adopts. */
function adoptions(id: string): () => string[] {
	const spy = vi.spyOn(PdfInkStore.prototype as never as { claimPath(...a: unknown[]): void }, "claimPath");
	return () => spy.mock.calls.filter((c) => c[0] === id && c[3] === true).map((c) => String(c[1]));
}

/** OLD to MID to LAST and back to MID in one wait, no quit: MID opened, then a same-bytes copy made at `at` and opened, all inside the wait. */
async function pairedBackInSessionRoad(label: string, at: string) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	await syncMove(s, MID, LAST, 10_000);
	await syncMove(s, LAST, MID, 10_000);
	notices.length = 0;
	const atMid = await s.inkAt(MID);
	await s.createFile(at, doc("notes"));
	await clock(s, 1_000);
	const wait = s.pdfStore.claimWaiting(id);
	const copy = await s.inkAt(at);
	const said = [...notices];
	await settled(s);
	const seen = { wait, atMid, copy, said, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** OLD to MID to LAST and back to MID in one wait, no quit, no copy, nothing opened: the ink file read once the wait's write is in, then MID opened. */
async function pairedBackNoOpenRoad(label: string) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	await syncMove(s, MID, LAST, 10_000);
	await syncMove(s, LAST, MID, 10_000);
	const wait = s.pdfStore.claimWaiting(id);
	await settled(s);
	const atWaitEnd = v.page(file);
	const adopted = adoptions(id);
	notices.length = 0;
	const atMid = await s.inkAt(MID);
	const seen = { wait, atWaitEnd, atMid, adopted: adopted(), said: [...notices], kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** OLD to MID to LAST, back to MID, then on to LAST again, in one wait; quit; same-bytes copies at OLD and MID while closed; relaunch, open all three. */
async function leftAgainRoad(label: string) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	await syncMove(s, MID, LAST, 10_000);
	await syncMove(s, LAST, MID, 10_000);
	await syncMove(s, MID, LAST, 10_000);
	const wait = s.pdfStore.claimWaiting(id);
	s.unload();
	v.files.set(OLD, doc("notes"));
	v.files.set(MID, doc("notes"));
	const after = session(v);
	notices.length = 0;
	await clock(after, 5_000);
	const old = await after.inkAt(OLD);
	const mid = await after.inkAt(MID);
	const last = await after.inkAt(LAST);
	const said = [...notices];
	await settled(after);
	const seen = { wait, old, mid, last, said, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** OLD to MID to LAST and back to MID in one wait; quit; a same-bytes copy at OLD while closed; relaunch, open MID before OLD; the wait run out; a second relaunch, both opened again. */
async function midFirstRoad(label: string) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	await syncMove(s, MID, LAST, 10_000);
	await syncMove(s, LAST, MID, 10_000);
	const wait = s.pdfStore.claimWaiting(id);
	s.unload();
	v.files.set(OLD, doc("notes"));
	const after = session(v);
	notices.length = 0;
	await clock(after, 5_000);
	const mid = await after.inkAt(MID);
	const old = await after.inkAt(OLD);
	await settled(after);
	after.unload();
	const again = session(v);
	const midAgain = await again.inkAt(MID);
	const oldAgain = await again.inkAt(OLD);
	await again.drain();
	const seen = { wait, mid, old, midAgain, oldAgain, said: [...notices], kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** OLD to MID in a first session, quit in the wait; relaunch, and 1 s in, inside the restored wait, a sync moves MID back to OLD; OLD opened. */
async function backOntoFirstAfterRelaunchRoad(label: string) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	s.unload();
	const after = session(v);
	notices.length = 0;
	await clock(after, 1_000);
	const restored = after.pdfStore.restoredClaimWaits(id);
	await syncMove(after, MID, OLD, 1_000);
	const wait = after.pdfStore.claimWaiting(id);
	const old = await after.inkAt(OLD);
	const said = [...notices];
	await settled(after);
	const seen = { restored, wait, old, said, kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** The saved claim wait of `id` rewritten to `claims` and `gone`, as a build that loses the paired-back name saves it. */
function writeSavedWait(v: Vault, id: string, claims: string[], gone: string[]): boolean {
	for (const [key, value] of v.local) {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		if (!text.includes("claimWait")) continue;
		const entries = JSON.parse(text) as { claimWait?: { id: string; claims: string[]; gone: string[] } }[];
		const wait = entries.find((e) => e.claimWait?.id === id)?.claimWait;
		if (!wait) continue;
		wait.claims = claims;
		wait.gone = gone;
		v.local.set(key, typeof value === "string" ? JSON.stringify(entries) : entries);
		return true;
	}
	return false;
}

/** OLD to MID to LAST and back to MID in one wait; quit; the saved wait written as the 1.5.3 build saves it (claims none, all three names gone); a same-bytes copy at OLD; relaunch, both names opened in the wait, the ink file read at the wait's end, both opened again. */
async function oldBuildWaitRoad(label: string) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	await syncMove(s, MID, LAST, 10_000);
	await syncMove(s, LAST, MID, 10_000);
	s.unload();
	const written = writeSavedWait(v, id, [], [LAST, MID, OLD]);
	const saved = savedWait(v, id);
	v.files.set(OLD, doc("notes"));
	const after = session(v);
	notices.length = 0;
	const adopted = adoptions(id);
	await clock(after, 5_000);
	const wait = after.pdfStore.claimWaiting(id);
	const inWait = { old: await after.inkAt(OLD), mid: await after.inkAt(MID), file: v.page(file) };
	await settled(after);
	const atWaitEnd = v.page(file);
	const afterWait = { old: await after.inkAt(OLD), mid: await after.inkAt(MID) };
	await after.drain();
	const seen = { written, saved, wait, inWait, atWaitEnd, afterWait, adopted: adopted(), said: [...notices], kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** The road of oldBuildWaitRoad, with OLD opened inside the wait and its pane kept open past the wait's end; a stroke drawn there then, and saved. */
async function oldBuildWaitPaneRoad(label: string) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	await syncMove(s, MID, LAST, 10_000);
	await syncMove(s, LAST, MID, 10_000);
	s.unload();
	const written = writeSavedWait(v, id, [], [LAST, MID, OLD]);
	v.files.set(OLD, doc("notes"));
	const after = session(v);
	notices.length = 0;
	const adopted = adoptions(id);
	await clock(after, 5_000);
	const wait = after.pdfStore.claimWaiting(id);
	const pane = await after.open(OLD);
	const shown = pane.id === undefined ? "no id" : `${pane.id === id ? "the moved PDF's ink" : "other ink"} [${after.pdfStore.strokes(pane.id).map((x) => x.id).join(",")}]`;
	await settled(after);
	const waitAfter = after.pdfStore.claimWaiting(id);
	after.draw(pane.id ?? id, stroke(30, "ink-1"));
	await after.drain();
	const afterStroke = v.page(file);
	await after.close(pane.root);
	const seen = { written, wait, shown, waitAfter, afterStroke, adopted: adopted(), said: [...notices], kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

describe("a moved PDF paired back onto a name its claim wait took off: the saved wait, in session, and after", () => {
	it("the same saved wait with the first name open in a pane past the wait's end: a stroke drawn there after the wait is saved in the ink file, which still names that PDF", async () => {
		const seen = await oldBuildWaitPaneRoad("PAIRED-BACK-OLD-BUILD-PANE");
		expect({ written: seen.written, wait: seen.wait, shown: seen.shown, waitAfter: seen.waitAfter, afterStroke: seen.afterStroke, adopted: seen.adopted, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({
			written: true,
			wait: true,
			shown: "the moved PDF's ink [ink-0]",
			waitAfter: false,
			afterStroke: `[ink-0,ink-1] claims ${OLD}`,
			adopted: [],
			said: [],
			kept: [seen.live],
			end: `[ink-0,ink-1] claims ${OLD}`,
		});
	});

	it("a saved wait that names no name the PDF stands at, as the 1.5.3 build saves it: the move is not written, the ink file keeps the names it has on disk, and no open adopts the ink", async () => {
		const seen = await oldBuildWaitRoad("PAIRED-BACK-OLD-BUILD-WAIT");
		expect({ written: seen.written, saved: seen.saved, wait: seen.wait, inWait: seen.inWait, atWaitEnd: seen.atWaitEnd, afterWait: seen.afterWait, adopted: seen.adopted, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({
			written: true,
			saved: { claims: [], gone: [LAST, MID, OLD] },
			wait: true,
			inWait: { old: "ink [ink-0]", mid: "blank", file: `[ink-0] claims ${OLD}` },
			atWaitEnd: `[ink-0] claims ${OLD}`,
			afterWait: { old: "ink [ink-0]", mid: "blank" },
			adopted: [],
			said: [],
			kept: [seen.live],
			end: `[ink-0] claims ${OLD}`,
		});
	});

	it("by way of a third name back onto the middle name, a relaunch in the wait: the saved wait and the restored wait both claim the middle name", async () => {
		const seen = await pairedBackRoad("PAIRED-BACK-MID-ROOT", "mid");
		const saved = typeof seen.saved === "string" ? seen.saved : seen.saved.claims;
		const to = seen.movedOff !== null && typeof seen.movedOff === "object" ? seen.movedOff.to : seen.movedOff;
		expect({ saved, to }).toEqual({ saved: [MID], to: [MID] });
	});

	it("no quit: the middle name opens on the ink, a same-bytes copy then made at the first name ends the wait at once and opens blank and says nothing, and the ink file ends claiming the middle name only", async () => {
		const seen = await pairedBackInSessionRoad("PAIRED-BACK-IN-SESSION-OLD", OLD);
		expect({ wait: seen.wait, atMid: seen.atMid, copy: seen.copy, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ wait: false, atMid: "ink [ink-0]", copy: "blank", said: [], kept: [seen.live], end: `[ink-0] claims ${MID}` });
	});

	it("no quit: a same-bytes copy made at the third name opens blank, and the ink file ends claiming the middle name only", async () => {
		const seen = await pairedBackInSessionRoad("PAIRED-BACK-IN-SESSION-LAST", LAST);
		expect({ wait: seen.wait, atMid: seen.atMid, copy: seen.copy, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ wait: true, atMid: "ink [ink-0]", copy: "blank", said: [], kept: [seen.live], end: `[ink-0] claims ${MID}` });
	});

	it("no quit, no copy, nothing opened in the wait: the ink file claims the middle name only once the wait's write is in, and the middle name then opens on the ink without adopting it", async () => {
		const seen = await pairedBackNoOpenRoad("PAIRED-BACK-NO-OPEN");
		expect({ wait: seen.wait, atWaitEnd: seen.atWaitEnd, atMid: seen.atMid, adopted: seen.adopted, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({
			wait: true,
			atWaitEnd: `[ink-0] claims ${MID}`,
			atMid: "ink [ink-0]",
			adopted: [],
			said: [],
			kept: [seen.live],
			end: `[ink-0] claims ${MID}`,
		});
	});

	it("left again: back onto the middle name, then on to the third name, copies at the first and middle names while closed: both copies open blank, the third name opens on the ink, which ends claiming the third name only", async () => {
		const seen = await leftAgainRoad("PAIRED-BACK-LEFT-AGAIN");
		expect({ wait: seen.wait, old: seen.old, mid: seen.mid, last: seen.last, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ wait: true, old: "blank", mid: "blank", last: "ink [ink-0]", said: [], kept: [seen.live], end: `[ink-0] claims ${LAST}` });
	});

	it("the middle name opened first, then a second relaunch: each time the middle name opens on the ink and the copy at the first name opens blank, in one file that ends claiming the middle name only", async () => {
		const seen = await midFirstRoad("PAIRED-BACK-MID-FIRST");
		expect({ wait: seen.wait, mid: seen.mid, old: seen.old, midAgain: seen.midAgain, oldAgain: seen.oldAgain, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({
			wait: true,
			mid: "ink [ink-0]",
			old: "blank",
			midAgain: "ink [ink-0]",
			oldAgain: "blank",
			said: [],
			kept: [seen.live],
			end: `[ink-0] claims ${MID}`,
		});
	});

	it("moved back onto the first name inside the restored wait just after a relaunch: the first name opens on the ink, which ends claiming the first name only", async () => {
		const seen = await backOntoFirstAfterRelaunchRoad("PAIRED-BACK-FIRST-AFTER-RELAUNCH");
		expect({ restored: seen.restored, old: seen.old, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({ restored: true, old: "ink [ink-0]", said: [], kept: [seen.live], end: `[ink-0] claims ${OLD}` });
	});
});

/** The road of oldBuildWaitRoad with the layout late: the copy at OLD and MID opened before the vault is listed, then the layout, then both opened in the wait. */
async function oldBuildWaitLateRoad(label: string) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, MID, 10_000);
	await syncMove(s, MID, LAST, 10_000);
	await syncMove(s, LAST, MID, 10_000);
	s.unload();
	const written = writeSavedWait(v, id, [], [LAST, MID, OLD]);
	v.files.set(OLD, doc("notes"));
	const after = session(v, true);
	notices.length = 0;
	const adopted = adoptions(id);
	await vi.advanceTimersByTimeAsync(1_000);
	const early = { old: await after.inkAt(OLD), mid: await after.inkAt(MID), file: v.page(file) };
	after.layout();
	await clock(after, 5_000);
	const wait = after.pdfStore.claimWaiting(id);
	const inWait = { old: await after.inkAt(OLD), mid: await after.inkAt(MID) };
	await settled(after);
	const seen = { written, early, wait, inWait, adopted: adopted(), said: [...notices], kept: v.holding("ink-0"), end: v.page(file), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

describe("a saved claim wait that names no name the PDF stands at, the layout late", () => {
	it("before the vault is listed the copy at the first name opens on the ink its file names, the middle name opens blank, and no claim is written; after the list the ink file keeps the names it has on disk and no open adopts the ink", async () => {
		const seen = await oldBuildWaitLateRoad("PAIRED-BACK-OLD-BUILD-LATE");
		expect({ written: seen.written, early: seen.early, wait: seen.wait, inWait: seen.inWait, adopted: seen.adopted, said: seen.said, kept: seen.kept, end: seen.end }).toEqual({
			written: true,
			early: { old: "ink [ink-0]", mid: "blank", file: `[ink-0] claims ${OLD}` },
			wait: true,
			inWait: { old: "ink [ink-0]", mid: "blank" },
			adopted: [],
			said: [],
			kept: [seen.live],
			end: `[ink-0] claims ${OLD}`,
		});
	});
});

/** Two PDFs moved by one sync: both deleted, then both made under their new names 2 s later, then `ms` more. */
async function syncMoveBoth(s: Session, from: readonly string[], to: readonly string[], ms: number) {
	for (const f of from) await s.deleteFile(f);
	await clock(s, 2_000);
	for (const t of to) await s.createFile(t, doc("notes"));
	await clock(s, ms);
}

/** x/A.pdf with ink-0 and x/B.pdf with ink-2, the same bytes, so only their names pair them: x to y to z and back to y in one wait; quit; a same-bytes copy at x/A.pdf while closed; relaunch, open x/A.pdf, then y/A.pdf and y/B.pdf. */
async function pairedBackByNameRoad(label: string) {
	const v = vault(SYNCED_INK_FOLDER);
	const at = (folder: string) => [`${folder}/A.pdf`, `${folder}/B.pdf`];
	for (const p of at("x")) v.files.set(p, doc("notes"));
	const s = session(v);
	const ids: string[] = [];
	for (const [i, p] of at("x").entries()) {
		const o = await s.open(p);
		const id = o.id ?? "no id";
		ids.push(id);
		s.draw(id, stroke(10 + 10 * i, i === 0 ? "ink-0" : "ink-2"));
		await s.store.flush();
		await s.close(o.root);
	}
	const [first = "no id"] = ids;
	const file = `${SYNCED_INK_FOLDER}/${first}.json`;
	vi.useFakeTimers();
	await syncMoveBoth(s, at("x"), at("y"), 10_000);
	await syncMoveBoth(s, at("y"), at("z"), 10_000);
	await syncMoveBoth(s, at("z"), at("y"), 10_000);
	const inSession = { wait: s.pdfStore.claimWaiting(first), file: v.page(file) };
	s.unload();
	const saved = savedWait(v, first);
	v.files.set("x/A.pdf", doc("notes"));
	const after = session(v);
	notices.length = 0;
	await clock(after, 5_000);
	const old = await after.inkAt("x/A.pdf");
	const atA = await after.inkAt("y/A.pdf");
	const atB = await after.inkAt("y/B.pdf");
	const said = [...notices];
	await settled(after);
	const seen = { twoInks: ids[0] !== ids[1], inSession, saved, old, atA, atB, said, kept: v.holding("ink-0"), keptB: v.holding("ink-2").length, end: v.page(file), live: file.slice(SYNCED_INK_FOLDER.length + 1) };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

describe("two same-bytes PDFs paired by name, paired back onto a name the claim wait took off", () => {
	it("moved together x to y to z and back to y, a same-bytes copy at the first name, a relaunch in the wait: each new name opens on its own ink, the copy opens blank, and the first ink file ends claiming y/A.pdf only", async () => {
		const seen = await pairedBackByNameRoad("PAIRED-BACK-BY-NAME");
		expect({ twoInks: seen.twoInks, old: seen.old, atA: seen.atA, atB: seen.atB, said: seen.said, kept: seen.kept, keptB: seen.keptB, end: seen.end }).toEqual({
			twoInks: true,
			old: "blank",
			atA: "ink [ink-0]",
			atB: "ink [ink-2]",
			said: [],
			kept: [seen.live],
			keptB: 1,
			end: "[ink-0] claims y/A.pdf",
		});
	});
});

/** Restart road: NEW open in a pane, another device rewrites ink-0's file naming OLD, the live reload not run; then quit, a copy at OLD, relaunch. */
async function otherDeviceUnreadRoad(label: string, reopen: boolean) {
	const { v, id, file, live, after } = await relaunchedInWait(() => {});
	await clock(after, 5_000);
	const pane = await after.open(NEW);
	await clock(after, 5_000);
	otherDeviceSave(v, file);
	const rewritten = v.page(file);
	const reopened = reopen ? await after.inkAt(NEW) : "not opened";
	const waitAfterReopen = after.pdfStore.claimWaiting(id);
	await clock(after, 150_000);
	const waitAtEnd = after.pdfStore.claimWaiting(id);
	const atWaitEnd = v.page(file);
	const kept2AtWaitEnd = v.holding("ink-2");
	const inPane = after.pdfStore.strokes(id).map((x) => x.id);
	await after.close(pane.root);
	await settled(after);
	const offAfter = reopen ? after.pdfStore.claimMovedOff(id) : "not read";
	const end = v.page(file);
	after.unload();
	v.files.set(OLD, doc("notes"));
	const again = session(v);
	const old = await again.inkAt(OLD);
	const renamed = await again.inkAt(NEW);
	await again.drain();
	const seen = { rewritten, reopened, waitAfterReopen, waitAtEnd, atWaitEnd, kept2AtWaitEnd, inPane, offAfter, end, old, renamed, kept0: v.holding("ink-0"), kept2: v.holding("ink-2"), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

describe("another device saves the moved PDF's ink file inside the restored wait, naming the old name, the new name open in a pane, the save not taken in", () => {
	it("control: nothing opened again: no move is written from the held ink, and both strokes stay in the one ink file, which names the old name", async () => {
		const seen = await otherDeviceUnreadRoad("OTHER-DEVICE-UNREAD", false);
		expect(seen.rewritten, "precondition: the other device's save names the old name").toBe(`[ink-0,ink-2] claims ${OLD}`);
		expect({ waitAtEnd: seen.waitAtEnd, atWaitEnd: seen.atWaitEnd, kept2AtWaitEnd: seen.kept2AtWaitEnd, inPane: seen.inPane, end: seen.end, kept0: seen.kept0, kept2: seen.kept2 }).toEqual({
			waitAtEnd: false,
			atWaitEnd: `[ink-0,ink-2] claims ${OLD}`,
			kept2AtWaitEnd: [seen.live],
			inPane: ["ink-0"],
			end: `[ink-0,ink-2] claims ${OLD}`,
			kept0: [seen.live],
			kept2: [seen.live],
		});
	});

	it("the new name opened again inside the wait: the old name comes off the file, nothing of the move is left counted once its write is in, and a same-bytes copy at the old name opens blank at the next launch", async () => {
		const seen = await otherDeviceUnreadRoad("OTHER-DEVICE-REOPENED", true);
		expect(seen).toEqual({
			rewritten: `[ink-0,ink-2] claims ${OLD}`,
			reopened: "ink [ink-0,ink-2]",
			waitAfterReopen: false,
			waitAtEnd: false,
			atWaitEnd: `[ink-0,ink-2] claims ${NEW}`,
			kept2AtWaitEnd: [seen.live],
			inPane: ["ink-0", "ink-2"],
			offAfter: null,
			end: `[ink-0,ink-2] claims ${NEW}`,
			old: "blank",
			renamed: "ink [ink-0,ink-2]",
			kept0: [seen.live],
			kept2: [seen.live],
			live: seen.live,
		});
	});
});

/** Restart road with a copy at OLD: NEW moved on to LAST in the restored wait, another device's save naming OLD, OLD opened in the wait; then a relaunch. */
async function movedOnOtherDeviceRoad(label: string) {
	const { v, id, file, live, after } = await relaunchedInWait((w) => w.files.set(OLD, doc("notes")));
	await clock(after, 5_000);
	await syncMove(after, NEW, LAST, 5_000);
	const atMove = { file: v.page(file), wait: after.pdfStore.claimWaiting(id), saveOut: after.store.hasQueuedWrite(id), readOut: after.pdfStore.readOut(id) };
	otherDeviceSave(v, file);
	const old = await after.inkAt(OLD);
	await clock(after, 150_000);
	const last = await after.inkAt(LAST);
	await settled(after);
	const end = v.page(file);
	after.unload();
	const again = session(v);
	const lastAgain = await again.inkAt(LAST);
	const oldAgain = await again.inkAt(OLD);
	await again.drain();
	const seen = { atMove, old, last, end, lastAgain, oldAgain, kept0: v.holding("ink-0"), kept2: v.holding("ink-2"), live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

describe("a PDF moved on to a third name inside the restored wait, a same-bytes copy at the old name, then another device saves the ink file naming the old name", () => {
	it("the third name opens on all the ink after the wait and after a relaunch, from the one ink file, which names the third name", async () => {
		const seen = await movedOnOtherDeviceRoad("MOVED-ON-OTHER-DEVICE");
		expect(seen.atMove, "precondition: the move on waits, the ink held, no read or save of it out").toEqual({ file: `[ink-0] claims ${OLD}`, wait: true, saveOut: false, readOut: false });
		const [strokes, names = ""] = seen.end.split(" claims ");
		expect({ last: seen.last, lastAgain: seen.lastAgain, strokes, namesLast: names.split(" + ").includes(LAST), kept0: seen.kept0, kept2: seen.kept2 }).toEqual({
			last: "ink [ink-0,ink-2]",
			lastAgain: "ink [ink-0,ink-2]",
			strokes: "[ink-0,ink-2]",
			namesLast: true,
			kept0: [seen.live],
			kept2: [seen.live],
		});
	});
});
