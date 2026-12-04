// Fix ink de-sync: the ink-loss roads of row P1 after 1.5.3, each a cell on the plugin's fork host, with its control.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transformSync } from "esbuild";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import HandwritingPlugin from "../main";
import { PageStore } from "./PageStore";
import { PDF_COORD_SPACE, PdfInkStore } from "../pdf/PdfInkStore";
import { InlineInkStore } from "../inline/InlineInkStore";
import { emptyPage, PageData, parsePage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { ListingAdapter, lookups, pageText, pdfIdOf, rowFor, runFind, stroke } from "../../test/recover/findHarness";
import { ReplaceDisk, requireReplace, rig } from "../../test/recover/replaceHarness";
import { takeBack } from "../pdf/PdfTakeBack";
import { readsAsDeleted, rowLine, showsTime } from "../recover/FindInk";
import { applyForkDecision, forkHostFor, resetForks, scanForForks, type ForkHost, type ForkHostSources } from "./ForkResolution";

const F = ".handwriting";
const T = `${F}/trash`;
const NOTE = "note.md";
const NOTE2 = "other.md";
const NOTE_ID = "p1";
const OTHER_ID = "p2";
const LIVE = `${F}/${NOTE_ID}.json`;
const COPY = `${F}/${NOTE_ID}.conflict-1701.json`;
const OTHER_LIVE = `${F}/${OTHER_ID}.json`;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	resetForks();
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	resetForks();
});

/** The fork host the resolve-ink-fork command builds, sliced out of RegisterCommands.ts and run with `self` for the plugin, with the sources it was built from. */
function pluginHost(self: unknown, ink: InlineInkStore): { host: ForkHost; sources: ForkHostSources } {
	const from = "const host: ForkHost = forkHostFor({";
	const to = "// Every folder a page can be served from";
	const source = commandsSource.replace(/\r\n/g, "\n");
	expect(source.split(from), "the fork host is built once in RegisterCommands.ts").toHaveLength(2);
	const at = source.indexOf(from);
	const end = source.indexOf(to, at);
	expect(end, "the fork host's sources end where the folder scan starts").toBeGreaterThan(at);
	const js = transformSync(`${source.slice(at, end)}\nreturn host;`, { loader: "ts" }).code;
	let sources: ForkHostSources | null = null;
	const build = (src: ForkHostSources): ForkHost => forkHostFor((sources = src));
	const host = new Function("self", "forkHostFor", "inlineInk", "inkExternallyReloaded", "slidesDeckHolds", js.replace(/\bthis\b/g, "self"))(
		self,
		build,
		ink,
		() => {},
		() => false,
	) as ForkHost;
	expect(sources, "the fork host was built from its sources").not.toBeNull();
	return { host, sources: sources! };
}

/** The stroke ids a page file's text holds. */
function strokeIdsOf(text: string): string[] {
	try {
		const raw = JSON.parse(text) as { strokes?: { id?: unknown }[] };
		return (raw?.strokes ?? []).map((x) => String(x.id));
	} catch {
		return ["<not a page>"];
	}
}

/** The stroke ids of the file at `path`, none when there is no file. */
function idsIn(d: ListingAdapter, path: string): string[] {
	const text = d.files.get(path);
	return text === undefined ? [] : strokeIdsOf(text);
}

/** Every file on the disk whose page holds a stroke with this id. */
function filesHolding(d: ListingAdapter, strokeId: string): string[] {
	const out: string[] = [];
	for (const [path, text] of d.files) if (strokeIdsOf(text).includes(strokeId)) out.push(path);
	return out.sort();
}

/** A note stroke: no PDF page number. */
function noteStroke(id: string, x = 10): InkStroke {
	const s = stroke(id, x);
	delete s.page;
	return s;
}

/** A note page of the id with one stroke per name. */
function notePage(names: string[], id = NOTE_ID): string {
	const p: PageData = emptyPage(id);
	p.surface = "inline";
	p.strokes = names.map((n, i) => noteStroke(n, 10 + 5 * i));
	return serializePage(p);
}

/**
 * Notes over a real page store and inline ink store, with the plugin's fork host. `ids` is each note's page id on
 * file (null: none yet); a claim answers `claimAnswer` when given, as a note whose file already had an id.
 * The disk holds the live page (l1) and a kept copy of it (k1) for the conflicts window to list.
 */
function session(ids: Record<string, string | null>, claimAnswer?: string) {
	const disk = new ListingAdapter();
	disk.dirs.add(F);
	disk.dirs.add(T);
	disk.externalWrite(LIVE, notePage(["l1"]));
	disk.externalWrite(COPY, notePage(["k1"]));
	const store = new PageStore({ vault: { adapter: disk } });
	const ink = new InlineInkStore();
	ink.attachHost({
		readPageId: (p: string) => ids[p] ?? null,
		claimId: async (p: string, proposed: string) => {
			const pageId = claimAnswer ?? proposed;
			ids[p] = pageId;
			return { pageId };
		},
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, p: PageData) => store.schedule(id, p),
		scheduleSidecarNow: (id: string, p: PageData) => store.saveNow(id, p),
		prepareExternalAdoption: (id: string, outgoing: PageData) => store.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared: never) => store.acceptExternalAdoption(prepared),
		// As the plugin wires them (PluginOnload.ts): a reopen asks whether the file changed.
		sidecarChanged: (pageId: string) => store.externallyChanged(pageId),
		hasQueuedWrite: (pageId: string) => store.hasQueuedWrite(pageId),
		notify: () => {},
	} as never);
	const self = {
		app: { vault: { adapter: disk, getFileByPath: () => null } },
		store,
		installId: () => "this-device",
		notePathFor: (pageId: string) => Object.keys(ids).find((p) => ids[p] === pageId) ?? null,
		pdfStore: new PdfInkStore(),
		pdfInk: new Map(),
		pdfIds: new Map(),
	};
	const shown = (path: string): string[] => ink.strokes(path).map((x) => x.id);
	return { disk, store, ink, ...pluginHost(self, ink), shown };
}
type Session = ReturnType<typeof session>;

/** The kept copy as the conflicts window lists it. */
async function listed(s: Session) {
	const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === COPY);
	expect(rec, "precondition: the window lists the kept copy").toMatchObject({ pageId: NOTE_ID, outgoingPath: LIVE, kept: true });
	return rec!;
}

/** The next page store load, once armed, reads its file and then waits for `release` before it answers. */
function holdNextLoad(store: PageStore) {
	const load = store.load.bind(store);
	let armed = false;
	const state = { entered: false, read: false };
	let release: () => void = () => {};
	const held = new Promise<void>((done) => (release = done));
	vi.spyOn(store, "load").mockImplementation(async (...args: Parameters<PageStore["load"]>) => {
		const hold = armed;
		armed = false;
		if (hold) state.entered = true;
		const page = await load(...args);
		if (hold) state.read = true;
		if (hold) await held;
		return page;
	});
	return { arm: () => (armed = true), state, release: () => release() };
}

/** Pending promise steps run, a bounded number of turns, until `done` says so. */
async function until(done: () => boolean): Promise<void> {
	for (let i = 0; i < 200 && !done(); i++) await vi.advanceTimersByTimeAsync(0);
}

/** Saves and timers run to their end. */
async function drain(): Promise<void> {
	await vi.advanceTimersByTimeAsync(800);
	for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(0);
}

/** Counts the page store's copies; `land` runs once, after the `nth` read of `live` that follows the first copy, before that read answers. */
function landAfterFixRead(disk: ListingAdapter, store: PageStore, live: string, nth: number, land: (text: string) => Promise<void>) {
	const state = { copies: 0, reads: 0, landed: false };
	const preserve = store.preserve.bind(store);
	vi.spyOn(store, "preserve").mockImplementation(async (pid: string) => {
		const kept = await preserve(pid);
		state.copies++;
		return kept;
	});
	const read = disk.read.bind(disk);
	vi.spyOn(disk, "read").mockImplementation(async (path: string) => {
		const text = await read(path);
		if (state.copies > 0 && !state.landed && path === live && ++state.reads === nth) {
			state.landed = true;
			await land(text);
		}
		return text;
	});
	return state;
}

const PDF = "Paper.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");

/** The plugin over a real page store and PDF store, with one pane open on the PDF (as ForkLateInkRoute.test.ts). */
function pdfSession() {
	const disk = new ListingAdapter();
	disk.dirs.add(F);
	disk.dirs.add(T);
	const store = new PageStore({ vault: { adapter: disk } });
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id, options) => store.load(id, options),
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const leaves: { view: { file: { path: string }; containerEl: HTMLElement } }[] = [];
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: {
			workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) },
			vault: {
				adapter: disk,
				readBinary: async (file: { path: string }) => (file.path === PDF ? BYTES.slice().buffer : null),
				getFileByPath: (path: string) => (path === PDF ? { path, extension: "pdf" } : null),
			},
			loadLocalStorage: () => null,
		},
		store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
		pdfCalibration: false, settings: { inkPdfColorMode: "auto", partDoneFollows: {} },
		pageIdWatchReady: false, pendingRecycle: new Set(), declaimTimers: new Map(), pageIds: { idsOf: () => [], owner: () => undefined },
	});
	plugin.notePathFor = () => null;
	plugin.installId = () => "this-device";
	const ink = new InlineInkStore();
	const pane = { refreshes: 0, forgets: 0 };
	async function open(): Promise<HTMLElement> {
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() { pane.refreshes++; }, refreshStrip() {}, forgetHistory() { pane.forgets++; }, idle: true };
		const leaf = { view: { file: { path: PDF }, containerEl: root } };
		leaves.push(leaf);
		plugin.pdfFiles.set(root, PDF);
		plugin.pdfInk.set(root, controller as never);
		await (plugin as unknown as { resolvePdfId(leaf: unknown, root: HTMLElement, controller: unknown): Promise<void> }).resolvePdfId(leaf, root, controller);
		await pdfStore.settle();
		return root;
	}
	return { disk, store, pdfStore, plugin, open, ink, pane, host: pluginHost(plugin, ink).host };
}

describe("P1 1.1 (F1): another device's strokes reach the page's file after the fix reads it", () => {
	it("note open: the other device's save lands after the fix's read of the live file and is taken into the note: its stroke and the copy's each in a file", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		const preserve = s.store.preserve.bind(s.store);
		let copies = 0;
		vi.spyOn(s.store, "preserve").mockImplementation(async (pid: string) => {
			const kept = await preserve(pid);
			copies++;
			return kept;
		});
		const read = s.disk.read.bind(s.disk);
		let landed = false;
		let fixRead: string[] = [];
		let shownAfterTakeUp: string[] = [];
		let asked: number[] = [];
		vi.spyOn(s.disk, "read").mockImplementation(async (path: string) => {
			const text = await read(path);
			if (copies > 0 && !landed && path === LIVE) {
				// The fix's read of the live file has its bytes; the other device's save lands now and the live-reload read takes it in.
				landed = true;
				fixRead = strokeIdsOf(text);
				const before = s.store.scheduled.get(NOTE_ID) ?? 0;
				s.disk.externalWrite(LIVE, notePage(["l1", "ext"]));
				await s.ink.reloadExternal(NOTE);
				shownAfterTakeUp = s.shown(NOTE);
				asked = [before, s.store.scheduled.get(NOTE_ID) ?? 0];
			}
			return text;
		});
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		const facts = { out, fixRead, shownAfterTakeUp, asked, noteNow: s.shown(NOTE), live: idsIn(s.disk, LIVE), ext: filesHolding(s.disk, "ext"), k1: filesHolding(s.disk, "k1") };
		console.debug(`[facts] 1.1 ${JSON.stringify(facts)}`);
		expect(copies, "precondition: the fix made its copy").toBe(1);
		expect(landed, "precondition: the fix read the live file after its copy").toBe(true);
		expect(fixRead, "precondition: the fix's read had the file before the other device's save").toEqual(["l1"]);
		expect(shownAfterTakeUp, "precondition: the open note took the other device's stroke").toEqual(["l1", "ext"]);
		expect(asked[1], "precondition: the take-up asked no save").toBe(asked[0]);
		expect(filesHolding(s.disk, "ext"), "the other device's stroke is in a file").not.toEqual([]);
		expect(filesHolding(s.disk, "k1"), "the copy's ink is in a file").not.toEqual([]);
		if (out.kind === "refused") expect(out, "a refusal ends as every refusal does today").toMatchObject({ wrote: false, stillListed: true });
	});

	it("control: nothing lands after the read: the copy's page is in the note and its file, the live page kept in a copy", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		expect(out, "written").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(s.shown(NOTE), "the note shows the copy's page").toEqual(["k1"]);
		expect(idsIn(s.disk, LIVE), "the page's file holds the copy's page").toEqual(["k1"]);
		expect(filesHolding(s.disk, "l1"), "the live page is kept in a copy").not.toEqual([]);
	});

	it("a store that cannot mark the page's file: the fix is refused, nothing written, the pair still listed", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		await s.ink.ensureLoaded(NOTE);
		const st = s.store;
		const copies: string[] = [];
		const host = forkHostFor({
			...s.sources,
			store: { saveNow: (id, p) => st.saveNow(id, p), preserve: (id) => (copies.push(id), st.preserve(id)), resolvePath: (id) => st.resolvePath(id), scheduled: st.scheduled },
		});
		const rec = await listed(s);
		const liveBefore = s.disk.files.get(LIVE);
		const out = await applyForkDecision(host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		expect(copies, "refused before the copy: no copy asked of the store").toEqual([]);
		expect(filesHolding(s.disk, "l1"), "no copy of the live page was made").toEqual([LIVE]);
		expect(s.disk.files.get(LIVE), "the fix wrote nothing to the page's file").toBe(liveBefore);
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(s.shown(NOTE), "the note still shows the live page").toEqual(["l1"]);
	});

	it("control: a stroke drawn and not yet saved when the fix starts: written, the stroke drawn kept in a copy", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		s.ink.commit(NOTE, noteStroke("drawn", 40));
		const queued = s.store.hasQueuedWrite(NOTE_ID);
		const liveAtStart = idsIn(s.disk, LIVE);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.1-queued ${JSON.stringify({ queued, liveAtStart, out, noteNow: s.shown(NOTE), live: idsIn(s.disk, LIVE), drawn: filesHolding(s.disk, "drawn") })}`);
		expect(queued, "precondition: the stroke drawn waits in a queued save when the fix starts").toBe(true);
		expect(liveAtStart, "precondition: the page's file does not hold the stroke drawn yet").toEqual(["l1"]);
		expect(out, "written").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(s.shown(NOTE), "the note shows the copy's page").toEqual(["k1"]);
		expect(idsIn(s.disk, LIVE), "the page's file holds the copy's page").toEqual(["k1"]);
		expect(filesHolding(s.disk, "drawn").filter((p) => p !== LIVE), "the stroke drawn is kept in a copy").not.toEqual([]);
	});
});

describe("P1 1.2 (road 1): a stroke drawn on a note while its page id claim still reads the ink file", () => {
	it("the claim finds an id already on the note and reads its ink file; a fix meanwhile writes nothing, and the stroke drawn stays and reaches a file", async () => {
		const s = session({ [NOTE]: null }, NOTE_ID);
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		const hold = holdNextLoad(s.store);
		hold.arm();
		s.ink.commit(NOTE, noteStroke("drawn", 40));
		await until(() => hold.state.entered);
		const note = s.ink.byPath.get(NOTE);
		const claiming = note?.claimInFlight ?? null;
		const at = { entered: hold.state.entered, claiming: claiming !== null, pageId: note?.pageId ?? null, found: s.ink.pathForPageId(NOTE_ID), shown: s.shown(NOTE) };
		const liveBefore = s.disk.files.get(LIVE);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		const liveAtFix = s.disk.files.get(LIVE);
		const shownAtFix = s.shown(NOTE);
		hold.release();
		await claiming?.catch(() => undefined);
		await drain();
		await s.store.flush();
		const facts = { at, out, wroteAtFix: liveAtFix !== liveBefore, shownAtFix, noteNow: s.shown(NOTE), live: idsIn(s.disk, LIVE), drawn: filesHolding(s.disk, "drawn"), k1: filesHolding(s.disk, "k1") };
		console.debug(`[facts] 1.2 ${JSON.stringify(facts)}`);
		expect(at.entered, "precondition: the claim's read of the ink file is out").toBe(true);
		expect(at.claiming, "precondition: the claim is in flight").toBe(true);
		expect(at.pageId, "precondition: the claim gave the note its page id before the read").toBe(NOTE_ID);
		expect(at.found, "precondition: the fix finds the note by the page id").toBe(NOTE);
		expect(at.shown, "precondition: the note shows the stroke drawn").toEqual(["drawn"]);
		expect(shownAtFix, "the stroke drawn is not swapped out by the fix").toContain("drawn");
		expect(liveAtFix, "the fix wrote nothing to the page's file while the read was out").toBe(liveBefore);
		// B1.2-b: a fix that reads back as done is not undone by the claim's follow-up save.
		if (out.kind === "applied") expect(idsIn(s.disk, LIVE), "the live file still holds the chosen revision once the claim is over").toContain("k1");
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(s.shown(NOTE), "the note still shows the stroke drawn").toContain("drawn");
		expect(filesHolding(s.disk, "drawn"), "the stroke drawn is in a file").not.toEqual([]);
		expect(filesHolding(s.disk, "k1"), "the copy's ink is in a file").not.toEqual([]);
	});

	it("control: the claim's read has ended when the fix lands: written, the stroke drawn kept in a copy", async () => {
		const s = session({ [NOTE]: null }, NOTE_ID);
		await s.ink.ensureLoaded(NOTE);
		s.ink.commit(NOTE, noteStroke("drawn", 40));
		await drain();
		await s.store.flush();
		expect(idsIn(s.disk, LIVE), "precondition: the claim's save holds the stroke drawn").toContain("drawn");
		const rec = await listed(s);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		expect(out, "written").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(s.shown(NOTE), "the note shows the copy's page").toEqual(["k1"]);
		expect(filesHolding(s.disk, "drawn"), "the stroke drawn is kept in a copy").not.toEqual([]);
	});
});

describe("P1 1.3 (road 2): a fix on a page that a damage-locked note holds", () => {
	/** Reads of `path` throw until `left` runs out, as a file the system still holds. */
	function failReads(s: Session, path: string, left: number): void {
		const read = s.disk.read.bind(s.disk);
		vi.spyOn(s.disk, "read").mockImplementation(async (p: string) => {
			if (p === path && left > 0) {
				left--;
				throw new Error(`EBUSY ${p}`);
			}
			return read(p);
		});
	}

	it("the note's ink file read threw at open, so the note is locked, and a stroke is drawn under the lock: a fix writes nothing", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		failReads(s, LIVE, 1);
		await s.ink.ensureLoaded(NOTE);
		s.ink.commit(NOTE, noteStroke("drawn", 40));
		const at = { locked: s.ink.isDamagedLocked(NOTE), load: s.ink.byPath.get(NOTE)?.load, shown: s.shown(NOTE), drawn: filesHolding(s.disk, "drawn") };
		const rec = await listed(s);
		const liveBefore = s.disk.files.get(LIVE);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		const liveAtFix = s.disk.files.get(LIVE);
		await drain();
		await s.store.flush();
		const facts = { at, out, wroteAtFix: liveAtFix !== liveBefore, liveAtFix: liveAtFix === undefined ? null : strokeIdsOf(liveAtFix), noteNow: s.shown(NOTE), lockedNow: s.ink.isDamagedLocked(NOTE), live: idsIn(s.disk, LIVE), drawn: filesHolding(s.disk, "drawn"), k1: filesHolding(s.disk, "k1") };
		console.debug(`[facts] 1.3 ${JSON.stringify(facts)}`);
		expect(at.locked, "precondition: the note is damage-locked").toBe(true);
		expect(at.shown, "precondition: the note shows the stroke drawn under the lock").toEqual(["drawn"]);
		expect(at.drawn, "precondition: the stroke drawn under the lock is in no file").toEqual([]);
		expect(liveAtFix, "the fix wrote nothing to the page's file").toBe(liveBefore);
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(s.shown(NOTE), "the note still shows the stroke drawn").toContain("drawn");
		expect(filesHolding(s.disk, "k1"), "the copy's ink is in a file").not.toEqual([]);
	});

	it("control: the damage-locked note holds another page: the fix of this page writes", async () => {
		const s = session({ [NOTE]: NOTE_ID, [NOTE2]: OTHER_ID });
		s.disk.externalWrite(OTHER_LIVE, notePage(["o1"], OTHER_ID));
		failReads(s, OTHER_LIVE, 1);
		await s.ink.ensureLoaded(NOTE);
		await s.ink.ensureLoaded(NOTE2);
		s.ink.commit(NOTE2, noteStroke("drawn", 40));
		expect(s.ink.isDamagedLocked(NOTE2), "precondition: the other note is damage-locked").toBe(true);
		expect(s.ink.isDamagedLocked(NOTE), "precondition: this page's note is not").toBe(false);
		const rec = await listed(s);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		expect(out, "written").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(s.shown(NOTE), "the note shows the copy's page").toEqual(["k1"]);
		expect(idsIn(s.disk, LIVE), "the page's file holds the copy's page").toEqual(["k1"]);
		expect(s.shown(NOTE2), "the other note still shows its stroke drawn").toContain("drawn");
	});
});

describe("P1 1.4 (road 3, trace): two notes on one page id, the second still loading, when a fix lands", () => {
	it("a stroke drawn on the second note while its ink file is read, then a fix: the stroke drawn reaches a file", async () => {
		const s = session({ [NOTE]: NOTE_ID, [NOTE2]: NOTE_ID });
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		const hold = holdNextLoad(s.store);
		hold.arm();
		const loading = s.ink.ensureLoaded(NOTE2);
		await until(() => hold.state.entered);
		s.ink.commit(NOTE2, noteStroke("drawnB", 40));
		const second = s.ink.byPath.get(NOTE2);
		const at = { entered: hold.state.entered, found: s.ink.pathForPageId(NOTE_ID), secondLoad: second?.load ?? null, shownSecond: s.shown(NOTE2) };
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		const liveAtFix = idsIn(s.disk, LIVE);
		const firstAtFix = s.shown(NOTE);
		hold.release();
		await loading;
		await drain();
		await s.store.flush();
		const locks = (path: string) => {
			const r = s.ink.byPath.get(path);
			return { load: r?.load ?? null, damaged: r?.damagedLocked ?? null, duplicate: r?.duplicateLocked ?? null };
		};
		const facts = {
			at, out, liveAtFix, firstAtFix,
			first: s.shown(NOTE), second: s.shown(NOTE2), firstLocks: locks(NOTE), secondLocks: locks(NOTE2),
			live: idsIn(s.disk, LIVE), drawnB: filesHolding(s.disk, "drawnB"), k1: filesHolding(s.disk, "k1"), l1: filesHolding(s.disk, "l1"),
		};
		console.debug(`[facts] 1.4 ${JSON.stringify(facts)}`);
		expect(at.entered, "precondition: the second note's ink file read is out").toBe(true);
		expect(at.found, "precondition: the fix's lookup answers the first note").toBe(NOTE);
		expect(at.secondLoad, "precondition: the second note is still loading").toBe("loading");
		expect(at.shownSecond, "precondition: the second note shows the stroke drawn").toEqual(["drawnB"]);
		expect(filesHolding(s.disk, "drawnB"), "the stroke drawn on the second note is in a file").not.toEqual([]);
		expect(filesHolding(s.disk, "k1"), "the copy's ink is in a file").not.toEqual([]);
		// B1.4-b: a fix that reads back as done is not undone by the second note's first save.
		if (out.kind === "applied") expect(idsIn(s.disk, LIVE), "the live file holds the chosen revision after the second note's first save").toContain("k1");
	});

	it("control (B1.4-d): the first note on the id has its page id but has not read its file (load \"no\"): refused, nothing written", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		await s.ink.ensureLoaded(NOTE);
		const note = s.ink.byPath.get(NOTE);
		// The state scheduleLoaded leaves (InlineInkStorePersist.ts :1404-:1405), set by hand.
		if (note) {
			note.load = "no";
			note.basePage = null;
		}
		const rec = await listed(s);
		const liveBefore = s.disk.files.get(LIVE);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		expect(note?.pageId, "precondition: the note has the page id").toBe(NOTE_ID);
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(s.disk.files.get(LIVE), "the page's file byte-same").toBe(liveBefore);
	});
});

/** Reads of `path` throw until `left` runs out, as a file the system still holds. */
function throwReads(disk: ListingAdapter, path: string, left: number): void {
	const read = disk.read.bind(disk);
	vi.spyOn(disk, "read").mockImplementation(async (p: string) => {
		if (p === path && left > 0) {
			left--;
			throw new Error(`EBUSY ${p}`);
		}
		return read(p);
	});
}

/** The kept copy's page, as the window hands it to the restore. */
function copyPage(): PageData {
	return parsePage(notePage(["k1"]), NOTE_ID).data;
}

describe("P1 1.1 (F1), B1.1-b/c: the other take-up routes inside the window", () => {
	it("reopen (B1.1-b route 2): the note, opened earlier, is opened again after the fix's read and takes the other device's save up: its stroke is in a file", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		let shown: string[] = [];
		let asked: number[] = [];
		const st = landAfterFixRead(s.disk, s.store, LIVE, 1, async () => {
			const before = s.store.scheduled.get(NOTE_ID) ?? 0;
			s.disk.externalWrite(LIVE, notePage(["l1", "ext"]));
			await s.ink.ensureLoaded(NOTE);
			shown = s.shown(NOTE);
			asked = [before, s.store.scheduled.get(NOTE_ID) ?? 0];
		});
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.1-reopen ${JSON.stringify({ out, st, shown, asked, noteNow: s.shown(NOTE), live: idsIn(s.disk, LIVE), ext: filesHolding(s.disk, "ext") })}`);
		expect(st.landed, "precondition: the save landed after the fix's read").toBe(true);
		expect(shown, "precondition: the reopened note took the other device's stroke").toEqual(["l1", "ext"]);
		expect(asked[1], "precondition: the take-up asked no save").toBe(asked[0]);
		expect(filesHolding(s.disk, "ext"), "the other device's stroke is in a file").not.toEqual([]);
		if (out.kind === "refused") expect(out, "a refusal ends as every refusal does today").toMatchObject({ wrote: false, stillListed: true });
	});

	it("first open (B1.1-b route 3): the note, not open when the fix starts, opens for the first time after the fix's read and reads the other device's save: its stroke is in a file", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		const rec = await listed(s);
		const openAtStart = s.ink.byPath.has(NOTE);
		let shown: string[] = [];
		const st = landAfterFixRead(s.disk, s.store, LIVE, 1, async () => {
			s.disk.externalWrite(LIVE, notePage(["l1", "ext"]));
			await s.ink.ensureLoaded(NOTE);
			shown = s.shown(NOTE);
		});
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.1-firstopen ${JSON.stringify({ out, st, openAtStart, shown, noteNow: s.shown(NOTE), live: idsIn(s.disk, LIVE), ext: filesHolding(s.disk, "ext") })}`);
		expect(openAtStart, "precondition: the note had no record when the fix started").toBe(false);
		expect(st.landed, "precondition: the save landed after the fix's read").toBe(true);
		expect(shown, "precondition: the note opened on the other device's stroke").toEqual(["l1", "ext"]);
		expect(filesHolding(s.disk, "ext"), "the other device's stroke is in a file").not.toEqual([]);
		if (out.kind === "refused") expect(out, "a refusal ends as every refusal does today").toMatchObject({ wrote: false, stillListed: true });
	});

	it("no record (B1.1-c): the note has no record when the fix asks it; its first open ends after that ask, before the fix writes the file: the other device's stroke is in a file", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		const rec = await listed(s);
		const restoreRevision = s.ink.restoreRevision.bind(s.ink);
		let answered: string | null | undefined;
		let shown: string[] = [];
		vi.spyOn(s.ink, "restoreRevision").mockImplementation(async (pageId: string, page: PageData) => {
			answered = await restoreRevision(pageId, page);
			// The other device's save lands and the note's first open reads it, before the fix goes on to write.
			s.disk.externalWrite(LIVE, notePage(["l1", "ext"]));
			await s.ink.ensureLoaded(NOTE);
			shown = s.shown(NOTE);
			return answered;
		});
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.1-norecord ${JSON.stringify({ out, answered, shown, noteNow: s.shown(NOTE), live: idsIn(s.disk, LIVE), ext: filesHolding(s.disk, "ext") })}`);
		expect(answered, "precondition: no note held the page when the fix asked").toBeNull();
		expect(shown, "precondition: the note opened on the other device's stroke").toEqual(["l1", "ext"]);
		expect(filesHolding(s.disk, "ext"), "the other device's stroke is in a file").not.toEqual([]);
		if (out.kind === "refused") expect(out, "a refusal ends as every refusal does today").toMatchObject({ wrote: false, stillListed: true });
	});

	it("PDF (B1.1-b route 4): the pane's live reload takes another device's save up after the fix's read of the ink file: its stroke is in a file", async () => {
		const s = pdfSession();
		const id = await pdfIdOf(BYTES);
		const live = `${F}/${id}.json`;
		const copy = `${F}/${id}.conflict-1701.json`;
		const claim = { surface: "pdf" as const, coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] };
		s.disk.externalWrite(live, pageText(id, ["l1"], claim));
		s.disk.externalWrite(copy, pageText(id, ["k1"], claim));
		await s.open();
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === copy);
		expect(rec, "precondition: the window lists the kept copy").toMatchObject({ pageId: id, outgoingPath: live, kept: true });
		let fixRead: string[] = [];
		let shown: string[] = [];
		let reloaded = false;
		// The PDF's claim is read first (ForkResolution.ts :286-:288), so the fix's read of the ink file is the second.
		const st = landAfterFixRead(s.disk, s.store, live, 2, async (text) => {
			fixRead = strokeIdsOf(text);
			s.disk.externalWrite(live, pageText(id, ["l1", "ext"], claim));
			reloaded = await s.pdfStore.reloadExternal(id);
			shown = s.pdfStore.strokes(id).map((x) => x.id);
		});
		const out = await applyForkDecision(s.host, rec!, "take-theirs");
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.1-pdf ${JSON.stringify({ out, st, fixRead, reloaded, shown, paneNow: s.pdfStore.strokes(id).map((x) => x.id), live: idsIn(s.disk, live), ext: filesHolding(s.disk, "ext") })}`);
		expect(st.landed, "precondition: the save landed after the fix's read").toBe(true);
		expect(fixRead, "precondition: the fix's read had the file before the other device's save").toEqual(["l1"]);
		expect(shown, "precondition: the pane took the other device's stroke").toEqual(["l1", "ext"]);
		expect(filesHolding(s.disk, "ext"), "the other device's stroke is in a file").not.toEqual([]);
		if (out.kind === "refused") expect(out, "a refusal ends as every refusal does today").toMatchObject({ wrote: false, stillListed: true });
	});

	it("PDF, take-up inside the wait before the PDF store takes the page: refused, nothing handed over, the store keeps the other device's stroke", async () => {
		const s = pdfSession();
		const id = await pdfIdOf(BYTES);
		const live = `${F}/${id}.json`;
		const copy = `${F}/${id}.conflict-1701.json`;
		const claim = { surface: "pdf" as const, coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF] };
		s.disk.externalWrite(live, pageText(id, ["l1"], claim));
		s.disk.externalWrite(copy, pageText(id, ["k1"], claim));
		await s.open();
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === copy);
		expect(rec, "precondition: the window lists the kept copy").toMatchObject({ pageId: id, outgoingPath: live, kept: true });
		const paneAtStart = { ...s.pane };
		let shown: string[] = [];
		let reloaded = false;
		const restoreNote = s.ink.restoreRevision.bind(s.ink);
		// The note store answers the PDF's id after its wait; the other device's save is taken up inside that wait.
		vi.spyOn(s.ink, "restoreRevision").mockImplementation(async (pid: string, page: PageData) => {
			const path = await restoreNote(pid, page);
			s.disk.externalWrite(live, pageText(id, ["l1", "ext"], claim));
			reloaded = await s.pdfStore.reloadExternal(id);
			shown = s.pdfStore.strokes(id).map((x) => x.id);
			return path;
		});
		const out = await applyForkDecision(s.host, rec!, "take-theirs");
		await drain();
		await s.store.flush();
		const said = vi.mocked(console.error).mock.calls.map((c) => c.map(String).join(" "));
		const paneMoves = [s.pane.refreshes - paneAtStart.refreshes, s.pane.forgets - paneAtStart.forgets];
		console.debug(`[facts] 1.1-pdf-wait ${JSON.stringify({ out, reloaded, shown, storeNow: s.pdfStore.strokes(id).map((x) => x.id), paneMoves, live: idsIn(s.disk, live), l1: filesHolding(s.disk, "l1"), said })}`);
		expect(reloaded, "precondition: the pane's live reload took the save up inside the wait").toBe(true);
		expect(shown, "precondition: the PDF store took the other device's stroke").toEqual(["l1", "ext"]);
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(s.pdfStore.strokes(id).map((x) => x.id), "the PDF store still holds the other device's stroke: nothing handed over").toEqual(["l1", "ext"]);
		expect(paneMoves, "no pane refreshed, no undo steps dropped").toEqual([0, 0]);
		expect(idsIn(s.disk, live), "the page's file holds the other device's save").toEqual(["l1", "ext"]);
		expect(filesHolding(s.disk, "l1").filter((p) => p !== live), "the live page is kept in a copy").not.toEqual([]);
		expect(said.some((t) => t.includes("the page's file was read again after its copy")), "refused in the words of the ask after the copy").toBe(true);
	});
});

describe("P1 1.2 (road 1), B1.2-c/d and B1.4-a: the rest of the claim's window", () => {
	it("the claim has ended but its follow-up save has not run (B1.2-c): the fix's ask in that tick refuses, and the stroke drawn stays and reaches a file", async () => {
		const s = session({ [NOTE]: null }, NOTE_ID);
		await s.ink.ensureLoaded(NOTE);
		const hold = holdNextLoad(s.store);
		hold.arm();
		s.ink.commit(NOTE, noteStroke("drawn", 40));
		await until(() => hold.state.entered);
		const note = s.ink.byPath.get(NOTE);
		hold.release();
		let gap = false;
		let shownAtGap: string[] = [];
		let shownAfterAsk: string[] = [];
		let asking: Promise<{ ok?: boolean; refused?: string }> | null = null;
		for (let i = 0; i < 400 && !gap && note; i++) {
			await Promise.resolve();
			if (note.claimInFlight === null && note.claimFollowUpArmed) {
				gap = true;
				shownAtGap = s.shown(NOTE);
				asking = s.sources.restoreOpen!(NOTE_ID, copyPage()).then((ok) => ({ ok }), (err: unknown) => ({ refused: String(err) }));
				shownAfterAsk = s.shown(NOTE);
			}
		}
		const answer = asking ? await asking : null;
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.2-gap ${JSON.stringify({ gap, shownAtGap, shownAfterAsk, answer, noteNow: s.shown(NOTE), live: idsIn(s.disk, LIVE), drawn: filesHolding(s.disk, "drawn") })}`);
		expect(gap, "precondition: the claim ended with its follow-up still armed").toBe(true);
		expect(shownAtGap, "precondition: the note shows the stroke drawn").toContain("drawn");
		expect(shownAfterAsk, "the stroke drawn is not swapped out by the fix").toContain("drawn");
		expect(answer?.refused, "the fix's ask refuses").toBeDefined();
		expect(filesHolding(s.disk, "drawn"), "the stroke drawn is in a file").not.toEqual([]);
	});

	it("Replace's claim, claimNoteId (B1.2-d): a stroke drawn while its read is out; a fix meanwhile writes nothing, and the stroke drawn stays and reaches a file", async () => {
		const s = session({ [NOTE]: null }, NOTE_ID);
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		const hold = holdNextLoad(s.store);
		hold.arm();
		const claiming = s.ink.claimNoteId(NOTE);
		await until(() => hold.state.entered);
		s.ink.commit(NOTE, noteStroke("drawn", 40));
		const at = { entered: hold.state.entered, pageId: s.ink.byPath.get(NOTE)?.pageId ?? null, shown: s.shown(NOTE) };
		const liveBefore = s.disk.files.get(LIVE);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		const liveAtFix = s.disk.files.get(LIVE);
		const shownAtFix = s.shown(NOTE);
		hold.release();
		await claiming;
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.2-claimNoteId ${JSON.stringify({ at, out, wroteAtFix: liveAtFix !== liveBefore, shownAtFix, noteNow: s.shown(NOTE), live: idsIn(s.disk, LIVE), drawn: filesHolding(s.disk, "drawn") })}`);
		expect(at.entered, "precondition: the claim's read of the ink file is out").toBe(true);
		expect(at.pageId, "precondition: the claim gave the note its page id before the read").toBe(NOTE_ID);
		expect(at.shown, "precondition: the note shows the stroke drawn").toEqual(["drawn"]);
		expect(shownAtFix, "the stroke drawn is not swapped out by the fix").toContain("drawn");
		expect(liveAtFix, "the fix wrote nothing to the page's file while the read was out").toBe(liveBefore);
		if (out.kind === "applied") expect(idsIn(s.disk, LIVE), "the live file still holds the chosen revision once the claim is over").toContain("k1");
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(filesHolding(s.disk, "drawn"), "the stroke drawn is in a file").not.toEqual([]);
	});

	it("Replace's claim, claimNoteId, no stroke drawn: its read of the ink file has ended but the claim has not; a fix meanwhile writes nothing", async () => {
		const s = session({ [NOTE]: null }, NOTE_ID);
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		const hold = holdNextLoad(s.store);
		hold.arm();
		const claiming = s.ink.claimNoteId(NOTE);
		await until(() => hold.state.read);
		const note = s.ink.byPath.get(NOTE);
		const at = { read: hold.state.read, pageId: note?.pageId ?? null, out: note?.claimInFlight != null, armed: note?.claimFollowUpArmed ?? null };
		const liveBefore = s.disk.files.get(LIVE);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		const liveAtFix = s.disk.files.get(LIVE);
		hold.release();
		await claiming;
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.2-claim-nostroke ${JSON.stringify({ at, out, wroteAtFix: liveAtFix !== liveBefore, noteNow: s.shown(NOTE), live: idsIn(s.disk, LIVE) })}`);
		expect(at.read, "precondition: the claim's read of the ink file has ended").toBe(true);
		expect(at.pageId, "precondition: the claim gave the note its page id before the read").toBe(NOTE_ID);
		expect(at.out, "precondition: the claim is still out").toBe(true);
		expect(at.armed, "precondition: no stroke drawn, so no follow-up save is armed").toBe(false);
		expect(liveAtFix, "the fix wrote nothing to the page's file while the claim was out").toBe(liveBefore);
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
	});

	it("second record (B1.4-a): a clean note holds the id first, and a second note's claim answers the same id and reads its file; a fix meanwhile writes nothing, and the second note's stroke reaches a file", async () => {
		const s = session({ [NOTE]: NOTE_ID, [NOTE2]: null }, NOTE_ID);
		await s.ink.ensureLoaded(NOTE);
		await s.ink.ensureLoaded(NOTE2);
		const rec = await listed(s);
		const hold = holdNextLoad(s.store);
		hold.arm();
		s.ink.commit(NOTE2, noteStroke("drawn", 40));
		await until(() => hold.state.entered);
		const second = s.ink.byPath.get(NOTE2);
		const claiming = second?.claimInFlight ?? null;
		const at = { entered: hold.state.entered, found: s.ink.pathForPageId(NOTE_ID), secondId: second?.pageId ?? null, shown: s.shown(NOTE2) };
		const liveBefore = s.disk.files.get(LIVE);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		const liveAtFix = s.disk.files.get(LIVE);
		hold.release();
		await claiming?.catch(() => undefined);
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.2-second ${JSON.stringify({ at, out, wroteAtFix: liveAtFix !== liveBefore, first: s.shown(NOTE), second: s.shown(NOTE2), live: idsIn(s.disk, LIVE), drawn: filesHolding(s.disk, "drawn") })}`);
		expect(at.entered, "precondition: the second note's claim read is out").toBe(true);
		expect(at.found, "precondition: the fix's lookup answers the first note").toBe(NOTE);
		expect(at.secondId, "precondition: the second note's claim gave it the same id").toBe(NOTE_ID);
		expect(liveAtFix, "the fix wrote nothing to the page's file while the second note's read was out").toBe(liveBefore);
		if (out.kind === "applied") expect(idsIn(s.disk, LIVE), "the live file still holds the chosen revision once the claim is over").toContain("k1");
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(filesHolding(s.disk, "drawn"), "the second note's stroke drawn is in a file").not.toEqual([]);
	});
});

describe("P1 1.3 (road 2), B1.4-a and B1.3-b: the second record, and the other two locks", () => {
	it("second record (B1.4-a): a clean note holds the id first, and a second note on the id is damage-locked with a stroke drawn under the lock: a fix writes nothing", async () => {
		const s = session({ [NOTE]: NOTE_ID, [NOTE2]: NOTE_ID });
		await s.ink.ensureLoaded(NOTE);
		throwReads(s.disk, LIVE, 1);
		await s.ink.ensureLoaded(NOTE2);
		s.ink.commit(NOTE2, noteStroke("drawn", 40));
		const at = { found: s.ink.pathForPageId(NOTE_ID), firstLocked: s.ink.isDamagedLocked(NOTE), secondLocked: s.ink.isDamagedLocked(NOTE2), shown: s.shown(NOTE2) };
		const rec = await listed(s);
		const liveBefore = s.disk.files.get(LIVE);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		const liveAtFix = s.disk.files.get(LIVE);
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.3-second ${JSON.stringify({ at, out, wroteAtFix: liveAtFix !== liveBefore, first: s.shown(NOTE), second: s.shown(NOTE2), live: idsIn(s.disk, LIVE) })}`);
		expect(at.found, "precondition: the fix's lookup answers the first note").toBe(NOTE);
		expect(at.firstLocked, "precondition: the first note is not locked").toBe(false);
		expect(at.secondLocked, "precondition: the second note is damage-locked").toBe(true);
		expect(at.shown, "precondition: the second note shows the stroke drawn").toEqual(["drawn"]);
		expect(liveAtFix, "the fix wrote nothing to the page's file").toBe(liveBefore);
		expect(out, "refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(s.shown(NOTE2), "the second note still shows the stroke drawn").toContain("drawn");
	});

	it("control, legacy lock (B1.3-b): the page's file is a canvas page, so the note is locked: the fix writes as today, the live page kept in a copy", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		const legacy = emptyPage(NOTE_ID);
		legacy.surface = "canvas" as PageData["surface"];
		legacy.strokes = [noteStroke("l1")];
		s.disk.externalWrite(LIVE, serializePage(legacy));
		await s.ink.ensureLoaded(NOTE);
		const locked = s.ink.byPath.get(NOTE)?.legacyLocked ?? null;
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === COPY);
		const liveBefore = s.disk.files.get(LIVE);
		const out = rec ? await applyForkDecision(s.host, rec, "take-theirs") : null;
		const liveAtFix = s.disk.files.get(LIVE);
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.3-legacy ${JSON.stringify({ locked, listed: rec !== undefined, out, wroteAtFix: liveAtFix !== liveBefore, live: idsIn(s.disk, LIVE), l1: filesHolding(s.disk, "l1") })}`);
		expect(locked, "precondition: the note is legacy-locked").toBe(true);
		expect(rec, "precondition: the window lists the kept copy").toBeDefined();
		expect(out, "applied as today, the pair no longer listed").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(liveAtFix, "the fix wrote the page's file").not.toBe(liveBefore);
		expect(idsIn(s.disk, LIVE), "the page's file holds the chosen copy's page").toEqual(["k1"]);
		expect(filesHolding(s.disk, "l1").filter((p) => p !== LIVE), "the live page's stroke is kept in a copy").not.toEqual([]);
	});

	it("control, future lock (B1.3-b): the page's file is from a newer build, so the note is locked: the fix writes as today, the live page kept in a copy", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		const future = JSON.parse(notePage(["l1"])) as Record<string, unknown>;
		future.schemaVersion = 999;
		s.disk.externalWrite(LIVE, JSON.stringify(future));
		await s.ink.ensureLoaded(NOTE);
		const locked = s.ink.byPath.get(NOTE)?.futureLocked ?? null;
		const rec = (await scanForForks(s.host, F)).find((r) => r.incomingPath === COPY);
		const liveBefore = s.disk.files.get(LIVE);
		const out = rec ? await applyForkDecision(s.host, rec, "take-theirs") : null;
		const liveAtFix = s.disk.files.get(LIVE);
		await drain();
		await s.store.flush();
		console.debug(`[facts] 1.3-future ${JSON.stringify({ locked, listed: rec !== undefined, out, wroteAtFix: liveAtFix !== liveBefore, live: idsIn(s.disk, LIVE), l1: filesHolding(s.disk, "l1") })}`);
		expect(locked, "precondition: the note is future-locked").toBe(true);
		expect(rec, "precondition: the window lists the kept copy").toBeDefined();
		expect(out, "applied as today, the pair no longer listed").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(liveAtFix, "the fix wrote the page's file").not.toBe(liveBefore);
		expect(idsIn(s.disk, LIVE), "the page's file holds the chosen copy's page").toEqual(["k1"]);
		expect(filesHolding(s.disk, "l1").filter((p) => p !== LIVE), "the live page's stroke is kept in a copy").not.toEqual([]);
	});
});

describe("the copy Fix ink de-sync keeps of a note's live page is not ink he deleted", () => {
	/** The one trash copy holding the stroke. */
	function trashCopy(s: Session, strokeId: string): string {
		const held = filesHolding(s.disk, strokeId).filter((p) => p.startsWith(`${T}/`));
		expect(held, `precondition: one trash copy holds ${strokeId}`).toHaveLength(1);
		return held[0] ?? "";
	}

	/** The copy's row in Recover, the note on the page id. */
	async function rowOf(s: Session, path: string) {
		return rowFor(await runFind(s.disk, [F], lookups({ [NOTE_ID]: [NOTE] })), path);
	}

	/** Restore on the row with every answer no: the questions asked and the result. */
	async function restoreAsks(s: Session, path: string) {
		const r = rig(s.disk as ReplaceDisk, F, () => Date.now(), { notes: { [NOTE_ID]: [NOTE] }, answer: false });
		const row = rowFor(await runFind(s.disk, [F], r.look), path);
		const result = await (await requireReplace()).replaceRow(row, r.host);
		return { asked: r.asked, result };
	}

	/** Take theirs on the note through the command's host, written: the trash copy of the live page. */
	async function takeTheirs(s: Session): Promise<string> {
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		expect(out, "precondition: written").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(idsIn(s.disk, LIVE), "precondition: the page's file holds the picked copy; the live page's ink is gone from it").toEqual(["k1"]);
		return trashCopy(s, "l1");
	}

	it("take theirs on a note through the command's host: the live page's copy is a plain row, its counts and its time on the right", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		const copy = await takeTheirs(s);
		const row = await rowOf(s, copy);
		expect(rowLine(row), "its counts, no cause line").toBe("1 stroke");
		expect(showsTime(row), "its time on the right").toBe(true);
		expect(readsAsDeleted(row), "not ink he deleted").toBe(false);
		expect(row, "a plain trash row with its count").toMatchObject({ where: "trash", kind: "trash", pageId: NOTE_ID, strokes: 1, readable: true, canPutBack: true });
		expect(copy, "not named as a Delete all copy").not.toMatch(/-wipe\.json$/);
	});

	it("take theirs on a note through the command's host, then the page emptied: Restore on the live page's copy asks no question", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		const copy = await takeTheirs(s);
		s.disk.externalWrite(LIVE, notePage([]));
		const { asked, result } = await restoreAsks(s, copy);
		expect(asked, "Restore asks no You deleted question").toEqual([]);
		expect(result, "with every answer no, Restore puts the ink back").toMatchObject({ replaced: true, pageId: NOTE_ID });
		expect(idsIn(s.disk, LIVE)).toEqual(["l1"]);
	});

	it("a take theirs refused after its copy: the copy stays, and is a plain row once the page's ink is gone", async () => {
		const s = session({ [NOTE]: NOTE_ID });
		await s.ink.ensureLoaded(NOTE);
		const rec = await listed(s);
		const preserve = s.store.preserve.bind(s.store);
		vi.spyOn(s.store, "preserve").mockImplementation(async (...args: Parameters<PageStore["preserve"]>) => {
			const kept = await preserve(...args);
			// Another device's save lands on the page's file after the copy.
			s.disk.externalWrite(LIVE, notePage(["l1", "o1"]));
			return kept;
		});
		const out = await applyForkDecision(s.host, rec, "take-theirs");
		await drain();
		await s.store.flush();
		expect(out, "precondition: refused, nothing written, the pair still listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		const copy = trashCopy(s, "l1");
		s.disk.externalWrite(LIVE, notePage(["o1"]));
		const row = await rowOf(s, copy);
		expect(rowLine(row), "its counts, no cause line").toBe("1 stroke");
		expect(readsAsDeleted(row), "not ink he deleted").toBe(false);
		expect(row, "a plain trash row with its count").toMatchObject({ where: "trash", kind: "trash", pageId: NOTE_ID, strokes: 1 });
		expect(copy, "not named as a Delete all copy").not.toMatch(/-wipe\.json$/);
	});
});

describe("a PDF page's copy from the window or from Restore, then the PDF opens blank at its path: older ink does not come back by itself", () => {
	const MADE = 50_000;
	const OLD = "Old/Paper.pdf";

	function pdfPage(id: string, names: string[], paths: string[]): string {
		return pageText(id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: paths });
	}

	/** The one trash file holding the live page's stroke: the copy made of it. */
	function copyOf(d: ReplaceDisk): string {
		const held = [...d.files.keys()].filter((p) => p.startsWith(`${T}/`) && strokeIdsOf(d.files.get(p) ?? "").includes("l1"));
		expect(held, "precondition: one copy of the live page in trash/").toHaveLength(1);
		return held[0] ?? "";
	}

	/** Take theirs in the window on the PDF page's kept copy, written: its copy of the live page. */
	async function byWindow(d: ReplaceDisk, id: string, paths: string[]): Promise<string> {
		d.externalWrite(`${F}/${id}.json`, pdfPage(id, ["l1"], paths));
		d.externalWrite(`${F}/${id}.conflict-1701.json`, pdfPage(id, ["k1"], paths));
		const host = forkHostFor({ adapter: d, store: new PageStore({ vault: { adapter: d } }, F, () => MADE) });
		const rec = (await scanForForks(host, F)).find((r) => r.pageId === id);
		expect(rec, "precondition: the window lists the PDF's kept copy").toBeTruthy();
		await applyForkDecision(host, rec!, "take-theirs");
		await drain();
		const copy = copyOf(d);
		expect(copy, "the window's copy takes the new name").toBe(`${T}/${id}-${MADE}-restore.json`);
		return copy;
	}

	/** Restore on a trash row of the PDF page, its PDF open and its live page empty: its copy of the live page. */
	async function byRestore(d: ReplaceDisk, id: string, paths: string[]): Promise<string> {
		d.externalWrite(`${F}/${id}.json`, pdfPage(id, [], paths));
		const source = `${T}/${id}-1000.json`;
		d.externalWrite(source, pdfPage(id, ["k1"], paths));
		const r = rig(d, F, () => MADE, { pdfs: { [paths[0]!]: BYTES }, openPdf: { path: paths[0]!, pageId: id } });
		const out = await (await requireReplace()).replaceRow(rowFor(await runFind(d, [F], r.look), source), r.host);
		expect(out, "precondition: Restore wrote the page").toMatchObject({ replaced: true, pageId: id });
		expect(d.files.has(source), "precondition: Restore's source is marked put back").toBe(false);
		const copy = `${T}/${id}-${MADE}-restore.json`;
		expect(d.files.has(copy), "precondition: Restore's copy is named as Restore's").toBe(true);
		return copy;
	}

	const makers = { window: byWindow, Restore: byRestore } as const;

	/** The copy made, the live page gone, a plain copy put down by hand; then the take-back for the PDF at PDF. */
	async function blankOpen(maker: keyof typeof makers, paths: string[], pick: { other: boolean; at: number } | null, wait = false) {
		const id = await pdfIdOf(BYTES);
		const d = new ReplaceDisk();
		d.dirs.add(F);
		d.dirs.add(T);
		const copy = await makers[maker](d, id, paths);
		const copyText = d.files.get(copy) ?? "";
		await d.remove(`${F}/${id}.json`);
		const pickId = pick?.other ? `${id}-2` : id;
		const pickFile = pick ? `${T}/${pickId}-${pick.at}.json` : null;
		const pickText = pdfPage(pickId, ["o1"], paths);
		if (pickFile) d.externalWrite(pickFile, pickText);
		const places = { folders: [F], trashDirIn: (f: string) => `${f}/trash`, pathIn: (f: string, i: string) => `${f}/${i}.json` };
		const session = {
			held: () => false,
			leftThisSession: () => false,
			reserve: () => () => {},
			ready: () => true,
			...(wait ? { newNameFor: () => true, copies: async () => () => false } : {}),
		};
		const back = await takeBack(d, places, session, id, PDF);
		return { d, back, copy, copyText, pickId, pickFile, pickText };
	}

	const rows = [
		{ row: 1, what: "the copy newer than a plain copy of the same id", pick: { other: false, at: MADE - 10_000 } },
		{ row: 2, what: "the copy newer than a plain copy of another id of the PDF", pick: { other: true, at: MADE - 10_000 } },
		{ row: 4, what: "the copy older than a plain copy of another id of the PDF", pick: { other: true, at: MADE + 10_000 } },
		{ row: 5, what: "the copy alone claims the path", pick: null },
	];

	for (const maker of Object.keys(makers) as (keyof typeof makers)[]) {
		for (const c of rows) {
			it(`row ${c.row}, ${maker}: ${c.what}; the copy blocks the take-back, both stay`, async () => {
				const s = await blankOpen(maker, [PDF], c.pick);
				expect(s.back, "nothing taken back; the copy blocks it").toMatchObject({ blocked: expect.stringContaining(s.copy) });
				expect(s.d.files.get(s.copy), "the copy stays").toBe(s.copyText);
				if (s.pickFile) expect(s.d.files.get(s.pickFile), "the plain copy stays").toBe(s.pickText);
				expect(s.d.files.has(`${F}/${s.pickId}.json`), "no ink file under the live name").toBe(false);
			});
		}

		it(`row 3, ${maker}: the copy older than a plain copy of the same id; that copy comes back`, async () => {
			const s = await blankOpen(maker, [PDF], { other: false, at: MADE + 10_000 });
			expect(s.back, "the plain copy is taken back").toMatchObject({ taken: s.pickId });
			expect(s.d.files.get(`${F}/${s.pickId}.json`), "under its live name, bytes untouched").toBe(s.pickText);
			expect(s.d.files.get(s.copy), "the copy stays").toBe(s.copyText);
		});

		it(`after the wait, ${maker}: the copy newest of its id and a plain copy of another id both claim the old path; the copy blocks the take-back, both stay`, async () => {
			const s = await blankOpen(maker, [OLD], { other: true, at: MADE - 10_000 }, true);
			expect(s.back, "nothing taken back; the copy blocks it").toMatchObject({ blocked: expect.stringContaining(s.copy) });
			expect(s.d.files.get(s.copy), "the copy stays").toBe(s.copyText);
			expect(s.d.files.get(s.pickFile ?? ""), "the plain copy stays").toBe(s.pickText);
			expect(s.d.files.has(`${F}/${s.pickId}.json`), "no ink file under the live name").toBe(false);
		});
	}
});

describe("Restore's own copy of the page it writes over", () => {
	it("holding ink, it is a row", async () => {
		const d = new ListingAdapter();
		d.dirs.add(F);
		d.externalWrite(`${F}/X.json`, pageText("X", ["a"]));
		const made = await new PageStore({ vault: { adapter: d } }, F, () => 5000).preserve("X", "restore");
		expect(made, "precondition: named as Restore's copy").toBe(`${T}/X-5000-restore.json`);
		d.externalWrite(`${F}/X.json`, pageText("X", []));
		const row = rowFor(await runFind(d, [F], lookups({ X: ["A.md"] })), made ?? "");
		expect(row).toMatchObject({ where: "trash", kind: "trash", pageId: "X", strokes: 1, readable: true });
	});
});
