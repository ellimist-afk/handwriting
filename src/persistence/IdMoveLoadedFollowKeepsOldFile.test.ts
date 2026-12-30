import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

function setId(r: Rig, path: string, id: string): void {
	r.texts.set(path, note(id));
	r.plugin.checkPageIdentity(path);
}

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

function copiesBeside(r: Rig, id: string): string[][] {
	const prefix = `.handwriting/${id}.conflict-`;
	return [...r.fake.files.keys()].filter((k) => k.startsWith(prefix)).sort().map((k) => idsIn(r, k, id) ?? []);
}

function oldBytes(r: Rig): Map<string, string | undefined> {
	return new Map([X, slidesSidecarId(X)].map((id) => [file(id), r.fake.files.get(file(id))]));
}

function oldKept(r: Rig, was: Map<string, string | undefined>, when: string): void {
	for (const [path, text] of was) expect.soft(r.fake.files.get(path), `${when}: ${path} is not under its name with its bytes`).toBe(text);
	noneBesideOld(r, when);
}

function noneBesideOld(r: Rig, when: string): void {
	const left = [...r.fake.files.keys()].filter((k) => [X, P].some((id) => k.startsWith(`.handwriting/${id}.conflict-`) || k.startsWith(`.handwriting/${slidesSidecarId(id)}.conflict-`)));
	expect.soft(left, `${when}: a copy was left beside an old id's file`).toEqual([]);
}

async function reads(path: string): Promise<string[]> {
	await inlineInk.ensureLoaded(path);
	const ids = inlineInk.strokes(path).map((s) => s.id);
	expect.soft(new Set(ids).size, `${path} shows a stroke twice: ${ids.join(", ")}`).toBe(ids.length);
	return ids;
}

async function drawn(r: Rig): Promise<void> {
	await inlineInk.ensureLoaded(N);
	inlineInk.commit(N, stroke("s5", 200));
	await settle(r);
	expect(inlineInk.pageIdOf(N), "precondition: the launch holds a record of the note on the old id").toBe(X);
	expect(idsIn(r, file(X), X), "precondition: the drawn stroke is saved under the old id").toEqual([...INK, "s5"]);
}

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
		for (const timer of r.plugin.declaimTimers.values()) window.clearTimeout(timer);
		r.plugin.declaimTimers.clear();
		const was = new Map([file(X), file(slidesSidecarId(X)), file(Y)].map((path) => [path, r.fake.files.get(path)]));
		inlineInk.handleDelete(N);
		const v = quitVault(r);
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
		r.texts.set(M, note(X));
		r.files.set(M, tfile(M));
		r.listed.add(M);
		const bytes = r.fake.files.get(file(X));
		r.cached.add(M);
		const reading = inlineInk.ensureLoaded(M);
		expect(inlineInk.isDuplicateLocked(M)).toBe(false);
		inlineInk.commit(M, stroke("s9", 320));
		expect(inlineInk.strokes(M)).toContainEqual(stroke("s9", 320));
		inlineInk.markDuplicateLocked(M, N);
		await reading;
		r.cached.delete(M);
		expect(inlineInk.isDuplicateLocked(M)).toBe(true);
		const rec = inlineInk.byPath.get(M)!;
		const history = rec.historyIdentity, gen = rec.mutationGeneration, ink = structuredClone(rec.strokes);
		inlineInk.commit(M, stroke("refused", 380));
		expect(rec.strokes).toEqual(ink);
		expect(rec.historyIdentity).toBe(history);
		expect(rec.mutationGeneration).toBe(gen);
		expect(r.store.hasQueuedWrite(X)).toBe(false);
		expect(r.fake.files.get(file(X))).toBe(bytes);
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

describe("note marker recovery", () => {
	const key = "handwriting:noteLink";
	const target = { kind: "paragraph", from: 0, to: 19, text: "Rate law [[Target]]", before: "", after: "" };
	const group = ["p", "k", "d"];
	const variants = [
		{ name: "set", a: undefined, b: 1 },
		{ name: "clear", a: 1, b: undefined },
		{ name: "stable", a: 1, b: 1 },
		{ name: "foreign", a: { future: [1, null] }, b: { future: [2, null] } },
		{ name: "opaque", a: undefined, b: 1 },
	];
	type Variant = typeof variants[number];
	function fixture(row: Variant, which: "a" | "b", peer = false) {
		const raw = JSON.parse(inlinePage(X, [...group, "shared", ...(peer ? ["disk"] : [])]));
		raw.futurePage = { data: ["keep", 0] };
		raw.strokes[0].futurePointData = [2, false, null];
		raw.attachments = [group, ["shared"], ...(peer ? [["disk"]] : [])].map((members, index) => ({
			v: !index && row.name === "opaque" ? 9 : 1, id: "g-" + members[0], strokeIds: members,
			target, ref: { x: 0, y: 80 }, layout: { width: 892, font: 26 },
			probe: { id: members[0], x: 10, y: 0 }, future: { original: [members[0], false, null] },
			...(!index && row[which] !== undefined ? { [key]: row[which] } : {}),
		}));
		const decoded = parsePage(JSON.stringify(raw), X);
		expect(decoded.damaged).toBeFalsy();
		const bytes = serializePage(decoded.data);
		expect(JSON.parse(bytes)).toEqual(raw);
		return bytes;
	}

	function revision(bytes: string) {
		const raw = JSON.parse(bytes);
		const parsed = parsePage(bytes, raw.pageId);
		expect(parsed.damaged).toBeFalsy();
		expect(JSON.parse(serializePage(parsed.data))).toEqual(raw);
		return { page: { ...raw, pageId: X }, extras: parsed.data.unknownByObject, top: parsed.data.unknownTop };
	}
	function withoutMarker(bytes: string) {
		const raw = JSON.parse(bytes);
		delete raw.attachments[0][key];
		return raw;
	}
	type Files = [string, string][];
	function durable(files: Files) {
		return files.filter(([path]) => [X, Y].some(id => path === file(id) ||
			(path.startsWith(file(id).slice(0, -5) + ".conflict-") && /\.conflict-\d+(?:-\d+)?\.json$/.test(path))));
	}
	function observe(fake: FakeAdapter) {
		const events: { op: string; args: string[]; before: Files; after: Files; result: string }[] = [];
		const wrap = async (op: string, args: string[], execute: () => Promise<void>) => {
			const event = { op, args, before: [...fake.files], after: [...fake.files], result: "waiting" };
			events.push(event);
			try {
				await execute();
				event.result = "ok";
			} catch (error) {
				event.result = String(error);
				throw error;
			} finally {
				event.after = [...fake.files];
			}
		};
		const write = fake.write.bind(fake), rename = fake.rename.bind(fake), remove = fake.remove.bind(fake);
		fake.write = (path, bytes) => wrap("write", [path, bytes], () => write(path, bytes));
		fake.rename = (from, to) => wrap("rename", [from, to], () => rename(from, to));
		fake.remove = path => wrap("remove", [path], () => remove(path));
		return events;
	}
	function freshStore(fake: FakeAdapter) {
		return new PageStore({ vault: { adapter: fake } }, ".handwriting", () => 5_000_000);
	}
	async function reopen(fake: FakeAdapter) {
		const cold = new FakeAdapter();
		for (const [path, bytes] of fake.files) cold.files.set(path, bytes);
		for (const [path, time] of fake.mtimes) cold.mtimes.set(path, time);
		for (const dir of fake.dirs) cold.dirs.add(dir);
		const store = freshStore(cold);
		const pages: { path: string; bytes: string; record: ReturnType<typeof revision> }[] = [];
		for (const [path, bytes] of durable([...cold.files])) {
			const id = JSON.parse(bytes).pageId;
			expect([X, Y]).toContain(id);
			const record = revision(bytes);
			if (path === file(X) || path === file(Y)) {
				expect(path).toBe(file(id));
				const opened = await store.load(id);
				expect(opened).toBeTruthy();
				expect(revision(serializePage(opened!.data))).toEqual(record);
			}
			pages.push({ path, bytes, record });
		}
		expect([...cold.files]).toEqual([...fake.files]);
		expect(cold.log).toEqual([]);
		return pages;
	}

	const lost: Record<string, string> = {
		"set retry": "the Link mark", "set retry-peer": "the Link mark", "clear retry": "the cleared Link mark",
		"clear retry-peer": "the cleared Link mark", "foreign retry": "a value this build does not read",
		"opaque retry": "a later version's record",
	};
	const started = new Set<string>(), judged = new Set<string>();
	afterAll(() => {
		for (const name of started) if (lost[name]) expect(judged.has(name), name + " reached its ink check with every copy's ink one page's").toBe(true);
	});
	for (const row of variants) {
		const changes = row.name !== "stable";
		const marker = row.name === "set" || row.name === "clear";
		const paths = ["interrupted", "retry", "copy-back", "move-back",
			...(marker ? ["retry-peer"] : []), ...(row.name === "clear" ? ["same-writer"] : [])];
		for (const route of paths) {
			const name = row.name + " " + route, limit = lost[name];
			const cell = limit ? it.fails : it;
			const title = limit ? "known limit: two panes on one note, a failed save retried over the other pane's save: one pane's "
				+ limit + " is lost, never ink bytes (" + name + ")" : name;
			cell(title, async () => {
				started.add(name);
				const { gate } = await import("./FakeAdapter");
				const { contentStamp } = await import("./PageStore");
				const a = fixture(row, "a"), b = fixture(row, "b");
				expect(withoutMarker(a)).toEqual(withoutMarker(b));
				expect(a === b).toBe(!changes);
				const peer = route === "retry-peer", same = route === "same-writer";
				const incoming = peer ? fixture(row, "b", true) : b;
				const A = revision(a), B = revision(incoming);
				expect(A.page.attachments[0].strokeIds).toEqual(group);
				expect(B.page.attachments[0].strokeIds).toEqual(group);
				expect(B.page.strokes.slice(0, A.page.strokes.length)).toEqual(A.page.strokes);
				const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
				const notices: string[][] = [];
				const notice = (id: string, path: string) => { notices.push([id, path]); };
				const rekey = (bytes: string) => JSON.stringify({ ...JSON.parse(bytes), pageId: Y });
				let fake: FakeAdapter;
				let events: ReturnType<typeof observe>;
				let start: Files;
				let history: unknown;
				const back = route === "copy-back" || route === "move-back";
				if (route === "interrupted") {
					const v = vaultWith();
					v.fake.externalWrite(file(X), a);
					const r = session(v);
					await inlineInk.ensureLoaded(N);
					expect(inlineInk.pageIdOf(N)).toBe(X);
					const keep = r.store.keepAsideUnder.bind(r.store);
					const seed = observe(r.fake);
					let atCopy: Files | undefined;
					vi.spyOn(r.store, "keepAsideUnder").mockImplementation(async (...args: Parameters<PageStore["keepAsideUnder"]>) => {
						const result = await keep(...args);
						if (args[0] === X && !atCopy && result.kind === "moved" && result.to === file(Y)) {
							atCopy = [...r.fake.files];
							r.store.schedule(X, parsePage(b, X).data);
						}
						return result;
					});
					setId(r, N, Y);
					await vi.advanceTimersByTimeAsync(5_100);
					await r.store.flush();
					expect(atCopy).toBeDefined();
					expect(new Map(atCopy).get(file(X))).toBe(a);
					expect(new Map(atCopy).get(file(Y))).toBe(rekey(a));
					expect(r.fake.files.get(file(X))).toBe(b);
					expect(r.fake.files.get(file(Y))).toBe(rekey(a));
					expect(inlineInk.pageIdOf(N)).toBe(X);
					expect(errors.mock.calls).toEqual([[expect.stringContaining("could not move the old id"), N, X, Y]]);
					const settings = JSON.stringify({ pageOwners: {}, cameras: {}, partDoneFollows: partDone(r) });
					const decoded = r.plugin.settingsFrom(JSON.parse(settings));
					expect(decoded.partDoneFollows).toEqual(JSON.parse(settings).partDoneFollows);
					expect(decoded.partDoneFollows[N]).toMatchObject({ held: X, id: Y, rounds: 1, kind: "copy",
						wrote: contentStamp(rekey(a)), copied: { [X]: contentStamp(a) } });
					for (const timer of r.plugin.declaimTimers.values()) window.clearTimeout(timer);
					r.plugin.declaimTimers.clear();
					inlineInk.handleDelete(N);
					const next = quitVault(r);
					fake = next.fake;
					start = [...fake.files];
					expect(new Map(start).get(file(X))).toBe(b);
					expect(new Map(start).get(file(Y))).toBe(rekey(a));
					events = observe(fake);
					const resumed = session(next, [X, Y], { ...decoded });
					resumed.store.onConflict = notice;
					const reads = vi.spyOn(resumed.store, "readOldPage");
					await settle(resumed);
					expect(reads.mock.calls.map(([id]) => id)).toContain(X);
					expect(resumed.plugin.pageIds.owner(Y)).toBe(N);
					expect(fake.files.get(file(X))).toBe(b);
					history = { atCopy, seed, settings, left: partDone(resumed), reads: reads.mock.calls };
				} else {
					fake = new FakeAdapter();
					fake.dirs.add(".handwriting");
					const store = freshStore(fake);
					store.onConflict = notice;
					if (back) {
						fake.externalWrite(file(X), a);
						await store.load(X);
						const copied = await store.keepAsideUnder(X, Y, undefined, undefined, true);
						expect(copied).toMatchObject({ kind: "moved", to: file(Y), copied: a });
						expect(fake.files.get(file(Y))).toBe(rekey(a));
						if (changes) fake.externalWrite(file(Y), rekey(b));
						start = [...fake.files];
						expect(new Map(start).get(file(X))).toBe(a);
						expect(new Map(start).get(file(Y))).toBe(rekey(b));
						events = observe(fake);
						const result = await store.keepAsideUnder(Y, X, undefined, undefined, route === "copy-back");
						history = { copied, result };
						if (route === "copy-back") expect(fake.files.get(file(Y))).toBe(rekey(b));
					} else {
						fake.externalWrite(file(X), inlinePage(X, ["base"]));
						await store.load(X);
						const writeNow = store.writeNow.bind(store);
						let phase = "queue";
						const dispatch: { phase: string; id: string; writer: string | undefined; bytes: string; timed: boolean }[] = [];
						vi.spyOn(store, "writeNow").mockImplementation((...args: Parameters<PageStore["writeNow"]>) => {
							const [id, data, writer, , , timed] = args;
							dispatch.push({ phase, id, writer, bytes: serializePage(data), timed: timed === true });
							return writeNow(...args);
						});
						const sent = [
							{ phase: "queue", id: X, writer: "A", bytes: a, timed: true },
							{ phase: "queue", id: X, writer: same ? "A" : "B", bytes: incoming, timed: true },
						];
						const pause = gate();
						events = observe(fake);
						fake.writeGate = pause.promise;
						try {
							store.schedule(X, parsePage(a, X).data, "A");
							await vi.advanceTimersByTimeAsync(701);
							expect(fake.writeAttempts).toBe(1);
							store.schedule(X, parsePage(incoming, X).data, same ? "A" : "B");
							await vi.advanceTimersByTimeAsync(701);
							expect(fake.writeAttempts).toBe(1);
							expect(store.pending.has(X)).toBe(false);
							fake.failWriteTimes = 1;
						} finally {
							fake.writeGate = null;
							pause.release();
						}
						await vi.advanceTimersByTimeAsync(0);
						await vi.advanceTimersByTimeAsync(0);
						expect(events[0]).toMatchObject({ op: "write", result: "Error: EIO injected" });
						expect(revision(events[0]!.args[1]!)).toEqual(A);
						expect(fake.writeAttempts).toBe(2);
						expect(revision(fake.files.get(file(X))!)).toEqual(B);
						expect(errors.mock.calls).toEqual([[expect.stringContaining("sidecar write failed"), X, expect.any(Error)]]);
						expect(store.pending.has(X)).toBe(!same);
						expect(dispatch).toEqual(sent);
						expect(store.lastWriter.get(X)).toBe(same ? "A" : "B");
						const pending = store.pending.get(X);
						const pendingWriter = store.pendingWriter.get(X);
						expect(pendingWriter).toBe(same ? undefined : "A");
						const pendingBytes = pending && serializePage(pending);
						expect(pendingBytes).toBe(same ? undefined : a);
						start = [...fake.files];
						const landed = events.length;
						phase = "timer";
						await vi.advanceTimersByTimeAsync(10_000);
						if (!same) sent.push({ phase, id: X, writer: "A", bytes: a, timed: true });
						const beforeFlush = { dispatch: dispatch.slice(), attempts: fake.writeAttempts, events: events.length };
						expect(beforeFlush.dispatch, "retry must precede flush").toEqual(sent);
						expect(beforeFlush.attempts).toBe(same ? 2 : 3);
						expect(store.pending.has(X)).toBe(false);
						phase = "flush";
						await store.flush();
						history = { landed, pendingWriter, pendingBytes, beforeFlush, dispatch, attempts: fake.writeAttempts, events };
						expect(dispatch, "flush must not supply another write").toEqual(sent);
						expect(fake.writeAttempts).toBe(beforeFlush.attempts);
						expect(events).toHaveLength(beforeFlush.events);
						events = events.slice(landed);
					}
				}

				const opened = await reopen(fake);
				const end = [...fake.files];
				const live = opened.find(p => p.path === file(X));
				const bInk = JSON.stringify(B.page.strokes);
				const inks = new Set([A, B].map(r => JSON.stringify(r.page.strokes)));
				const onDisk = durable(end).map(([, bytes]) => JSON.stringify(JSON.parse(bytes).strokes));
				const copies = [...opened.map(p => JSON.stringify(p.record.page.strokes)), ...onDisk];
				const inkSame = opened.length > 0 && onDisk.length > 0 && copies.every(s => inks.has(s)) && copies.includes(bInk)
					&& (!peer || (live !== undefined && JSON.stringify(live.record.page.strokes) === bInk));
				if (limit && !inkSame) return;
				expect(inkSame, "ink bytes of one page in every copy").toBe(true);
				judged.add(name);
				expect(events.every(event => event.result !== "waiting")).toBe(true);
				const retry = !back && route !== "interrupted";
				expect(errors.mock.calls).toHaveLength(back ? 0 : 1);
				for (const event of events) {
					for (const image of [event.before, event.after]) {
						const kept = durable(image).map(([, bytes]) => revision(bytes));
						if (!retry) expect.soft(kept, "original lost during " + event.op).toContainEqual(A);
						expect.soft(kept, "new revision lost during " + event.op).toContainEqual(B);
					}
				}
				expect.soft(live?.record, "wrong original-id page after reopen").toEqual(back ? A : B);
				const all = opened.map(p => p.record);
				expect.soft(all, "new revision missing on reopen").toContainEqual(B);
				if (!changes || same) expect.soft(opened.filter(p => p.path !== file(X) && p.path !== file(Y))).toEqual([]);
				if (!same && changes) {
					expect.soft(all, "original revision missing on reopen").toContainEqual(A);
					if (retry) expect.soft(opened.filter(p => p.path !== file(X)).map(p => p.record),
						"failed writer needs its own recoverable page").toContainEqual(A);
				}
				if (route === "interrupted") {
					expect(opened.some(p => p.path === file(Y))).toBe(true);
					if (!changes) expect(events.some(e => e.args.some(path => path.includes(file(Y))))).toBe(false);
				}
				for (const page of opened) {
					expect.soft([A, B], "mixed extras, changed membership or points at " + page.path).toContainEqual(page.record);
				}
			});
		}
	}
});
