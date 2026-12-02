// A note loaded this launch whose id line changes keeps the old id's files under their names; green = the correct behaviour.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import { onInkChanged } from "../inline/InkEvents";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, type PageData, parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore } from "./PageStore";
import { resetForks } from "./ForkResolution";
import { slidesSidecarId } from "../slides/SlidesSections";
import type { InkStroke } from "../ink/Stroke";
import { installFakeWindow } from "../../test/routerHarness";

installFakeWindow();

const N = "Journal/Drawn.md";
const Q = "Inbox/Second.md";
const M = "Journal/Drawn copy.md";
const X = "page-old-x";
const P = "pdf-3fa9c0de";
const Y = "page-new-y";
const INK = ["n1", "n2", "n3"];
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

function inlinePage(id: string, strokeIds: string[]): string {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokeIds.map((s, i) => stroke(s, 5 + 30 * i));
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

type Vault = {
	fake: FakeAdapter;
	texts: Map<string, string>;
	files: Map<string, TFile>;
	listed: Set<string>;
	cached: Set<string>;
};

const tfile = (path: string): TFile => Object.assign(new TFile(), { path, extension: "md", basename: path.slice(path.lastIndexOf("/") + 1, -3) });

/** N carries X, with an ink file and a Slides file. */
function vaultWith(): Vault {
	const fake = new FakeAdapter();
	fake.files.set(file(X), inlinePage(X, INK));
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
 * One app session over `vault`; every rename or removal of an old id's file (`oldIds`) is logged in `touched`. `settings`:
 * what the session reads at its start (a launch: the last session's, as saveData kept them).
 */
function session(vault: Vault, oldIds: string[] = [X], settings: Record<string, unknown> = { pageOwners: {}, cameras: {} }) {
	const { fake, texts, files, listed } = vault;
	const store = new PageStore({ vault: { adapter: fake } });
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
		notify: () => undefined,
	};
	inlineInk.attachHost(host);
	plugin.buildPageIdIndex();
	const old = new Set(oldIds.flatMap((id) => [file(id), file(slidesSidecarId(id))]));
	const touched: string[] = [];
	const rename = fake.rename.bind(fake);
	const remove = fake.remove.bind(fake);
	vi.spyOn(fake, "rename").mockImplementation(async (from: string, to: string) => {
		// A save under the old id sets its live file aside under its own conflict name first; the end checks catch one left there.
		if (old.has(from) && !to.startsWith(from.replace(/\.json$/, ".conflict-"))) touched.push(`rename ${from} -> ${to}`);
		return rename(from, to);
	});
	vi.spyOn(fake, "remove").mockImplementation(async (path: string) => {
		if (old.has(path)) touched.push(`remove ${path}`);
		return remove(path);
	});
	return Object.assign(vault, { store, plugin, touched });
}

type Rig = ReturnType<typeof session>;

/** The files and notes of `r` as the next launch finds them: a fresh adapter over a copy of the same bytes. */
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

/** A sync rewrites a note's id line, and the index hears it. */
function setId(r: Rig, path: string, id: string): void {
	r.texts.set(path, note(id));
	r.plugin.checkPageIdentity(path);
}

/** A note arrives, listed and heard by the index. */
function arrive(r: Rig, path: string, text: string): void {
	r.texts.set(path, text);
	r.files.set(path, tfile(path));
	r.listed.add(path);
	r.cached.add(path);
	r.plugin.checkPageIdentity(path);
}

function idsIn(r: Rig, path: string, id: string): string[] | null {
	const t = r.fake.files.get(path);
	return t === undefined ? null : parsePage(t, id).data.strokes.map((s) => s.id);
}

/** Stroke ids of each kept copy beside `id`'s live file, by file name. */
function copiesBeside(r: Rig, id: string): string[][] {
	const prefix = `.handwriting/${id}.conflict-`;
	return [...r.fake.files.keys()].filter((k) => k.startsWith(prefix)).sort().map((k) => idsIn(r, k, id) ?? []);
}

/** The old id's two files, as they are now. */
function oldBytes(r: Rig): Map<string, string | undefined> {
	return new Map([X, slidesSidecarId(X)].map((id) => [file(id), r.fake.files.get(file(id))]));
}

/** Each old file under its name, byte-same. */
function oldKept(r: Rig, was: Map<string, string | undefined>, when: string): void {
	for (const [path, text] of was) expect.soft(r.fake.files.get(path), `${when}: ${path} is not under its name with its bytes`).toBe(text);
	noneBesideOld(r, when);
}

/** No copy left beside an old id's file under its own conflict name. */
function noneBesideOld(r: Rig, when: string): void {
	const left = [...r.fake.files.keys()].filter((k) => [X, P].some((id) => k.startsWith(`.handwriting/${id}.conflict-`) || k.startsWith(`.handwriting/${slidesSidecarId(id)}.conflict-`)));
	expect.soft(left, `${when}: a copy was left beside an old id's file`).toEqual([]);
}

/** What a note reads once opened, each stroke once. */
async function reads(path: string): Promise<string[]> {
	await inlineInk.ensureLoaded(path);
	const ids = inlineInk.strokes(path).map((s) => s.id);
	expect.soft(new Set(ids).size, `${path} shows a stroke twice: ${ids.join(", ")}`).toBe(ids.length);
	return ids;
}

/** N opened and drawn on in this launch, its stroke saved under the old id. */
async function drawn(r: Rig): Promise<void> {
	await inlineInk.ensureLoaded(N);
	inlineInk.commit(N, stroke("s5", 200));
	await settle(r);
	expect(inlineInk.pageIdOf(N), "precondition: the launch holds a record of the note on the old id").toBe(X);
	expect(idsIn(r, file(X), X), "precondition: the drawn stroke is saved under the old id").toEqual([...INK, "s5"]);
}

/** A pane on N: what it shows, read again each time the note's ink is told changed. */
function pane(path: string): { shown: () => string[]; close: () => void } {
	let shown = inlineInk.strokes(path).map((s) => s.id);
	const close = onInkChanged((p) => {
		if (p === path) shown = inlineInk.strokes(path).map((s) => s.id);
	});
	closers.push(close);
	return { shown: () => shown, close };
}

const closers: (() => void)[] = [];
const partDone = (r: Rig): Record<string, unknown> => r.plugin.settings.partDoneFollows ?? {};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	for (const close of closers.splice(0)) close();
	vi.useRealTimers();
	for (const p of [N, Q, M]) inlineInk.handleDelete(p);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetForks();
	vi.restoreAllMocks();
});

describe("a note drawn in this launch, its id line changed, and a second note on the old id made after the wait", () => {
	it("no editor on the first note: the old id's files stay, the second note reads them, and the first reads its ink under the new id", async () => {
		const r = session(vaultWith());
		await drawn(r);
		const was = oldBytes(r);
		setId(r, N, Y);
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the new id").toBe(Y);
		oldKept(r, was, "after the wait");
		expect.soft(r.touched, `an old id's file was renamed or removed: ${JSON.stringify(r.touched)}`).toEqual([]);
		expect.soft(idsIn(r, file(Y), Y), "the new id's page is not the note's ink").toEqual([...INK, "s5"]);
		expect.soft(idsIn(r, file(slidesSidecarId(Y)), slidesSidecarId(Y)), "the new id's Slides page is not a copy of the old one").toEqual(DECK);
		expect.soft(partDone(r)[N], "a part-done entry was left").toBeUndefined();
		arrive(r, Q, note(X));
		await settle(r);
		oldKept(r, was, "after the second note");
		expect.soft(r.plugin.pageIds.owner(X), "the second note does not own the old id").toBe(Q);
		expect.soft(await reads(Q), "the second note does not read the old id's ink").toEqual([...INK, "s5"]);
		expect.soft(await reads(N), "the first note does not read its ink under the new id").toEqual([...INK, "s5"]);
		oldKept(r, was, "after both notes opened");
	});

	it("the first note open: it shows what it showed under the new id, its next stroke saves there only, and the second note reads the old id's files", async () => {
		const r = session(vaultWith());
		await drawn(r);
		const view = pane(N);
		expect(view.shown(), "precondition: the pane shows the note's ink").toEqual([...INK, "s5"]);
		const was = oldBytes(r);
		setId(r, N, Y);
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the new id").toBe(Y);
		oldKept(r, was, "after the wait");
		expect.soft(r.touched, `an old id's file was renamed or removed: ${JSON.stringify(r.touched)}`).toEqual([]);
		expect.soft(view.shown(), "the pane does not show what it showed").toEqual([...INK, "s5"]);
		inlineInk.commit(N, stroke("s7", 260));
		await settle(r);
		expect.soft(idsIn(r, file(Y), Y), "the stroke drawn after the follow is not under the new id").toEqual([...INK, "s5", "s7"]);
		oldKept(r, was, "after a stroke drawn under the new id");
		arrive(r, Q, note(X));
		await settle(r);
		oldKept(r, was, "after the second note");
		expect.soft(await reads(Q), "the second note does not read the old id's ink").toEqual([...INK, "s5"]);
		expect.soft(view.shown(), "the pane lost a stroke").toEqual([...INK, "s5", "s7"]);
	});

	it("a stroke drawn inside the wait: it is in the old id's file under its name and in the new id's page, and the second note reads it", async () => {
		const r = session(vaultWith());
		await drawn(r);
		const view = pane(N);
		const deck = r.fake.files.get(file(slidesSidecarId(X)));
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(1000);
		expect(inlineInk.pageIdOf(N), "precondition: inside the wait the record is still on the old id").toBe(X);
		inlineInk.commit(N, stroke("s6", 230));
		await vi.advanceTimersByTimeAsync(1000);
		await r.store.flush();
		expect(idsIn(r, file(X), X), "precondition: the stroke drawn inside the wait is saved under the old id").toEqual([...INK, "s5", "s6"]);
		const inner = r.fake.files.get(file(X));
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the new id").toBe(Y);
		expect.soft(r.fake.files.get(file(X)), "the old id's ink file, with the stroke drawn inside the wait, is not under its name byte-same").toBe(inner);
		expect.soft(r.fake.files.get(file(slidesSidecarId(X))), "the old id's Slides file is not under its name byte-same").toBe(deck);
		noneBesideOld(r, "after the follow");
		expect.soft(r.touched, `an old id's file was renamed or removed: ${JSON.stringify(r.touched)}`).toEqual([]);
		expect.soft(idsIn(r, file(Y), Y), "the new id's page lacks the stroke drawn inside the wait").toEqual([...INK, "s5", "s6"]);
		expect.soft(view.shown(), "the pane does not show what it showed").toEqual([...INK, "s5", "s6"]);
		arrive(r, Q, note(X));
		await settle(r);
		expect.soft(r.fake.files.get(file(X)), "after the second note: the old id's ink file is not byte-same").toBe(inner);
		expect.soft(await reads(Q), "the second note does not read the stroke drawn inside the wait").toEqual([...INK, "s5", "s6"]);
		expect.soft(await reads(N), "the first note does not read its ink under the new id").toEqual([...INK, "s5", "s6"]);
	});
});

describe("a note drawn in this launch follows an id that already has its own files", () => {
	it("the old id's files stay, one copy of each sits beside the new id's, the new id's own files are untouched, and a second check makes no second copy", async () => {
		const v = vaultWith();
		v.fake.files.set(file(Y), inlinePage(Y, ["y1"]));
		v.fake.files.set(file(slidesSidecarId(Y)), slidesPage(Y, ["e1"]));
		const r = session(v);
		await drawn(r);
		const was = oldBytes(r);
		const live = r.fake.files.get(file(Y));
		const liveDeck = r.fake.files.get(file(slidesSidecarId(Y)));
		setId(r, N, Y);
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the new id").toBe(Y);
		oldKept(r, was, "after the wait");
		expect.soft(r.touched, `an old id's file was renamed or removed: ${JSON.stringify(r.touched)}`).toEqual([]);
		expect.soft(r.fake.files.get(file(Y)), "the new id's own ink file changed").toBe(live);
		expect.soft(r.fake.files.get(file(slidesSidecarId(Y))), "the new id's own Slides file changed").toBe(liveDeck);
		expect.soft(copiesBeside(r, Y), "not one copy of the old id's ink beside the new id's").toEqual([[...INK, "s5"]]);
		expect.soft(copiesBeside(r, slidesSidecarId(Y)), "not one copy of the old Slides file beside the new id's").toEqual([DECK]);
		expect.soft(await reads(N), "the note does not read the new id's own page").toEqual(["y1"]);
		r.plugin.checkPageIdentity(N);
		await settle(r);
		expect.soft(copiesBeside(r, Y), "a second check made a second copy of the old id's ink").toEqual([[...INK, "s5"]]);
		expect.soft(copiesBeside(r, slidesSidecarId(Y)), "a second check made a second copy of the old Slides file").toEqual([DECK]);
		arrive(r, Q, note(X));
		await settle(r);
		oldKept(r, was, "after the second note");
		expect.soft(r.plugin.pageIds.owner(X), "the second note does not own the old id").toBe(Q);
		expect.soft(await reads(Q), "the second note does not read the old id's ink").toEqual([...INK, "s5"]);
	});

	it("the same, with the conflict notice wired as onload wires it: the copies set beside in this session raise no notice", async () => {
		const v = vaultWith();
		v.fake.files.set(file(Y), inlinePage(Y, ["y1"]));
		v.fake.files.set(file(slidesSidecarId(Y)), slidesPage(Y, ["e1"]));
		const r = session(v);
		const notices: string[] = [];
		r.store.onConflict = (pageId, keptAs) => void notices.push(`conflict ${pageId} kept as ${keptAs}`);
		await drawn(r);
		setId(r, N, Y);
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the new id").toBe(Y);
		expect(copiesBeside(r, Y), "precondition: one copy of the old id's ink beside the new id's").toEqual([[...INK, "s5"]]);
		expect(copiesBeside(r, slidesSidecarId(Y)), "precondition: one copy of the old Slides file beside the new id's").toEqual([DECK]);
		expect.soft(notices, "a copy set beside in this session raised a notice").toEqual([]);
	});
});

describe("a stroke lands under the old id while a file copies: the follow tries again in the launch", () => {
	it("the second round puts the stroke in the new id's page with no copy beside, the old file keeps it under its name, and the entry between the rounds is a copy", async () => {
		const r = session(vaultWith());
		await drawn(r);
		const view = pane(N);
		const deck = r.fake.files.get(file(slidesSidecarId(X)));
		const keep = r.store.keepAsideUnder.bind(r.store);
		let drew = false;
		vi.spyOn(r.store, "keepAsideUnder").mockImplementation(async (...args: Parameters<PageStore["keepAsideUnder"]>) => {
			const out = await keep(...args);
			if (args[0] === X && !drew) {
				drew = true;
				inlineInk.commit(N, stroke("s6", 230));
			}
			return out;
		});
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(5_100);
		expect(drew, "precondition: a stroke was drawn once the ink file was set").toBe(true);
		expect(inlineInk.pageIdOf(N), "precondition: the round asked to try again, so the record is still on the old id").toBe(X);
		const between = partDone(r)[N] as { kind?: string } | undefined;
		expect.soft(between?.kind, "the entry kept between the rounds is not a copy").toBe("copy");
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the second round ran and the note follows the new id").toBe(Y);
		expect.soft(idsIn(r, file(Y), Y), "the new id's page lacks the stroke drawn while the file copied").toEqual([...INK, "s5", "s6"]);
		expect.soft(copiesBeside(r, Y), "a copy was set beside the new id's page").toEqual([]);
		expect.soft(idsIn(r, file(X), X), "the old id's file does not hold the stroke under its name").toEqual([...INK, "s5", "s6"]);
		expect.soft(r.fake.files.get(file(slidesSidecarId(X))), "the old id's Slides file is not under its name byte-same").toBe(deck);
		noneBesideOld(r, "after the follow");
		expect.soft(r.touched, `an old id's file was renamed or removed: ${JSON.stringify(r.touched)}`).toEqual([]);
		expect.soft(partDone(r)[N], "the entry outlived the second round").toBeUndefined();
		expect.soft(view.shown(), "the pane does not show the stroke").toEqual([...INK, "s5", "s6"]);
		arrive(r, Q, note(X));
		await settle(r);
		expect.soft(await reads(Q), "the second note does not read the stroke").toEqual([...INK, "s5", "s6"]);
		expect.soft(await reads(N), "the first note does not read the stroke under the new id").toEqual([...INK, "s5", "s6"]);
	});

	it("a quit before the second round, then a launch with a note on the old id the census has not seen: the entry is dropped with nothing touched, the first note reads the new id's file as the last round left it, and the second note, indexed, owns the old id and reads its file whole", async () => {
		const r = session(vaultWith());
		await drawn(r);
		const keep = r.store.keepAsideUnder.bind(r.store);
		let drew = false;
		vi.spyOn(r.store, "keepAsideUnder").mockImplementation(async (...args: Parameters<PageStore["keepAsideUnder"]>) => {
			const out = await keep(...args);
			if (args[0] === X && !drew) {
				drew = true;
				inlineInk.commit(N, stroke("s6", 230));
			}
			return out;
		});
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(5_100);
		await r.store.flush();
		expect(drew, "precondition: a stroke was drawn once the ink file was set").toBe(true);
		expect(inlineInk.pageIdOf(N), "precondition: the round asked to try again, so the record is still on the old id").toBe(X);
		expect(idsIn(r, file(X), X), "precondition: the late stroke is saved under the old id").toEqual([...INK, "s5", "s6"]);
		expect(idsIn(r, file(Y), Y), "precondition: the new id's file is as the round left it, without the late stroke").toEqual([...INK, "s5"]);
		const kept = partDone(r)[N] as { kind?: string } | undefined;
		expect.soft(kept?.kind, "the entry kept at the quit is not a copy").toBe("copy");
		// The quit: the round's timer goes as onunload lets it go; the launch reads the same files and the same settings.
		for (const timer of r.plugin.declaimTimers.values()) window.clearTimeout(timer);
		r.plugin.declaimTimers.clear();
		const was = new Map([file(X), file(slidesSidecarId(X)), file(Y)].map((path) => [path, r.fake.files.get(path)]));
		inlineInk.handleDelete(N);
		const v = quitVault(r);
		// Q carries the old id on disk, listed but not yet in the metadata cache: the census does not index it.
		v.texts.set(Q, note(X));
		v.files.set(Q, tfile(Q));
		v.listed.add(Q);
		const l = session(v, [X, Y], { pageOwners: {}, cameras: {}, partDoneFollows: JSON.parse(JSON.stringify(r.plugin.settings.partDoneFollows ?? {})) as unknown });
		const writes: string[] = [];
		const write = l.fake.write.bind(l.fake);
		vi.spyOn(l.fake, "write").mockImplementation(async (path: string, data: string) => {
			if (path.startsWith(".handwriting/")) writes.push(path);
			return write(path, data);
		});
		await settle(l);
		expect.soft(partDone(l)[N], "the entry outlived the launch").toBeUndefined();
		for (const [path, bytes] of was) expect.soft(l.fake.files.get(path), `${path} is not under its name byte-same after the launch`).toBe(bytes);
		expect.soft(l.touched, `a page file was renamed or removed at the launch: ${JSON.stringify(l.touched)}`).toEqual([]);
		expect.soft(writes, "a page file was written at the launch").toEqual([]);
		noneBesideOld(l, "after the launch");
		expect.soft(copiesBeside(l, Y), "a copy was set beside the new id's page at the launch").toEqual([]);
		expect.soft(await reads(N), "the first note does not read the new id's file as the last round left it").toEqual([...INK, "s5"]);
		arrive(l, Q, note(X));
		await settle(l);
		expect.soft(l.plugin.pageIds.owner(X), "the second note, indexed, does not own the old id").toBe(Q);
		expect.soft(await reads(Q), "the second note does not read the old id's file whole").toEqual([...INK, "s5", "s6"]);
	});
});

describe("a copy locked on the old id is left on it when the note follows the new id", () => {
	/** M carries X on disk, locked as N's copy and opened; inside N's wait the index hears it. */
	async function lockedOnX(r: Rig): Promise<void> {
		r.texts.set(M, note(X));
		r.files.set(M, tfile(M));
		r.listed.add(M);
		inlineInk.markDuplicateLocked(M, N);
		await inlineInk.ensureLoaded(M);
		expect(inlineInk.isDuplicateLocked(M), "precondition: the copy is locked on the old id").toBe(true);
	}

	it("nothing drawn on the copy: it owns the old id, its lock lifts, the old id's files stay byte-same, and it reads them", async () => {
		const r = session(vaultWith());
		await drawn(r);
		await lockedOnX(r);
		const was = oldBytes(r);
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(1000);
		r.cached.add(M);
		r.plugin.checkPageIdentity(M);
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the new id").toBe(Y);
		oldKept(r, was, "after the count");
		expect.soft(r.touched, `an old id's file was renamed or removed: ${JSON.stringify(r.touched)}`).toEqual([]);
		expect.soft(r.plugin.pageIds.owner(X), "the copy does not own the old id").toBe(M);
		expect.soft(inlineInk.isDuplicateLocked(M), "the copy's lock did not lift").toBe(false);
		expect.soft(await reads(M), "the copy does not read the old id's ink").toEqual([...INK, "s5"]);
		expect.soft(await reads(N), "the first note does not read its ink under the new id").toEqual([...INK, "s5"]);
	});

	it("a stroke drawn on the copy while locked: the old id's file holds it after the lift, the new id's page does not, and each note shows its own", async () => {
		const r = session(vaultWith());
		await drawn(r);
		await lockedOnX(r);
		inlineInk.commit(M, stroke("s9", 320));
		const deck = r.fake.files.get(file(slidesSidecarId(X)));
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(1000);
		r.cached.add(M);
		r.plugin.checkPageIdentity(M);
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the new id").toBe(Y);
		expect.soft(r.touched, `an old id's file was renamed or removed: ${JSON.stringify(r.touched)}`).toEqual([]);
		expect.soft(r.fake.files.get(file(slidesSidecarId(X))), "the old id's Slides file is not under its name byte-same").toBe(deck);
		noneBesideOld(r, "after the follow");
		expect.soft(r.plugin.pageIds.owner(X), "the copy does not own the old id").toBe(M);
		expect.soft(inlineInk.isDuplicateLocked(M), "the copy's lock did not lift").toBe(false);
		expect.soft([...(idsIn(r, file(X), X) ?? [])].sort(), "the old id's file does not hold the copy's stroke with the old ink").toEqual([...INK, "s5", "s9"].sort());
		expect.soft(idsIn(r, file(Y), Y), "the new id's page is not the first note's ink alone").toEqual([...INK, "s5"]);
		expect.soft([...(await reads(M))].sort(), "the copy does not show its stroke with the old ink").toEqual([...INK, "s5", "s9"].sort());
		expect.soft(await reads(N), "the first note does not read its own ink under the new id").toEqual([...INK, "s5"]);
	});
});

describe("guards on the same road", () => {
	it("the id set back while the note is loaded: it keeps the stroke drawn under the new id, with no copy beside the old id's page", async () => {
		const r = session(vaultWith());
		await drawn(r);
		setId(r, N, Y);
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the new id").toBe(Y);
		inlineInk.commit(N, stroke("s7", 260));
		await settle(r);
		expect(idsIn(r, file(Y), Y), "precondition: the stroke is saved under the new id").toEqual([...INK, "s5", "s7"]);
		const newer = r.fake.files.get(file(Y));
		setId(r, N, X);
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the old id again").toBe(X);
		expect.soft(await reads(N), "the note set back does not show the stroke drawn since").toEqual([...INK, "s5", "s7"]);
		expect.soft(copiesBeside(r, X), "a copy was set beside the page the note went back to").toEqual([]);
		expect.soft(r.fake.files.get(file(Y)), "the new id's page is not under its name").toBe(newer);
	});

	it("off a PDF's id: the PDF's ink file and the note's Slides file under that id stay byte-same, and the Slides file is copied to the new id", async () => {
		const v = vaultWith();
		v.fake.files.delete(file(X));
		v.fake.files.delete(file(slidesSidecarId(X)));
		v.fake.files.set(file(P), inlinePage(P, ["p1"]));
		v.fake.files.set(file(slidesSidecarId(P)), slidesPage(P, DECK));
		v.texts.set(N, note(P));
		const r = session(v, [P]);
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.pageIdOf(N), "precondition: the launch holds a record of the note on the PDF's id").toBe(P);
		const pdf = r.fake.files.get(file(P));
		const deck = r.fake.files.get(file(slidesSidecarId(P)));
		setId(r, N, Y);
		await settle(r);
		expect(inlineInk.pageIdOf(N), "precondition: the note follows the new id").toBe(Y);
		expect.soft(r.fake.files.get(file(P)), "the PDF's ink file is not under its name byte-same").toBe(pdf);
		expect.soft(r.fake.files.get(file(slidesSidecarId(P))), "the note's Slides file under the PDF's id is not under its name byte-same").toBe(deck);
		expect.soft(r.touched, "a file under the PDF's id was renamed or removed").toEqual([]);
		expect.soft(idsIn(r, file(slidesSidecarId(Y)), slidesSidecarId(Y)), "the new id's Slides page is not a copy of the note's deck").toEqual(DECK);
		expect.soft(r.fake.files.has(file(Y)), "the PDF's ink was copied to the note's new id").toBe(false);
		noneBesideOld(r, "after the follow");
	});
});
