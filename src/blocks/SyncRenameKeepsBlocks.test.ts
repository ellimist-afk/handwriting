import { TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveThenInsertNoteImages } from "../images/NoteImageStore";
import { inlineInk } from "../inline/InkOverlay";
import { RECYCLE_GRACE_MS } from "../ink/RecycleOnDelete";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { parsePage } from "../model/PageData";
import { blockHeldAway } from "./BlockEmbedExtension";
import { draws, hostOn } from "./blockCopyHost.test.util";
import { A, B, BLOCK_1, BLOCK_2, SHARED, blocksUntouched, pastEveryTimer, setUpRig, tearDownRig } from "./blockDuplicateMoveRig.test.util";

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

const COPY_NOTICE = "was a copy of another Handwriting note";
const SHARED_FILE = `.handwriting/${SHARED}.json`;
const unload: (() => void)[] = [];
beforeEach(() => {
	setUpRig();
	shown.length = 0;
});
afterEach(() => {
	for (const stop of unload.splice(0)) stop();
	tearDownRig();
});

type Built = ReturnType<typeof hostOn>;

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
	r.plugin.pendingRecycle = new Map();
	(inlineInk as unknown as { host: { notify: (m: string) => void } }).host.notify = (m) => void shown.push(m);
	return built;
}

async function noteAndCopy(body?: string): Promise<Built> {
	const built = vaultOf([A, B]);
	const { r } = built;
	if (body !== undefined) for (const p of [A, B]) r.texts.set(p, `---\nhandwriting-page-id: ${SHARED}\n---\n${body}`);
	r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(A);
	return built;
}

async function startAgain({ r }: Built, paths: string[]): Promise<Built> {
	vi.clearAllTimers();
	for (const p of [A, B]) inlineInk.handleDelete(p);
	const again = vaultOf(paths);
	Object.assign(again.r.fake, { files: new Map(r.fake.files), mtimes: new Map(r.fake.mtimes) });
	for (const p of paths) again.r.texts.set(p, r.texts.get(p)!);
	again.r.plugin.settings.pageOwners = r.plugin.pageIds.snapshot();
	again.r.plugin.buildPageIdIndex();
	await pastEveryTimer();
	return again;
}

async function deleteNote({ r }: Built, path: string): Promise<void> {
	const old = r.plugin.app.vault.getFileByPath(path);
	r.texts.delete(path);
	await r.plugin.onFileDeleted(old);
	inlineInk.handleDelete(path);
}

const notePages = ({ r }: Built): string[] =>
	[...r.fake.files.keys()].filter((p) => /^\.handwriting\/[^/]+\.json$/.test(p) && !p.includes(".block")).sort();
const holders = ({ r }: Built, id: string): string[] => [...r.fake.files].filter(([p, t]) => p.endsWith(".json") && t.includes(`"${id}"`)).map(([p]) => p);
const idOf = ({ r }: Built, path: string): string | undefined => parseMarkdownPage(r.texts.get(path)!).pageId;
const strokesOn = (path: string): string[] => inlineInk.strokes(path).map((s) => s.id);
const copyNotices = (): string[] => shown.filter((m) => m.includes(COPY_NOTICE));

function draw({ r }: Built, path: string, id: string): void {
	inlineInk.commitGesture(path, [{ ...parsePage(r.fake.files.get(SHARED_FILE)!, SHARED).data.strokes[0]!, id }]);
}

async function copyDrawn(): Promise<{ built: Built; before: string; own: string }> {
	const built = await noteAndCopy();
	const { r } = built;
	const before = r.fake.files.get(SHARED_FILE)!;
	const repair = vi.spyOn(r.plugin, "resolveDuplicate");
	r.plugin.checkPageIdentity(B);
	await vi.advanceTimersByTimeAsync(500);
	expect(repair, "precondition: the copy waits").not.toHaveBeenCalled();
	await inlineInk.ensureLoaded(B);
	expect(repair, "opening the copy ends its wait").toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(500);
	const own = idOf(built, B)!;
	expect(own, "the copy has an id of its own").not.toBe(SHARED);
	draw(built, B, "on-copy");
	return { built, before, own };
}

describe("a note renamed by a sync tool, new name heard first, old name's delete inside the grace", () => {
	it("embed-line blocks: the renamed note keeps its id, nothing is cloned, no notice, both blocks draw", async () => {
		const built = await noteAndCopy();
		const { r, host } = built;
		expect(draws(r, host, A), "precondition: the note draws its two blocks").toEqual([BLOCK_1, BLOCK_2]);
		const repair = vi.spyOn(r.plugin, "resolveDuplicate");
		r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS / 2);
		await deleteNote(built, A);
		await pastEveryTimer();
		expect(idOf(built, B), "the renamed note keeps its id").toBe(SHARED);
		expect(draws(r, host, B), "the renamed note draws its own blocks").toEqual([BLOCK_1, BLOCK_2]);
		expect(repair, "no copy repair ran").not.toHaveBeenCalled();
		expect(notePages(built), "no clone was made").toEqual([SHARED_FILE]);
		expect(r.onDisk(SHARED), "the note's own ink is where it was").toEqual(["orig"]);
		expect(shown, "no notice").toEqual([]);
		expect(r.plugin.pageIds.owner(SHARED), "the renamed note owns the id").toBe(B);
		expect(r.plugin.pendingRecycle.size, "the note's ink is not on its way to the trash").toBe(0);
		blocksUntouched(r, "after the rename");
	});

	it("placed blocks: the renamed note keeps its id and holds both blocks, so each is drawn", async () => {
		const built = await noteAndCopy("Body\n");
		const { r, host } = built;
		expect(blockHeldAway(BLOCK_1, A, host.noteFor, host.owners), "precondition: the note holds its placed block").toBe(false);
		r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS - 1000);
		await deleteNote(built, A);
		await pastEveryTimer();
		expect(idOf(built, B), "the renamed note keeps its id").toBe(SHARED);
		expect(blockHeldAway(BLOCK_1, B, host.noteFor, host.owners), "block 1 is held by the renamed note").toBe(false);
		expect(blockHeldAway(BLOCK_2, B, host.noteFor, host.owners), "block 2 is held by the renamed note").toBe(false);
		expect(notePages(built), "no clone was made").toEqual([SHARED_FILE]);
		expect(shown, "no notice").toEqual([]);
		blocksUntouched(r, "after the rename");
	});

	it("a last stroke on the old name, then its delete, and the new name opened and drawn on after: both strokes are on the note's page", async () => {
		const built = await noteAndCopy();
		const { r } = built;
		r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(500);
		draw(built, A, "last-on-old");
		await vi.advanceTimersByTimeAsync(3000);
		await deleteNote(built, A);
		await vi.advanceTimersByTimeAsync(1000);
		await inlineInk.ensureLoaded(B);
		draw(built, B, "on-new");
		await pastEveryTimer();
		expect(idOf(built, B), "the renamed note keeps its id").toBe(SHARED);
		expect(r.onDisk(SHARED), "the note's page").toEqual(["orig", "last-on-old", "on-new"]);
		expect(strokesOn(B), "the note as it is shown").toEqual(["orig", "last-on-old", "on-new"]);
		expect(shown, "no notice").toEqual([]);
	});

	it.each(["quit", "unload", "hide"] as const)("the app's %s while the new name waits writes nothing, and the old name's delete after it still makes a rename", async (how) => {
		const built = await noteAndCopy();
		const { r, host } = built;
		r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(2000);
		const files = new Map(r.fake.files), text = r.texts.get(B);
		await end(built, how);
		expect(r.fake.files, "no ink file changed").toEqual(files);
		expect(r.texts.get(B), "the note's text is as it came").toBe(text);
		await deleteNote(built, A);
		await pastEveryTimer();
		expect(idOf(built, B), "the renamed note keeps its id").toBe(SHARED);
		expect(draws(r, host, B), "the renamed note draws its own blocks").toEqual([BLOCK_1, BLOCK_2]);
	});
});

async function end({ r }: Built, how: "quit" | "unload" | "hide"): Promise<void> {
	if (how === "hide") r.plugin.flushOnHide();
	else if (how === "unload") void r.plugin.finishPersistence();
	else {
		const tasks: (() => Promise<void>)[] = [];
		r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
		void Promise.all(tasks.map((task) => task()));
	}
	await vi.advanceTimersByTimeAsync(2900);
}

describe("the app gone while the new name waits, then started again", () => {
	async function goneWhileWaiting(how: "hide" | "quit"): Promise<Built> {
		const built = await noteAndCopy();
		built.r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(2000);
		await end(built, how);
		expect(idOf(built, B), "precondition: it still waits when the app goes").toBe(SHARED);
		return built;
	}

	it.each(["hide", "quit"] as const)("after a %s, the old name gone by the start: the renamed note keeps its id and draws its blocks", async (how) => {
		const again = await startAgain(await goneWhileWaiting(how), [B]);
		expect(idOf(again, B)).toBe(SHARED);
		expect(again.r.plugin.pageIds.owner(SHARED), "the renamed note owns the id").toBe(B);
		expect(draws(again.r, again.host, B)).toEqual([BLOCK_1, BLOCK_2]);
		expect(notePages(again), "no clone was made").toEqual([SHARED_FILE]);
		expect(shown, "no notice").toEqual([]);
		blocksUntouched(again.r, "after the start");
	});

	it.each(["hide", "quit"] as const)("after a %s, the old name still there at the start: the new one is repaired as a copy, the original keeps its id and its blocks", async (how) => {
		const again = await startAgain(await goneWhileWaiting(how), [A, B]);
		const id = idOf(again, B)!;
		expect(id, "the copy has an id of its own").not.toBe(SHARED);
		expect(again.r.onDisk(id), "the copy's ink was cloned").toEqual(["orig"]);
		expect(idOf(again, A), "the original keeps its id").toBe(SHARED);
		expect(again.r.onDisk(SHARED), "the original's ink stays").toEqual(["orig"]);
		expect(draws(again.r, again.host, A)).toEqual([BLOCK_1, BLOCK_2]);
		expect(copyNotices().length, "the copy notice shows once").toBe(1);
		blocksUntouched(again.r, "after the start");
	});
});

describe("a real copy, the original stays", () => {
	it("nobody opens it: repaired at the grace's end with a new id, a clone and the copy notice", async () => {
		const built = await noteAndCopy();
		const { r, host } = built;
		const repair = vi.spyOn(r.plugin, "resolveDuplicate");
		r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS / 2);
		r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS / 2 - 500);
		expect(repair, "no repair inside the grace").not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1000);
		await pastEveryTimer();
		expect(repair, "heard twice, repaired once, at the first grace's end").toHaveBeenCalledTimes(1);
		const id = idOf(built, B)!;
		expect(id, "the copy has a new id").not.toBe(SHARED);
		expect(r.onDisk(id), "the copy's ink was cloned").toEqual(["orig"]);
		expect(r.onDisk(SHARED), "the original's ink stays").toEqual(["orig"]);
		expect(copyNotices().length, "the copy notice shows once").toBe(1);
		expect(idOf(built, A), "the original keeps its id").toBe(SHARED);
		expect(draws(r, host, A), "the original draws its blocks").toEqual([BLOCK_1, BLOCK_2]);
		blocksUntouched(r, "after the copy repair");
	});

	it.each(["goes on", "quit", "unload", "hide"] as const)("opened inside the grace and drawn on, then the app %s: the stroke is in the copy's own page alone, the original's as it was", async (how) => {
		const { built, before, own } = await copyDrawn();
		const { r } = built;
		if (how === "goes on") await pastEveryTimer();
		else await end(built, how);
		expect(r.onDisk(own), "the copy's own page").toEqual(["orig", "on-copy"]);
		expect(holders(built, "on-copy")).toEqual([`.handwriting/${own}.json`]);
		expect(r.fake.files.get(SHARED_FILE), "the original's page").toBe(before);
		await pastEveryTimer();
		expect(idOf(built, B), "it is repaired once").toBe(own);
		expect(copyNotices().length).toBe(1);
	});

	it("drawn on, then deleted inside the grace: the stroke is in the copy's page in the ink trash", async () => {
		const { built, before, own } = await copyDrawn();
		await vi.advanceTimersByTimeAsync(1000);
		await deleteNote(built, B);
		await pastEveryTimer();
		const held = holders(built, "on-copy");
		expect(held, "the stroke is in one file").toHaveLength(1);
		expect(held[0], "the copy's page, in the ink trash").toContain(`/trash/${own}`);
		expect(built.r.fake.files.get(SHARED_FILE), "the original's page").toBe(before);
	});

	it("a picture pasted in it inside the grace goes in and is saved", async () => {
		const built = await noteAndCopy();
		const { r } = built;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const disk = r.fake as any;
		disk.appendBinary = async (p: string, b: ArrayBuffer) => {
			disk.files.set(p, (disk.files.get(p) ?? "") + String.fromCharCode(...new Uint8Array(b)));
			disk.mtimes.set(p, ++disk.clock);
		};
		disk.readBinary = async (p: string) => {
			const text = disk.files.get(p) as string | undefined;
			if (text === undefined) throw new Error(`ENOENT ${p}`);
			return Uint8Array.from(text, (c) => c.charCodeAt(0)).buffer;
		};
		(inlineInk as unknown as { host: { sidecarLanded: (p: never) => boolean } }).host.sidecarLanded = (p) => r.plugin.store.hasLanded(p);
		r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(500);
		await inlineInk.ensureLoaded(B);
		await vi.advanceTimersByTimeAsync(500);
		let went: boolean | undefined;
		void saveThenInsertNoteImages(inlineInk, inlineInk.captureHistoryIdentity(B), r.plugin.store, [
			{ image: { id: "pic", x: 10, y: 10, width: 20, height: 20, z: 0 } as never, read: async () => new Uint8Array([1, 2, 3]).buffer },
		], { stands: () => true, dispatch: () => undefined }).then((done) => { went = done; });
		await pastEveryTimer();
		const id = idOf(built, B)!;
		expect(went, "the paste went in").toBe(true);
		expect(parsePage(r.fake.files.get(`.handwriting/${id}.json`)!, id).data.images.map((i) => i.id)).toEqual(["pic"]);
	});

	it("repaired and drawn on, then its id line reads the original's id again: it does not wait, and keeps its own ink", async () => {
		const { built, before, own } = await copyDrawn();
		const { r } = built;
		await pastEveryTimer();
		r.texts.set(B, r.texts.get(B)!.replace(own, SHARED));
		r.plugin.checkPageIdentity(B);
		await pastEveryTimer();
		await inlineInk.ensureLoaded(B);
		const id = idOf(built, B)!;
		expect(id, "the copy has an id of its own again").not.toBe(SHARED);
		expect(r.onDisk(id), "the copy's page").toContain("on-copy");
		expect(strokesOn(B), "the copy as it is shown").toContain("on-copy");
		expect(r.fake.files.get(SHARED_FILE), "the original's page").toBe(before);
	});

	it.each([["edited to another id", "edited-id", 8000], ["not readable for a moment", null, 9000]] as const)("the original's id line %s as the grace ends: the copy is repaired and never takes the original's id", async (_what, next, at) => {
		const built = await noteAndCopy();
		const { r } = built;
		r.plugin.checkPageIdentity(B);
		draw(built, A, "on-original");
		await vi.advanceTimersByTimeAsync(at);
		const whole = r.texts.get(A)!;
		r.texts.set(A, next === null ? whole.replace(/^---\n[^]*?\n---\n/, "---\ntags: [half\n---\n") : whole.replace(SHARED, next));
		r.plugin.checkPageIdentity(A);
		await vi.advanceTimersByTimeAsync(2000);
		if (next === null) {
			r.texts.set(A, whole);
			r.plugin.checkPageIdentity(A);
		}
		await pastEveryTimer();
		inlineInk.handleDelete(A);
		await inlineInk.ensureLoaded(A);
		expect(strokesOn(A), "the original, opened again").toEqual(["orig", "on-original"]);
		expect(idOf(built, A)).toBe(next ?? SHARED);
		const id = idOf(built, B)!;
		expect(id, "the copy has an id of its own").not.toBe(SHARED);
		expect(r.onDisk(id), "the copy's ink").toContain("orig");
	});

	it.each((["edited to another id", "not readable for a moment"] as const).flatMap((what) => (["once", "again"] as const).map((heard) => [what, heard] as const)))("the original's id line %s early in the grace, the copy heard %s: the original keeps its ink and its own id", async (what, heard) => {
		const built = await noteAndCopy();
		const { r, host } = built;
		const edited = what === "edited to another id";
		r.plugin.checkPageIdentity(B);
		draw(built, A, "on-original");
		await vi.advanceTimersByTimeAsync(3000);
		const whole = r.texts.get(A)!;
		r.texts.set(A, edited ? whole.replace(SHARED, "edited-id") : whole.replace(/^---\n[^]*?\n---\n/, "---\ntags: [half\n---\n"));
		r.plugin.checkPageIdentity(A);
		await vi.advanceTimersByTimeAsync(300);
		if (heard === "again") {
			r.texts.set(B, `${r.texts.get(B)!}a second write\n`);
			r.plugin.checkPageIdentity(B);
		}
		await vi.advanceTimersByTimeAsync(1500);
		if (!edited) {
			r.texts.set(A, whole);
			r.plugin.checkPageIdentity(A);
		}
		await pastEveryTimer();
		await pastEveryTimer();
		inlineInk.handleDelete(A);
		await inlineInk.ensureLoaded(A);
		await inlineInk.ensureLoaded(B);
		expect(strokesOn(A), "the original, opened again").toEqual(["orig", "on-original"]);
		expect(idOf(built, A), "the original's id").toBe(edited ? "edited-id" : SHARED);
		if (!edited) expect(draws(r, host, A), "the original draws its blocks").toEqual([BLOCK_1, BLOCK_2]);
		expect(strokesOn(B), "the copy's ink").toContain("orig");
	});
});

describe("controls", () => {
	it("the old name's delete heard first: the note keeps its id and draws its blocks, as before", async () => {
		const built = await noteAndCopy();
		const { r, host } = built;
		const repair = vi.spyOn(r.plugin, "resolveDuplicate");
		await deleteNote(built, A);
		r.plugin.checkPageIdentity(B);
		await pastEveryTimer();
		expect(idOf(built, B)).toBe(SHARED);
		expect(draws(r, host, B)).toEqual([BLOCK_1, BLOCK_2]);
		expect(repair).not.toHaveBeenCalled();
		expect(shown).toEqual([]);
	});

	it("the copy open before it is heard: repaired at once, as before", async () => {
		const built = await noteAndCopy();
		const { r } = built;
		await inlineInk.ensureLoaded(B);
		const repair = vi.spyOn(r.plugin, "resolveDuplicate");
		r.plugin.checkPageIdentity(B);
		expect(repair).toHaveBeenCalledTimes(1);
		await pastEveryTimer();
		expect(idOf(built, B)).not.toBe(SHARED);
	});
});
