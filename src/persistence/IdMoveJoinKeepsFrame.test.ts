// The old page's ink reaches a note open under the new id in its own size, place and choices, whole, joined or beside; green = the correct behaviour.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { instances } from "../inline/InkOverlayRegistry";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, type NotePaperKind, type PageData, parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore } from "./PageStore";
import { resetForks } from "./ForkResolution";
import { slidesSidecarId } from "../slides/SlidesSections";
import type { InkStroke } from "../ink/Stroke";
import { installFakeWindow } from "../../test/routerHarness";

installFakeWindow();

const N = "Journal/Joined.md";
const X = "page-old-x";
const Y = "page-new-y";
const INK = ["n1", "n2", "n3", "n4"];
const DECK = ["d1"];

function stroke(id: string, x = 10, page?: number): InkStroke {
	return {
		id,
		color: "#000",
		width: 2,
		tool: "pen",
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: x - 2, y: 8, width: 16, height: 16 },
		createdAt: 1,
		...(page !== undefined ? { page } : {}),
	};
}

/** What a page holds beside its strokes. `legacy`: no surface (a canvas page); `textBox`: one text box. */
type Frame = { fontRefPx?: number; columnRefPx?: number; noteCanvas?: boolean; notePaper?: NotePaperKind; coordSpace?: string; legacy?: boolean; textBox?: boolean };

function inlinePage(id: string, strokeIds: string[], frame: Frame = {}): string {
	const { legacy, textBox, ...values } = frame;
	const p: PageData = { ...emptyPage(id), ...(legacy ? {} : { surface: "inline" as const }), ...values };
	p.strokes = strokeIds.map((s, i) => stroke(s, 5 + 30 * i));
	if (textBox) p.textBoxes = [{ id: "t1", x: 40, y: 400, width: 200, z: 0 }];
	return serializePage(p);
}

function slidesPage(id: string, strokeIds: string[]): string {
	const p = { ...emptyPage(slidesSidecarId(id)), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 } } as PageData;
	p.strokes = strokeIds.map((s, i) => stroke(s, 40 + 30 * i, 1));
	return serializePage(p);
}

const file = (id: string): string => `.handwriting/${id}.json`;
const note = (id: string): string => `---\nhandwriting-page-id: ${id}\n---\nThe page\n`;

function frontmatterOf(text: string): Record<string, string> | undefined {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (lines[0] !== "---") return undefined;
	const close = lines.indexOf("---", 1);
	if (close < 0) return undefined;
	const out: Record<string, string> = {};
	for (const line of lines.slice(1, close)) {
		if (line.trim() === "") continue;
		const i = line.indexOf(":");
		if (i <= 0) return undefined;
		out[line.slice(0, i)] = line.slice(i + 1).trim();
	}
	return out;
}

type Vault = { fake: FakeAdapter; texts: Map<string, string>; files: Map<string, TFile>; listed: Set<string>; cached: Set<string> };

const tfile = (path: string): TFile => Object.assign(new TFile(), { path, extension: "md", basename: path.slice(path.lastIndexOf("/") + 1, -3) });

/** N carries X; X's ink page holds `ink` and `frame`, beside a Slides page. */
function vaultWith(frame: Frame = {}, ink: string[] = INK): Vault {
	const fake = new FakeAdapter();
	fake.files.set(file(X), inlinePage(X, ink, frame));
	fake.files.set(file(slidesSidecarId(X)), slidesPage(X, DECK));
	return { fake, texts: new Map([[N, note(X)]]), files: new Map([[N, tfile(N)]]), listed: new Set([N]), cached: new Set([N]) };
}

function cacheOf(vault: Vault, path: string) {
	if (!vault.cached.has(path) || !vault.texts.has(path)) return null;
	const frontmatter = frontmatterOf(vault.texts.get(path)!);
	const sections = [...(frontmatter !== undefined ? [{ type: "yaml" }] : []), { type: "paragraph" }];
	return frontmatter === undefined ? { sections } : { frontmatter, sections };
}

/**
 * One app session over `vault`; `settings` carries what the last session kept (a launch). `openFirst` notes open before
 * the census (a restored tab), then `ready` runs (the editor on them). Every notice is kept: the store's and the host's.
 */
async function session(vault: Vault, settings: Record<string, unknown> = { pageOwners: {}, cameras: {} }, openFirst: string[] = [], ready?: () => void) {
	const { fake, texts, files, listed } = vault;
	const store = new PageStore({ vault: { adapter: fake } });
	const notices: string[] = [];
	store.onConflict = (pageId, keptAs) => void notices.push(`conflict ${pageId} kept as ${keptAs}`);
	const readNote = async (f: { path: string }): Promise<string> => {
		const t = texts.get(f.path);
		if (t === undefined) throw new Error(`no note ${f.path}`);
		return t;
	};
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as HandwritingPlugin, {
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		resolvingDuplicates: new Set<TFile>(),
		pendingRecycle: new Map(),
		settings,
		settingsDirty: false,
		settingsTimer: null,
		flushSettings: async () => undefined,
		persistOwners: () => {},
		store,
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => (listed.has(p) ? files.get(p)! : null),
				getAbstractFileByPath: (p: string) => (listed.has(p) ? files.get(p)! : null),
				getMarkdownFiles: () => [...listed].map((p) => files.get(p)!),
				getFiles: () => [...listed].map((p) => files.get(p)!),
				read: readNote,
				cachedRead: readNote,
				process: async (f: { path: string }, fn: (data: string) => string) => {
					await Promise.resolve();
					const after = fn(texts.get(f.path)!);
					texts.set(f.path, after);
					return after;
				},
			},
			metadataCache: {
				getCache: (p: string) => cacheOf(vault, p),
				getFileCache: (f: { path: string }) => cacheOf(vault, f.path),
			},
		},
	});
	const host: InlineInkHost = {
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId) => plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		notify: (message) => void notices.push(`host ${message}`),
	};
	inlineInk.attachHost(host);
	for (const p of openFirst) await inlineInk.ensureLoaded(p);
	ready?.();
	plugin.buildPageIdIndex();
	return Object.assign(vault, { store, plugin, notices });
}

type Rig = Awaited<ReturnType<typeof session>>;

/** The vault as a quit leaves it. */
function quitVault(r: Rig): Vault {
	const fake = new FakeAdapter();
	for (const [path, bytes] of r.fake.files) fake.files.set(path, bytes);
	for (const [path, mtime] of r.fake.mtimes) fake.mtimes.set(path, mtime);
	for (const dir of r.fake.dirs) fake.dirs.add(dir);
	return { fake, texts: new Map(r.texts), files: new Map(r.files), listed: new Set(r.listed), cached: new Set(r.cached) };
}

async function settle(r: Rig): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
	await r.store.flush();
}

/** A sync rewrites the note's id line, and the index hears it. */
function setId(r: Rig, path: string, id: string): void {
	r.texts.set(path, note(id));
	r.plugin.checkPageIdentity(path);
}

function pageIn(r: Rig, path: string, id: string): PageData | null {
	const t = r.fake.files.get(path);
	return t === undefined ? null : parsePage(t, id).data;
}

/** Each kept copy beside Y's live file, by file name. */
function copiesBeside(r: Rig): PageData[] {
	const prefix = `.handwriting/${Y}.conflict-`;
	return [...r.fake.files.keys()].filter((k) => k.startsWith(prefix)).sort().map((k) => pageIn(r, k, Y)!);
}

const ids = (page: PageData | null): string[] | null => page?.strokes.map((s) => s.id) ?? null;
const shown = (): string[] => inlineInk.strokes(N).map((s) => s.id);

/** A page's frame and choices, as the note or a file holds them. */
function frameOf(page: PageData | null): Record<string, unknown> | null {
	if (page === null) return null;
	return { fontRefPx: page.fontRefPx ?? null, columnRefPx: page.columnRefPx ?? null, noteCanvas: page.noteCanvas ?? null, notePaper: page.notePaper ?? null };
}

function noteFrame(): Record<string, unknown> {
	const c = inlineInk.noteChoices(N);
	return { fontRefPx: inlineInk.fontRefPx(N), columnRefPx: inlineInk.columnRefPx(N), noteCanvas: c.canvas ?? null, notePaper: c.paper ?? null };
}

/** The old id's two files, as they are now. */
function oldBytes(r: Rig): Map<string, string | undefined> {
	return new Map([X, slidesSidecarId(X)].map((id) => [file(id), r.fake.files.get(file(id))]));
}

/** Each old file under its name, byte-same. */
function oldKept(r: Rig, was: Map<string, string | undefined>, when: string): void {
	for (const [path, text] of was) expect.soft(r.fake.files.get(path), `${when}: ${path} is not under its name with its bytes`).toBe(text);
}

/** Every stroke the note, the new id's file and each copy beside it hold has the points it was stored or drawn with. */
function pointsKept(r: Rig, stored: readonly InkStroke[], when: string): void {
	const want = new Map(stored.map((s) => [s.id, JSON.stringify(s.points)]));
	const check = (strokes: readonly InkStroke[], where: string): void => {
		for (const s of strokes) expect.soft(JSON.stringify(s.points), `${when}: ${where} holds ${s.id} at other points`).toBe(want.get(s.id));
	};
	check(inlineInk.strokes(N), "the note");
	check(pageIn(r, file(Y), Y)?.strokes ?? [], "the new id's file");
	for (const c of copiesBeside(r)) check(c.strokes, "a copy beside");
}

/** Each join into N (applyAdd). */
function watchJoin(): string[][] {
	const joined: string[][] = [];
	const add = inlineInk.applyAdd.bind(inlineInk);
	vi.spyOn(inlineInk, "applyAdd").mockImplementation((path, strokes, ...rest) => {
		if (path === N) joined.push(strokes.map((s) => s.id));
		return add(path, strokes, ...rest);
	});
	return joined;
}

/** The note's id changes and it opens under the new id before the copy runs, where the editor latches `latch` px. */
async function openUnderNewId(r: Rig, latch: number): Promise<void> {
	setId(r, N, Y);
	await vi.advanceTimersByTimeAsync(2000);
	await inlineInk.ensureLoaded(N);
	expect(inlineInk.pageIdOf(N), "premise: the note opened under the new id").toBe(Y);
	expect(r.fake.files.has(file(Y)), "premise: no file under the new id yet").toBe(false);
	expect(inlineInk.setFontRefPx(N, latch), "premise: the editor latched its own font size").toBe(true);
}

/** A stroke drawn on the open note: the strokes as the note holds them. */
function draw(id: string, x: number): InkStroke[] {
	inlineInk.commit(N, stroke(id, x));
	return inlineInk.strokes(N).filter((s) => s.id === id);
}

/**
 * The launch finishes a kept copy whose ink pair was never copied (the first session's round found it held), with the
 * note open under the new id and no file there. `ready` runs on the open note before the finish.
 */
async function launchWithNoteOpen(frame: Frame, ready: () => void): Promise<{ l: Rig; was: Map<string, string | undefined>; old: PageData }> {
	const r = await session(vaultWith(frame));
	await inlineInk.ensureLoaded(N);
	inlineInk.commit(N, stroke("s5", 200));
	await settle(r);
	expect(ids(pageIn(r, file(X), X)), "premise: the drawn stroke is saved under the old id").toEqual([...INK, "s5"]);
	const keep = r.store.keepAsideUnder.bind(r.store);
	let held = 0;
	const spy = vi.spyOn(r.store, "keepAsideUnder").mockImplementation(async (...args: Parameters<PageStore["keepAsideUnder"]>) => {
		if (args[0] === X && held === 0) {
			held++;
			return { kind: "held" } as const;
		}
		return keep(...args);
	});
	setId(r, N, Y);
	await vi.advanceTimersByTimeAsync(5_100);
	expect(held, "premise: the first round found the ink pair held").toBe(1);
	const entry = (r.plugin.settings.partDoneFollows as Record<string, { kind?: string; copied?: Record<string, string> }> | undefined)?.[N];
	expect(entry?.kind, "premise: the entry kept is a copy").toBe("copy");
	expect(entry?.copied?.[X], "premise: the ink pair was not copied").toBeUndefined();
	for (const timer of r.plugin.declaimTimers.values()) window.clearTimeout(timer);
	r.plugin.declaimTimers.clear();
	await r.store.flush();
	inlineInk.handleDelete(N);
	spy.mockRestore();
	const v = quitVault(r);
	expect(v.fake.files.has(file(Y)), "premise: no file under the new id at the launch").toBe(false);
	const old = parsePage(v.fake.files.get(file(X))!, X).data;
	const settings = { pageOwners: {}, cameras: {}, partDoneFollows: JSON.parse(JSON.stringify(r.plugin.settings.partDoneFollows)) as unknown };
	const l = await session(v, settings, [N], () => {
		expect(inlineInk.pageIdOf(N), "premise: the note is open under the new id").toBe(Y);
		ready();
	});
	return { l, was: oldBytes(l), old };
}

const closers: (() => void)[] = [];

/** An editor pane on N in the frame `px`, its pen down when `locked`: the overlay's own frame code runs, nothing paints. */
type Pane = { refFontPx: number; heldFontRef: string | null; frame: { locked: boolean }; releaseHeldFontRef(): number };

function paneOn(px: number, locked = false): Pane {
	const pane = Object.assign(Object.create(InkOverlayPlugin.prototype) as object, {
		refFontPx: px,
		heldFontRef: null,
		frame: { locked },
		container: null,
		retiring: false,
		lastSyncFontStr: "",
		filePath: () => N,
		resolveAttachedText: () => undefined,
		selection: { clear: () => false },
		redrawSelectionUI: () => undefined,
		scheduleRepaint: () => undefined,
	});
	instances.add(pane as unknown as InkOverlayPlugin);
	closers.push(() => void instances.delete(pane as unknown as InkOverlayPlugin));
	return pane as unknown as Pane;
}

/** The pages that hold every one of `strokeIds`: the new id's file and each copy beside it. */
function holding(r: Rig, strokeIds: readonly string[]): PageData[] {
	return [pageIn(r, file(Y), Y), ...copiesBeside(r)].filter((p): p is PageData => p !== null && strokeIds.every((id) => p.strokes.some((s) => s.id === id)));
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	for (const close of closers.splice(0)) close();
	vi.useRealTimers();
	inlineInk.handleDelete(N);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetForks();
	vi.restoreAllMocks();
});

const FULL: Frame = { fontRefPx: 20, columnRefPx: 640, noteCanvas: true, notePaper: "grid" };

describe("the note open under the new id holds nothing of its own: it ends as the closed note's copy ends", () => {
	for (const open of [false, true]) {
		it(`${open ? "the note open under the new id" : "control: the note closed, the copy"}: the note and the new id's file end with the old page's font size, column, canvas and paper, and its strokes at their points, the page copied whole`, async () => {
			const r = await session(vaultWith(FULL));
			const was = oldBytes(r);
			const old = parsePage(was.get(file(X))!, X).data;
			const joined = watchJoin();
			const heard: string[] = [];
			closers.push(inlineInk.onNoteChoicesChanged((p) => void heard.push(p)));
			if (open) await openUnderNewId(r, 16);
			else setId(r, N, Y);
			await settle(r);
			if (!open) await inlineInk.ensureLoaded(N);
			const y = pageIn(r, file(Y), Y);
			const at = JSON.stringify({ open, joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copiesBeside(r).map(ids), heard, notices: r.notices });
			console.log(`JOIN-FRAME bound 2 ${at}`);
			if (!open) expect(joined, `premise: the closed note's road joins nothing: ${at}`).toEqual([]);
			else expect.soft(joined, `the old page's strokes were joined into the note, not copied whole: ${at}`).toEqual([]);
			oldKept(r, was, `after the copy (${at})`);
			expect.soft(shown(), `the note does not show the old ink: ${at}`).toEqual(INK);
			expect.soft(ids(y), `the new id's file lacks the old ink: ${at}`).toEqual(INK);
			expect.soft(noteFrame(), `the note reads the old ink in another frame or with other choices: ${at}`).toEqual(frameOf(old));
			expect.soft(frameOf(y), `the new id's file lost the old page's frame or choices: ${at}`).toEqual(frameOf(old));
			expect.soft(copiesBeside(r), `a copy was set beside the new id's page: ${at}`).toEqual([]);
			if (open) expect.soft(heard, `the open note did not hear its new choices: ${at}`).toContain(N);
			expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
			pointsKept(r, old.strokes, at);
		});
	}

	it("the old page's font size (16 px) is not the editor's (20 px): its strokes keep their place against the text, on screen and in the new id's file", async () => {
		const r = await session(vaultWith({ fontRefPx: 16 }));
		setId(r, N, Y);
		await inlineInk.ensureLoaded(N);
		expect(r.fake.files.has(file(Y)), "premise: no file under the new id").toBe(false);
		expect(inlineInk.setFontRefPx(N, 20), "premise: the editor latched 20 px on the note").toBe(true);
		await settle(r);
		const xPage = pageIn(r, file(X), X)!;
		const yPage = pageIn(r, file(Y), Y);
		const place = (s: InkStroke, ref: number | null | undefined): number => s.points[0]!.x / (ref ?? NaN);
		const want = xPage.strokes.map((s) => place(s, xPage.fontRefPx));
		const at = JSON.stringify({ xRef: xPage.fontRefPx, screenRef: inlineInk.fontRefPx(N), yRef: yPage?.fontRefPx ?? null, screenX: inlineInk.strokes(N).map((s) => s.points[0]!.x), yX: yPage?.strokes.map((s) => s.points[0]!.x) ?? null });
		console.log(`JOIN-FRAME place ${at}`);
		expect.soft(inlineInk.strokes(N).map((s) => place(s, inlineInk.fontRefPx(N))), `the joined strokes moved against the text on screen: ${at}`).toEqual(want);
		expect.soft(yPage === null ? [] : yPage.strokes.map((s) => place(s, yPage.fontRefPx)), `the joined strokes are saved under the new id in another frame: ${at}`).toEqual(want);
		expect.soft(r.fake.files.get(file(X)), "the old id's ink file is not under its name byte-same").toBe(inlinePage(X, INK, { fontRefPx: 16 }));
	});

	it("the launch: the finish joins the old page into the note open under the new id and reads the note again: it keeps the old page's frame and choices", async () => {
		const { l, was, old } = await launchWithNoteOpen({ fontRefPx: 20, noteCanvas: true }, () => {
			expect(inlineInk.setFontRefPx(N, 16), "premise: the editor latched its own font size").toBe(true);
		});
		await settle(l);
		const y = pageIn(l, file(Y), Y);
		const at = JSON.stringify({ note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copiesBeside(l).map(ids), notices: l.notices });
		console.log(`JOIN-FRAME bound 2 launch ${at}`);
		oldKept(l, was, `after the finish (${at})`);
		expect.soft(shown(), `the note does not show the old ink: ${at}`).toEqual([...INK, "s5"]);
		expect.soft(ids(y), `the new id's file lacks the old ink: ${at}`).toEqual([...INK, "s5"]);
		expect.soft(noteFrame(), `the note reads the old ink in another frame or with other choices: ${at}`).toEqual(frameOf(old));
		expect.soft(frameOf(y), `the new id's file lost the old page's frame or choices: ${at}`).toEqual(frameOf(old));
		expect.soft(copiesBeside(l), `a copy was set beside the new id's page: ${at}`).toEqual([]);
		expect.soft(l.notices, `a notice was raised: ${at}`).toEqual([]);
		pointsKept(l, old.strokes, at);
	});
});

describe("the note open under the new id holds nothing of its own when the copy starts: an edit is kept, a stroke saves in the frame it shows in, a pen down waits for its lift", () => {
	it("a stroke drawn while the old page is copied: the note keeps its page, and the old page sits beside it whole", async () => {
		const r = await session(vaultWith(FULL));
		const was = oldBytes(r);
		const old = parsePage(was.get(file(X))!, X).data;
		const pane = paneOn(16);
		// The pane's selection: a read of the note's file again clears it.
		const selected = { ids: [] as string[], clear(): boolean { const had = this.ids.length > 0; this.ids = []; return had; } };
		Object.assign(pane, { selection: selected });
		await openUnderNewId(r, 16);
		const keep = r.store.keepAsideUnder.bind(r.store);
		let drawn: InkStroke[] = [];
		let drawnIn: number | null = null;
		vi.spyOn(r.store, "keepAsideUnder").mockImplementation(async (...args: Parameters<PageStore["keepAsideUnder"]>) => {
			const out = await keep(...args);
			if (args[0] === X && drawnIn === null) {
				drawn = draw("o1", 300);
				drawnIn = pane.refFontPx;
				selected.ids = ["o1"];
			}
			return out;
		});
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const copies = copiesBeside(r);
		const at = JSON.stringify({ drawnIn, selected: selected.ids, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copies.map((p) => ({ ids: ids(p), frame: frameOf(p) })), notices: r.notices });
		console.log(`JOIN-FRAME edit during the copy ${at}`);
		expect.soft(drawnIn, `the old page was not copied whole into the new id's file: ${at}`).toBe(16);
		expect.soft(selected.ids, `the note was read again over its edit: the stroke drawn during the copy lost its selection: ${at}`).toEqual(["o1"]);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(shown(), `the note did not keep its page: ${at}`).toEqual(["o1"]);
		expect.soft(ids(y), `the new id's file is not the note's page: ${at}`).toEqual(["o1"]);
		expect.soft(y?.fontRefPx ?? null, `the stroke is saved in a frame other than the one it was drawn in: ${at}`).toBe(16);
		expect.soft(copies.map(ids), `not one copy of the old page beside the new id's: ${at}`).toEqual([INK]);
		expect.soft(copies.map(frameOf), `the copy beside lost the old page's frame or choices: ${at}`).toEqual([frameOf(old)]);
		const copyPaths = [...r.fake.files.keys()].filter((k) => k.startsWith(`.handwriting/${Y}.conflict-`)).sort();
		expect.soft(r.notices, `not one notice, from the note's save, naming the copy: ${at}`).toEqual(copyPaths.map((k) => `conflict ${Y} kept as ${k}`));
		pointsKept(r, [...old.strokes, ...drawn], at);
	});

	for (const launch of [false, true]) {
		it(`${launch ? "the launch" : "a round with no launch"}: a stroke drawn after the old page is copied, while the Slides page is: every stroke is in one place, on screen and in the new id's file or in one copy beside, each in its own frame`, async () => {
			let pane: Pane | null = null;
			let drawn: InkStroke[] = [];
			let drawnIn: number | null = null;
			const drawAtSlides = (keep: (...args: Parameters<PageStore["keepAsideUnder"]>) => ReturnType<PageStore["keepAsideUnder"]>) =>
				async (...args: Parameters<PageStore["keepAsideUnder"]>) => {
					if (args[0] === slidesSidecarId(X) && drawnIn === null) {
						drawn = draw("o1", 300);
						drawnIn = pane!.refFontPx;
					}
					return keep(...args);
				};
			let r: Rig;
			let was: Map<string, string | undefined>;
			let old: PageData;
			let strokesOld: string[];
			if (launch) {
				const keep = PageStore.prototype.keepAsideUnder;
				const got = await launchWithNoteOpen({ fontRefPx: 20, noteCanvas: true }, () => {
					expect(inlineInk.setFontRefPx(N, 16), "premise: the editor latched its own font size").toBe(true);
					pane = paneOn(16);
					vi.spyOn(PageStore.prototype, "keepAsideUnder").mockImplementation(function (this: PageStore, ...args: Parameters<PageStore["keepAsideUnder"]>) {
						return drawAtSlides((...a) => keep.apply(this, a))(...args);
					});
				});
				r = got.l;
				was = got.was;
				old = got.old;
				strokesOld = [...INK, "s5"];
			} else {
				r = await session(vaultWith(FULL));
				was = oldBytes(r);
				old = parsePage(was.get(file(X))!, X).data;
				strokesOld = INK;
				pane = paneOn(16);
				await openUnderNewId(r, 16);
				const keep = r.store.keepAsideUnder.bind(r.store);
				vi.spyOn(r.store, "keepAsideUnder").mockImplementation(drawAtSlides(keep));
			}
			await settle(r);
			const y = pageIn(r, file(Y), Y);
			const copies = copiesBeside(r);
			const copyPaths = [...r.fake.files.keys()].filter((k) => k.startsWith(`.handwriting/${Y}.conflict-`)).sort();
			const withOld = holding(r, strokesOld);
			const withMine = holding(r, ["o1"]);
			const at = JSON.stringify({ drawnIn, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copies.map((p) => ({ ids: ids(p), frame: frameOf(p) })), notices: r.notices });
			console.log(`JOIN-FRAME edit after the copy ${launch ? "launch" : "round"} ${at}`);
			expect(drawnIn, `premise: the stroke was drawn while the Slides page was copied: ${at}`).not.toBeNull();
			oldKept(r, was, `after the copy (${at})`);
			expect.soft(shown(), `the note does not show what the new id's file holds: ${at}`).toEqual(ids(y));
			expect.soft(withMine.length, `the drawn stroke is not in the new id's file alone: ${at}`).toBe(1);
			expect.soft(ids(y) ?? [], `the drawn stroke is not in the new id's file: ${at}`).toContain("o1");
			expect.soft(y?.fontRefPx ?? null, `the drawn stroke is saved in a frame other than the one it was drawn in: ${at}`).toBe(drawnIn);
			expect.soft(withOld.length, `the old page's strokes are not in exactly one place: ${at}`).toBe(1);
			expect.soft(withOld.map(frameOf), `the old page's strokes are saved without its frame or choices: ${at}`).toEqual([frameOf(old)]);
			expect.soft(r.notices, `the notices are not one per copy beside${launch ? "" : ", none on a round with no launch"}: ${at}`).toEqual(launch ? copyPaths.map((k) => `conflict ${Y} kept as ${k}`) : []);
			pointsKept(r, [...old.strokes, ...drawn], at);
		});
	}

	for (const saved of [false, true]) {
		it(`the note made a paper choice and drew nothing, its save ${saved ? "already written under the new id" : "still queued"}: the old page takes the new id's file whole, the note reads it again, its paper choice stays and is saved, and nothing goes beside`, async () => {
			const r = await session(vaultWith(FULL));
			const was = oldBytes(r);
			const old = parsePage(was.get(file(X))!, X).data;
			const joined = watchJoin();
			await openUnderNewId(r, 16);
			expect(await inlineInk.setNoteChoice(N, "paper", "lines"), "premise: the note made its own paper choice").toBe(true);
			if (saved) {
				expect(await r.store.flushPage(Y), "premise: the choice's save was written").toBe(true);
				const own = pageIn(r, file(Y), Y);
				expect({ ids: ids(own), paper: own?.notePaper ?? null, copies: copiesBeside(r).length }, "premise: the new id's file is the note's own save, no copy yet").toEqual({ ids: [], paper: "lines", copies: 0 });
			} else {
				expect(r.store.hasQueuedWrite(Y) && !r.fake.files.has(file(Y)), "premise: the choice's save is queued, no file under the new id").toBe(true);
			}
			await settle(r);
			const y = pageIn(r, file(Y), Y);
			const copies = copiesBeside(r);
			const want = { ...frameOf(old), notePaper: "lines" };
			const at = JSON.stringify({ saved, joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copies.map((p) => ({ ids: ids(p), frame: frameOf(p) })), notices: r.notices });
			console.log(`JOIN-FRAME choice only ${at}`);
			oldKept(r, was, `after the copy (${at})`);
			expect.soft(joined, `the old page was joined into the note, not copied whole: ${at}`).toEqual([]);
			expect.soft(shown(), `the note does not show the old ink: ${at}`).toEqual(INK);
			expect.soft(ids(y), `the new id's file lacks the old ink: ${at}`).toEqual(INK);
			expect.soft(noteFrame(), `the note lost its paper choice, or reads the old ink in another frame: ${at}`).toEqual(want);
			expect.soft(frameOf(y), `the new id's file lost the note's paper choice or the old page's frame: ${at}`).toEqual(want);
			expect.soft(copies.map(ids), `a copy was set beside the new id's page: ${at}`).toEqual([]);
			expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
			pointsKept(r, old.strokes, at);
		});
	}

	// The choice is made while the copy reads the old page, so its save is still queued when the copy is made.
	for (const paper of ["grid", "lines"] as const) {
		it(`the note made a ${paper} paper choice and drew nothing, its save still queued as the copy is made: the old page takes the new id's file whole, the note shows it, its paper choice stays, and nothing goes beside`, async () => {
			const r = await session(vaultWith(FULL));
			const was = oldBytes(r);
			const old = parsePage(was.get(file(X))!, X).data;
			const joined = watchJoin();
			await openUnderNewId(r, 16);
			const read = r.store.readOldPage.bind(r.store);
			let queued: boolean | null = null;
			vi.spyOn(r.store, "readOldPage").mockImplementation(async (id: string) => {
				const out = await read(id);
				if (id === X && queued === null) {
					queued = false;
					expect(await inlineInk.setNoteChoice(N, "paper", paper), "premise: the note made its own paper choice").toBe(true);
					queued = r.store.hasQueuedWrite(Y) && !r.fake.files.has(file(Y));
				}
				return out;
			});
			await settle(r);
			const y = pageIn(r, file(Y), Y);
			const copies = copiesBeside(r);
			const want = { ...frameOf(old), notePaper: paper };
			const at = JSON.stringify({ paper, queued, joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copies.map((p) => ({ ids: ids(p), frame: frameOf(p) })), notices: r.notices });
			console.log(`JOIN-FRAME choice queued at the copy ${at}`);
			expect(queued, `premise: the choice's save was queued, no file under the new id, as the copy read the old page: ${at}`).toBe(true);
			oldKept(r, was, `after the copy (${at})`);
			expect.soft(joined, `the old page was joined into the note, not copied whole: ${at}`).toEqual([]);
			expect.soft(shown(), `the note does not show the old ink: ${at}`).toEqual(INK);
			expect.soft(ids(y), `the new id's file lacks the old ink: ${at}`).toEqual(INK);
			expect.soft(noteFrame(), `the note lost its paper choice, or reads the old ink in another frame: ${at}`).toEqual(want);
			expect.soft(frameOf(y), `the new id's file lost the note's paper choice or the old page's frame: ${at}`).toEqual(want);
			expect.soft(copies.map(ids), `a copy was set beside the new id's page: ${at}`).toEqual([]);
			expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
			pointsKept(r, old.strokes, at);
		});
	}

	it("the note drew a stroke and erased it, the empty page saved under the new id: the old page takes the new id's file whole, the note reads it again, and nothing goes beside", async () => {
		const r = await session(vaultWith(FULL));
		const was = oldBytes(r);
		const old = parsePage(was.get(file(X))!, X).data;
		const joined = watchJoin();
		await openUnderNewId(r, 16);
		draw("e1", 300);
		expect(inlineInk.applyRemove(N, ["e1"]), "premise: the stroke was erased").toHaveLength(1);
		expect(await r.store.flushPage(Y), "premise: the empty page was written").toBe(true);
		const own = pageIn(r, file(Y), Y);
		expect({ ids: ids(own), copies: copiesBeside(r).length }, "premise: the new id's file is the note's own empty page, no copy yet").toEqual({ ids: [], copies: 0 });
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const copies = copiesBeside(r);
		const at = JSON.stringify({ joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copies.map((p) => ({ ids: ids(p), frame: frameOf(p) })), notices: r.notices });
		console.log(`JOIN-FRAME erased page ${at}`);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(joined, `the old page was joined into the note, not copied whole: ${at}`).toEqual([]);
		expect.soft(shown(), `the note does not show the old ink: ${at}`).toEqual(INK);
		expect.soft(ids(y), `the new id's file lacks the old ink: ${at}`).toEqual(INK);
		expect.soft(noteFrame(), `the note reads the old ink in another frame or with other choices: ${at}`).toEqual(frameOf(old));
		expect.soft(frameOf(y), `the new id's file lost the old page's frame or choices: ${at}`).toEqual(frameOf(old));
		expect.soft(copies.map(ids), `a copy was set beside the new id's page: ${at}`).toEqual([]);
		expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
		pointsKept(r, old.strokes, at);
	});

	it("after the copy and the read again, a stroke drawn on the note is saved in the frame it shows in", async () => {
		const r = await session(vaultWith(FULL));
		const was = oldBytes(r);
		const old = parsePage(was.get(file(X))!, X).data;
		const pane = paneOn(16);
		await openUnderNewId(r, 16);
		await settle(r);
		const shownIn = pane.refFontPx;
		const relatch = inlineInk.setFontRefPx(N, 16);
		const drawn = draw("o1", 300);
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const at = JSON.stringify({ shownIn, relatch, pane: pane.refFontPx, note: noteFrame(), y: frameOf(y), yIds: ids(y), copies: copiesBeside(r).map(ids), notices: r.notices });
		console.log(`JOIN-FRAME after the read ${at}`);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(shownIn, `the pane does not show the note in the old page's frame: ${at}`).toBe(old.fontRefPx);
		expect.soft(relatch, `the editor's size replaced the old page's frame: ${at}`).toBe(false);
		expect.soft(ids(y), `the new id's file does not hold the old ink and the stroke: ${at}`).toEqual([...INK, "o1"]);
		expect.soft(y?.fontRefPx ?? null, `the stroke is saved in a frame other than the one it shows in: ${at}`).toBe(pane.refFontPx);
		expect.soft(frameOf(y), `the new id's file lost the old page's frame or choices: ${at}`).toEqual(frameOf(old));
		pointsKept(r, [...old.strokes, ...drawn], at);
	});

	it("the pen is down when the note is read again: its stroke keeps its frame till the lift, which moves it into the old page's frame", async () => {
		const r = await session(vaultWith(FULL));
		const pane = paneOn(16, true);
		await openUnderNewId(r, 16);
		await settle(r);
		const during = { held: pane.heldFontRef, px: pane.refFontPx, stored: inlineInk.fontRefPx(N) };
		pane.frame.locked = false;
		const k = pane.releaseHeldFontRef();
		const at = JSON.stringify({ during, k, after: pane.refFontPx, shown: shown() });
		console.log(`JOIN-FRAME pen down ${at}`);
		expect.soft(during.stored, `the note is not in the old page's frame: ${at}`).toBe(20);
		expect.soft(during.px, `the frame changed under the pen: ${at}`).toBe(16);
		expect.soft(during.held, `the new frame is not held for the lift: ${at}`).toBe(N);
		expect.soft(k, `the lift does not move the stroke into the old page's frame: ${at}`).toBe(20 / 16);
		expect.soft(pane.refFontPx, `the pane is not in the old page's frame after the lift: ${at}`).toBe(20);
	});
});

describe("the note open under the new id holds strokes of its own, and the old page's frame differs: no join, the old page goes beside", () => {
	const cases: { name: string; frame: Frame; latch: number; column?: number }[] = [
		{ name: "the font size", frame: { fontRefPx: 20, noteCanvas: true }, latch: 16 },
		{ name: "the column width", frame: { fontRefPx: 16, columnRefPx: 640 }, latch: 16, column: 600 },
		{ name: "the coordinate space", frame: { fontRefPx: 16, coordSpace: "inline@2" }, latch: 16 },
		{ name: "the surface (a page with no surface)", frame: { fontRefPx: 16, legacy: true }, latch: 16 },
		{ name: "the font size, on a page with more than strokes", frame: { fontRefPx: 20, textBox: true }, latch: 16 },
	];
	for (const c of cases) {
		it(`${c.name}: the note keeps its own strokes and frame, its file is its own, and one copy of the old page sits beside it`, async () => {
			const r = await session(vaultWith(c.frame));
			const was = oldBytes(r);
			const joined = watchJoin();
			await openUnderNewId(r, c.latch);
			if (c.column !== undefined) inlineInk.record(N).columnRefPx = c.column;
			const drawn = draw("o1", 300);
			await r.store.flush();
			expect(ids(pageIn(r, file(Y), Y)), "premise: the note's own stroke is saved under the new id").toEqual(["o1"]);
			const before = { note: noteFrame(), y: frameOf(pageIn(r, file(Y), Y)) };
			await settle(r);
			const y = pageIn(r, file(Y), Y);
			const copies = copiesBeside(r);
			const at = JSON.stringify({ joined, before, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copies.map((p) => ({ ids: ids(p), frame: frameOf(p), boxes: p.textBoxes.length })), notices: r.notices });
			console.log(`JOIN-FRAME bound 3 ${c.name} ${at}`);
			oldKept(r, was, `after the copy (${at})`);
			expect.soft(joined, `the old page was joined into the note: ${at}`).toEqual([]);
			expect.soft(shown(), `the note's strokes changed: ${at}`).toEqual(["o1"]);
			expect.soft(ids(y), `the new id's file is not the note's own page: ${at}`).toEqual(["o1"]);
			expect.soft({ note: noteFrame(), y: frameOf(y) }, `the note's frame changed: ${at}`).toEqual(before);
			expect.soft(copies.map(ids), `not one copy of the old page beside the new id's: ${at}`).toEqual([INK]);
			expect.soft(copies.map((p) => p.textBoxes.length), `the copy beside lost the old page's text box: ${at}`).toEqual([c.frame.textBox ? 1 : 0]);
			expect.soft(r.notices, `a notice was raised (a copy set beside in this session raises none): ${at}`).toEqual([]);
			pointsKept(r, [...parsePage(was.get(file(X))!, X).data.strokes, ...drawn], at);
		});
	}

	it("the font size, the note's own stroke still queued when the copy reads the old page: the note's page lands first, and the old page goes beside it with no notice", async () => {
		const r = await session(vaultWith({ fontRefPx: 20 }));
		const was = oldBytes(r);
		const joined = watchJoin();
		await openUnderNewId(r, 16);
		const read = r.store.readOldPage.bind(r.store);
		let drawn: InkStroke[] = [];
		let queued: boolean | null = null;
		vi.spyOn(r.store, "readOldPage").mockImplementation(async (id: string) => {
			const out = await read(id);
			if (id === X && queued === null) {
				drawn = draw("o1", 300);
				queued = r.store.hasQueuedWrite(Y) && !r.fake.files.has(file(Y));
			}
			return out;
		});
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const at = JSON.stringify({ queued, joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copiesBeside(r).map(ids), notices: r.notices });
		console.log(`JOIN-FRAME bound 3 queued ${at}`);
		expect(queued, `premise: the note's stroke was queued, not landed, as the copy read the old page: ${at}`).toBe(true);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(joined, `the old page was joined into the note: ${at}`).toEqual([]);
		expect.soft(shown(), `the note's strokes changed: ${at}`).toEqual(["o1"]);
		expect.soft(ids(y), `the new id's file is not the note's own page: ${at}`).toEqual(["o1"]);
		expect.soft(y?.fontRefPx ?? null, `the new id's file is not in the note's frame: ${at}`).toBe(16);
		expect.soft(copiesBeside(r).map(ids), `not one copy of the old page beside the new id's: ${at}`).toEqual([INK]);
		expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
		pointsKept(r, [...parsePage(was.get(file(X))!, X).data.strokes, ...drawn], at);
	});

	it("the launch: the note open under the new id drew its own stroke: no join, and the launch's notice names the one copy beside", async () => {
		let drawn: InkStroke[] = [];
		const joined = watchJoin();
		const { l, was, old } = await launchWithNoteOpen({ fontRefPx: 20, noteCanvas: true }, () => {
			expect(inlineInk.setFontRefPx(N, 16), "premise: the editor latched its own font size").toBe(true);
			drawn = draw("o1", 300);
		});
		await settle(l);
		const y = pageIn(l, file(Y), Y);
		const copies = [...l.fake.files.keys()].filter((k) => k.startsWith(`.handwriting/${Y}.conflict-`)).sort();
		const at = JSON.stringify({ joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies, beside: copiesBeside(l).map(ids), notices: l.notices });
		console.log(`JOIN-FRAME bound 3 launch ${at}`);
		oldKept(l, was, `after the finish (${at})`);
		expect.soft(joined, `the old page was joined into the note: ${at}`).toEqual([]);
		expect.soft(shown(), `the note's strokes changed: ${at}`).toEqual(["o1"]);
		expect.soft(ids(y), `the new id's file is not the note's own page: ${at}`).toEqual(["o1"]);
		expect.soft(y?.fontRefPx ?? null, `the new id's file is not in the note's frame: ${at}`).toBe(16);
		expect.soft(copiesBeside(l).map(ids), `not one copy of the old page beside the new id's: ${at}`).toEqual([[...INK, "s5"]]);
		expect.soft(l.notices, `the launch's notice does not name the one copy: ${at}`).toEqual(copies.map((k) => `conflict ${Y} kept as ${k}`));
		pointsKept(l, [...old.strokes, ...drawn], at);
	});

	it("the note holds a text box of its own and no stroke, and the old page's font size differs: no join, its page stays as it is, and the old page goes beside", async () => {
		const v = vaultWith({ fontRefPx: 20, noteCanvas: true });
		const mine = inlinePage(Y, [], { fontRefPx: 16, textBox: true });
		v.fake.files.set(file(Y), mine);
		const r = await session(v);
		const was = oldBytes(r);
		const joined = watchJoin();
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(2000);
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.pageIdOf(N), "premise: the note opened under the new id").toBe(Y);
		expect(r.fake.files.get(file(Y)), "premise: the copy has not run").toBe(mine);
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const copies = copiesBeside(r);
		const at = JSON.stringify({ joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), boxes: y?.textBoxes.length ?? null, shown: shown(), copies: copies.map((p) => ({ ids: ids(p), boxes: p.textBoxes.length })), notices: r.notices });
		console.log(`JOIN-FRAME text box of its own ${at}`);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(joined, `the old page was joined into the note: ${at}`).toEqual([]);
		expect.soft(shown(), `the note's strokes changed: ${at}`).toEqual([]);
		expect.soft(r.fake.files.get(file(Y)), `the new id's file is not the note's own page as it was: ${at}`).toBe(mine);
		expect.soft(copies.map(ids), `not one copy of the old page beside the new id's: ${at}`).toEqual([INK]);
		expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
	});
});

describe("the note open under the new id holds strokes of its own, and the frames agree: the join as before", () => {
	it("the old page's canvas choice comes with its strokes; the paper choice the note made stays", async () => {
		const r = await session(vaultWith({ fontRefPx: 16, noteCanvas: true, notePaper: "grid" }));
		const was = oldBytes(r);
		const joined = watchJoin();
		await openUnderNewId(r, 16);
		expect(await inlineInk.setNoteChoice(N, "paper", "lines"), "premise: the note made its own paper choice").toBe(true);
		const drawn = draw("o1", 300);
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const at = JSON.stringify({ joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copiesBeside(r).map(ids), notices: r.notices });
		console.log(`JOIN-FRAME bound 4 ${at}`);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(joined, `the old page was not joined into the note: ${at}`).toEqual([INK]);
		expect.soft(shown(), `the note does not show its own stroke and the old ink: ${at}`).toEqual(["o1", ...INK]);
		expect.soft(ids(y), `the new id's file does not hold both: ${at}`).toEqual(["o1", ...INK]);
		const want = { fontRefPx: 16, columnRefPx: null, noteCanvas: true, notePaper: "lines" };
		expect.soft(noteFrame(), `the note's frame or choices are not its own with the old canvas choice: ${at}`).toEqual(want);
		expect.soft(frameOf(y), `the new id's file's frame or choices are not the note's with the old canvas choice: ${at}`).toEqual(want);
		expect.soft(copiesBeside(r), `a copy was set beside the new id's page: ${at}`).toEqual([]);
		expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
		pointsKept(r, [...parsePage(was.get(file(X))!, X).data.strokes, ...drawn], at);
	});

	it("the old page holds no font size (written before it was stored): the join as before, in the note's frame", async () => {
		const r = await session(vaultWith({}));
		const was = oldBytes(r);
		const joined = watchJoin();
		await openUnderNewId(r, 16);
		const drawn = draw("o1", 300);
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const at = JSON.stringify({ joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), copies: copiesBeside(r).map(ids) });
		console.log(`JOIN-FRAME bound 4 no size ${at}`);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(joined, `the old page was not joined into the note: ${at}`).toEqual([INK]);
		expect.soft(ids(y), `the new id's file does not hold both: ${at}`).toEqual(["o1", ...INK]);
		expect.soft(y?.fontRefPx ?? null, `the new id's file is not in the note's frame: ${at}`).toBe(16);
		expect.soft(copiesBeside(r), `a copy was set beside the new id's page: ${at}`).toEqual([]);
		pointsKept(r, [...parsePage(was.get(file(X))!, X).data.strokes, ...drawn], at);
	});

	it("the old page holds a column width and the note none: the join as before, not beside", async () => {
		const r = await session(vaultWith({ fontRefPx: 16, columnRefPx: 640 }));
		const was = oldBytes(r);
		const joined = watchJoin();
		await openUnderNewId(r, 16);
		const drawn = draw("o1", 300);
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const at = JSON.stringify({ joined, y: frameOf(y), yIds: ids(y), copies: copiesBeside(r).map(ids), notices: r.notices });
		console.log(`JOIN-FRAME no column on the note ${at}`);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(joined, `the old page was not joined into the note: ${at}`).toEqual([INK]);
		expect.soft(ids(y), `the new id's file does not hold both: ${at}`).toEqual(["o1", ...INK]);
		expect.soft(y?.fontRefPx ?? null, `the new id's file is not in the note's frame: ${at}`).toBe(16);
		expect.soft(copiesBeside(r), `a copy was set beside the new id's page: ${at}`).toEqual([]);
		expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
		pointsKept(r, [...parsePage(was.get(file(X))!, X).data.strokes, ...drawn], at);
	});

	it("the note's own stroke still queued, no file under the new id yet, and the frames agree: the join as before, not beside", async () => {
		const r = await session(vaultWith({ fontRefPx: 16, noteCanvas: true }));
		const was = oldBytes(r);
		const joined = watchJoin();
		await openUnderNewId(r, 16);
		const read = r.store.readOldPage.bind(r.store);
		let drawn: InkStroke[] = [];
		let queued: boolean | null = null;
		vi.spyOn(r.store, "readOldPage").mockImplementation(async (id: string) => {
			const out = await read(id);
			if (id === X && queued === null) {
				drawn = draw("o1", 300);
				queued = r.store.hasQueuedWrite(Y) && !r.fake.files.has(file(Y));
			}
			return out;
		});
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const at = JSON.stringify({ queued, joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copiesBeside(r).map(ids), notices: r.notices });
		console.log(`JOIN-FRAME queued, frames agree ${at}`);
		expect(queued, `premise: the note's stroke was queued, not landed, as the copy read the old page: ${at}`).toBe(true);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(joined, `the old page was not joined into the note: ${at}`).toEqual([INK]);
		expect.soft(shown(), `the note does not show its own stroke and the old ink: ${at}`).toEqual(["o1", ...INK]);
		expect.soft(ids(y), `the new id's file does not hold both: ${at}`).toEqual(["o1", ...INK]);
		expect.soft({ fontRefPx: y?.fontRefPx ?? null, noteCanvas: y?.noteCanvas ?? null }, `the new id's file is not in the note's frame with the old canvas choice: ${at}`).toEqual({ fontRefPx: 16, noteCanvas: true });
		expect.soft(copiesBeside(r), `a copy was set beside the new id's page: ${at}`).toEqual([]);
		expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
		pointsKept(r, [...parsePage(was.get(file(X))!, X).data.strokes, ...drawn], at);
	});

	it("the note set its canvas back to the default: the old page's canvas choice does not replace it", async () => {
		const r = await session(vaultWith({ fontRefPx: 16, noteCanvas: true }));
		const joined = watchJoin();
		await openUnderNewId(r, 16);
		expect(await inlineInk.setNoteChoice(N, "canvas", "default"), "premise: the note set its canvas to the default").toBe(true);
		draw("o1", 300);
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const at = JSON.stringify({ joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), copies: copiesBeside(r).map(ids) });
		console.log(`JOIN-FRAME canvas set to default ${at}`);
		expect.soft(joined, `the old page was not joined into the note: ${at}`).toEqual([INK]);
		expect.soft(noteFrame().noteCanvas, `the note's canvas choice was replaced: ${at}`).toBeNull();
		expect.soft(y?.noteCanvas ?? null, `the new id's file took the old canvas choice over the note's: ${at}`).toBeNull();
	});
});

describe("a later round, and a page with more than strokes: the same rule", () => {
	it("a later round: the first round stopped at the Slides page, the note then drew, and a stroke saved late under the old id: every stroke is in one place, on screen and in the new id's file or in one copy beside, each in its own frame", async () => {
		const v = vaultWith({ fontRefPx: 20, noteCanvas: true });
		v.fake.failRenameTimes = 1;
		v.fake.failRenameWhen = (from) => from.includes(".slides") && from.endsWith(".tmp");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = await session(v);
		const old = parsePage(r.fake.files.get(file(X))!, X).data;
		const joined = watchJoin();
		const pane = paneOn(16);
		await openUnderNewId(r, 16);
		await vi.advanceTimersByTimeAsync(5500);
		expect(r.fake.failRenameTimes, "premise: the first round's Slides rename failed").toBe(0);
		const first = { shown: shown(), pane: pane.refFontPx, y: frameOf(pageIn(r, file(Y), Y)), yIds: ids(pageIn(r, file(Y), Y)) };
		const drawn = draw("o1", 300);
		const drawnIn = pane.refFontPx;
		const late = inlinePage(X, [...INK, "n5"], { fontRefPx: 20, noteCanvas: true });
		r.fake.files.set(file(X), late);
		await settle(r);
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const copies = copiesBeside(r);
		const withOld = holding(r, INK);
		const withLate = holding(r, ["n5"]);
		const at = JSON.stringify({ first, drawnIn, joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copies.map((p) => ({ ids: ids(p), frame: frameOf(p) })), notices: r.notices });
		console.log(`JOIN-FRAME bound 6 later round ${at}`);
		expect.soft(r.fake.files.get(file(X)), `the old id's file is not under its name with the late stroke: ${at}`).toBe(late);
		expect.soft(shown(), `the note does not show what the new id's file holds: ${at}`).toEqual(ids(y));
		expect.soft(holding(r, ["o1"]).length, `the drawn stroke is not in the new id's file alone: ${at}`).toBe(1);
		expect.soft(ids(y) ?? [], `the drawn stroke is not in the new id's file: ${at}`).toContain("o1");
		expect.soft(y?.fontRefPx ?? null, `the drawn stroke is saved in a frame other than the one it was drawn in: ${at}`).toBe(drawnIn);
		expect.soft(withOld.length, `the old page's strokes are not in exactly one place: ${at}`).toBe(1);
		expect.soft(withLate.length, `the late stroke is not in exactly one place: ${at}`).toBe(1);
		expect.soft([...withOld, ...withLate].map((p) => ({ fontRefPx: p.fontRefPx ?? null, noteCanvas: p.noteCanvas ?? null })), `the old page's strokes are saved without its frame or canvas choice: ${at}`).toEqual([...withOld, ...withLate].map(() => ({ fontRefPx: old.fontRefPx, noteCanvas: true })));
		expect.soft(r.notices, `a notice was raised on a round with no launch: ${at}`).toEqual([]);
		pointsKept(r, [...parsePage(late, X).data.strokes, ...drawn], at);
	});

	for (const changed of [false, true]) {
		it(`a later round, ${changed ? "the note erased a stroke the first round brought: only the stroke the old page gained joins, and the erased one does not come back" : "the note as the first round's read left it: the old page as it is now takes the new id's file, the note reads it again, and nothing goes beside"}`, async () => {
			const v = vaultWith(FULL);
			v.fake.failRenameTimes = 1;
			v.fake.failRenameWhen = (from) => from.includes(".slides") && from.endsWith(".tmp");
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			const r = await session(v);
			const joined = watchJoin();
			await openUnderNewId(r, 16);
			await vi.advanceTimersByTimeAsync(5500);
			expect(r.fake.failRenameTimes, "premise: the first round's Slides rename failed").toBe(0);
			const first = { joined: joined.length, shown: shown(), y: frameOf(pageIn(r, file(Y), Y)), yIds: ids(pageIn(r, file(Y), Y)) };
			expect(first.shown, "premise: the first round brought the old page's strokes").toEqual(INK);
			if (changed) expect(inlineInk.applyRemove(N, ["n2"]), "premise: the note erased a brought stroke").toHaveLength(1);
			// The old page gains a stroke, and (unchanged note) a new paper choice.
			const late = inlinePage(X, [...INK, "n5"], changed ? FULL : { ...FULL, notePaper: "lines" });
			r.fake.files.set(file(X), late);
			const now = parsePage(late, X).data;
			await settle(r);
			await settle(r);
			const y = pageIn(r, file(Y), Y);
			const copies = copiesBeside(r);
			const want = changed ? ["n1", "n3", "n4", "n5"] : [...INK, "n5"];
			const at = JSON.stringify({ changed, first, joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), shown: shown(), copies: copies.map((p) => ({ ids: ids(p), frame: frameOf(p) })), notices: r.notices });
			console.log(`JOIN-FRAME later round ${at}`);
			expect.soft(r.fake.files.get(file(X)), `the old id's file is not under its name with the gained stroke: ${at}`).toBe(late);
			expect.soft(shown(), `the note does not show the gained stroke, or shows the erased one: ${at}`).toEqual(want);
			expect.soft(ids(y), `the new id's file does not hold what the note shows: ${at}`).toEqual(want);
			expect.soft(copies.map(ids), `a copy was set beside the new id's page: ${at}`).toEqual([]);
			if (changed) {
				expect.soft(joined.slice(first.joined), `the later round did not join only the gained stroke: ${at}`).toEqual([["n5"]]);
				expect.soft(noteFrame(), `the note left the old page's frame: ${at}`).toEqual(frameOf(now));
			} else {
				expect.soft(joined.slice(first.joined), `the later round joined, not copied whole: ${at}`).toEqual([]);
				expect.soft(noteFrame(), `the note does not read the old page as it is now: ${at}`).toEqual(frameOf(now));
				expect.soft(frameOf(y), `the new id's file is not the old page as it is now: ${at}`).toEqual(frameOf(now));
			}
			expect.soft(r.notices, `a notice was raised on a round with no launch: ${at}`).toEqual([]);
			pointsKept(r, now.strokes, at);
		});
	}

	it("a page with more than strokes, the note holding nothing of its own: the new id's file is the old page whole, the note shows it, and nothing goes beside", async () => {
		const r = await session(vaultWith({ fontRefPx: 20, noteCanvas: true, textBox: true }));
		const was = oldBytes(r);
		const old = parsePage(was.get(file(X))!, X).data;
		const joined = watchJoin();
		await openUnderNewId(r, 16);
		await settle(r);
		const y = pageIn(r, file(Y), Y);
		const copies = copiesBeside(r);
		const at = JSON.stringify({ joined, note: noteFrame(), y: frameOf(y), yIds: ids(y), boxes: y?.textBoxes.length ?? null, shown: shown(), copies: copies.map((p) => ({ ids: ids(p), boxes: p.textBoxes.length })), notices: r.notices });
		console.log(`JOIN-FRAME bound 6 more than strokes ${at}`);
		oldKept(r, was, `after the copy (${at})`);
		expect.soft(joined, `the old page's strokes were joined into the note, not copied whole: ${at}`).toEqual([]);
		expect.soft(shown(), `the note does not show the old ink: ${at}`).toEqual(INK);
		expect.soft({ ids: ids(y), boxes: y?.textBoxes.length ?? null }, `the new id's file is not the old page whole: ${at}`).toEqual({ ids: INK, boxes: 1 });
		expect.soft(noteFrame(), `the note reads the old ink in another frame or with other choices: ${at}`).toEqual(frameOf(old));
		expect.soft(frameOf(y), `the new id's file lost the old page's frame or choices: ${at}`).toEqual(frameOf(old));
		expect.soft(copies.map(ids), `a copy was set beside the new id's page: ${at}`).toEqual([]);
		expect.soft(r.notices, `a notice was raised: ${at}`).toEqual([]);
		pointsKept(r, old.strokes, at);
	});
});
