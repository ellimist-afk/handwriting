import { EditorSelection, Text } from "@codemirror/state";
import { TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockHeldAway } from "../blocks/BlockEmbedExtension";
import { releasedTarget } from "../blocks/BlockPasteOrigin";
import { draws, hostOn } from "../blocks/blockCopyHost.test.util";
import { A, B, BLOCK_1, BLOCK_2, SHARED, pastEveryTimer, setUpRig, tearDownRig } from "../blocks/blockDuplicateMoveRig.test.util";
import { RECYCLE_GRACE_MS } from "../ink/RecycleOnDelete";
import type { InkStroke } from "../ink/Stroke";
import { clearInkClipboard, copyInk } from "../inline/InkClipboard";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { instances } from "../inline/InkOverlayRegistry";
import { renameOpenNote } from "../inline/InkOverlayReload";
import { mountOverlay } from "../inline/mountRig.test.util";
import { noteCameras } from "../inline/NoteCamera";
import { surfaceExtents } from "../inline/SurfaceExtent";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { parsePage } from "../model/PageData";

const D = "Renamed.md";
const E = "Renamed 2.md";
const SHARED_FILE = `.handwriting/${SHARED}.json`;
const unload: (() => void)[] = [];
beforeEach(() => {
	setUpRig();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	for (const stop of unload.splice(0)) stop();
	for (const p of [D, E]) inlineInk.handleDelete(p);
	clearInkClipboard();
	tearDownRig();
});

type Built = ReturnType<typeof hostOn> & {
	handed: () => boolean;
	file: (path: string) => TFile | null;
	moveFile: (from: string, to: string) => void;
	removeFile: (path: string) => void;
	unread: (path: string) => () => void;
};

const steps = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};

function vaultOf(paths: string[]): Built {
	const built = hostOn(paths, unload);
	const { r } = built;
	const kept = new Map<string, TFile>();
	const file = (p: string): TFile | null => {
		if (!r.texts.has(p)) return null;
		if (!kept.has(p)) kept.set(p, Object.assign(new TFile(), { path: p, name: p, basename: p.slice(0, -3), extension: "md" }));
		return kept.get(p)!;
	};
	const vault = r.plugin.app.vault;
	vault.getFileByPath = vault.getAbstractFileByPath = file;
	vault.getFiles = vault.getMarkdownFiles = () => [...r.texts.keys()].map((p) => file(p)!);
	vault.read = vault.cachedRead;
	const old = new Map<TFile, unknown>();
	const cache = r.plugin.app.metadataCache;
	const { getCache } = cache;
	cache.getCache = (p: string) => (old.has(file(p)!) ? old.get(file(p)!) : getCache(p));
	cache.getFileCache = (f: TFile) => cache.getCache(f.path);
	const readAgain = async (f: TFile, text: string): Promise<void> => {
		await steps(20);
		old.set(f, null);
		await steps(8);
		old.delete(f);
		if (r.texts.get(f.path) === text) r.plugin.checkPageIdentity(f.path);
	};
	let handed = false;
	vault.process = async (f: TFile, change: (text: string) => string) => {
		const there = (): void => {
			if (!r.texts.has(f.path)) throw new Error(`ENOENT ${f.path}`);
		};
		await steps(4);
		there();
		const before = r.texts.get(f.path)!;
		handed = true;
		const after = change(before);
		if (after === before) return after;
		await steps(4);
		there();
		if (!old.has(f)) old.set(f, cache.getCache(f.path));
		r.texts.set(f.path, after);
		await steps(4);
		void readAgain(f, after);
		return after;
	};
	r.plugin.pendingRecycle = new Map();
	return {
		...built,
		handed: () => handed,
		file,
		moveFile: (from, to) => {
			const f = file(from)!;
			r.texts.set(to, r.texts.get(from)!);
			r.texts.delete(from);
			kept.delete(from);
			kept.set(to, Object.assign(f, { path: to, name: to, basename: to.slice(0, -3) }));
		},
		removeFile: (path) => {
			r.texts.delete(path);
			kept.delete(path);
		},
		unread: (path) => {
			const f = file(path)!;
			old.set(f, null);
			return () => {
				old.delete(f);
				r.plugin.checkPageIdentity(f.path);
			};
		},
	};
}

async function noteAndCopy(): Promise<Built> {
	const built = vaultOf([A, B]);
	built.r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(A);
	return built;
}

function startRepair(b: Built, how: "timer" | "draw"): void {
	const repair = vi.spyOn(b.r.plugin, "resolveDuplicate");
	b.r.plugin.checkPageIdentity(B);
	expect(repair, "precondition: the copy waits").not.toHaveBeenCalled();
	if (how === "timer") vi.advanceTimersByTime(RECYCLE_GRACE_MS);
	else blockHeldAway(BLOCK_1, B, b.host.noteFor, b.host.owners);
	expect(repair, "precondition: the repair runs").toHaveBeenCalledTimes(1);
	repair.mockRestore();
}

async function deleteNote(b: Built, path: string): Promise<void> {
	const old = b.file(path);
	b.removeFile(path);
	await b.r.plugin.onFileDeleted(old);
	inlineInk.handleDelete(path);
}

async function quit(b: Built): Promise<void> {
	const tasks: (() => Promise<void>)[] = [];
	b.r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
	void Promise.all(tasks.map((task) => task()));
	await vi.advanceTimersByTimeAsync(2900);
}

async function startAgain({ r }: Built): Promise<Built> {
	vi.clearAllTimers();
	for (const p of [A, B]) inlineInk.handleDelete(p);
	const again = vaultOf([A, B]);
	Object.assign(again.r.fake, { files: new Map(r.fake.files), mtimes: new Map(r.fake.mtimes) });
	for (const p of [A, B]) again.r.texts.set(p, r.texts.get(p)!);
	again.r.plugin.settings.pageOwners = r.plugin.pageIds.snapshot();
	again.r.plugin.buildPageIdIndex();
	await pastEveryTimer();
	return again;
}

const idOf = (b: Built, path: string): string => parseMarkdownPage(b.r.texts.get(path)!).pageId!;
const holders = (b: Built, id: string): string[] => [...b.r.fake.files].filter(([p, t]) => p.endsWith(".json") && t.includes(`"${id}"`)).map(([p]) => p);
const shown = (path: string): string[] => inlineInk.strokes(path).map((s) => s.id);
const strokeOf = (b: Built, id: string): InkStroke => ({ ...parsePage(b.r.fake.files.get(SHARED_FILE)!, SHARED).data.strokes[0]!, id });
const draw = (b: Built, path: string, id: string): void => inlineInk.commitGesture(path, [strokeOf(b, id)]);

function holdVault(b: Built): () => void {
	const vault = b.r.plugin.app.vault;
	const write = vault.process;
	let open = (): void => undefined;
	const gate = new Promise<void>((done) => { open = done; });
	vault.process = async (f: TFile, change: (text: string) => string) => {
		await gate;
		return write(f, change);
	};
	return () => {
		vault.process = write;
		open();
	};
}

const STEPS = Array.from({ length: 80 }, (_, i) => i);
const STROKES = ["no stroke", "a stroke at once", "a stroke a moment later"] as const;
const OPENINGS = (["timer", "draw"] as const).flatMap((how) => STROKES.flatMap((stroke) => STEPS.map((n) => [how, n, stroke] as const)));
const ENDINGS = ["the app quits at once", "the app crashes a second later", "the app quits much later"] as const;
const withEndings = (all: number[]) => ENDINGS.flatMap((ending) => all.map((n) => [n, ending] as const));

function moment(b: Built): string {
	const shown = b.r.plugin.app.metadataCache.getCache(B);
	if (idOf(b, B) === SHARED) return b.handed() ? "the text is handed over" : "the text is not handed over yet";
	if (shown === null) return "Obsidian shows nothing of it";
	if (shown.frontmatter["handwriting-page-id"] !== SHARED) return "Obsidian shows the new id";
	return b.r.plugin.resolvingDuplicates.size > 0 ? "the text is written, the repair runs" : "the repair is over, Obsidian shows the old id";
}

describe("a copy opened while its repair runs", () => {
	it("the steps below cover the whole repair, and Obsidian reading the copy again after it", async () => {
		const b = await noteAndCopy();
		startRepair(b, "timer");
		const moments = new Set<string>();
		for (const _ of STEPS) {
			moments.add(moment(b));
			await steps(1);
		}
		expect([...moments]).toEqual([
			"the text is not handed over yet",
			"the text is handed over",
			"the text is written, the repair runs",
			"the repair is over, Obsidian shows the old id",
			"Obsidian shows nothing of it",
			"Obsidian shows the new id",
		]);
	});

	function ownPage(b: Built, before: string, drawn: string[], path = B): void {
		const id = idOf(b, path);
		expect.soft(id, "the copy has an id of its own").not.toBe(SHARED);
		expect.soft(b.r.onDisk(id), "the copy's own page").toEqual(["orig", ...drawn]);
		expect.soft(shown(path), "the copy as shown").toEqual(["orig", ...drawn]);
		expect(b.r.fake.files.get(SHARED_FILE), "the original's page").toBe(before);
	}

	function ownPageAlone(b: Built, before: string, drawn: string[], path = B): void {
		for (const stroke of drawn) expect.soft(holders(b, stroke), `the file of ${stroke}`).toEqual([`.handwriting/${idOf(b, path)}.json`]);
		ownPage(b, before, drawn, path);
	}

	async function eachItsOwn(b: Built, before: string, ending: (typeof ENDINGS)[number]): Promise<void> {
		if (ending === "the app crashes a second later") await vi.advanceTimersByTimeAsync(1000);
		else {
			if (ending === "the app quits much later") await pastEveryTimer();
			await quit(b);
		}
		const again = await startAgain(b);
		await inlineInk.ensureLoaded(A);
		await inlineInk.ensureLoaded(B);
		expect.soft(shown(A), "the original as shown").toEqual(["orig"]);
		ownPageAlone(again, before, ["on-copy"]);
	}

	it.each(OPENINGS)("repair started by the %s, opened %i steps after, %s: the copy's ink is in its own page alone, three seconds on and later", async (how, n, stroke) => {
		const b = await noteAndCopy();
		const before = b.r.fake.files.get(SHARED_FILE)!;
		startRepair(b, how);
		await steps(n);
		void inlineInk.ensureLoaded(B);
		if (stroke === "a stroke a moment later") await vi.advanceTimersByTimeAsync(100);
		if (stroke !== "no stroke") draw(b, B, "on-copy");
		const drawn = stroke === "no stroke" ? [] : ["on-copy"];
		await vi.advanceTimersByTimeAsync(3000);
		ownPageAlone(b, before, drawn);
		await pastEveryTimer();
		ownPageAlone(b, before, drawn);
	});

	it.each(["at once", "once its ink is read", "at once and again later"] as const)("the vault takes half a second to hand over its text, the copy is opened meanwhile and drawn on %s: the ink is in its own page alone", async (when) => {
		const b = await noteAndCopy();
		const before = b.r.fake.files.get(SHARED_FILE)!;
		const handOver = holdVault(b);
		startRepair(b, "timer");
		await vi.advanceTimersByTimeAsync(100);
		void inlineInk.ensureLoaded(B);
		if (when !== "once its ink is read") draw(b, B, "first");
		await vi.advanceTimersByTimeAsync(200);
		if (when !== "at once") draw(b, B, "second");
		await vi.advanceTimersByTimeAsync(200);
		expect(idOf(b, B), "precondition: the text is not handed over yet").toBe(SHARED);
		handOver();
		await pastEveryTimer();
		ownPageAlone(b, before, when === "at once" ? ["first"] : when === "once its ink is read" ? ["second"] : ["first", "second"]);
	});

	it.each(withEndings(STEPS.slice(0, 50)))("opened while the vault still reads it, drawn on %i steps after that read goes on, then %s: each note shows its own ink", async (n, ending) => {
		const b = await noteAndCopy();
		const before = b.r.fake.files.get(SHARED_FILE)!;
		const handOver = holdVault(b);
		startRepair(b, "timer");
		await vi.advanceTimersByTimeAsync(100);
		void inlineInk.ensureLoaded(B);
		await vi.advanceTimersByTimeAsync(100);
		handOver();
		await steps(n);
		draw(b, B, "on-copy");
		await eachItsOwn(b, before, ending);
	});

	it("opened, drawn on and renamed while the vault still reads it: its ink follows it, into its own page alone", async () => {
		const b = await noteAndCopy();
		const before = b.r.fake.files.get(SHARED_FILE)!;
		const handOver = holdVault(b);
		startRepair(b, "timer");
		await vi.advanceTimersByTimeAsync(100);
		void inlineInk.ensureLoaded(B);
		draw(b, B, "on-copy");
		await vi.advanceTimersByTimeAsync(100);
		b.moveFile(B, D);
		for (const index of [inlineInk, b.r.plugin.pageIds]) index.handleRename(B, D);
		handOver();
		await pastEveryTimer();
		ownPageAlone(b, before, ["on-copy"], D);
	});

	it.each([
		["an id of its own", "drawn on"],
		["an id of its own", "only opened"],
		["the shared id too", "drawn on"],
		["the shared id too", "only opened"],
	] as const)("another note with %s, %s, still has its ink under the name the copy got meanwhile: that ink stays that note's, and the repair stops", async (kind, use) => {
		const b = await noteAndCopy();
		const other = kind === "an id of its own" ? "other-id" : SHARED;
		b.r.texts.set(D, b.r.texts.get(A)!.replace(SHARED, other));
		if (other !== SHARED) b.r.plugin.pageIds.register(D, other);
		await inlineInk.ensureLoaded(D);
		if (use === "drawn on") draw(b, D, "on-other");
		const ink = shown(D);
		const record = inlineInk.byPath.get(D)!;
		const handOver = holdVault(b);
		startRepair(b, "timer");
		await vi.advanceTimersByTimeAsync(100);
		b.moveFile(D, E);
		b.moveFile(B, D);
		handOver();
		await vi.advanceTimersByTimeAsync(10);
		expect.soft(idOf(b, D), "the copy's text is not written").toBe(SHARED);
		expect.soft(record.pageId, "the other note's ink keeps its page").toBe(other);
		expect(record.strokes.map((s) => s.id), "and its strokes").toEqual(ink);
	});

	it("another page id was typed into the copy and it was opened on that page, then the typing was undone before the vault hands over its text: its ink stays on that page, and the repair stops", async () => {
		const b = await noteAndCopy();
		const page = ".handwriting/typed-id.json";
		b.r.fake.files.set(page, b.r.fake.files.get(SHARED_FILE)!.replaceAll(SHARED, "typed-id").replaceAll('"orig"', '"typed"'));
		const before = b.r.fake.files.get(page)!;
		const handOver = holdVault(b);
		startRepair(b, "timer");
		await vi.advanceTimersByTimeAsync(100);
		const text = b.r.texts.get(B)!;
		b.r.texts.set(B, text.replace(SHARED, "typed-id"));
		await inlineInk.ensureLoaded(B);
		expect(shown(B), "precondition: the copy shows that page's ink").toEqual(["typed"]);
		b.r.texts.set(B, text);
		handOver();
		await vi.advanceTimersByTimeAsync(3000);
		expect.soft(idOf(b, B), "the copy's text is not written").toBe(SHARED);
		expect.soft(inlineInk.pageIdOf(B), "the copy's ink keeps its page").toBe("typed-id");
		expect.soft(shown(B), "and its strokes").toEqual(["typed"]);
		expect(b.r.fake.files.get(page), "that page's file").toBe(before);
	});

	it.each(["no stroke", "a stroke at once"] as const)("opened while Obsidian shows nothing of it and the vault still reads it, %s: the copy's ink is in its own page alone", async (stroke) => {
		const b = await noteAndCopy();
		const before = b.r.fake.files.get(SHARED_FILE)!;
		const handOver = holdVault(b);
		startRepair(b, "timer");
		await vi.advanceTimersByTimeAsync(100);
		const read = b.unread(B);
		void inlineInk.ensureLoaded(B);
		if (stroke !== "no stroke") draw(b, B, "on-copy");
		await vi.advanceTimersByTimeAsync(10);
		handOver();
		await vi.advanceTimersByTimeAsync(10);
		read();
		await pastEveryTimer();
		await inlineInk.ensureLoaded(B);
		ownPageAlone(b, before, stroke === "no stroke" ? [] : ["on-copy"]);
	});

	it("once Obsidian has read the repaired copy again, its text says which page is its own: the shared id put back there counts", async () => {
		const b = await noteAndCopy();
		startRepair(b, "timer");
		await pastEveryTimer();
		expect(b.r.plugin.notePageId(B), "precondition: the copy has an id of its own").toBe(idOf(b, B));
		b.r.texts.set(B, b.r.texts.get(A)!);
		expect(b.r.plugin.notePageId(B)).toBe(SHARED);
	});

	it.each(withEndings(STEPS))("opened before its repair starts, drawn on %i steps after it, then %s: each note shows its own ink", async (n, ending) => {
		const b = await noteAndCopy();
		const before = b.r.fake.files.get(SHARED_FILE)!;
		await inlineInk.ensureLoaded(B);
		const repair = vi.spyOn(b.r.plugin, "resolveDuplicate");
		b.r.plugin.checkPageIdentity(B);
		expect(repair, "precondition: the repair runs at once").toHaveBeenCalledTimes(1);
		await steps(n);
		draw(b, B, "on-copy");
		await eachItsOwn(b, before, ending);
	});

	it.each(withEndings(STEPS))("opened and drawn on %i steps after it starts, then %s: each note shows its own ink", async (n, ending) => {
		const b = await noteAndCopy();
		const before = b.r.fake.files.get(SHARED_FILE)!;
		startRepair(b, "timer");
		await steps(n);
		void inlineInk.ensureLoaded(B);
		draw(b, B, "on-copy");
		await eachItsOwn(b, before, ending);
	});
});

function paneOn(path: string): InkOverlayPlugin {
	class NoopObserver {
		observe(): void {}
		unobserve(): void {}
		disconnect(): void {}
	}
	vi.stubGlobal("ResizeObserver", NoopObserver);
	vi.stubGlobal("MutationObserver", NoopObserver);
	const noop = (): void => undefined;
	const rect = () => ({ left: 0, top: 0 });
	const ownerDocument = { defaultView: { getComputedStyle: () => ({ position: "relative" }) } };
	const dom = { ownerDocument, parentElement: null, closest: (selector: string): unknown => (selector === ".markdown-source-view" ? root : null) };
	const root = { ownerDocument, querySelector: () => dom };
	let ready = false;
	const view = {
		dom,
		scrollDOM: { clientWidth: 800, clientHeight: 600, clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 0, getBoundingClientRect: rect },
		state: { field: () => (ready ? { file: { path } } : undefined) },
		dispatch: noop,
	};
	const pane = new InkOverlayPlugin(view as never);
	ready = true;
	return Object.assign(pane, {
		container: { nodeType: 1, remove: noop, getBoundingClientRect: rect },
		mobileTools: null,
		scheduleRepaint: noop,
		repaintPath: noop,
		redrawSelectionUI: noop,
		updateExtent: noop,
		syncCamera: noop,
	} as unknown as Partial<InkOverlayPlugin>);
}

describe("a copy nobody opened by the end of its repair", () => {
	async function repaired(): Promise<{ b: Built; id: string; before: string }> {
		const b = await noteAndCopy();
		const before = b.r.fake.files.get(SHARED_FILE)!;
		startRepair(b, "timer");
		await pastEveryTimer();
		const id = idOf(b, B);
		expect(id, "precondition: the copy has an id of its own").not.toBe(SHARED);
		expect(b.r.onDisk(id), "precondition: the copy's ink was cloned").toEqual(["orig"]);
		return { b, id, before };
	}

	async function copyDeleted(when: "after its repair" | "while its repair runs"): Promise<Built> {
		const b = await noteAndCopy();
		startRepair(b, "timer");
		if (when === "after its repair") await pastEveryTimer();
		else await steps(5);
		await deleteNote(b, B);
		await pastEveryTimer();
		expect(b.r.texts.has(B), "precondition: the copy is gone").toBe(false);
		return b;
	}

	it("ink pasted in it before it is read goes beside its own ink", async () => {
		const { b, id, before } = await repaired();
		copyInk([strokeOf(b, "copied")], "Elsewhere.md");
		const pane = paneOn(B);
		instances.add(pane);
		try {
			releasedTarget(pane, B, SHARED, () => b.file(B));
			expect(pane.pasteInkHere(), "the paste went in").toBe(1);
		} finally {
			instances.delete(pane);
		}
		const pasted = shown(B).filter((s) => s !== "orig");
		expect(pasted, "precondition: one stroke was pasted").toHaveLength(1);
		await pastEveryTimer();
		expect.soft(b.r.onDisk(id), "the copy's own page").toEqual(["orig", ...pasted]);
		expect.soft(shown(B), "the copy as shown").toEqual(["orig", ...pasted]);
		expect(b.r.fake.files.get(SHARED_FILE), "the original's page").toBe(before);
	});

	it.each(["after its repair", "while its repair runs"] as const)("deleted %s, and the open original takes its name, the editor first: the ink goes with the original", async (when) => {
		const b = await copyDeleted(when);
		const mounted = mountOverlay(A);
		try {
			const pane = mounted.o as unknown as InkOverlayPlugin;
			const state = pane.view.state as unknown as { field(): { file: { path: string } } };
			Object.assign(state, { doc: Text.of([""]), selection: EditorSelection.single(0) });
			await vi.advanceTimersByTimeAsync(100);
			const identity = pane.inkOpening!.identity;
			b.moveFile(A, B);
			b.r.texts.set(A, "a new note\n");
			const info = state.field();
			info.file.path = B;
			info.file = { path: A };
			pane.update({ transactions: [], state, startState: state } as unknown as Parameters<typeof pane.update>[0]);
			expect.soft(inlineInk.pathForHistoryIdentity(identity), "the original's ink, before the vault tells of the rename").toBe(B);
			for (const index of [inlineInk, surfaceExtents, noteCameras, b.r.plugin.pageIds]) index.handleRename(A, B);
			renameOpenNote(A, B);
			expect.soft(inlineInk.pathForHistoryIdentity(identity), "and after").toBe(B);
			draw(b, B, "after-rename");
			await pastEveryTimer();
			expect.soft(shown(B), "the original as shown").toEqual(["orig", "after-rename"]);
			expect.soft(shown(A), "the new note at the old name").toEqual([]);
			expect(b.r.onDisk(SHARED), "the original's page").toEqual(["orig", "after-rename"]);
		} finally {
			mounted.destroy();
			noteCameras.clear();
			for (const p of [A, B]) surfaceExtents.handleDelete(p);
		}
	});

	it.each(["after its repair", "while its repair runs"] as const)("deleted %s, then a synced rename brings the original to its name: the original waits for its old name's delete, keeps its id and draws its blocks", async (when) => {
		const b = await copyDeleted(when);
		b.r.texts.set(B, b.r.texts.get(A)!);
		const repair = vi.spyOn(b.r.plugin, "resolveDuplicate");
		b.r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS / 2);
		expect.soft(repair, "no repair inside the wait").not.toHaveBeenCalled();
		await deleteNote(b, A);
		await pastEveryTimer();
		expect.soft(idOf(b, B), "the renamed note keeps its id").toBe(SHARED);
		expect(draws(b.r, b.host, B), "and draws its own blocks").toEqual([BLOCK_1, BLOCK_2]);
	});

	it("opened while Obsidian cannot read its properties, and drawn on: the stroke goes beside its own ink", async () => {
		const { b, id, before } = await repaired();
		const cache = b.r.plugin.app.metadataCache;
		const { getCache, getFileCache } = cache;
		const unread = { sections: [{ type: "yaml" }, { type: "paragraph" }] };
		cache.getCache = (p: string) => (p === B ? unread : getCache(p));
		cache.getFileCache = (f: TFile) => (f.path === B ? unread : getFileCache(f));
		await inlineInk.ensureLoaded(B);
		draw(b, B, "on-copy");
		await vi.advanceTimersByTimeAsync(3000);
		Object.assign(cache, { getCache, getFileCache });
		b.r.plugin.checkPageIdentity(B);
		await pastEveryTimer();
		expect.soft(b.r.onDisk(id), "the copy's own page").toEqual(["orig", "on-copy"]);
		expect.soft(shown(B), "the copy as shown").toEqual(["orig", "on-copy"]);
		expect(b.r.fake.files.get(SHARED_FILE), "the original's page").toBe(before);
	});

	it("a kept version of its ink can be put back", async () => {
		const { b, id } = await repaired();
		expect(inlineInk.noteRestoreBlock(id, b.r.plugin.resolvingDuplicates)).toBeNull();
	});
});
