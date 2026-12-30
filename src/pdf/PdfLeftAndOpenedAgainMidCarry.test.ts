import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PdfInkStore } from "./PdfInkStore";
import { parsePage } from "../model/PageData";
import { sha256 } from "./Sha256";
import type { InkStroke } from "../ink/Stroke";

const shown = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class Notice {
		constructor(message: string) {
			shown.push(message);
		}
	}
	return { ...actual, Notice };
});

const CARRIED_NOTICE = "Handwriting: this PDF changed on disk. Your ink was carried over to its new version.";
const KEPT_NOTICE = "Handwriting: this PDF changed on disk. Ink drawn before the change is kept in its old ink file; new ink goes to a new one.";
const SETTLE_CAP_MS = 2_000;

const OP_MS = 5;
const DIGEST_MS = 1;
const WHOLE_A_MS = 80;
const SLOW_HEAD_MS = 300;
const FAST_HEAD_MS = 1;
const STEP_MS = 10;

const after = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const desktopApp = Platform.isDesktopApp;
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	shown.length = 0;
	vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (_algorithm, data) => {
		const out = sha256(new Uint8Array(data as ArrayBuffer));
		await after(DIGEST_MS);
		return out.slice().buffer;
	});
});
afterEach(() => {
	Platform.isDesktopApp = desktopApp;
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function stroke(id: string): InkStroke {
	return {
		id, page: 1, tool: "pen", color: "#111111", width: 2, createdAt: 0,
		points: [{ x: 10, y: 10, pressure: 0.5, t: 0 }, { x: 20, y: 20, pressure: 0.5, t: 8 }],
		bbox: { x: 10, y: 10, width: 10, height: 10 },
	};
}
const ids = (strokes: readonly InkStroke[]) => strokes.map((s) => s.id);

async function drive<T>(work: Promise<T>, ms = 10_000): Promise<T> {
	work.catch(() => {});
	await vi.advanceTimersByTimeAsync(ms);
	return work;
}

async function until(done: () => boolean, ms = 2_000): Promise<void> {
	for (let n = 0; n < ms && !done(); n++) await vi.advanceTimersByTimeAsync(1);
}

function oneQueue(opMs: (label: string) => number) {
	let tail: Promise<unknown> = Promise.resolve();
	function run<T>(label: string, op: () => Promise<T>): Promise<T> {
		const step = async () => {
			await after(opMs(label));
			return op();
		};
		const next = tail.then(step, step);
		tail = next.then(() => undefined, () => undefined);
		return next;
	}
	return { run };
}

function pdf(fill: string, length: number) {
	return new TextEncoder().encode("%PDF-1.4\n" + fill.repeat(length) + "\n%%EOF\n");
}

type Leaf = { view: { file: { path: string } | undefined; containerEl: HTMLElement } };
type Pane = { root: HTMLElement; leaf: Leaf; id: string };
type Opening = { root: HTMLElement; leaf: Leaf; done: Promise<void> };

function session(platform: "desktop" | "mobile") {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
		getFullPath?: (path: string) => string;
	};
	adapter.list = async (folder) => ({
		files: [...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	const pdfs = new Map([["A.pdf", pdf("a", 70000)], ["B.pdf", pdf("b", 3000)]]);
	const queue = oneQueue((label) => (label === "readBinary A.pdf" ? WHOLE_A_MS : OP_MS));
	for (const name of ["exists", "read", "write", "rename", "remove", "mkdir", "stat", "list"] as const) {
		const own = (adapter[name] as (...args: unknown[]) => Promise<unknown>).bind(adapter);
		(adapter as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => queue.run(`${name} ${String(args[0])}`, () => own(...args));
	}
	const readBinary = (file: { path: string }) => queue.run(`readBinary ${file.path}`, async () => pdfs.get(file.path)!.slice().buffer);
	const events: string[] = [];
	let slowHead: string | null = null;
	Platform.isDesktopApp = platform === "desktop";
	if (platform === "desktop") {
		adapter.getFullPath = (path) => `/vault/${path}`;
		vi.stubGlobal("require", (mod: string) => {
			if (mod !== "fs") throw new Error(`no ${mod} here`);
			return {
				promises: {
					open: async (full: string) => {
						const path = full.slice("/vault/".length);
						const file = pdfs.get(path)!;
						return {
							read: async (buffer: Uint8Array, offset: number, length: number, position: number) => {
								await after(path === slowHead ? SLOW_HEAD_MS : FAST_HEAD_MS);
								events.push(`head read ${path}`);
								const bytes = file.subarray(position, position + length);
								buffer.set(bytes, offset);
								return { bytesRead: bytes.length };
							},
							stat: async () => ({ size: file.length }),
							close: async () => {},
						};
					},
				},
			};
		});
	}
	const store = new PageStore({ vault: { adapter } } as never);
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id, options) => store.load(id, options),
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const ensureLoaded = pdfStore.ensureLoaded.bind(pdfStore);
	pdfStore.ensureLoaded = async (id: string) => {
		events.push(`load ${id}`);
		const loaded = await ensureLoaded(id);
		events.push(`loaded ${id}`);
		return loaded;
	};
	const leaves: Leaf[] = [];
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, {
		app: {
			workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) },
			vault: { adapter, readBinary, getFileByPath: (p: string) => (pdfs.has(p) ? { path: p, extension: "pdf" } : null) },
		},
		store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
	});
	const resolutions: Promise<void>[] = [];
	const resolve = plugin.resolvePdfId as (...args: unknown[]) => Promise<void>;
	plugin.resolvePdfId = function (this: unknown, ...args: unknown[]) {
		const path = (args[0] as Leaf).view.file?.path;
		const done = resolve.apply(this, args);
		resolutions.push(done);
		done.then(() => events.push(`identified ${path}`), () => {});
		return done;
	};
	const passes: { panes: ReadonlySet<HTMLElement> | null | undefined; done: Promise<void> }[] = [];
	const check = plugin.onPdfModified as (...args: unknown[]) => Promise<void>;
	plugin.onPdfModified = function (this: unknown, ...args: unknown[]) {
		const done = check.apply(this, args);
		passes.push({ panes: args[1] as ReadonlySet<HTMLElement> | null | undefined, done });
		return done;
	};
	function startOpen(path: string): Opening {
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, forgetHistory() {}, idle: true };
		const leaf: Leaf = { view: { file: { path }, containerEl: root } };
		leaves.push(leaf);
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		return { root, leaf, done: plugin.resolvePdfId(leaf, root, controller) };
	}
	async function open(path: string): Promise<Pane> {
		const { root, leaf, done } = startOpen(path);
		await drive(done);
		const id = plugin.pdfIds.get(root) as string;
		expect(id, "production resolution must bind a PDF identity").toMatch(/^pdf-[0-9a-f]+(?:-\d+)?$/);
		return { root, leaf, id };
	}
	async function close(pane: Pane) {
		leaves.splice(leaves.indexOf(pane.leaf), 1);
		plugin.pdfInk.delete(pane.root);
		plugin.pdfIds.delete(pane.root);
		plugin.pdfFiles.delete(pane.root);
		plugin.releasePdfId(pane.id);
		await drive(Promise.resolve());
	}
	function switchTo(pane: { leaf: Leaf }, path: string) {
		events.push(`switch to ${path}`);
		pane.leaf.view.file = { path };
		plugin.syncPdfControllers();
	}
	function fileBack(pane: { leaf: Leaf }, path: string) {
		events.push(`file back ${path}`);
		pane.leaf.view.file = { path };
		plugin.syncPdfControllers();
	}
	function holdLoad(id: string) {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => (release = r));
		let reached = false;
		const load = store.load.bind(store);
		store.load = (async (pageId: string, options?: { restore?: boolean }) => {
			if (pageId === id && !reached) {
				reached = true;
				await gate;
			}
			return load(pageId, options);
		}) as typeof store.load;
		return { reached: () => reached, release: () => release() };
	}
	return {
		adapter, pdfs, events, store, pdfStore, plugin, startOpen, open, close, switchTo, fileBack, holdLoad, resolutions, passes,
		slowHeadFor: (path: string | null) => (slowHead = path),
		saved: (id: string) => adapter.files.get(store.path(id)) ?? null,
	};
}
type Session = ReturnType<typeof session>;

function version(s: Session, n: number) {
	const changed = s.pdfs.get("A.pdf")!.slice();
	changed[100] = 110 + n;
	s.pdfs.set("A.pdf", changed);
}

async function inkedA(s: Session) {
	const pane = await s.open("A.pdf");
	s.pdfStore.commit(pane.id, stroke("a-ink"));
	await drive(s.store.flush());
	return { pane, oldId: pane.id, oldFile: s.saved(pane.id) };
}

async function inkedAThenClosed(s: Session) {
	const { pane, oldId, oldFile } = await inkedA(s);
	await s.close(pane);
	expect(s.pdfStore.generation(oldId), "precondition: A's ink record was forgotten at the close").toBeNull();
	expect(oldFile, "precondition: A's ink file is on disk").not.toBeNull();
	return { oldId, oldFile };
}

async function settleAll(s: Session) {
	for (let n = 0; n < 3; n++) await drive(Promise.all([...s.passes.map((p) => p.done), ...s.resolutions]));
	await drive(s.store.flush());
}

const identified = (s: Session, path: string) => s.events.filter((e) => e === `identified ${path}`).length;

function onDisk(s: Session, id: string): string[] | null {
	const raw = s.saved(id);
	return raw === null ? null : ids(parsePage(raw, id).data.strokes).sort();
}

async function lockAsNewer(s: Session, id: string, file: string | null): Promise<string> {
	expect(file, "precondition: the ink file is on disk").not.toBeNull();
	const locked = file!.replace(/"schemaVersion":1\b/, '"schemaVersion":3');
	expect(locked, "precondition: the ink file now declares a newer schema").not.toBe(file);
	await drive(s.adapter.write(s.store.path(id), locked));
	expect(s.saved(id), "precondition: the newer-schema bytes are on disk").toBe(locked);
	return locked;
}

const UNDER_CAP_MS = 1_500;
const PAST_CAP_MS = 3_000;

function countCarryListings(s: Session): () => number {
	let n = 0;
	const list = s.store.listIds.bind(s.store);
	s.store.listIds = ((prefix: string) => {
		if (prefix === "pdf-") n++;
		return list(prefix);
	}) as typeof s.store.listIds;
	return () => n;
}

function holdCarryListing(s: Session) {
	let release: () => void = () => {};
	const gate = new Promise<void>((r) => (release = r));
	let reached = false;
	const list = s.store.listIds.bind(s.store);
	s.store.listIds = (async (prefix: string) => {
		if (prefix === "pdf-" && !reached) {
			reached = true;
			await gate;
		}
		return list(prefix);
	}) as typeof s.store.listIds;
	return { reached: () => reached, release: () => release() };
}

function holdLoadWhere(s: Session, match: (id: string) => boolean) {
	let release: () => void = () => {};
	const gate = new Promise<void>((r) => (release = r));
	let reached: string | null = null;
	const load = s.store.load.bind(s.store);
	s.store.load = (async (pageId: string, options?: { restore?: boolean }) => {
		if (reached === null && match(pageId)) {
			reached = pageId;
			await gate;
		}
		return load(pageId, options);
	}) as typeof s.store.load;
	return { reached: () => reached, release: () => release() };
}

function closeNow(s: Session, tab: { root: HTMLElement; leaf: Leaf }, id: string) {
	(tab.leaf.view as { containerEl?: HTMLElement }).containerEl = undefined;
	s.plugin.pdfInk.delete(tab.root);
	s.plugin.pdfIds.delete(tab.root);
	s.plugin.pdfFiles.delete(tab.root);
	s.plugin.releasePdfId(id);
}

async function leaveAndComeBack(s: Session, tab: { leaf: Leaf }) {
	s.switchTo(tab, "B.pdf");
	await vi.advanceTimersByTimeAsync(STEP_MS);
	s.switchTo(tab, "A.pdf");
	await vi.advanceTimersByTimeAsync(STEP_MS);
}

async function openingCarryWaits(s: Session) {
	const { oldId, oldFile } = await inkedAThenClosed(s);
	version(s, 1);
	const hold = s.holdLoad(oldId);
	const opening = s.startOpen("A.pdf");
	await until(() => hold.reached());
	expect(hold.reached(), "precondition: the open's carry is loading A's old ink file").toBe(true);
	const fresh = s.plugin.pdfIds.get(opening.root) as string | undefined;
	expect(fresh, "precondition: the opening chose a new id for the new bytes").toBeDefined();
	expect(fresh, "precondition: the opening chose a new id for the new bytes").not.toBe(oldId);
	shown.length = 0;
	return { oldId, oldFile, hold, opening, fresh: fresh! };
}

function expectOldInkShown(s: Session, root: HTMLElement, fresh: string, oldId: string, oldFile: string | null, want = ["a-ink"]) {
	expect(s.plugin.pdfIds.get(root), "precondition: the tab is on the opening's new id").toBe(fresh);
	expect(s.saved(oldId), "the old ink file is never written").toBe(oldFile);
	expect.soft(ids(s.pdfStore.strokes(fresh)).sort(), "the tab shows A's ink").toEqual(want);
	expect.soft(onDisk(s, fresh), "the new id's ink file holds A's ink").toEqual(want);
	expect.soft(shown, "one notice in all, the carried one").toEqual([CARRIED_NOTICE]);
}

it("back and forward desktop: a tab opens A, changed while closed, and goes back and forward while its carry waits on the old ink file; once that file loads, the tab shows A's ink, said once", async () => {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	await leaveAndComeBack(s, opening);
	await vi.advanceTimersByTimeAsync(UNDER_CAP_MS);
	hold.release();
	await settleAll(s);
	expectOldInkShown(s, opening.root, fresh, oldId, oldFile);
});

it("back and forward past the wait desktop: as back and forward, with the old ink file loading on past the carry's one wait; once it loads, the tab shows A's ink, said once, no kept notice", async () => {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	await leaveAndComeBack(s, opening);
	await vi.advanceTimersByTimeAsync(PAST_CAP_MS);
	hold.release();
	await settleAll(s);
	expectOldInkShown(s, opening.root, fresh, oldId, oldFile);
});

it("close and reopen desktop: the tab closes while its carry waits, and a new tab opens A before the close forgot the new id; once the old ink file loads, the new tab shows A's ink, said once", async () => {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	closeNow(s, opening, fresh);
	await vi.advanceTimersByTimeAsync(STEP_MS);
	const again = s.startOpen("A.pdf");
	await vi.advanceTimersByTimeAsync(UNDER_CAP_MS);
	hold.release();
	await settleAll(s);
	expectOldInkShown(s, again.root, fresh, oldId, oldFile);
});

it("stroke then back and forward desktop: a stroke drawn on the blank page while the carry waits, then back and forward; the tab shows A's ink and the stroke, on disk too, said once", async () => {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	s.pdfStore.commit(fresh, stroke("s-ink"));
	await drive(s.store.flush());
	expect(onDisk(s, fresh), "precondition: the stroke is saved in the opening's new id").toEqual(["s-ink"]);
	await leaveAndComeBack(s, opening);
	await vi.advanceTimersByTimeAsync(UNDER_CAP_MS);
	hold.release();
	await settleAll(s);
	expectOldInkShown(s, opening.root, fresh, oldId, oldFile, ["a-ink", "s-ink"]);
});

it("stroke then close, reopen from disk desktop: a stroke drawn while the carry waits, the tab closes, the close forgets the new id, and A opens again from its ink file while the old ink file still loads; the tab shows A's ink and the stroke, said once", async () => {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	s.pdfStore.commit(fresh, stroke("s-ink"));
	await drive(s.store.flush());
	closeNow(s, opening, fresh);
	await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS + 100);
	expect(s.pdfStore.generation(fresh), "precondition: the close forgot the new id's record").toBeNull();
	expect(onDisk(s, fresh), "precondition: the stroke is on disk in the new id").toEqual(["s-ink"]);
	const again = s.startOpen("A.pdf");
	await until(() => s.plugin.pdfIds.get(again.root) !== undefined);
	expect(s.plugin.pdfIds.get(again.root), "precondition: the new tab uses the new id, from disk").toBe(fresh);
	await vi.advanceTimersByTimeAsync(STEP_MS);
	hold.release();
	await settleAll(s);
	expectOldInkShown(s, again.root, fresh, oldId, oldFile, ["a-ink", "s-ink"]);
});

it("back and forward then stroke desktop: back and forward while the carry waits, then a stroke drawn before the old ink file loads; the tab shows A's ink and the stroke, on disk too, said once", async () => {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	await leaveAndComeBack(s, opening);
	await until(() => s.plugin.pdfIds.get(opening.root) === fresh);
	expect(s.plugin.pdfIds.get(opening.root), "precondition: the tab is back on the new id").toBe(fresh);
	s.pdfStore.commit(fresh, stroke("s-ink"));
	await vi.advanceTimersByTimeAsync(STEP_MS);
	hold.release();
	await settleAll(s);
	expectOldInkShown(s, opening.root, fresh, oldId, oldFile, ["a-ink", "s-ink"]);
});

it("back and forward twice desktop: back and forward while the carry waits, the old ink lands, then back and forward again; A's ink once, said once", async () => {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	await leaveAndComeBack(s, opening);
	await vi.advanceTimersByTimeAsync(UNDER_CAP_MS);
	hold.release();
	await settleAll(s);
	await leaveAndComeBack(s, opening);
	await settleAll(s);
	expectOldInkShown(s, opening.root, fresh, oldId, oldFile);
});

it("tools refused while carrying, back and forward desktop: after the tab comes back and while the carry waits, the path gives no id to the destructive tools; once the carry ends, it gives the new id", async () => {
	const s = session("desktop");
	const { hold, opening, fresh } = await openingCarryWaits(s);
	await leaveAndComeBack(s, opening);
	await until(() => s.plugin.pdfIds.get(opening.root) === fresh);
	expect(s.plugin.pdfIds.get(opening.root), "precondition: the tab is back on the new id").toBe(fresh);
	expect.soft(s.plugin.pdfIdForPath("A.pdf"), "the path gave its id to the tools while the old ink is still to come").toBeNull();
	hold.release();
	await settleAll(s);
	expect.soft(s.plugin.pdfIdForPath("A.pdf"), "the carry ended, the tools get the id").toBe(fresh);
});

it("control, reopen after the forget desktop: the tab closes while the carry waits, the close forgets the new id, and A opens again; a fresh id, A's ink carried, said once", async () => {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	closeNow(s, opening, fresh);
	await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS + 100);
	expect(s.pdfStore.generation(fresh), "precondition: the close forgot the new id's record").toBeNull();
	const again = s.startOpen("A.pdf");
	await vi.advanceTimersByTimeAsync(STEP_MS * 5);
	hold.release();
	await settleAll(s);
	const now = s.plugin.pdfIds.get(again.root) as string;
	expect(now, "precondition: the new tab is on a new id").not.toBe(oldId);
	expect(s.saved(oldId), "the old ink file is never written").toBe(oldFile);
	expect.soft(ids(s.pdfStore.strokes(now)), "the new tab shows A's ink").toEqual(["a-ink"]);
	expect.soft(shown, "said once, the carried notice").toEqual([CARRIED_NOTICE]);
});

async function secondTabDuringCarry(holdMs: number) {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	const second = s.startOpen("A.pdf");
	await until(() => s.plugin.pdfIds.get(second.root) === fresh);
	expect(s.plugin.pdfIds.get(second.root), "precondition: the second tab is on the opening's new id").toBe(fresh);
	closeNow(s, opening, fresh);
	await vi.advanceTimersByTimeAsync(holdMs);
	hold.release();
	await settleAll(s);
	expectOldInkShown(s, second.root, fresh, oldId, oldFile);
}

it("second tab, first leaves desktop: a second tab opens A while the first tab's carry waits, and the first tab closes; once the old ink file loads, the second tab shows A's ink, said once", async () => {
	await secondTabDuringCarry(UNDER_CAP_MS);
});

it("second tab, first leaves, past the wait desktop: as second tab, first leaves, with the old ink file loading on past the carry's one wait; the second tab shows A's ink, said once, no kept notice", async () => {
	await secondTabDuringCarry(PAST_CAP_MS);
});

async function twoTabsStay(holdMs: number) {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	const listings = countCarryListings(s);
	const second = s.startOpen("A.pdf");
	await until(() => s.plugin.pdfIds.get(second.root) === fresh);
	expect(s.plugin.pdfIds.get(second.root), "precondition: the second tab is on the opening's new id").toBe(fresh);
	await vi.advanceTimersByTimeAsync(holdMs);
	hold.release();
	await settleAll(s);
	expectOldInkShown(s, opening.root, fresh, oldId, oldFile);
	expect(s.plugin.pdfIds.get(second.root), "both tabs on one id").toBe(fresh);
	expect(listings(), "the second tab ran a carry pass of its own").toBe(0);
}

it("pin: two tabs stay desktop: a second tab opens A while the first tab's carry waits, both stay; A's ink once, said once, and the second tab runs no carry pass", async () => {
	await twoTabsStay(UNDER_CAP_MS);
});

it("pin: two tabs stay past the wait desktop: as two tabs stay, with the old ink file loading on past the carry's one wait; one notice, the carried one", async () => {
	await twoTabsStay(PAST_CAP_MS);
});

async function secondTabWhileNewIdLoads(holdMs: number, firstLeaves: boolean) {
	const s = session("desktop");
	const { oldId, oldFile } = await inkedAThenClosed(s);
	version(s, 1);
	const newLoad = holdLoadWhere(s, (id) => id !== oldId);
	const opening = s.startOpen("A.pdf");
	await until(() => newLoad.reached() !== null);
	const fresh = newLoad.reached();
	expect(fresh, "precondition: the opening is loading its new id's record").not.toBeNull();
	expect(s.plugin.pdfIds.get(opening.root), "precondition: the opening set its new id before that load").toBe(fresh);
	shown.length = 0;
	const second = s.startOpen("A.pdf");
	await until(() => s.plugin.pdfIds.get(second.root) === fresh);
	expect(s.plugin.pdfIds.get(second.root), "precondition: the second tab took the opening's reserved id").toBe(fresh);
	if (firstLeaves) closeNow(s, opening, fresh!);
	await vi.advanceTimersByTimeAsync(holdMs);
	newLoad.release();
	await settleAll(s);
	expectOldInkShown(s, second.root, fresh!, oldId, oldFile);
}

it("second tab while the new id loads, first leaves desktop: a second tab opens A while the first tab still loads its new id's record, and the first tab closes; the second tab shows A's ink, said once", async () => {
	await secondTabWhileNewIdLoads(UNDER_CAP_MS, true);
});

it("second tab while the new id loads, first leaves, past the wait desktop: as above, the new id's record held past the carry's one wait; the second tab shows A's ink, said once", async () => {
	await secondTabWhileNewIdLoads(PAST_CAP_MS, true);
});

it("pin: second tab while the new id loads, both stay, past the wait desktop: one notice, the carried one, A's ink once", async () => {
	await secondTabWhileNewIdLoads(PAST_CAP_MS, false);
});

it("pin: a byte-same copy opened meanwhile desktop: the tab leaves A while the carry waits, Q.pdf with A's new bytes opens, the tab comes back; Q gets its own id, no ink, no ink file", async () => {
	const s = session("desktop");
	const { hold, opening, fresh } = await openingCarryWaits(s);
	s.pdfs.set("Q.pdf", s.pdfs.get("A.pdf")!.slice());
	s.switchTo(opening, "B.pdf");
	await vi.advanceTimersByTimeAsync(STEP_MS);
	const q = s.startOpen("Q.pdf");
	await until(() => s.plugin.pdfIds.get(q.root) !== undefined);
	s.switchTo(opening, "A.pdf");
	await vi.advanceTimersByTimeAsync(UNDER_CAP_MS);
	hold.release();
	await settleAll(s);
	const qId = s.plugin.pdfIds.get(q.root) as string | undefined;
	expect(qId, "precondition: Q has an id").toBeDefined();
	expect(qId, "Q was given A's new id").not.toBe(fresh);
	expect(ids(s.pdfStore.strokes(qId!)), "Q shows ink").toEqual([]);
	expect(s.saved(qId!), "Q has an ink file").toBeNull();
});

it("pin: a leave with no stroke and no return desktop: the tab closes while the carry waits; the new id gets no ink file, nothing is said", async () => {
	const s = session("desktop");
	const { oldId, oldFile, hold, opening, fresh } = await openingCarryWaits(s);
	closeNow(s, opening, fresh);
	await vi.advanceTimersByTimeAsync(UNDER_CAP_MS);
	hold.release();
	await settleAll(s);
	expect(s.saved(fresh), "the new id got an ink file").toBeNull();
	expect(shown, "a notice for a tab that left").toEqual([]);
	expect(s.saved(oldId), "the old ink file is never written").toBe(oldFile);
});

it("pin: an unchanged inked PDF opened, closed and opened again desktop: no carry listing", async () => {
	const s = session("desktop");
	await inkedAThenClosed(s);
	const listings = countCarryListings(s);
	const first = await s.open("A.pdf");
	await s.close(first);
	await s.open("A.pdf");
	await settleAll(s);
	expect(listings(), "an unchanged PDF listed the ink folders").toBe(0);
	expect(shown, "nothing changed, nothing is said").toEqual([]);
});

it("pin: a locked old ink file desktop: A's old ink file is newer-format and A changed while closed; one open says the kept notice once, inside the carry's one wait", async () => {
	const s = session("desktop");
	const { oldId, oldFile } = await inkedAThenClosed(s);
	const locked = await lockAsNewer(s, oldId, oldFile);
	version(s, 1);
	shown.length = 0;
	const before = identified(s, "A.pdf");
	const opening = s.startOpen("A.pdf");
	await until(() => identified(s, "A.pdf") > before, SETTLE_CAP_MS - 1);
	expect(identified(s, "A.pdf"), "the open ended inside the carry's one wait").toBeGreaterThan(before);
	expect(shown, "said once, the kept notice").toEqual([KEPT_NOTICE]);
	const now = s.plugin.pdfIds.get(opening.root) as string;
	expect(ids(s.pdfStore.strokes(now)), "nothing carried").toEqual([]);
	expect(s.saved(oldId), "the old ink file is never written").toBe(locked);
});

it("pin: a PDF no ink file claims, left and opened again mid-pass desktop: B opens for the first time, the tab goes to A and back during B's carry listing; B's carry lists once in all, nothing is said", async () => {
	const s = session("desktop");
	const { oldId } = await inkedAThenClosed(s);
	const listings = countCarryListings(s);
	const listing = holdCarryListing(s);
	const aLoad = s.holdLoad(oldId);
	const other = s.startOpen("A.pdf");
	await until(() => aLoad.reached());
	expect(aLoad.reached(), "precondition: another tab loads A's ink file, held").toBe(true);
	const tab = s.startOpen("B.pdf");
	await until(() => listing.reached());
	expect(listing.reached(), "precondition: B's open is in its carry listing").toBe(true);
	const bId = s.plugin.pdfIds.get(tab.root) as string | undefined;
	expect(bId, "precondition: B's open chose its id").toBeDefined();
	s.switchTo(tab, "A.pdf");
	await vi.advanceTimersByTimeAsync(STEP_MS);
	s.switchTo(tab, "B.pdf");
	await until(() => s.plugin.pdfIds.get(tab.root) === bId);
	expect(s.plugin.pdfIds.get(tab.root), "precondition: the tab is back on B's id before the leave forgot it").toBe(bId);
	listing.release();
	await vi.advanceTimersByTimeAsync(STEP_MS * 10);
	aLoad.release();
	await settleAll(s);
	expect(listings(), "the return listed the ink folders again").toBe(1);
	expect(shown, "a notice for a PDF no ink file claims").toEqual([]);
	expect(s.plugin.pdfIds.get(other.root), "precondition: the other tab is on A's own id").toBe(oldId);
});
