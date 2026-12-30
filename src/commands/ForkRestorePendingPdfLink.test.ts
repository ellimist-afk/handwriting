import { afterEach, beforeEach, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, serializePage, type PageData, type PdfLinkData } from "../model/PageData";
import { PageIdIndex } from "../model/PageIdIndex";
import { pdfInkId } from "../pdf/PdfIdentity";
import { PdfInkController } from "../pdf/PdfInkController";
import { PdfInkStore } from "../pdf/PdfInkStore";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { PageStore, WRITE_RETRY_MS } from "../persistence/PageStore";
import * as forks from "../persistence/ForkResolution";
import { ForkResolutionModal } from "../persistence/ForkResolutionModal";
import { findInkOffPage } from "../recover/FindInk";

const pdf = "Paper.pdf", source = "pdf-0123456789abcdef", key = "handwriting-pdf-owed-leaves";
const bytes = new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(70000) + "\n%%EOF\n");
const win: PdfLinkData = { id: "win", page: 1, strokeIds: ["other"], target: { path: "Note.md" } };
const prior = { ...win, target: { path: "Note2.md" } };
const late = { ...win, id: "late", strokeIds: ["fresh"] };
function line(id: string, x: number, y: number, length = 15): InkStroke {
	const points = [];
	for (let i = 0; i <= length; i++) points.push({ x: x + i, y, pressure: 0.5, t: i * 8 });
	return { id, page: 1, tool: "pen", color: "#111111", width: 2, createdAt: 0, points, bbox: computeBBox(points, 4) };
}
const old = line("old", 20, 20), other = line("other", 60, 60), fresh = line("fresh", 40, 40);
function paper(id: string, strokes: InkStroke[], pdfLinks?: PdfLinkData[], pdfPaths = [pdf]): PageData {
	return { ...emptyPage(id), surface: "pdf", coordSpace: "page-css@1", pdfPaths, strokes, ...(pdfLinks ? { pdfLinks } : {}) };
}

class Disk extends FakeAdapter {
	readonly local = new Map<string, unknown>();
	async list(folder: string) {
		return { files: [...this.files.keys()].filter(p => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")), folders: [] };
	}
}

type Button = { text: string; disabled: boolean; current: () => Button[]; click?: () => void };
const view = vi.hoisted(() => ({ opened: undefined as Promise<void> | undefined, notices: [] as string[], buttons: [] as Button[] }));
vi.mock("../pdf/PdfViewerProbe", () => ({ probeViewer: () => null, viewerCanvasOf: () => null, wholePageCanvasOf: () => null }));
vi.mock("obsidian", async original => ({
	...await original<Record<string, unknown>>(),
	Notice: class { constructor(text: string) { view.notices.push(text); } },
	Modal: class {
		contentEl = {
			buttons: [] as Button[],
			empty() { view.buttons = this.buttons = []; },
			createDiv() { return this; },
			createEl(tag: string, { text }: { text: string }) {
				const button: Button = { text, disabled: false, current: () => this.buttons };
				if (tag === "button") this.buttons.push(button);
				return {
					addEventListener(event: string, click: () => void) { if (event === "click") button.click = click; },
					setAttribute(key: string) { if (key === "disabled") button.disabled = true; },
					removeAttribute(key: string) { if (key === "disabled") button.disabled = false; },
				};
			},
		};
		open() { view.opened = (this as unknown as ForkResolutionModal).onOpen(); }
	},
}));

beforeEach(() => {
	view.notices = [];
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("addEventListener", () => {});
	vi.stubGlobal("removeEventListener", () => {});
	vi.useFakeTimers();
	vi.spyOn(PdfInkController.prototype, "mount").mockImplementation(() => {});
	forks.resetForks();
});
afterEach(() => {
	forks.resetForks();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function session(disk: Disk) {
	const store = new PageStore({ vault: { adapter: disk } });
	const ink = new PdfInkStore();
	ink.attachHost({ load: (id, options) => store.load(id, options), schedule: (id, data) => store.schedule(id, data), notice() {} });
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	const leaves: { view: { file: { path: string }; containerEl: HTMLElement } }[] = [];
	const file = (path: string) => ({ path, extension: path.endsWith(".pdf") ? "pdf" : "md" });
	const files = [pdf, "Other.pdf", "Note.md", "Note2.md"].map(file);
	const app = {
		metadataCache: { getCache: () => null, getFileCache: () => null },
		workspace: { layoutReady: true, getLeavesOfType: (type: string) => type === "pdf" ? leaves : [] },
		vault: {
			adapter: disk, readBinary: async () => bytes.slice().buffer,
			getFileByPath: (path: string) => files.find(f => f.path === path) ?? null,
			getMarkdownFiles: () => files.filter(f => f.extension === "md"), getFiles: () => files,
			getAbstractFileByPath: (path: string) => files.find(f => f.path === path) ?? null,
		},
		loadLocalStorage: (k: string) => disk.local.get(k) ?? null,
		saveLocalStorage: (k: string, value: unknown) => { if (value === null) disk.local.delete(k); else disk.local.set(k, value); },
	};
	let command: (() => void) | undefined;
	Object.assign(plugin, {
		app, store, pdfStore: ink, pdfIds: new Map(), pdfFiles: new Map(), pdfInk: new Map(), pageIds: new PageIdIndex(),
		settings: plugin.settingsFrom(null), registerEvent() {}, register() {}, gatedCommandDefs: new Map(), installId: () => "test-device",
		addCommand(c: { id: string; callback?: () => void }) { if (c.id === "resolve-ink-fork") command = c.callback; return c; },
	});
	async function open() {
		const win = { navigator: { userAgent: "", platform: "", maxTouchPoints: 0 }, devicePixelRatio: 1, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {} };
		const root = { isConnected: true, ownerDocument: { defaultView: win } } as unknown as HTMLElement;
		leaves.push({ view: { file: { path: pdf }, containerEl: root } });
		const resolving = vi.spyOn(plugin, "resolvePdfId");
		plugin.syncPdfControllers();
		await resolving.mock.results[0]!.value;
		resolving.mockRestore();
		const id = plugin.pdfIds.get(root)!;
		expect(id).toBe(await pdfInkId(bytes));
		await ink.ensureLoaded(id);
		const pane = plugin.pdfInk.get(root)!;
		expect(pane).toBeInstanceOf(PdfInkController);
		return pane;
	}
	async function offer() {
		if (!command) {
			forks.resetForks();
			plugin.registerCommands({} as never);
		}
		view.opened = undefined;
		command!();
		await vi.advanceTimersByTimeAsync(0);
		expect(view.opened).toBeDefined();
		await view.opened;
		expect(view.buttons).toHaveLength(3);
		return [...view.buttons];
	}
	async function choose(decision: forks.ForkDecision = "take-theirs", beforeClick?: () => void) {
		const buttons = await offer();
		beforeClick?.();
		return press(buttons, decision);
	}
	async function press(buttons: Button[], decision: forks.ForkDecision) {
		const spy = vi.spyOn(forks, "applyForkDecision");
		buttons[decision === "take-theirs" ? 1 : decision === "keep-mine" ? 0 : 2]!.click!();
		expect(spy.mock.calls[0]![2]).toBe(decision);
		const result: forks.ForkOutcome = await spy.mock.results[0]!.value;
		spy.mockRestore();
		return result;
	}
	return { app, store, ink, plugin, leaves, open, choose, offer, press };
}

async function prepare(count = 1, chosen = paper("", [old, other, fresh], [prior]), claims = [pdf, "Other.pdf"], partial = false) {
	const disk = new Disk(), s = session(disk);
	const { store, ink, plugin } = s;
	const id = await pdfInkId(bytes), path = store.path(id), src = store.path(source);
	disk.externalWrite(path, serializePage(paper(id, [old, other], [win])));
	const panes = [await s.open()];
	if (count === 2) panes.push(await s.open());
	await store.flush();
	disk.externalWrite(src, serializePage(paper(source, [old], undefined, claims)));
	await ink.ensureLoaded(source);
	const root = {} as HTMLElement;
	plugin.pdfIds.set(root, source);
	plugin.pdfFiles.set(root, pdf);
	plugin.attachPdfPendingDeletes();
	const leave = () => plugin.pairedInkLeaves(source, pdf, id);
	await leave();
	const detach = () => { plugin.pdfIds.delete(root); plugin.pdfFiles.delete(root); };
	async function send(fail: boolean, during?: (release: () => void) => Promise<void>) {
		const wait = gate(), n = disk.writeAttempts;
		const flush = vi.spyOn(store, "flushPage");
		disk.writeGate = wait.promise;
		if (fail) disk.failWriteTimes = 1;
		detach();
		const running = leave();
		try {
			await vi.advanceTimersByTimeAsync(0);
			expect(disk.writeAttempts).toBe(n + 1);
			expect(flush.mock.calls).toEqual([[id]]);
			plugin.pdfIds.set(root, source);
			plugin.pdfFiles.set(root, pdf);
			await during?.(wait.release);
		} finally {
			disk.writeGate = null;
			wait.release();
			await running;
		}
		expect(await flush.mock.results[0]!.value).toBe(!fail);
		flush.mockRestore();
	}
	ink.commit(source, fresh);
	if (partial) ink.commit(source, other);
	expect(await store.flushPage(source)).toBe(true);
	const wanted = serializePage({ ...chosen, pageId: id });
	disk.externalWrite(path, wanted);
	await send(false);
	const copies = [...disk.files.keys()].filter(p => p.startsWith(path.slice(0, -5) + ".conflict-"));
	expect(copies).toHaveLength(1);
	const copy = copies[0]!;
	expect(disk.files.get(copy)).toBe(wanted);
	expect(ink.putLinks(source, [partial ? { ...late, strokeIds: ["old", "fresh", "other"] } : late])).toBe(true);
	expect(await store.flushPage(source)).toBe(true);
	const receipt = () => JSON.parse(String(disk.local.get(key)));
	expect(receipt()).toMatchObject([{ id: source, from: id, path: pdf, delivered: partial ? ["fresh", "other"] : ["fresh"] }]);
	const original = disk.local.get(key);
	const finish = async () => {
		detach();
		await leave();
		await store.flush();
		expect(disk.local.has(key)).toBe(false);
	};
	const delivery = async (fail: boolean) => {
		await send(fail);
		expect(ink.links(id)).toEqual([win, late]);
		if (fail) {
			const queued = store.latestUnlanded(id)!;
			expect(queued.pdfLinks).toEqual([win, late]);
			await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS);
			expect(store.hasLanded(queued)).toBe(true);
			expect(disk.local.get(key)).toBe(original);
			expect(receipt()[0].deliveredLinks).toBeUndefined();
		} else expect(receipt()[0].deliveredLinks).toEqual(["late"]);
		expect(store.hasQueuedWrite(id)).toBe(false);
		expect(JSON.parse(disk.files.get(path)!)).toEqual(JSON.parse(serializePage(paper(id, [old, other, fresh], [win, late]))));
		if (!count) {
			s.leaves.length = 0;
			plugin.syncPdfControllers();
			await vi.advanceTimersByTimeAsync(0);
			expect(ink.generation(id)).toBeNull();
		} else for (const pane of panes) {
			pane.history.record({ type: "add", path: id, strokes: [other] });
			pane.selected = ["other"];
			pane.selectionPage = 1;
			expect(pane.idle).toBe(true);
		}
	};
	const snapshot = () => ({
		files: [...disk.files], receipt: disk.local.get(key), links: ink.links(id), claims: ink.claimedInstances(i => i === id),
		history: panes.map(p => [p.history.depth, [...p.selected], p.selectionPage]), writes: disk.writeAttempts,
	});
	return { ...s, disk, id, src, path, copy, wanted, panes, send, finish, delivery, snapshot };
}

type Setup = Awaited<ReturnType<typeof prepare>>;
const refused = { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
const applied = { kind: "applied", wrote: true, stillListed: false };

async function refuseBeforeCopy(s: Setup) {
	const before = s.snapshot();
	const preserve = vi.spyOn(s.store, "preserve");
	expect.soft(await s.choose()).toEqual(refused);
	expect.soft(preserve).not.toHaveBeenCalled();
	preserve.mockRestore();
	expect.soft(forks.listForks().map(f => f.incomingPath)).toContain(s.copy);
	expect(s.snapshot()).toEqual(before);
}

async function acceptAndReopen(s: Setup) {
	const { disk, id, src, path, copy, wanted } = s;
	const backup = disk.files.get(path), original = disk.files.get(src)!, ledger = disk.local.get(key);
	const preserve = vi.spyOn(s.store, "preserve");
	expect(await s.choose()).toEqual(applied);
	expect(preserve).toHaveBeenCalledWith(id, "restore");
	const saved = await preserve.mock.results[0]!.value;
	const resolved = copy.replace(".conflict-", ".conflict-resolved-");
	expect(disk.files.get(path)).toBe(wanted);
	expect(disk.files.get(src)).toBe(original);
	expect(disk.local.get(key)).toBe(ledger);
	expect(forks.listForks()).toHaveLength(0);
	if (s.ink.generation(id) !== null) {
		expect(s.ink.links(id)).toEqual([prior]);
		for (const pane of s.panes) expect(pane.history.depth).toEqual({ done: 0, undone: 0 });
	}
	for (let start = 0; start < 2; start++) {
		const next = session(disk);
		const leaves = vi.spyOn(next.plugin, "pairedInkLeaves");
		next.plugin.attachPdfPendingDeletes();
		await vi.advanceTimersByTimeAsync(0);
		expect(leaves).toHaveBeenCalledTimes(ledger && !start ? 1 : 0);
		await Promise.all(leaves.mock.results.map(r => r.value));
		await next.ink.settle();
		await next.store.flush();
		await next.store.flush();
		await next.ink.ensureLoaded(id);
		expect(next.ink.links(id)).toEqual([prior]);
		expect(disk.files.get(path)).toBe(wanted);
		expect(disk.files.get(saved!)).toBe(backup);
		expect(disk.files.get(resolved)).toBe(wanted);
		expect(disk.local.has(key)).toBe(false);
		expect(JSON.parse(disk.files.get(src)!)).toEqual({ ...JSON.parse(original), pdfPaths: ["Other.pdf"] });
	}
}

for (const count of [1, 2, 0]) {
	it("holds an unconfirmed replacing choice until an explicit retry after completion, panes " + count, async () => {
		const s = await prepare(count);
		await s.delivery(true);
		await refuseBeforeCopy(s);
		await s.finish();
		expect(s.disk.files.get(s.copy)).toBe(s.wanted);
		await acceptAndReopen(s);
	});
	it("restores a confirmed delivery through two cold opens, panes " + count, async () => {
		const s = await prepare(count);
		await s.delivery(false);
		await acceptAndReopen(s);
	});
}

for (const state of ["confirmed", "retired", "unconfirmed"]) {
	it("matches just the delivered part of a link with an existing winner, " + state, async () => {
		const s = await prepare(1, undefined, undefined, true);
		await s.delivery(state === "unconfirmed");
		if (state === "unconfirmed") return refuseBeforeCopy(s);
		if (state === "retired") await s.finish();
		await acceptAndReopen(s);
	});
}

it("holds the first linked stroke after a failed delivery lands and the PDF reopens", async () => {
	const disk = new Disk(), s = session(disk);
	const id = await pdfInkId(bytes), path = s.store.path(id), src = s.store.path(source);
	disk.externalWrite(path, serializePage(paper(id, [old, other], [win])));
	disk.externalWrite(src, serializePage(paper(source, [old], undefined, [pdf, "Other.pdf"])));
	await s.open();
	await s.ink.ensureLoaded(source);
	const root = {} as HTMLElement;
	s.plugin.pdfIds.set(root, source);
	s.plugin.pdfFiles.set(root, pdf);
	s.plugin.attachPdfPendingDeletes();
	await s.plugin.pairedInkLeaves(source, pdf, id);
	const receipt = disk.local.get(key);
	expect(JSON.parse(String(receipt))).toMatchObject([{ id: source, from: id, had: ["old"] }]);
	s.ink.commit(source, fresh);
	expect(s.ink.putLinks(source, [late])).toBe(true);
	expect(await s.store.flushPage(source)).toBe(true);
	s.plugin.pdfIds.delete(root);
	s.plugin.pdfFiles.delete(root);
	disk.failWriteTimes = 1;
	const flush = vi.spyOn(s.store, "flushPage");
	await s.plugin.pairedInkLeaves(source, pdf, id);
	expect(flush.mock.calls).toEqual([[id]]);
	expect(await flush.mock.results[0]!.value).toBe(false);
	const queued = s.store.latestUnlanded(id)!;
	expect(queued.pdfLinks).toEqual([win, late]);
	await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS);
	expect(s.store.hasLanded(queued)).toBe(true);
	expect(disk.local.get(key)).toBe(receipt);

	const copy = path.replace(/\.json$/, ".conflict-1004.json");
	disk.externalWrite(copy, serializePage(paper(id, [old, other], [prior])));
	const cold = session(disk);
	const retry = vi.spyOn(cold.plugin, "pairedInkLeaves");
	cold.plugin.attachPdfPendingDeletes();
	await vi.advanceTimersByTimeAsync(0);
	expect(retry).toHaveBeenCalledOnce();
	await retry.mock.results[0]!.value;
	await cold.ink.settle();
	await cold.store.flush();
	expect(disk.local.get(key)).toBe(receipt);
	const before = [...disk.files];
	const preserve = vi.spyOn(cold.store, "preserve");
	expect.soft(await cold.choose()).toEqual(refused);
	expect.soft(preserve).not.toHaveBeenCalled();
	expect.soft(forks.listForks().map(f => f.incomingPath)).toContain(copy);
	expect.soft([...disk.files]).toEqual(before);
	expect(disk.local.get(key)).toBe(receipt);
});

it("keeps both or keeps live A with no write, copy or history change", async () => {
	const s = await prepare();
	await s.delivery(true);
	const before = s.snapshot();
	const preserve = vi.spyOn(s.store, "preserve");
	expect(await s.choose("keep-both")).toEqual({ kind: "applied", wrote: false, stillListed: true });
	expect(s.snapshot()).toEqual(before);
	expect(await s.choose("keep-mine")).toEqual({ kind: "applied", wrote: false, stillListed: false });
	expect(s.disk.files.get(s.path)).toBe(before.files.find(([p]) => p === s.path)![1]);
	expect(s.snapshot().history).toEqual(before.history);
	expect(preserve).not.toHaveBeenCalled();
});

it("admits a change elsewhere when B preserves the carried group and its members", async () => {
	const s = await prepare(2, paper("", [old, other, fresh], [prior, late]));
	await s.delivery(true);
	expect(await s.choose()).toEqual(applied);
	expect(s.ink.links(s.id)).toEqual([prior, late]);
	expect(s.disk.files.get(s.path)).toBe(s.wanted);
});

for (const [change, chosen] of [
	["explicit empty", paper("", [line("old", 5, 5), other, fresh], [])],
	["target", paper("", [old, other, fresh], [win, { ...late, target: prior.target }])],
	["member", paper("", [old, other, line("fresh", 88, 23)], [win, late])],
	["page", paper("", [old, other, { ...fresh, page: 2 }], [win, { ...late, page: 2 }])],
	["deletion", paper("", [old, other], [prior])],
] as const) {
	it("protects the unconfirmed group against " + change, async () => {
		const s = await prepare(1, chosen);
		await s.delivery(true);
		await refuseBeforeCopy(s);
	});
}

it("holds a running delivery before preservation could flush it", async () => {
	const s = await prepare();
	await s.send(false, async release => {
		const preserve = s.store.preserve.bind(s.store);
		const spy = vi.spyOn(s.store, "preserve").mockImplementation((...args) => { release(); return preserve(...args); });
		expect.soft(await s.choose()).toEqual(refused);
		expect(spy).not.toHaveBeenCalled();
	});
});

function corrupt(s: Setup, change: (row: Record<string, unknown>) => unknown) {
	const load = s.app.loadLocalStorage;
	vi.spyOn(s.app, "loadLocalStorage").mockImplementation(k => k === key
		? JSON.stringify(change(JSON.parse(String(load(k)))[0])) : load(k));
}

for (const [reason, change] of [
	["malformed", () => "invalid"],
	["missing", () => []],
	["duplicate", row => [row, row]],
	["source", row => [{ ...row, id: "pdf-1111111111111111" }]],
	["destination", row => [{ ...row, from: "pdf-1111111111111111" }]],
	["another source", row => [row, { ...row, id: "pdf-1111111111111111" }]],
	["claim", row => [{ ...row, path: "Other.pdf" }]],
	["link", row => [{ ...row, deliveredLinks: ["win"] }]],
	["members", row => [{ ...row, delivered: ["other"] }]],
] as [string, (row: Record<string, unknown>) => unknown][]) {
	it("refuses a conflicting saved delivery before copying, " + reason, async () => {
		const s = await prepare();
		await s.delivery(false);
		corrupt(s, change);
		await refuseBeforeCopy(s);
	});
}

it("does not hold a confirmed choice for another leave at another path", async () => {
	const s = await prepare();
	await s.delivery(false);
	corrupt(s, row => [row, { ...row, id: "pdf-1111111111111111", from: "pdf-2222222222222222", path: "Elsewhere.pdf" }]);
	expect(await s.choose()).toEqual(applied);
	expect(s.disk.files.get(s.path)).toBe(s.wanted);
});

for (const change of ["page", "target", "claim", "stroke"] as const) {
	it("refuses a conflicting source on disk, " + change, async () => {
		const s = await prepare();
		await s.delivery(false);
		const link = { ...late };
		const stroke = { ...fresh };
		if (change === "page") link.page = stroke.page = 2;
		if (change === "target") link.target = prior.target;
		if (change === "stroke") stroke.color = "#aa1111";
		s.disk.externalWrite(s.src, serializePage(paper(source, [old, stroke], [link], change === "claim" ? ["Other.pdf"] : [pdf, "Other.pdf"])));
		await refuseBeforeCopy(s);
	});
}

async function interrupted(s: Setup, interrupt: (s: Setup) => void, atCopy = false) {
	const before = s.snapshot();
	const preserve = s.store.preserve.bind(s.store);
	const copy = vi.spyOn(s.store, "preserve").mockImplementation(async (...args) => {
		const p = await preserve(...args);
		if (atCopy) {
			interrupt(s);
			vi.spyOn(s.disk, "stat");
		}
		return p;
	});
	const note = inlineInk.restoreRevision.bind(inlineInk);
	const wait = vi.spyOn(inlineInk, "restoreRevision").mockImplementation(async (...args) => {
		const p = await note(...args);
		if (!atCopy) interrupt(s);
		return p;
	});
	const handover = vi.spyOn(s.ink, "restoreRevision");
	const write = vi.spyOn(s.store, "saveNow");
	expect.soft(await s.choose()).toEqual(refused);
	expect(copy).toHaveBeenCalledOnce();
	if (atCopy) {
		expect(s.disk.stat).not.toHaveBeenCalledWith(s.path);
		expect(wait).not.toHaveBeenCalled();
	}
	else expect(wait).toHaveBeenCalledOnce();
	expect(handover).not.toHaveBeenCalled();
	expect(write).not.toHaveBeenCalled();
	expect(s.snapshot().history).toEqual(before.history);
	for (const [path, text] of before.files) expect(s.disk.files.get(path)).toBe(text);
	expect(s.disk.files.get(await copy.mock.results[0]!.value)).toBe(s.disk.files.get(s.path));
	expect(forks.listForks()).toHaveLength(1);
}

for (const atCopy of [true, false]) {
	for (const [name, interrupt] of [
		["claim", s => s.ink.renamePath(source, pdf, "Renamed.pdf")],
		["receipt", s => corrupt(s, () => [])],
		["source generation", s => s.ink.commit(source, line("added", 3, 4))],
		["destination generation", s => s.ink.commit(s.id, line("added", 3, 4))],
	] as [string, (s: Setup) => void][]) {
		it("rechecks " + name + (atCopy ? " after the copy" : " at the open handover"), async () => {
			const s = await prepare(2);
			await s.delivery(false);
			await interrupted(s, interrupt, atCopy);
		});
	}
}

it("rechecks the closed fallback when the receipt changes after the handover question", async () => {
	const s = await prepare(0);
	await s.delivery(false);
	const handover = s.ink.restoreRevision.bind(s.ink);
	vi.spyOn(s.ink, "restoreRevision").mockImplementation((...args) => {
		const result = handover(...args);
		expect(result).toBe(false);
		corrupt(s, () => []);
		return result;
	});
	const write = vi.spyOn(s.store, "saveNow");
	expect.soft(await s.choose()).toEqual(refused);
	expect(write).not.toHaveBeenCalled();
	expect(forks.listForks()).toHaveLength(1);
});

for (const failure of ["save", "read", "receipt", "new ink"] as const) {
	it("keeps the fork and backup through " + failure + " at readback", async () => {
		const s = await prepare();
		await s.delivery(false);
		const original = s.disk.files.get(s.path);
		const backup = vi.spyOn(s.store, "preserve");
		const save = s.store.saveNow.bind(s.store);
		const read = s.disk.read.bind(s.disk);
		const write = vi.spyOn(s.store, "saveNow").mockImplementation(async (...args) => {
			if (failure === "save") s.disk.failWriteTimes = 1;
			await save(...args);
			if (failure === "read") vi.spyOn(s.disk, "read").mockImplementation(async p => {
				if (p === s.path) throw new Error("read interrupted");
				return read(p);
			});
			if (failure === "receipt") corrupt(s, () => []);
			if (failure === "new ink") s.ink.commit(s.id, line("added", 45, 10));
		});
		expect.soft(await s.choose()).toEqual(refused);
		expect(write).toHaveBeenCalledOnce();
		expect(s.disk.files.get(await backup.mock.results[0]!.value)).toBe(original);
		expect(s.disk.files.get(s.copy)).toBe(s.wanted);
		expect(s.disk.files.get(s.path)).toBe(failure === "save" ? original : s.wanted);
		if (failure === "new ink") expect(s.ink.strokes(s.id).some(st => st.id === "added")).toBe(true);
		expect(forks.listForks()).toHaveLength(1);
	});
}

it("leaves a failed write queued without flushing it to decide the fork", async () => {
	const s = await prepare();
	await s.send(true);
	expect(s.store.hasQueuedWrite(s.id)).toBe(true);
	await refuseBeforeCopy(s);
	expect(s.store.hasQueuedWrite(s.id)).toBe(true);
});

it("admits a fresh choice after the final source claim actually moved to trash", async () => {
	const s = await prepare(1, undefined, [pdf]);
	await s.delivery(true);
	await refuseBeforeCopy(s);
	const original = s.disk.files.get(s.src);
	await s.finish();
	expect(s.disk.files.has(s.src)).toBe(false);
	expect([...s.disk.files.values()]).toContain(original);
	expect(await s.choose()).toEqual(applied);
	await s.store.flush();
	await s.store.flush();
	for (let pass = 0; pass < 2; pass++) {
		const next = session(s.disk);
		next.plugin.attachPdfPendingDeletes();
		await next.ink.ensureLoaded(s.id);
		expect(next.ink.links(s.id)).toEqual([prior]);
		expect(s.disk.files.get(s.path)).toBe(s.wanted);
		expect([...s.disk.files.values()]).toContain(original);
	}
});

for (const side of ["source", "destination"]) {
	it("refuses a conflicting open " + side + " path even when the stored claim agrees", async () => {
		const s = await prepare();
		await s.delivery(false);
		const root = [...s.plugin.pdfIds].find(([, id]) => id === (side === "source" ? source : s.id))![0];
		s.plugin.pdfFiles.set(root, "Wrong.pdf");
		await refuseBeforeCopy(s);
	});
}

it("refuses a pane switching files during the inline wait", async () => {
	const s = await prepare(2);
	await s.delivery(false);
	await interrupted(s, () => {
		const root = [...s.plugin.pdfIds].find(([, id]) => id === s.id)![0];
		s.plugin.pdfIds.set(root, "pdf-1111111111111111");
	});
});

it("matches the last synchronous receipt after the pane idle question", async () => {
	const s = await prepare();
	await s.delivery(false);
	const proof = s.plugin.pdfRestoreGuard.bind(s.plugin);
	let inlineFinished = false, changed = false;
	vi.spyOn(s.plugin, "pdfRestoreGuard").mockImplementation(async (...args) => {
		const guard = (await proof(...args))!;
		const verify = guard.verify;
		vi.spyOn(guard, "verify").mockImplementation(async written => {
			await verify(written);
			if (!inlineFinished || written) return;
			const pane = s.panes[0]!, idle = pane.idle;
			vi.spyOn(pane, "idle", "get").mockImplementationOnce(() => {
				corrupt(s, () => []);
				changed = true;
				return idle;
			});
		});
		return guard;
	});
	await interrupted(s, () => { inlineFinished = true; });
	expect(changed).toBe(true);
});

it("keeps the open PDF unchanged when the receipt disappears after the final copy read", async () => {
	const s = await prepare();
	await s.delivery(false);
	const proof = s.plugin.pdfRestoreGuard.bind(s.plugin);
	let inlineFinished = false, changed = false;
	vi.spyOn(s.plugin, "pdfRestoreGuard").mockImplementation(async (...args) => {
		const guard = (await proof(...args))!;
		const check = guard.check;
		vi.spyOn(guard, "check").mockImplementation(written => {
			check(written);
			if (!inlineFinished || written || changed) return;
			const pane = s.panes[0]!, idle = pane.idle;
			vi.spyOn(pane, "idle", "get").mockImplementationOnce(() => {
				corrupt(s, () => []);
				changed = true;
				return idle;
			});
		});
		return guard;
	});
	await interrupted(s, () => { inlineFinished = true; });
	expect(changed).toBe(true);
});

for (const stage of ["claim", "file"]) {
	it("stops before the note wait when proof changes during the " + stage + " read", async () => {
		const s = await prepare();
		await s.delivery(false);
		const preserve = s.store.preserve.bind(s.store), read = s.disk.read.bind(s.disk);
		let changed = false, compared = false;
		vi.spyOn(s.store, "preserve").mockImplementation(async (...args) => {
			const backup = await preserve(...args);
			let claimRead = false;
			const stat = s.disk.stat.bind(s.disk);
			vi.spyOn(s.disk, "stat").mockImplementation(async p => {
				if (p === s.path) claimRead = true;
				return stat(p);
			});
			vi.spyOn(s.disk, "read").mockImplementation(async p => {
				const data = await read(p);
				if (p === backup) compared = true;
				if (!changed && (stage === "file" ? p === backup : claimRead && p === s.path)) {
					corrupt(s, () => []);
					changed = true;
				}
				return data;
			});
			return backup;
		});
		const wait = vi.spyOn(inlineInk, "restoreRevision");
		const before = s.snapshot();
		expect(await s.choose()).toEqual(refused);
		expect(changed).toBe(true);
		expect(compared).toBe(stage === "file");
		expect(wait).not.toHaveBeenCalled();
		expect(s.snapshot().history).toEqual(before.history);
		for (const [p, bytes] of before.files) expect(s.disk.files.get(p)).toBe(bytes);
	});
}

it("begins the save in the same turn as the actual PDF transfer", async () => {
	const s = await prepare(2);
	await s.delivery(false);
	const restore = s.ink.restoreRevision.bind(s.ink);
	const save = vi.spyOn(s.store, "saveNow");
	let atFirstYield = 0;
	vi.spyOn(s.ink, "restoreRevision").mockImplementation((...args) => {
		const result = restore(...args);
		void Promise.resolve().then(() => { atFirstYield = save.mock.calls.length; });
		return result;
	});
	expect(await s.choose()).toEqual(applied);
	expect(atFirstYield).toBe(1);
	expect(save).toHaveBeenCalledOnce();
});

it("keeps a real unrelated owed leave on another path untouched", async () => {
	const s = await prepare();
	await s.delivery(false);
	const a = "pdf-aaaaaaaaaaaaaaaa", b = "pdf-bbbbbbbbbbbbbbbb";
	for (const id of [a, b]) {
		s.disk.externalWrite(s.store.path(id), serializePage(paper(id, [other], undefined, ["Other.pdf"])));
		await s.ink.ensureLoaded(id);
	}
	const root = {} as HTMLElement;
	s.plugin.pdfIds.set(root, a);
	s.plugin.pdfFiles.set(root, "Other.pdf");
	await s.plugin.pairedInkLeaves(a, "Other.pdf", b);
	const ledger = s.disk.local.get(key);
	expect(JSON.parse(String(ledger))).toHaveLength(2);
	expect(await s.choose()).toEqual(applied);
	expect(s.disk.local.get(key)).toBe(ledger);
	expect(s.disk.files.get(s.path)).toBe(s.wanted);
});

it("keeps both versions if a retired claim still has an outstanding saved leave", async () => {
	const s = await prepare();
	await s.delivery(true);
	const original = s.disk.local.get(key);
	if (typeof original !== "string") throw new Error("missing saved leave");
	await s.finish();
	const load = s.app.loadLocalStorage;
	vi.spyOn(s.app, "loadLocalStorage").mockImplementation(k => k === key ? original : load(k));
	await refuseBeforeCopy(s);
});

it("refuses before preservation when the destination on disk disagrees with the open group", async () => {
	const s = await prepare();
	await s.delivery(false);
	s.disk.externalWrite(s.path, serializePage(paper(s.id, [old, other, fresh], [win, { ...late, target: prior.target }])));
	await refuseBeforeCopy(s);
});

it("keeps both versions if the source changes on disk during the inline wait", async () => {
	const s = await prepare();
	await s.delivery(false);
	const wait = inlineInk.restoreRevision.bind(inlineInk), backup = s.disk.files.get(s.path);
	const change = serializePage(paper(source, [old, fresh], [{ ...late, target: prior.target }], [pdf, "Other.pdf"]));
	vi.spyOn(inlineInk, "restoreRevision").mockImplementation(async (...args) => {
		const result = await wait(...args);
		s.disk.externalWrite(s.src, change);
		return result;
	});
	const history = s.snapshot().history;
	const handover = vi.spyOn(s.ink, "restoreRevision");
	expect(await s.choose()).toEqual(refused);
	expect(handover).not.toHaveBeenCalled();
	expect(s.snapshot().history).toEqual(history);
	expect(s.disk.files.get(s.src)).toBe(change);
	expect(s.disk.files.get(s.path)).toBe(backup);
	expect(s.disk.files.get(s.copy)).toBe(s.wanted);
});

const listedCopies = () => forks.listForks().map(pair => pair.incomingPath);

function changedB(s: Setup) {
	return serializePage(paper(s.id, [old, other, fresh, line("replacement-only", 77, 33)], [win]));
}

async function coldCatalog(s: Setup) {
	const next = session(s.disk);
	forks.resetForks();
	await next.ink.ensureLoaded(s.id);
	const commands = vi.spyOn(next.plugin, "addCommand");
	next.plugin.registerCommands({} as never);
	const command = commands.mock.calls.map(([c]) => c).find(c => c.id === "resolve-ink-fork");
	view.opened = undefined;
	command!.callback!();
	await vi.advanceTimersByTimeAsync(0);
	expect(view.opened).toBeDefined();
	await view.opened;
	return { listed: listedCopies(), buttons: view.buttons.length, links: next.ink.links(s.id) };
}

function observeChoice(s: Setup) {
	const original = s.disk.files.get(s.path), sourceBytes = s.disk.files.get(s.src);
	const history = s.snapshot().history, receipt = s.disk.local.get(key);
	const preserve = vi.spyOn(s.store, "preserve");
	const transfer = vi.spyOn(s.ink, "restoreRevision");
	const save = vi.spyOn(s.store, "saveNow");
	return async (copy: string, replacement: string, lateWrite: boolean, visible = true) => {
		expect.soft(await s.choose()).toEqual(refused);
		expect.soft(listedCopies()).toContain(copy);
		expect.soft(save).toHaveBeenCalledTimes(lateWrite ? 1 : 0);
		expect(preserve).toHaveBeenCalledOnce();
		const backup = await preserve.mock.results[0]!.value;
		const expected = lateWrite ? s.wanted : original;
		expect.soft(s.disk.files.get(backup!)).toBe(original);
		expect.soft(s.disk.files.get(copy)).toBe(replacement);
		expect.soft(s.disk.files.get(s.path)).toBe(expected);
		expect.soft(s.disk.files.get(s.src)).toBe(sourceBytes);
		expect.soft(s.disk.local.get(key)).toBe(receipt);
		if (lateWrite) {
			expect.soft(transfer).toHaveBeenCalledOnce();
			expect.soft(s.snapshot().history).toEqual([[{ done: 0, undone: 0 }, [], 0]]);
			expect.soft(s.ink.links(s.id)).toEqual([prior]);
		} else {
			expect.soft(transfer.mock.results.some(r => r.value === true)).toBe(false);
			expect.soft(s.snapshot().history).toEqual(history);
		}
		const cold = await coldCatalog(s);
		expect.soft(cold.listed).toContain(copy);
		expect.soft(cold.buttons).toBe(visible ? 3 : 0);
		expect.soft(cold.links).toEqual(lateWrite ? [prior] : [win, late]);
		expect.soft(s.disk.files.get(s.path)).toBe(expected);
		expect.soft(s.disk.files.get(backup!)).toBe(original);
		expect.soft(s.disk.files.get(copy)).toBe(replacement);
	};
}

for (const decision of ["keep-mine", "take-theirs"] as const) {
	for (const placed of [true, false]) {
		it("distinguishes the same page at PDF handover " + decision + ", placed " + placed, async () => {
			const floating = { ...line("floating", 90, 170), page: undefined };
			const strokes = placed ? [old, other, fresh] : [floating, old, other, fresh];
			const picked = paper("", strokes, [prior], ["Former.pdf"]);
			picked.unknownTop = { left: "picked", middle: { y: 2, x: 1 }, right: [3, 4] };
			picked.unknownByObject.other = { before: "B", after: [4, 7], tool: "future-brush" };
			if (!placed) picked.unknownByObject.floating = { details: [true, "B"] };
			const s = await prepare(1, picked);
			await s.delivery(false);
			const live = paper(s.id, [old, other, fresh], [win, late]);
			live.unknownTop = { first: "live", middle: [3, 1], last: { keep: 9 } };
			live.unknownByObject.other = { before: "A", keep: true };
			const initial = serializePage(live);
			s.disk.externalWrite(s.path, initial);
			await s.ink.reloadExternal(s.id);
			const prefix = s.path.replace(/\.json$/, ".conflict-external-123-");
			const chosen = prefix + (decision === "keep-mine" ? "outgoing.json" : "incoming.json");
			const companion = prefix + (decision === "keep-mine" ? "incoming.json" : "outgoing.json");
			await s.disk.rename(s.copy, chosen);
			s.disk.externalWrite(companion, initial);
			const transfer = vi.spyOn(s.ink, "restoreRevision");
			const save = vi.spyOn(s.store, "saveNow"), preserve = vi.spyOn(s.store, "preserve");
			expect(await s.choose(decision)).toEqual(applied);
			expect(transfer).toHaveBeenCalledOnce();
			expect(save).toHaveBeenCalledOnce();
			expect(preserve).toHaveBeenCalledOnce();
			expect(s.disk.files.get(await preserve.mock.results[0]!.value)).toBe(initial);
			const [id, input] = transfer.mock.calls[0]!;
			const selected = { ...picked, pageId: s.id, pdfPaths: [pdf] };
			expect(id).toBe(s.id);
			expect(serializePage(input)).toBe(serializePage(selected));
			expect(s.disk.files.get(s.path)).toBe(serializePage(selected));
			expect(s.snapshot().history).toEqual([[{ done: 0, undone: 0 }, [], 0]]);
			expect(s.disk.files.get(chosen.replace("-external-", "-resolved-"))).toBe(s.wanted);
			expect(s.disk.files.get(companion.replace("-external-", "-resolved-"))).toBe(initial);

			const disk = new Disk();
			disk.externalWrite(s.path, initial);
			const direct = session(disk);
			await direct.ink.ensureLoaded(id);
			expect(direct.ink.restoreRevision(id, input)).toBe(true);
			expect.soft(direct.ink.carrySource(id)?.unknownTop).toEqual(live.unknownTop);
			expect.soft(direct.ink.carrySource(id)?.unknownByObject).toEqual(live.unknownByObject);
			expect(direct.ink.links(id)).toEqual([prior]);
			direct.ink.save(id);
			expect(await direct.store.flushPage(id)).toBe(true);
			expect.soft(disk.files.get(s.path)).toBe(serializePage({ ...live, strokes, pdfLinks: [prior] }));

			const next = line("pen", 100, 180);
			s.ink.commit(id, next);
			expect(await s.store.flushPage(id)).toBe(true);
			const expected = serializePage({ ...selected, strokes: [...strokes, next] });
			expect.soft(s.disk.files.get(s.path)).toBe(expected);
			const reopened = session(s.disk);
			await reopened.ink.ensureLoaded(id);
			expect.soft(reopened.ink.strokes(id).map(st => st.id)).toEqual(["old", "other", "fresh", "pen"]);
			expect.soft(reopened.ink.links(id)).toEqual([prior]);
			expect.soft(reopened.ink.carrySource(id)?.unknownByObject).toEqual(picked.unknownByObject);
			reopened.ink.save(id);
			expect(await reopened.store.flushPage(id)).toBe(true);
			expect.soft(s.disk.files.get(s.path)).toBe(expected);
		});
	}
}

for (const panes of [1, 0]) {
	for (const metadata of ["only in B", "same id in A", "plain"]) {
		it("the next PDF pen stroke keeps the restored fields " + metadata + ", panes " + panes, async () => {
			const floating = { ...line("floating", 15, 25), page: undefined };
			const chosen = paper("", [floating, old, other, fresh], [prior], ["Former.pdf"]);
			if (metadata !== "plain") {
				chosen.unknownTop.extraPage = { from: "B", flags: [1, 2] };
				chosen.unknownByObject.other = { from: "B", extra: [true, { n: 42 }], tool: "future-brush" };
				chosen.unknownByObject.floating = { source: "B" };
			}
			const s = await prepare(panes, chosen);
			await s.delivery(false);
			if (metadata === "same id in A") {
				const a = paper(s.id, [old, other, fresh], [win, late]);
				a.unknownTop.extraPage = { from: "A" };
				a.unknownByObject.other = { from: "A", oldOnly: true };
				s.disk.externalWrite(s.path, serializePage(a));
				if (panes) await s.ink.reloadExternal(s.id);
			}
			const guard = vi.spyOn(s.ink, "restoreRevision");
			const first = { ...chosen, pageId: s.id, pdfPaths: [pdf] };
			const receipt = s.disk.local.get(key);
			expect(await s.choose()).toEqual(applied);
			expect(guard).toHaveBeenCalledOnce();
			expect(s.disk.files.get(s.path)).toBe(serializePage(first));
			const writer = panes ? s : session(s.disk);
			if (!panes) await writer.open();
			const addition = line("next", 150, 125);
			writer.ink.commit(s.id, addition);
			expect(await writer.store.flushPage(s.id)).toBe(true);
			const after = s.disk.files.get(s.path)!;
			const expected = serializePage({ ...first, strokes: [...first.strokes, addition] });
			expect.soft(after).toBe(expected);
			const cold = session(s.disk);
			await cold.ink.ensureLoaded(s.id);
			expect.soft(cold.ink.strokes(s.id).map(st => st.id)).toEqual(["old", "other", "fresh", "next"]);
			expect.soft(cold.ink.links(s.id)).toEqual([prior]);
			expect.soft(cold.ink.carrySource(s.id)?.unknownTop).toEqual(first.unknownTop);
			expect.soft(cold.ink.carrySource(s.id)?.unknownByObject).toEqual(first.unknownByObject);
			expect.soft(s.disk.files.get(s.path)).toBe(expected);
			expect(s.disk.local.get(key)).toBe(receipt);
		});
	}
}

for (const change of ["ordinary", "split", "pending", "new target", "pieces", "page", "parent", "extra field", "position", "ambiguous"]) {
	it("an unrelated PDF change keeps a pending link intact, " + change, async () => {
		const s = await prepare();
		await s.delivery(true);
		const parts = [line("left", 60, 60, 4), line("right", 70, 60, 5)];
		const split = { ...win, strokeIds: [other.id, ...parts.map(st => st.id)] };
		if (change !== "ordinary") {
			expect(s.panes[0]!.emit({ type: "replace", path: s.id, removed: [other], removedAt: [1],
				inserted: parts, insertedAt: [1, 2] })).toBe(true);
			expect(s.ink.putLinks(s.id, [split, late])).toBe(true);
			expect(await s.store.flushPage(s.id)).toBe(true);
			expect(s.ink.linksFit(s.id, [split, late])).toBe(true);
			expect(s.ink.strokes(s.id).map(st => st.id)).toEqual(["old", "left", "right", "fresh"]);
		}
		const saved = s.ink.links(s.id);
		const revision = paper(s.id, [...s.ink.strokes(s.id)], [...saved]);
		expect(serializePage(revision)).toBe(s.disk.files.get(s.path));
		revision.strokes[0] = line("old", 100, 123);
		if (change === "pending") revision.pdfLinks![1] = { ...late, target: prior.target };
		if (change === "new target") revision.pdfLinks![0] = { ...split, target: prior.target };
		if (change === "pieces") revision.pdfLinks![0] = { ...split, strokeIds: ["other", "right", "left"] };
		if (change === "page") {
			revision.pdfLinks![0] = { ...split, page: 2 };
			for (const i of [1, 2]) revision.strokes[i] = { ...revision.strokes[i]!, page: 2 };
		}
		if (change === "parent") revision.strokes.push(other);
		if (change === "extra field") revision.unknownByObject.left = { hint: "changed" };
		if (change === "ambiguous") {
			const conflict = paper(source, [old, fresh, ...parts], [late, { ...win, strokeIds: ["left", "right"] }], [pdf, "Other.pdf"]);
			s.disk.externalWrite(s.src, serializePage(conflict));
		}
		if (change === "position") revision.strokes[1] = line("left", 61, 60, 4);
		const bytes = serializePage(revision);
		s.disk.externalWrite(s.copy, bytes);
		if (change !== "ordinary" && change !== "split") return refuseBeforeCopy(s);
		const receipt = s.disk.local.get(key);
		expect(await s.choose()).toEqual(applied);
		expect(s.disk.files.get(s.path)).toBe(bytes);
		expect(s.disk.local.get(key)).toBe(receipt);
		const cold = session(s.disk);
		await cold.ink.ensureLoaded(s.id);
		expect(cold.ink.links(s.id)).toEqual(change === "ordinary" ? [win, late] :
			[{ ...win, strokeIds: ["left", "right"] }, late]);
		expect(s.disk.files.get(s.path)).toBe(bytes);
	});
}

for (const decision of ["keep-mine", "take-theirs"] as const) {
	for (const phase of ["unchanged", "before click", "during proof", "after capture"]) {
		it("keeps the two PDF versions that were offered through " + phase + " " + decision, async () => {
			const s = await prepare();
			await s.delivery(false);
			const prefix = s.path.replace(/\.json$/, ".conflict-external-123-");
			const outgoing = prefix + "outgoing.json", incoming = prefix + "incoming.json";
			const [chosen, companion] = decision === "keep-mine" ? [outgoing, incoming] : [incoming, outgoing];
			const original = s.disk.files.get(s.path)!;
			const newer = original.replace("#111111", "#991111");
			await s.disk.rename(s.copy, chosen);
			s.disk.externalWrite(companion, original);
			const stamp = (await s.disk.stat(companion))!;
			const before = s.snapshot();
			let replaced = 0;
			const describe = vi.spyOn(forks, "describeFork");
			const swap = () => {
				s.disk.externalWrite(companion, newer);
				s.disk.setMtime(companion, stamp.mtime);
				replaced++;
			};
			const prove = s.plugin.pdfRestoreGuard.bind(s.plugin);
			vi.spyOn(s.plugin, "pdfRestoreGuard").mockImplementationOnce(async (...args) => {
				const proof = prove(...args);
				if (phase === "during proof") swap();
				const guard = await proof;
				if (guard) {
					const verify = guard.verify;
					vi.spyOn(guard, "verify").mockImplementationOnce(async flag => {
						if (phase === "after capture") swap();
						await verify(flag);
					});
				}
				return guard;
			});
			const backup = vi.spyOn(s.store, "preserve"), save = vi.spyOn(s.store, "saveNow");
			const rename = vi.spyOn(s.disk, "rename");
			const result = await s.choose(decision, () => {
				if (phase === "before click") swap();
			});
			const account = await describe.mock.results[0]?.value;
			const after = s.snapshot(), current = listedCopies();
			const moves = rename.mock.calls.map(([from, to]) => [from, to]);
			const kept = await backup.mock.results[0]?.value;
			const saves = save.mock.calls.length, copies = backup.mock.calls.length;
			const stat = await s.disk.stat(companion) ?? await s.disk.stat(companion.replace("-external-", "-resolved-"));
			const cold = await coldCatalog(s);
			const reopened = [...s.disk.files];
			const actual = new Map(after.files);
			if (phase !== "unchanged" && cold.buttons === 3) {
				const next = session(s.disk);
				await next.open();
				const fresh = await next.choose(decision);
				expect.soft(fresh).toEqual(applied);
				expect.soft(s.disk.files.get(s.path)).toBe(s.wanted);
				expect.soft(s.disk.files.get(companion.replace("-external-", "-resolved-"))).toBe(newer);
			}
			expect.soft(account).toMatchObject({ needsDecision: true, mine: { path: outgoing, readable: true, strokes: 3 },
				theirs: { path: incoming, readable: true, strokes: 3 } });
			expect.soft(newer).not.toBe(original);
			expect.soft(stat).toEqual(stamp);
			expect.soft(replaced).toBe(phase === "unchanged" ? 0 : 1);
			if (phase === "unchanged") {
				expect.soft(result).toEqual(applied);
				expect.soft([saves, copies]).toEqual([1, 1]);
				expect.soft(actual.get(s.path)).toBe(s.wanted);
				expect.soft(actual.get(kept!)).toBe(original);
				expect.soft(actual.get(chosen.replace("-external-", "-resolved-"))).toBe(s.wanted);
				expect.soft(actual.get(companion.replace("-external-", "-resolved-"))).toBe(original);
				expect.soft(cold.listed).toEqual([]);
				expect.soft(cold.buttons).toBe(0);
				return;
			}
			expect.soft(result).toEqual(refused);
			expect.soft([saves, copies, moves.length]).toEqual([0, 0, 0]);
			expect.soft(after.history).toEqual(before.history);
			expect.soft(after.receipt).toBe(before.receipt);
			expect.soft(after.links).toEqual(before.links);
			expect.soft(after.claims).toEqual(before.claims);
			expect.soft(after.writes).toBe(before.writes);
			const intact = new Map(before.files);
			intact.set(companion, newer);
			expect.soft(actual).toEqual(intact);
			expect.soft(new Map(reopened)).toEqual(intact);
			expect.soft(current).toContain(incoming);
			expect.soft(cold.listed).toContain(incoming);
			expect.soft(cold.buttons).toBe(3);
		});
	}
}

for (const decision of ["keep-mine", "take-theirs"] as const) {
	for (const side of ["chosen", "companion"]) {
		it("keeps simultaneous PDF offers separate for " + side + " " + decision, async () => {
			const s = await prepare();
			await s.delivery(false);
			const prefix = s.path.replace(/\.json$/, ".conflict-external-123-");
			const outgoing = prefix + "outgoing.json", incoming = prefix + "incoming.json";
			const [chosen, companion] = decision === "keep-mine" ? [outgoing, incoming] : [incoming, outgoing];
			const original = s.disk.files.get(s.path)!;
			await s.disk.rename(s.copy, chosen);
			s.disk.externalWrite(companion, original);
			const path = side === "chosen" ? chosen : companion;
			const before = await s.disk.stat(path);
			const first = await s.offer();
			const version = s.disk.files.get(path)!.replace("#111111", "#551111");
			expect(version).not.toBe(s.disk.files.get(path));
			s.disk.externalWrite(path, version);
			s.disk.setMtime(path, before!.mtime);
			expect(await s.disk.stat(path)).toEqual(before);
			const second = await s.offer();
			const snapshot = s.snapshot();
			const backup = vi.spyOn(s.store, "preserve"), rename = vi.spyOn(s.disk, "rename");
			expect.soft(await s.press(first, decision)).toEqual(refused);
			expect.soft(s.snapshot()).toEqual(snapshot);
			expect.soft(backup).not.toHaveBeenCalled();
			expect.soft(rename).not.toHaveBeenCalled();
			expect.soft(listedCopies()).toContain(incoming);
			expect.soft(await s.press(second, decision)).toEqual(applied);
			expect.soft(backup).toHaveBeenCalledOnce();
			expect.soft(s.disk.files.get(s.path)).toBe(side === "chosen" ? version : s.wanted);
			for (const path of [chosen, companion]) {
				expect.soft(s.disk.files.get(path.replace("-external-", "-resolved-"))).toBe(new Map(snapshot.files).get(path));
			}
		});
	}
}

for (const decision of ["keep-mine", "take-theirs"] as const) {
	it("holds the PDF decision until the stale dialog finishes " + decision, async () => {
		const s = await prepare();
		await s.delivery(false);
		const prefix = s.path.replace(/\.json$/, ".conflict-external-123-");
		const outgoing = prefix + "outgoing.json", incoming = prefix + "incoming.json";
		const [chosen, companion] = decision === "keep-mine" ? [outgoing, incoming] : [incoming, outgoing];
		const original = s.disk.files.get(s.path)!;
		await s.disk.rename(s.copy, chosen);
		s.disk.externalWrite(companion, original);
		const pause = gate();
		const prove = s.plugin.pdfRestoreGuard.bind(s.plugin);
		const guard = vi.spyOn(s.plugin, "pdfRestoreGuard").mockImplementationOnce(async (...args) => {
			await pause.promise;
			return prove(...args);
		});
		const stale = await s.offer();
		const version = original.replace("#111111", "#661111");
		expect(version).not.toBe(original);
		const stamp = await s.disk.stat(companion);
		s.disk.externalWrite(companion, version);
		s.disk.setMtime(companion, stamp!.mtime);
		const fresh = await s.offer();
		const snapshot = s.snapshot();
		const save = vi.spyOn(s.store, "saveNow"), backup = vi.spyOn(s.store, "preserve"), rename = vi.spyOn(s.disk, "rename");
		const spy = vi.spyOn(forks, "applyForkDecision");
		const click = (buttons: Button[]) => {
			const at = spy.mock.calls.length;
			buttons[decision === "take-theirs" ? 1 : 0]!.click!();
			expect(spy.mock.calls[at]![2]).toBe(decision);
			return spy.mock.results[at]!.value as Promise<forks.ForkOutcome>;
		};
		const busy = click(stale);
		try {
			await vi.advanceTimersByTimeAsync(0);
			expect(guard).toHaveBeenCalledOnce();
			for (let i = 0; i < 2; i++) {
				expect(await click(fresh)).toEqual({ kind: "ignored", wrote: false, stillListed: true });
				expect(guard).toHaveBeenCalledOnce();
				expect(s.snapshot()).toEqual(snapshot);
			}
		} finally {
			pause.release();
		}
		expect(await busy).toEqual(refused);
		expect(s.snapshot()).toEqual(snapshot);
		expect(save).not.toHaveBeenCalled();
		expect(backup).not.toHaveBeenCalled();
		expect(rename).not.toHaveBeenCalled();
		expect(await click(fresh)).toEqual(applied);
		expect(await click(stale)).toEqual({ kind: "ignored", wrote: false, stillListed: false });
		expect(save).toHaveBeenCalledOnce();
		expect(backup).toHaveBeenCalledOnce();
		expect(s.disk.files.get(s.path)).toBe(s.wanted);
		expect(s.disk.files.get(await backup.mock.results[0]!.value)).toBe(original);
		expect(s.disk.files.get(chosen.replace("-external-", "-resolved-"))).toBe(s.wanted);
		expect(s.disk.files.get(companion.replace("-external-", "-resolved-"))).toBe(version);
		spy.mockRestore();
	});
}

const decidedPath = (file: string) => file.replace("-external-", "-resolved-");

async function externalPair(choice: "keep-mine" | "take-theirs", version = "delivered") {
	const s = await prepare();
	await s.delivery(false);
	const prefix = s.path.replace(/\.json$/, ".conflict-external-123-");
	const outgoing = prefix + "outgoing.json", incoming = prefix + "incoming.json";
	const [selected, companion] = choice === "keep-mine" ? [outgoing, incoming] : [incoming, outgoing];
	const live = s.disk.files.get(s.path)!;
	const chosen = version === "live" ? live : version === "unrelated" ? live.replace("#111111", "#441111") : s.wanted;
	const second = version === "live" ? s.wanted : live;
	await s.disk.rename(s.copy, selected);
	if (chosen !== s.wanted) s.disk.externalWrite(selected, chosen);
	s.disk.externalWrite(companion, second);
	const backup = vi.spyOn(s.store, "preserve"), save = vi.spyOn(s.store, "saveNow");
	const transfer = vi.spyOn(s.ink, "restoreRevision");
	return { ...s, live, chosen, second, selected, companion, incoming, backup, save, transfer };
}

async function twoPanePair(choice: "take-theirs" | "keep-mine") {
	const s = await prepare(2);
	await s.delivery(false);
	const prefix = s.path.replace(/\.json$/, ".conflict-external-123-");
	const incoming = prefix + "incoming.json", outgoing = prefix + "outgoing.json";
	const [selected, companion] = choice === "keep-mine" ? [outgoing, incoming] : [incoming, outgoing];
	const live = s.disk.files.get(s.path)!, chosen = live.replace("#111111", "#441111");
	await s.disk.rename(s.copy, selected);
	s.disk.externalWrite(selected, chosen);
	s.disk.externalWrite(companion, live);
	const backup = vi.spyOn(s.store, "preserve"), save = vi.spyOn(s.store, "saveNow");
	const transfer = vi.spyOn(s.ink, "restoreRevision");
	return { ...s, selected, companion, incoming, live, chosen, backup, save, transfer };
}

async function readPairTwice(s: Setup, expected: Map<string, string>, listed: string[]) {
	expect(s.disk.files).toEqual(expected);
	for (let i = 0; i < 2; i++) {
		const disk = new Disk();
		disk.files = new Map(s.disk.files);
		disk.mtimes = new Map(s.disk.mtimes);
		disk.clock = s.disk.clock;
		for (const [k, value] of s.disk.local) disk.local.set(k, structuredClone(value));
		const cold = session(disk);
		await cold.ink.ensureLoaded(s.id);
		const links = [...cold.ink.links(s.id)];
		expect(serializePage(paper(s.id, [...cold.ink.strokes(s.id)], links))).toBe(expected.get(s.path));
		expect(await coldCatalog({ ...s, disk })).toEqual({ listed, buttons: listed.length * 3, links });
		expect(disk.files).toEqual(expected);
	}
}

for (const choice of ["take-theirs", "keep-mine"] as const) {
	for (const second of ["take-theirs", "keep-mine", "new registration", "queued", "before transfer", "fresh"] as const) {
		it("PDF handover readback " + choice + " then " + second, async () => {
			const s = await twoPanePair(choice);
			const buttons = await s.offer(), otherDisplay = await s.offer();
			const original = forks.listForks()[0]!, newer = { ...original, at: original.at + 1 };
			const before = s.snapshot(), expected = new Map(s.disk.files);
			const queued = second === "queued", pre = second === "before transfer";
			const read = s.disk.read.bind(s.disk);
			let interrupt = false, faults = 0;
			vi.spyOn(s.disk, "read").mockImplementation(async path => {
				if (!interrupt || path !== s.path) return read(path);
				interrupt = false;
				faults++;
				if (second === "new registration") {
					const replacement = changedB(s);
					s.disk.externalWrite(s.selected, replacement);
					expected.set(s.selected, replacement);
					forks.recordFork(newer);
				}
				throw new Error("EIO after save");
			});
			if (pre) s.backup.mockRejectedValueOnce(new Error("EIO before backup"));
			else s.save.mockImplementationOnce(async (...args) => {
				if (queued) s.disk.failWriteTimes = 1;
				await PageStore.prototype.saveNow.call(s.store, ...args);
				interrupt = !queued;
			});
			expect(await s.press(buttons, choice)).toEqual(refused);
			await vi.advanceTimersByTimeAsync(0);
			expect(faults).toBe(Number(!queued && !pre));
			if (pre) {
				expect(forks.listForks()[0]).toBe(original);
				expect(buttons.every(b => !b.disabled)).toBe(true);
				expect(s.snapshot()).toEqual(before);
				expect(s.transfer).not.toHaveBeenCalled();
				expect(s.save).not.toHaveBeenCalled();
				expect(await s.press(buttons, choice)).toEqual(applied);
				expect(faults).toBe(0);
				expect(s.store.hasLanded(s.save.mock.calls[0]![1])).toBe(true);
				expect(s.disk.files.get(await s.backup.mock.results[1]!.value)).toBe(s.live);
				expect(s.disk.files.get(s.path)).toBe(s.chosen);
				expect(s.transfer).toHaveBeenCalledOnce();
				expect(s.save).toHaveBeenCalledOnce();
				return;
			}

			const submitted = s.save.mock.calls[0]![1];
			expect(submitted).toBe(s.transfer.mock.calls[0]![1]);
			expect(s.store.hasLanded(submitted)).toBe(!queued);
			expect(s.store.hasQueuedWrite(s.id)).toBe(queued);
			if (queued) expect(s.store.latestUnlanded(s.id)).toBe(submitted);
			const backup = (await s.backup.mock.results[0]!.value)!;
			expected.set(backup, s.live);
			if (!queued) expected.set(s.path, s.chosen);
			expect(s.disk.files).toEqual(expected);
			const current = forks.listForks()[0]!;
			expect.soft(current).not.toBe(original);
			if (second === "new registration") expect(current).toBe(newer);
			expect.soft(buttons.every(b => b.disabled)).toBe(true);
			expect.soft(buttons[0]!.current()).toHaveLength(3);
			expect(s.snapshot().history).toEqual(s.panes.map(() => [{ done: 0, undone: 0 }, [], 0]));
			if (second === "fresh") {
				const freshRow = await s.offer();
				const write = choice === "keep-mine";
				expect(await s.press(freshRow, choice)).toEqual({ ...applied, wrote: write });
				expect(s.transfer).toHaveBeenCalledTimes(1 + Number(write));
				expect(s.save).toHaveBeenCalledTimes(1 + Number(write));
				expect(s.disk.files.get(decidedPath(s.selected))).toBe(s.chosen);
				expect(s.disk.files.get(decidedPath(s.companion))).toBe(s.live);
				expect(s.disk.files.get(backup)).toBe(s.live);
				return;
			}

			const next = second === "take-theirs" || second === "keep-mine" ? second : choice;
			const stale = async (row: Button[], action: typeof choice) => {
				const snapshot = s.snapshot();
				expect.soft(await s.press(row, action)).toEqual({ kind: "ignored", wrote: false, stillListed: true });
				await vi.advanceTimersByTimeAsync(0);
				expect.soft(row.every(b => b.disabled)).toBe(true);
				expect.soft(s.snapshot()).toEqual(snapshot);
				expect.soft(forks.listForks()[0]).toBe(current);
				expect.soft(s.backup).toHaveBeenCalledOnce();
				expect.soft(s.transfer).toHaveBeenCalledOnce();
				expect.soft(s.save).toHaveBeenCalledOnce();
			};
			if (queued) {
				await stale(otherDisplay, next);
				expect(s.store.hasQueuedWrite(s.id)).toBe(true);
				expect(s.store.hasLanded(submitted)).toBe(false);
			}
			const ink = [{ ...old, color: "#441111" }, other, fresh];
			const draw = async (index: number, stroke: InkStroke) => {
				expect(s.panes[index]!.emit({ type: "add", path: s.id, strokes: [stroke] })).toBe(true);
				expect(await s.store.flushPage(s.id)).toBe(true);
				ink.push(stroke);
				const bytes = serializePage(paper(s.id, ink, [win, late]));
				expected.set(s.path, bytes);
				for (const pane of s.panes) expect(serializePage(paper(s.id, [...pane.allStrokes()], [...s.ink.links(s.id)]))).toBe(bytes);
				expect(s.disk.files).toEqual(expected);
			};
			await draw(1, line("intervening", 117, 150));
			await stale(buttons, next);
			if (!queued) await stale(otherDisplay, next === "keep-mine" ? "take-theirs" : "keep-mine");
			expect(s.panes[1]!.history.depth).toEqual({ done: 1, undone: 0 });
			expect(s.disk.local.get(key)).toBe(before.receipt);
			await draw(0, line("following", 117, 170));
			expect(s.panes.map(p => p.history.depth)).toEqual(s.panes.map(() => ({ done: 1, undone: 0 })));
			await readPairTwice(s, expected, [s.incoming]);
		});
	}
}

for (const incident of ["before", "moved", "moved fault", "moved renewed", "write", "write fault", "write renewed"]) {
	it("external PDF retirement evidence " + incident, async () => {
		const write = incident.startsWith("write"), moved = incident.startsWith("moved");
		const renew = incident.endsWith("renewed"), fault = renew || incident.endsWith("fault");
		const s = await externalPair("take-theirs", write ? "unrelated" : "live");
		const to = decidedPath(s.selected), expected = new Map(s.disk.files);
		const rename = s.disk.rename.bind(s.disk), read = s.disk.read.bind(s.disk), stat = s.disk.stat.bind(s.disk);
		let attempted = 0, moves = 0, throws = 0, reads = 0, matches = 0, failures = 0;
		const checks = { decision: 0, refresh: 0 };
		vi.spyOn(s.disk, "rename").mockImplementation(async (from, dest) => {
			if (from !== s.selected || ++attempted > 1) return rename(from, dest);
			if (moved) {
				await rename(from, dest);
				moves++;
			}
			throws++;
			throw new Error("EIO at rename");
		});
		const buttons = await s.offer(), otherDisplay = await s.offer();
		const original = forks.listForks()[0]!, newer = { ...original, at: original.at + 1 };
		const refresh = vi.spyOn(ForkResolutionModal.prototype, "onOpen");
		const readSpy = vi.spyOn(s.disk, "read").mockImplementation(async path => {
			if (!throws || path !== to) return read(path);
			reads++;
			const result = await read(path);
			if (result === s.chosen) matches++;
			return result;
		});
		const statSpy = vi.spyOn(s.disk, "stat").mockImplementation(async path => {
			if (throws && path === s.selected) {
				if (refresh.mock.calls.length) checks.refresh++;
				else checks.decision++;
				if ((fault || incident === "before") && !failures) {
					if (renew) {
						s.disk.externalWrite(path, changedB(s));
						forks.recordFork(newer);
					}
					failures++;
					throw new Error("EIO on source stat");
				}
			}
			return stat(path);
		});
		const result = await s.press(buttons, "take-theirs");
		await vi.advanceTimersByTimeAsync(0);
		readSpy.mockRestore();
		statSpy.mockRestore();
		refresh.mockRestore();
		expect({ attempted, moves, throws, reads, matches, failures }).toEqual({
			attempted: 1, moves: Number(moved), throws: 1, reads: Number(!write), matches: Number(moved), failures: Number(fault),
		});
		expect.soft(checks).toEqual({ decision: Number(write || moved), refresh: Number(write || renew) });
		const listed = !moved || renew;
		expect.soft(result).toEqual(write || (moved && !fault)
			? { kind: "applied", wrote: write, stillListed: listed, why: "PDF_RESTORE_RETIREMENT_INCOMPLETE" }
			: { ...refused, stillListed: listed });
		if (renew) expect.soft(forks.listForks()[0]).toBe(newer);
		else if (!listed) expect.soft(listedCopies()).toEqual([]);
		else if (write) {
			expect.soft(listedCopies()).toEqual([s.incoming]);
			expect.soft(forks.listForks()[0]).not.toBe(original);
		} else expect.soft(forks.listForks()[0]).toBe(original);
		if (moved) {
			expected.delete(s.selected);
			expected.set(to, s.chosen);
		}
		if (renew) expected.set(s.selected, changedB(s));
		if (write) {
			expected.set(s.path, s.chosen);
			expected.set((await s.backup.mock.results[0]!.value)!, s.live);
		}
		expect(s.disk.files).toEqual(expected);
		if (moved || write) {
			for (const [stale, choice] of [[otherDisplay, "keep-mine"], [buttons, "take-theirs"]] as const) {
				const before = s.snapshot();
				expect.soft(await s.press(stale, choice)).toEqual({ kind: "ignored", wrote: false, stillListed: listed });
				await vi.advanceTimersByTimeAsync(0);
				expect.soft(stale.every(b => b.disabled)).toBe(true);
				expect.soft(stale[0]!.current()).toHaveLength(listed ? 3 : 0);
				expect.soft(s.snapshot()).toEqual(before);
			}
		}
		if (listed && !renew) {
			const retry = write ? await s.offer() : buttons;
			expect(retry.every(b => !b.disabled)).toBe(true);
			expect(await s.press(retry, "take-theirs")).toEqual({ ...applied, wrote: false });
			for (const path of [s.selected, s.companion]) {
				expected.set(decidedPath(path), expected.get(path)!);
				expected.delete(path);
			}
		}
		expect(s.backup).toHaveBeenCalledTimes(Number(write));
		expect(s.transfer).toHaveBeenCalledTimes(Number(write));
		expect(s.save).toHaveBeenCalledTimes(Number(write));
		const pen = line("following", 120, 170);
		expect(s.panes[0]!.emit({ type: "add", path: s.id, strokes: [pen] })).toBe(true);
		expect(await s.store.flushPage(s.id)).toBe(true);
		const first = write ? { ...old, color: "#441111" } : old;
		expected.set(s.path, serializePage(paper(s.id, [first, other, fresh, pen], [win, late])));
		await readPairTwice(s, expected, renew ? [s.incoming] : []);
	});
}

for (const incident of ["unreadable claim", "unreadable comparison", "unreadable before rename", "changed before rename", "uncertain stat"]) {
	it("already live PDF with " + incident, async () => {
		const s = await externalPair("take-theirs", "live");
		const rename = s.disk.rename.bind(s.disk);
		let attempted = false, checking = false, fault = false;
		vi.spyOn(s.disk, "rename").mockImplementation(async (from, to) => {
			if (from === s.selected) {
				attempted = true;
				if (incident === "uncertain stat") throw new Error("EIO");
			}
			await rename(from, to);
		});
		const buttons = await s.offer(), rec = forks.listForks()[0]!;
		const stat = s.disk.stat.bind(s.disk), read = s.disk.read.bind(s.disk);
		const before = s.snapshot(), expected = new Map(s.disk.files);
		let reads = 0;
		vi.spyOn(s.disk, "stat").mockImplementation(async path => {
			if (path === decidedPath(s.selected)) {
				checking = true;
				if (incident === "changed before rename") {
					s.disk.externalWrite(s.path, changedB(s));
					expected.set(s.path, changedB(s));
				}
			}
			if (attempted && path === s.selected && incident === "uncertain stat") throw new Error("EIO");
			return stat(path);
		});
		vi.spyOn(s.disk, "read").mockImplementation(async path => {
			if (path === s.path) {
				reads++;
				if ((incident === "unreadable claim" && reads === 1) ||
					(incident === "unreadable comparison" && reads === 2) ||
					(incident === "unreadable before rename" && checking)) {
					fault = true;
					throw new Error("EIO");
				}
			}
			return read(path);
		});
		expect.soft(await s.press(buttons, "take-theirs")).toEqual(refused);
		expect.soft(attempted).toBe(incident === "uncertain stat");
		expect.soft(fault).toBe(incident.startsWith("unreadable"));
		expect.soft(forks.listForks()[0]).toBe(rec);
		expect.soft(s.snapshot().history).toEqual(before.history);
		expect.soft(s.disk.files).toEqual(expected);
		expect.soft(s.backup).not.toHaveBeenCalled();
		expect.soft(s.transfer).not.toHaveBeenCalled();
		expect.soft(s.save).not.toHaveBeenCalled();
	});
}

for (const newer of [false, true]) {
	it("holds an interrupted PDF retirement when live ink changes during the first move, newer " + newer, async () => {
		const s = await externalPair("take-theirs", "live");
		const rename = s.disk.rename.bind(s.disk);
		const pen = line("during", 100, 180), next = line("next", 140, 230);
		vi.spyOn(s.disk, "rename").mockImplementation(async (from, to) => {
			await rename(from, to);
			if (from !== s.selected) return;
			s.ink.commit(s.id, pen);
			await s.store.flushPage(s.id);
			if (newer) {
				s.disk.externalWrite(from, changedB(s));
				forks.recordFork(replacement);
			}
			throw new Error("EIO");
		});
		const buttons = await s.offer(), otherDisplay = await s.offer(), before = s.snapshot();
		const rec = forks.listForks()[0]!, replacement = { ...rec, at: rec.at + 1 };
		const expected = new Map(s.disk.files);
		expected.set(s.path, serializePage(paper(s.id, [old, other, fresh, pen], [win, late])));
		expected.delete(s.selected);
		expected.set(decidedPath(s.selected), s.live);
		if (newer) expected.set(s.selected, changedB(s));
		const retired = async (row: Button[]) => {
			await vi.advanceTimersByTimeAsync(0);
			expect.soft(row.map(b => b.disabled)).toEqual([true, true, true]);
			const current = row[0]!.current();
			expect.soft(current).toHaveLength(newer ? 3 : 0);
			expect.soft(current.every(b => !row.includes(b) && !b.disabled)).toBe(true);
			expect.soft(view.notices).toEqual([forks.refusalFor(rec, "take-theirs")]);
			if (newer) expect.soft(forks.listForks()[0]).toBe(replacement);
			else expect.soft(listedCopies()).toEqual([]);
			expect.soft(s.snapshot().history).toEqual(before.history);
			expect.soft(s.disk.files).toEqual(expected);
		};
		expect.soft(await s.press(buttons, "take-theirs")).toEqual({ ...refused, stillListed: newer });
		await retired(buttons);
		s.ink.commit(s.id, next);
		expect(await s.store.flushPage(s.id)).toBe(true);
		expected.set(s.path, serializePage(paper(s.id, [old, other, fresh, pen, next], [win, late])));
		for (const stale of [otherDisplay, buttons]) {
			expect.soft(await s.press(stale, "take-theirs")).toEqual({ kind: "ignored", wrote: false, stillListed: newer });
			await retired(stale);
		}
		expect.soft(s.backup).not.toHaveBeenCalled();
		expect.soft(s.transfer).not.toHaveBeenCalled();
		expect.soft(s.save).not.toHaveBeenCalled();
		const cold = { listed: newer ? [s.incoming] : [], buttons: newer ? 3 : 0, links: [win, late] };
		expect.soft(await coldCatalog(s)).toEqual(cold);
		expect.soft(await coldCatalog(s)).toEqual(cold);
		expect.soft(s.disk.files).toEqual(expected);
	});
}

for (const incident of ["first moved", "second failed", "new registration", "clean"]) {
	it("already live PDF retirement " + incident, async () => {
		const s = await externalPair("take-theirs", "live");
		const newer = incident === "new registration", clean = incident === "clean";
		const rename = s.disk.rename.bind(s.disk), moves: string[] = [];
		vi.spyOn(s.disk, "rename").mockImplementation(async (from, to) => {
			if (from !== s.selected && from !== s.companion) return rename(from, to);
			moves.push(from);
			if (incident === "second failed" && from === s.companion) throw new Error("EIO");
			await rename(from, to);
			if (newer) {
				s.disk.externalWrite(s.selected, changedB(s));
				forks.recordFork(next);
			}
			if (newer || incident === "first moved") throw new Error("EIO");
		});
		const buttons = await s.offer();
		const first = forks.listForks()[0]!, next = { ...first, at: first.at + 1 };
		const before = s.snapshot(), expected = new Map(s.disk.files);
		expect(s.chosen).toBe(s.live);
		expect(s.second).not.toBe(s.live);
		const result = await s.press(buttons, "take-theirs");
		expect.soft(result).toEqual({ kind: "applied", wrote: false, stillListed: newer,
			...(!clean ? { why: "PDF_RESTORE_RETIREMENT_INCOMPLETE" } : {}) });
		if (newer) expect.soft(forks.listForks()[0]).toBe(next);
		else expect.soft(forks.listForks()).toEqual([]);
		await vi.advanceTimersByTimeAsync(0);
		expect.soft(view.buttons).toHaveLength(newer ? 3 : 0);
		expect.soft(moves).toEqual(clean || incident === "second failed" ? [s.selected, s.companion] : [s.selected]);
		expected.delete(s.selected);
		expected.set(decidedPath(s.selected), s.live);
		if (newer) expected.set(s.selected, changedB(s));
		if (clean) {
			expected.delete(s.companion);
			expected.set(decidedPath(s.companion), s.second);
		}
		expect.soft(s.disk.files).toEqual(expected);
		expect.soft(s.snapshot().history).toEqual(before.history);
		expect.soft(s.snapshot().writes).toBe(before.writes);
		const pen = line("pen", 100, 180);
		s.ink.commit(s.id, pen);
		expect(await s.store.flushPage(s.id)).toBe(true);
		expected.set(s.path, serializePage(paper(s.id, [old, other, fresh, pen], [win, late])));
		const saved = s.snapshot();
		expect.soft(await s.press(buttons, "take-theirs")).toEqual({ kind: "ignored", wrote: false, stillListed: newer });
		expect.soft(s.snapshot()).toEqual(saved);
		expect.soft(s.backup).not.toHaveBeenCalled();
		expect.soft(s.transfer).not.toHaveBeenCalled();
		expect.soft(s.save).not.toHaveBeenCalled();
		const cold = { listed: newer ? [s.incoming] : [], buttons: newer ? 3 : 0, links: [win, late] };
		expect.soft(await coldCatalog(s)).toEqual(cold);
		expect.soft(await coldCatalog(s)).toEqual(cold);
		expect.soft(s.disk.files).toEqual(expected);
	});
}

for (const retry of ["unchanged", "new pen", "independent display", "keep mine"]) {
	it("already live PDF retry after no move " + retry, async () => {
		const s = await externalPair("take-theirs", "live");
		const rename = s.disk.rename.bind(s.disk);
		let attempts = 0;
		vi.spyOn(s.disk, "rename").mockImplementation(async (from, to) => {
			if (from === s.selected && ++attempts === 1) throw new Error("EIO");
			await rename(from, to);
		});
		const buttons = await s.offer(), first = forks.listForks()[0]!;
		const independent = retry === "independent display" ? await s.offer() : undefined;
		const before = s.snapshot();
		expect(await s.press(buttons, "take-theirs")).toEqual(refused);
		expect(buttons.every(b => !b.disabled)).toBe(true);
		expect(buttons[0]!.current()).toEqual(buttons);
		expect(view.notices).toEqual([forks.refusalFor(first, "take-theirs")]);
		expect(forks.listForks()[0]).toBe(first);
		expect(s.snapshot()).toEqual(before);
		expect(attempts).toBe(1);
		expect(s.backup).not.toHaveBeenCalled();
		expect(s.transfer).not.toHaveBeenCalled();
		expect(s.save).not.toHaveBeenCalled();
		const pen = line("pen", 100, 180);
		if (retry === "new pen" || independent) {
			s.ink.commit(s.id, pen);
			expect(await s.store.flushPage(s.id)).toBe(true);
			expect(s.disk.files.get(s.path)).toBe(serializePage(paper(s.id, [old, other, fresh, pen], [win, late])));
			if (!independent) {
				const saved = s.snapshot();
				expect.soft(await s.press(buttons, "take-theirs")).toEqual(refused);
				expect.soft(s.snapshot()).toEqual(saved);
				expect.soft(forks.listForks()[0]).toBe(first);
				expect.soft(attempts).toBe(1);
				expect.soft(s.backup).not.toHaveBeenCalled();
				expect.soft(s.transfer).not.toHaveBeenCalled();
				expect.soft(s.save).not.toHaveBeenCalled();
			}
		}
		const write = retry !== "unchanged", mine = retry === "keep mine";
		const expected = new Map(s.disk.files);
		expect(attempts).toBe(1);
		const consent = retry === "new pen" ? await s.offer() : independent ?? buttons;
		expect(await s.press(consent, mine ? "keep-mine" : "take-theirs")).toEqual({ ...applied, wrote: write });
		if (write) {
			expected.set((await s.backup.mock.results[0]!.value)!, expected.get(s.path)!);
			expected.set(s.path, mine ? s.second : s.chosen);
		} else expect(s.snapshot().history).toEqual(before.history);
		for (const path of [s.selected, s.companion]) {
			expected.set(decidedPath(path), expected.get(path)!);
			expected.delete(path);
		}
		expect.soft(s.disk.files).toEqual(expected);
		expect.soft(attempts).toBe(2);
		expect.soft(s.backup).toHaveBeenCalledTimes(Number(write));
		expect.soft(s.transfer).toHaveBeenCalledTimes(Number(write));
		expect.soft(s.save).toHaveBeenCalledTimes(Number(write));
		expect.soft(listedCopies()).toEqual([]);
		const links = mine ? [prior] : [win, late];
		s.ink.commit(s.id, pen);
		expect(await s.store.flushPage(s.id)).toBe(true);
		expected.set(s.path, serializePage(paper(s.id, [old, other, fresh, pen], links)));
		const cold = { listed: [], buttons: 0, links };
		expect.soft(await coldCatalog(s)).toEqual(cold);
		expect.soft(await coldCatalog(s)).toEqual(cold);
		expect.soft(s.disk.files).toEqual(expected);
	});
}

for (const choice of ["keep-mine", "take-theirs"] as const) {
	for (const version of ["live", "unrelated"]) {
		for (const edit of ["selected", "companion", "unchanged"]) {
			it("PDF pair at first click " + choice + " " + version + " " + edit, async () => {
				const s = await externalPair(choice, version);
				const proof = vi.spyOn(s.plugin, "pdfRestoreGuard");
				const buttons = await s.offer();
				const file = edit === "selected" ? s.selected : s.companion;
				const text = s.disk.files.get(file)!;
				const changed = text.replace(/#[0-9a-f]{6}/, "#771111");
				expect(changed).not.toBe(text);
				if (edit !== "unchanged") {
					const stamp = (await s.disk.stat(file))!;
					s.disk.externalWrite(file, changed);
					s.disk.setMtime(file, stamp.mtime);
					expect(await s.disk.stat(file)).toEqual(stamp);
				}
				const before = s.snapshot();
				const outcome = await s.press(buttons, choice);
				if (edit !== "unchanged") {
					expect.soft(outcome).toEqual(refused);
					expect.soft(s.snapshot()).toEqual(before);
					expect.soft(s.backup).not.toHaveBeenCalled();
					expect.soft(s.transfer).not.toHaveBeenCalled();
					expect.soft(s.save).not.toHaveBeenCalled();
					const cold = await coldCatalog(s);
					expect.soft(cold).toEqual({ listed: [s.incoming], buttons: 3, links: [win, late] });
					expect.soft(await coldCatalog(s)).toEqual(cold);
					if (!cold.buttons) return;
					const fresh = session(s.disk);
					await fresh.open();
					expect((await fresh.choose(choice)).kind).toBe("applied");
				} else {
					const write = choice === "keep-mine" || version !== "live";
					expect(outcome).toEqual({ ...applied, wrote: write });
					expect(s.backup).toHaveBeenCalledTimes(Number(write));
					expect(s.transfer).toHaveBeenCalledTimes(Number(write));
					expect(s.save).toHaveBeenCalledTimes(Number(write));
					if (write) {
						expect(await proof.mock.results[0]!.value).toBeUndefined();
						expect(s.disk.files.get(await s.backup.mock.results[0]!.value)).toBe(s.live);
					} else expect(s.snapshot().history).toEqual(before.history);
				}
				const selected = edit === "selected" ? changed : s.chosen;
				expect(s.disk.files.get(s.path)).toBe(selected);
				expect(s.disk.files.get(decidedPath(s.selected))).toBe(selected);
				expect(s.disk.files.get(decidedPath(s.companion))).toBe(edit === "companion" ? changed : s.second);
			});
		}
	}

	for (const side of ["selected", "companion"] as const) {
		for (const identity of ["wrong", "absent"]) {
			it("PDF pair declared owner " + choice + " " + side + " " + identity, async () => {
				const s = await externalPair(choice);
				const file = s[side], data = JSON.parse(s.disk.files.get(file)!);
				if (identity === "wrong") data.pageId = source;
				else delete data.pageId;
				s.disk.externalWrite(file, JSON.stringify(data));
				const before = s.snapshot();
				expect.soft(await s.choose(choice)).toEqual(refused);
				expect.soft(s.snapshot()).toEqual(before);
				expect.soft(s.backup).not.toHaveBeenCalled();
				expect.soft(s.transfer).not.toHaveBeenCalled();
				expect.soft(s.save).not.toHaveBeenCalled();
				expect.soft(listedCopies()).toEqual([s.incoming]);
			});
		}
	}

	for (const when of ["display", "retirement"]) {
		it("PDF pair newer registration " + choice + " " + when, async () => {
			const s = await externalPair(choice);
			if (when === "retirement") {
				const rename = s.disk.rename.bind(s.disk);
				vi.spyOn(s.disk, "rename").mockImplementation(async (from, to) => {
					await rename(from, to);
					if (from === s.selected) {
						s.disk.externalWrite(from, changedB(s));
						forks.recordFork(next);
					}
				});
			}
			const buttons = await s.offer();
			const first = forks.listForks()[0]!;
			const next = { ...first, at: first.at + 1 };
			const before = s.snapshot();
			if (when === "display") forks.recordFork(next);
			const result = await s.press(buttons, choice);
			expect.soft(forks.listForks()[0]).toBe(next);
			if (when === "display") {
				expect.soft(result).toEqual({ kind: "ignored", wrote: false, stillListed: true });
				expect.soft(s.snapshot()).toEqual(before);
				expect.soft(s.backup).not.toHaveBeenCalled();
				expect.soft(s.transfer).not.toHaveBeenCalled();
				expect.soft(s.save).not.toHaveBeenCalled();
			} else {
				expect.soft(result).toEqual({ kind: "applied", wrote: true, stillListed: true, why: "PDF_RESTORE_RETIREMENT_INCOMPLETE" });
				expect.soft(s.disk.files.get(decidedPath(s.selected))).toBe(s.chosen);
				expect.soft(s.disk.files.get(s.selected)).toBe(changedB(s));
				expect.soft(s.disk.files.get(s.companion)).toBe(s.second);
				expect.soft(s.disk.files.get(await s.backup.mock.results[0]!.value)).toBe(s.live);
				expect.soft(s.save).toHaveBeenCalledOnce();
			}
		});
	}

	for (const incident of ["occupied", "throw before", "throw after"]) {
		it("PDF pair first rename " + choice + " " + incident, async () => {
			const s = await externalPair(choice);
			const to = decidedPath(s.selected), moved = incident === "throw after";
			const src = s.disk.files.get(s.src)!;
			const occupied = changedB(s);
			if (incident === "occupied") s.disk.externalWrite(to, occupied);
			let attempts = 0;
			const rename = s.disk.rename.bind(s.disk);
			vi.spyOn(s.disk, "rename").mockImplementation(async (from, target) => {
				if (from !== s.selected || ++attempts > 1) return rename(from, target);
				if (moved) await rename(from, target);
				throw new Error("EIO");
			});
			const stale = await s.offer();
			const result = await s.press(stale, choice);
			expect.soft(result).toEqual({ kind: "applied", wrote: true, stillListed: !moved, why: "PDF_RESTORE_RETIREMENT_INCOMPLETE" });
			expect.soft(listedCopies()).toEqual(moved ? [] : [s.incoming]);
			const kept = await s.backup.mock.results[0]!.value;
			const expected = new Map([[s.path, s.chosen], [s.src, src], [kept!, s.live],
				[moved ? to : s.selected, s.chosen], [s.companion, s.second]]);
			if (incident === "occupied") expected.set(to, occupied);
			expect.soft(s.disk.files).toEqual(expected);
			const pen = line("pen", 100, 180);
			s.panes[0]!.history.record({ type: "add", path: s.id, strokes: [pen] });
			if (!moved) {
				const newer = s.second.replace("#111111", "#991111");
				s.disk.externalWrite(s.companion, newer);
				expected.set(s.companion, newer);
				await s.offer();
			}
			const before = s.snapshot();
			expect.soft(await s.press(stale, choice)).toEqual({ kind: "ignored", wrote: false, stillListed: !moved });
			expect.soft(s.snapshot()).toEqual(before);
			expect.soft(s.backup).toHaveBeenCalledOnce();
			expect.soft(s.transfer).toHaveBeenCalledOnce();
			expect.soft(s.save).toHaveBeenCalledOnce();
			expect.soft(attempts).toBe(incident === "occupied" ? 0 : 1);
			expect.soft(s.disk.files).toEqual(expected);
			s.ink.commit(s.id, pen);
			expect(await s.store.flushPage(s.id)).toBe(true);
			expected.set(s.path, serializePage(paper(s.id, [old, other, fresh, pen], [prior])));
			expect.soft(s.disk.files).toEqual(expected);
			const cold = await coldCatalog(s);
			expect.soft(cold).toEqual({ listed: moved ? [] : [s.incoming], buttons: moved ? 0 : 3, links: [prior] });
			expect.soft(await coldCatalog(s)).toEqual(cold);
			expect.soft(s.disk.files).toEqual(expected);
		});
	}
}

for (const choice of ["keep-mine", "take-theirs"] as const) {
	for (const incident of ["clean", "second fails", "second changes", "first read fails", "first stat fails"]) {
		it("reports the saved PDF after the first version moves, " + choice + ", " + incident, async () => {
			const s = await prepare();
			await s.delivery(false);
			const prefix = s.path.replace(/\.json$/, ".conflict-external-123-");
			const outgoing = prefix + "outgoing.json", incoming = prefix + "incoming.json";
			const [first, second] = choice === "keep-mine" ? [outgoing, incoming] : [incoming, outgoing];
			const decided = (p: string) => p.replace("-external-", "-resolved-");
			const live = s.disk.files.get(s.path)!, src = s.disk.files.get(s.src)!;
			await s.disk.rename(s.copy, first);
			s.disk.externalWrite(second, live);
			const newer = changedB(s), moves: string[] = [];
			const rename = s.disk.rename.bind(s.disk);
			const save = vi.spyOn(s.store, "saveNow"), backup = vi.spyOn(s.store, "preserve");
			vi.spyOn(s.disk, "rename").mockImplementation(async (from, to) => {
				if (from === first || from === second) moves.push(from);
				if (from === second && incident === "second fails") throw new Error("EIO");
				await rename(from, to);
				if (from === first && incident === "second changes") s.disk.externalWrite(second, newer);
			});
			const read = s.disk.read.bind(s.disk), stat = s.disk.stat.bind(s.disk);
			const checks: string[] = [];
			let refusedOnce = false;
			const inspect = (step: string) => {
				if (!moves.length || refusedOnce) return;
				checks.push(step);
				if (incident !== step) return;
				refusedOnce = true;
				throw new Error("EIO");
			};
			vi.spyOn(s.disk, "read").mockImplementation(async path => {
				if (path === decided(first)) inspect("first read fails");
				return read(path);
			});
			vi.spyOn(s.disk, "stat").mockImplementation(async path => {
				if (path === first) inspect("first stat fails");
				return stat(path);
			});
			const buttons = await s.offer();
			const result = await s.press(buttons, choice);
			if (incident.startsWith("first")) {
				expect(refusedOnce).toBe(true);
				expect(checks).toEqual(incident === "first read fails" ? [incident] : ["first read fails", incident]);
			}
			expect.soft(await s.press(buttons, choice)).toEqual({ kind: "ignored", wrote: false, stillListed: false });
			const current = listedCopies();
			const kept = await backup.mock.results[0]!.value;
			const cold = await coldCatalog(s);
			const found = await findInkOffPage(s.disk, [s.path.slice(0, s.path.lastIndexOf("/"))], {
				censusReady: true, notesFor: () => [], pdfHeadAt: async () => null,
			});
			const expected = new Map([[s.path, s.wanted], [s.src, src], [kept!, live], [decided(first), s.wanted],
				[incident === "clean" ? decided(second) : second, incident === "second changes" ? newer : live]]);
			expect(moves).toEqual(incident === "second changes" || incident.startsWith("first") ? [first] : [first, second]);
			expect(save).toHaveBeenCalledOnce();
			expect(backup).toHaveBeenCalledOnce();
			expect(s.disk.files).toEqual(expected);
			expect(cold.links).toEqual([prior]);
			expect(found.unchecked).toBe(false);
			expect(found.rows.map(r => r.path)).toContain(decided(first));
			if (incident === "clean") {
				expect(result).toEqual(applied);
				expect(cold.listed).toEqual([]);
				expect(cold.buttons).toBe(0);
				return;
			}
			expect.soft(result).toEqual({ kind: "applied", wrote: true, stillListed: false, why: "PDF_RESTORE_RETIREMENT_INCOMPLETE" });
			expect.soft(current).not.toContain(incoming);
			expect.soft(cold.listed).toEqual([]);
			expect.soft(cold.buttons).toBe(0);
			expect.soft(found.rows.map(r => r.path)).toContain(second);
			expect.soft(await coldCatalog(s)).toEqual(cold);
			expect.soft(s.disk.files).toEqual(expected);
		});
	}
}


for (const decision of ["keep-mine", "take-theirs"] as const) {
	for (const change of ["chosen", "companion", "neither"] as const) {
		it("keeps both external PDF revisions available when either changes during " + decision + ", " + change, async () => {
			const s = await prepare();
			await s.delivery(false);
			const prefix = s.path.replace(/\.json$/, ".conflict-external-123-");
			const outgoing = prefix + "outgoing.json", incoming = prefix + "incoming.json";
			const [chosen, companion] = decision === "keep-mine" ? [outgoing, incoming] : [incoming, outgoing];
			const before = s.disk.files.get(s.path)!;
			await s.disk.rename(s.copy, chosen);
			s.disk.externalWrite(companion, before);
			const replacement = changedB(s);
			const note = inlineInk.restoreRevision.bind(inlineInk);
			const lookup = vi.spyOn(inlineInk, "restoreRevision").mockImplementationOnce(async (...args) => {
				const result = await note(...args);
				if (change !== "neither") s.disk.externalWrite(change === "chosen" ? chosen : companion, replacement);
				return result;
			});
			const result = await s.choose(decision);
			expect(lookup).toHaveBeenCalledOnce();
			if (change === "neither") {
				expect(result).toEqual(applied);
				expect(s.disk.files.get(s.path)).toBe(s.wanted);
				expect(s.disk.files.get(chosen.replace("-external-", "-resolved-"))).toBe(s.wanted);
				expect(s.disk.files.get(companion.replace("-external-", "-resolved-"))).toBe(before);
				return;
			}
			expect.soft(result).toEqual(refused);
			expect.soft(s.disk.files.get(s.path)).toBe(before);
			expect.soft(s.disk.files.get(chosen)).toBe(change === "chosen" ? replacement : s.wanted);
			expect.soft(s.disk.files.get(companion)).toBe(change === "companion" ? replacement : before);
			expect.soft(forks.listForks().map(f => f.incomingPath)).toContain(incoming);
		});
	}
}

for (const phase of ["inline", "closed", "written", "name"] as const) {
	it("keeps a changed B listed at " + phase, async () => {
		const s = await prepare(phase === "closed" ? 0 : 1);
		await s.delivery(false);
		const replacement = changedB(s);
		let copy = s.copy;
		let switched = 0, stillOffered = false, soughtName = false;
		const change = () => {
			expect(s.disk.files.get(copy)).toBe(s.wanted);
			stillOffered = listedCopies().includes(copy);
			s.disk.externalWrite(copy, replacement);
			switched++;
		};
		if (phase === "inline") {
			const note = inlineInk.restoreRevision.bind(inlineInk);
			vi.spyOn(inlineInk, "restoreRevision").mockImplementationOnce(async (...args) => {
				const result = await note(...args);
				change();
				return result;
			});
		} else if (phase === "closed") {
			const hand = s.ink.restoreRevision.bind(s.ink);
			vi.spyOn(s.ink, "restoreRevision").mockImplementationOnce((...args) => {
				const took = hand(...args);
				expect(took).toBe(false);
				change();
				return took;
			});
		} else if (phase === "written") {
			const stat = s.disk.stat.bind(s.disk);
			vi.spyOn(s.disk, "stat").mockImplementation(async p => {
				if (p.includes(".conflict-resolved-")) soughtName = true;
				return stat(p);
			});
			const save = s.store.saveNow.bind(s.store);
			vi.spyOn(s.store, "saveNow").mockImplementationOnce(async (...args) => {
				await save(...args);
				expect(s.store.hasLanded(args[1])).toBe(true);
				expect(s.disk.files.get(s.path)).toBe(s.wanted);
				change();
			});
		} else {
			copy = s.path.replace(".json", ".sync-conflict-20261217-101500-ABCDEFG.json");
			await s.disk.rename(s.copy, copy);
			const stat = s.disk.stat.bind(s.disk);
			vi.spyOn(s.disk, "stat").mockImplementation(async p => {
				const result = await stat(p);
				if (!switched && p.includes(".conflict-resolved-sync-")) change();
				return result;
			});
		}
		await observeChoice(s)(copy, replacement, phase === "written" || phase === "name");
		expect(switched).toBe(1);
		expect(stillOffered).toBe(true);
		expect(soughtName).toBe(false);
		expect([...s.disk.files.keys()].some(p => p.includes(".conflict-resolved-"))).toBe(false);
	});
}

it("keeps B in both catalogs when its rename fails after the one live write", async () => {
	const s = await prepare();
	await s.delivery(false);
	s.disk.failRenameWhen = from => from === s.copy;
	s.disk.failRenameTimes = 1;
	await observeChoice(s)(s.copy, s.wanted, true, false);
	expect(s.disk.failRenameTimes).toBe(0);
});

it("does not forget a new B that appears at the old name during retirement", async () => {
	const s = await prepare();
	await s.delivery(false);
	const replacement = changedB(s);
	const rename = s.disk.rename.bind(s.disk);
	vi.spyOn(s.disk, "rename").mockImplementation(async (from, to) => {
		await rename(from, to);
		if (from === s.copy) s.disk.externalWrite(from, replacement);
	});
	await observeChoice(s)(s.copy, replacement, true);
	expect(s.disk.files.get(s.copy.replace(".conflict-", ".conflict-resolved-"))).toBe(s.wanted);
});

it("applies a changed B only on an explicit fresh decision", async () => {
	const s = await prepare();
	await s.delivery(false);
	const replacement = changedB(s);
	const note = inlineInk.restoreRevision.bind(inlineInk);
	vi.spyOn(inlineInk, "restoreRevision").mockImplementationOnce(async (...args) => {
		const result = await note(...args);
		s.disk.externalWrite(s.copy, replacement);
		return result;
	});
	const save = vi.spyOn(s.store, "saveNow");
	expect(await s.choose()).toEqual(refused);
	await vi.advanceTimersByTimeAsync(0);
	expect(save).not.toHaveBeenCalled();
	expect(listedCopies()).toContain(s.copy);
	expect(await s.choose()).toEqual(applied);
	expect(save).toHaveBeenCalledOnce();
	expect(s.disk.files.get(s.path)).toBe(replacement);
	expect(s.disk.files.get(s.copy.replace(".conflict-", ".conflict-resolved-"))).toBe(replacement);
	expect((await coldCatalog(s)).listed).toEqual([]);
});

for (const kind of ["text", "missing", "unreadable"] as const) {
	it("checks raw B before the backup on " + kind, async () => {
		const s = await prepare();
		await s.delivery(false);
		const proof = s.plugin.pdfRestoreGuard.bind(s.plugin);
		let changed = false;
		vi.spyOn(s.plugin, "pdfRestoreGuard").mockImplementationOnce(async (...args) => {
			const result = await proof(...args);
			expect(result).toBeDefined();
			if (kind === "missing") await s.disk.remove(s.copy);
			else if (kind === "text") s.disk.externalWrite(s.copy, s.wanted + "\n");
			else {
				const read = s.disk.read.bind(s.disk);
				vi.spyOn(s.disk, "read").mockImplementation(async p => {
					if (p === s.copy) throw new Error("B unavailable");
					return read(p);
				});
			}
			changed = true;
			return result;
		});
		const preserve = vi.spyOn(s.store, "preserve"), save = vi.spyOn(s.store, "saveNow");
		const history = s.snapshot().history, live = s.disk.files.get(s.path);
		expect.soft(await s.choose()).toEqual(refused);
		expect(changed).toBe(true);
		expect.soft(preserve).not.toHaveBeenCalled();
		expect.soft(save).not.toHaveBeenCalled();
		expect.soft(s.snapshot().history).toEqual(history);
		expect.soft(s.disk.files.get(s.path)).toBe(live);
		expect.soft(listedCopies()).toContain(s.copy);
		expect.soft(s.disk.files.get(s.copy)).toBe(kind === "missing" ? undefined : s.wanted + (kind === "text" ? "\n" : ""));
	});
}

it("retires original B bytes when the live claim differs from the chosen copy", async () => {
	const s = await prepare(1, paper("", [old, other, fresh], [prior], ["Old name.pdf"]));
	await s.delivery(false);
	const raw = s.wanted + "\n";
	s.disk.externalWrite(s.copy, raw);
	expect(await s.choose()).toEqual(applied);
	expect(s.disk.files.get(s.path)).toBe(serializePage(paper(s.id, [old, other, fresh], [prior])));
	expect(s.disk.files.get(s.copy.replace(".conflict-", ".conflict-resolved-"))).toBe(raw);
	expect((await coldCatalog(s)).listed).toEqual([]);
});

it("refuses changed B after backup before waiting for a live claim", async () => {
	const s = await prepare();
	await s.delivery(false);
	const actual = s.store.preserve.bind(s.store), replacement = changedB(s);
	let claimRead = false;
	vi.spyOn(s.store, "preserve").mockImplementationOnce(async (...args) => {
		const kept = await actual(...args);
		const stat = s.disk.stat.bind(s.disk);
		vi.spyOn(s.disk, "stat").mockImplementation(async p => {
			if (p === s.path) claimRead = true;
			return stat(p);
		});
		s.disk.externalWrite(s.copy, replacement);
		return kept;
	});
	const history = s.snapshot().history, live = s.disk.files.get(s.path);
	expect(await s.choose()).toEqual(refused);
	expect(claimRead).toBe(false);
	expect(s.snapshot().history).toEqual(history);
	expect(s.disk.files.get(s.path)).toBe(live);
	expect((await coldCatalog(s)).listed).toContain(s.copy);
});

it("preserves an occupied retirement name and the listed original", async () => {
	const s = await prepare();
	await s.delivery(false);
	const dest = s.copy.replace(".conflict-", ".conflict-resolved-"), kept = changedB(s);
	s.disk.externalWrite(dest, kept);
	await observeChoice(s)(s.copy, s.wanted, true, false);
	expect(s.disk.files.get(dest)).toBe(kept);
});

it("rechecks delivery during the final read of B", async () => {
	const s = await prepare();
	await s.delivery(false);
	const stat = s.disk.stat.bind(s.disk), read = s.disk.read.bind(s.disk);
	let retiring = false, changed = false;
	vi.spyOn(s.disk, "stat").mockImplementation(async p => {
		if (p.includes(".conflict-resolved-")) retiring = true;
		return stat(p);
	});
	vi.spyOn(s.disk, "read").mockImplementation(async p => {
		const bytes = await read(p);
		if (retiring && p === s.copy && !changed) {
			changed = true;
			corrupt(s, () => []);
		}
		return bytes;
	});
	await observeChoice(s)(s.copy, s.wanted, true, false);
	expect(changed).toBe(true);
});

it("keeps the entry when the bytes read back from retirement differ", async () => {
	const s = await prepare();
	await s.delivery(false);
	const resolved = s.copy.replace(".conflict-", ".conflict-resolved-");
	const read = s.disk.read.bind(s.disk), rename = vi.spyOn(s.disk, "rename");
	let disputed = false;
	vi.spyOn(s.disk, "read").mockImplementation(async p => {
		const raw = await read(p);
		if (p !== resolved) return raw;
		disputed = true;
		return changedB(s);
	});
	expect(await s.choose()).toEqual(refused);
	expect(disputed).toBe(true);
	expect(listedCopies()).toContain(s.copy);
	expect(rename.mock.calls.filter(([from, to]) => from === s.copy || to === s.copy)).toEqual([[s.copy, resolved]]);
	expect(s.disk.files.get(resolved)).toBe(s.wanted);
	expect(s.disk.files.get(s.path)).toBe(s.wanted);
});

async function replacedInsideRename() {
	const s = await prepare();
	await s.delivery(false);
	const original = s.disk.files.get(s.path), originalSource = s.disk.files.get(s.src);
	const newer = changedB(s), resolved = s.copy.replace(".conflict-", ".conflict-resolved-");
	const rename = s.disk.rename.bind(s.disk), pause = gate();
	const save = vi.spyOn(s.store, "saveNow"), backup = vi.spyOn(s.store, "preserve");
	let moved = false;
	const moves = vi.spyOn(s.disk, "rename").mockImplementation(async (from, to) => {
		if (from !== s.copy) return rename(from, to);
		s.disk.renameGate = pause.promise;
		const pending = rename(from, to);
		try {
			expect(s.disk.files.get(from)).toBe(s.wanted);
			expect(s.disk.files.get(s.path)).toBe(s.wanted);
			s.disk.externalWrite(from, newer);
		} finally {
			pause.release();
			s.disk.renameGate = null;
		}
		await pending;
		moved = true;
	});
	expect(await s.choose()).toEqual(refused);
	expect(moved).toBe(true);
	expect(listedCopies()).toContain(s.copy);
	expect(save).toHaveBeenCalledOnce();
	expect(moves.mock.calls.filter(([from, to]) => from === s.copy || to === s.copy)).toEqual([[s.copy, resolved]]);
	const saved = await backup.mock.results[0]!.value;
	const kept = () => {
		expect(s.disk.files.get(saved!)).toBe(original);
		expect(s.disk.files.get(s.src)).toBe(originalSource);
		expect(s.disk.files.get(s.path)).toBe(s.wanted);
		expect(s.disk.files.get(resolved)).toBe(newer);
	};
	kept();
	const cold = await coldCatalog(s);
	kept();
	return { s, newer, resolved, cold };
}

it("keeps every version on disk and in the recovery list when sync replaces B inside the rename", async () => {
	const { s, resolved, cold } = await replacedInsideRename();
	expect(cold.links).toEqual([prior]);
	const found = await findInkOffPage(s.disk, [s.path.slice(0, s.path.lastIndexOf("/"))], {
		censusReady: true, notesFor: () => [], pdfHeadAt: async () => null,
	});
	expect(found.unchecked).toBe(false);
	expect(found.rows.filter(row => row.path === resolved)).toMatchObject([{ where: "decided", kind: "decided", readable: true, strokes: 4 }]);
});

it.fails("a B that sync replaces inside the rename should be offered again after a restart; it is filed as decided and not offered", async () => {
	const { s, newer, cold } = await replacedInsideRename();
	expect(cold.listed.filter(p => s.disk.files.get(p) === newer)).toHaveLength(1);
	expect(cold.buttons).toBe(3);
});
