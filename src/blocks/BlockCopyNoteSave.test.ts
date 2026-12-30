import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { StrokeIndex } from "../ink/StrokeIndex";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { PageStore } from "../persistence/PageStore";
import { gate } from "../persistence/FakeAdapter";
import { splitStrokeByCircle } from "../ink/Eraser";
import { emptyPage, newPageId, parsePage, serializePage, type PageData } from "../model/PageData";
import { A, B, SHARED, blocksUntouched, pastEveryTimer, rig, setUpRig, tearDownRig } from "./blockDuplicateMoveRig.test.util";

beforeEach(setUpRig);
afterEach(tearDownRig);

it("note ink over a picture stays in the copy through a slow id rewrite with the original closed", async () => {
	const r = rig([A, B]);
	r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(B);
	expect(inlineInk.pageIdOf(A)).toBeFalsy();
	expect(inlineInk.pageIdOf(B)).toBe(SHARED);
	const file = `.handwriting/${SHARED}.json`;
	const before = r.fake.files.get(file)!;
	const sample = parsePage(before, SHARED).data.strokes[0]!;

	const vault = r.plugin.app.vault;
	const process = vault.process;
	let release!: () => void;
	const held = new Promise<void>((resolve) => { release = resolve; });
	let entered = false;
	vault.process = async (...args: unknown[]) => {
		entered = true;
		await held;
		return process(...args);
	};
	const repair = vi.spyOn(r.plugin, "resolveDuplicate");
	r.plugin.checkPageIdentity(B);
	await pastEveryTimer();
	expect(entered).toBe(true);
	expect(repair).toHaveBeenCalledTimes(1);
	inlineInk.commitGesture(B, [{ ...sample, id: "copy-only" }]);
	await pastEveryTimer();
	const during = r.onDisk(SHARED);
	release();
	await repair.mock.results[0]!.value;
	await pastEveryTimer();

	const id = parseMarkdownPage(r.texts.get(B)!).pageId!;
	expect(id).toBeTruthy();
	expect(id).not.toBe(SHARED);
	blocksUntouched(r, "rewrite");
	expect(r.onDisk(id)).toEqual(["orig", "copy-only"]);
	expect.soft(during, "original while the rewrite waited").toEqual(["orig"]);
	expect.soft(r.onDisk(SHARED), "reopened original").toEqual(["orig"]);
	expect(r.fake.files.get(file)).toBe(before);
});

it("a stroke in a copy opened before the startup count leaves the remembered original unchanged", async () => {
	const r = rig([A, B]);
	r.plugin.pageIdWatchReady = false;
	r.plugin.settings.pageOwners[SHARED] = A;
	expect(r.plugin.pageIds.owner(SHARED)).toBeUndefined();
	const original = ".handwriting/" + SHARED + ".json";
	const before = r.fake.files.get(original)!;
	await inlineInk.ensureLoaded(B);
	expect(inlineInk.pageIdOf(B)).toBe(SHARED);
	expect(inlineInk.pageIdOf(A)).toBeFalsy();
	const sample = parsePage(before, SHARED).data.strokes[0]!;
	inlineInk.commitGesture(B, [{ ...sample, id: "before-count" }]);
	await pastEveryTimer();
	const during = r.fake.files.get(original);
	expect.soft(r.onDisk(SHARED), "original before the startup count").toEqual(["orig"]);
	expect.soft(during, "original bytes before the startup count").toBe(before);

	const repair = vi.spyOn(r.plugin, "resolveDuplicate");
	r.plugin.pageIdWatchReady = true;
	r.plugin.buildPageIdIndex();
	expect(repair).toHaveBeenCalledWith(B, SHARED, A);
	await repair.mock.results[0]!.value;
	await pastEveryTimer();
	const id = parseMarkdownPage(r.texts.get(B)!).pageId!;
	expect(id).toBeTruthy();
	expect(id).not.toBe(SHARED);
	expect(r.plugin.pageIds.owner(SHARED)).toBe(A);
	expect(r.onDisk(id)).toEqual(["orig", "before-count"]);
	const copy = parsePage(r.fake.files.get(".handwriting/" + id + ".json")!, id).data;
	expect(copy.strokes[1]!.points).toEqual(sample.points);
	blocksUntouched(r, "startup count");
	expect.soft(r.onDisk(SHARED), "original after the startup count").toEqual(["orig"]);
	expect(r.fake.files.get(original)).toBe(before);
});

type NoteRig = ReturnType<typeof rig>;
const originalFile = ".handwriting/" + SHARED + ".json";

function draw(r: NoteRig, path: string, id: string) {
	const sample = parsePage(r.fake.files.get(originalFile)!, SHARED).data.strokes[0]!;
	const stroke = { ...sample, id };
	inlineInk.commitGesture(path, [stroke]);
	return stroke;
}

async function beforeCount(paths = [A, B]) {
	const r = rig(paths);
	r.plugin.pageIdWatchReady = false;
	r.plugin.settings.pageOwners[SHARED] = A;
	await inlineInk.ensureLoaded(B);
	expect(inlineInk.pageIdOf(B)).toBe(SHARED);
	return r;
}

function count(r: NoteRig) {
	r.plugin.registerEvent = () => {};
	r.plugin.app.metadataCache.on = r.plugin.app.vault.on = () => {};
	r.plugin.app.workspace.layoutReady = true;
	r.plugin.onloadPageIdWatch();
	expect(r.plugin.pageIdWatchReady).toBe(true);
}

function waitForRewrite(r: NoteRig) {
	const vault = r.plugin.app.vault;
	const process = vault.process;
	let release!: () => void;
	let reject!: () => void;
	const wait = new Promise<void>((resolve, fail) => { release = resolve; reject = () => fail(new Error("rewrite refused")); });
	const rewrite = vi.fn(async (...args: unknown[]) => {
		await wait;
		return process(...args);
	});
	vault.process = rewrite;
	return { rewrite, release, reject };
}

it("a note renamed while closed saves immediately when its remembered path is gone", async () => {
	const r = await beforeCount([B]);
	draw(r, B, "renamed");
	await pastEveryTimer();
	expect(r.onDisk(SHARED)).toEqual(["orig", "renamed"]);
	count(r);
	expect(r.plugin.pageIds.owner(SHARED)).toBe(B);
	expect(r.plugin.store.scheduled.get(SHARED)).toBe(1);
});

it("a held note found to be the sole owner saves its latest ink once after the count", async () => {
	const r = await beforeCount();
	r.texts.set(A, "Different note");
	draw(r, B, "first");
	draw(r, B, "second");
	await pastEveryTimer();
	expect.soft(r.onDisk(SHARED)).toEqual(["orig"]);
	count(r);
	await pastEveryTimer();
	expect(r.plugin.pageIds.owner(SHARED)).toBe(B);
	expect(r.onDisk(SHARED)).toEqual(["orig", "first", "second"]);
	expect(r.plugin.store.scheduled.get(SHARED)).toBe(1);
});

it("a count with no matching owner locks the copy and retains its stroke until the lock clears", async () => {
	const r = await beforeCount();
	const before = r.fake.files.get(originalFile);
	r.texts.set(A, "Different note");
	r.texts.set("Other.md", r.texts.get(B)!);
	try {
		const stroke = draw(r, B, "waiting");
		await pastEveryTimer();
		count(r);
		await pastEveryTimer();
		expect(inlineInk.isDuplicateLocked(B)).toBe(true);
		expect(inlineInk.strokes(B)).toContainEqual(stroke);
		expect.soft(r.fake.files.get(originalFile)).toBe(before);
		expect.soft(r.plugin.store.scheduled.has(SHARED)).toBe(false);
		r.texts.delete("Other.md");
		r.plugin.recheckCollision(SHARED);
		await pastEveryTimer();
		expect(inlineInk.isDuplicateLocked(B)).toBe(false);
		expect(r.onDisk(SHARED)).toEqual(["orig", "waiting"]);
	} finally {
		inlineInk.handleDelete("Other.md");
	}
});

it("keeps both strokes on the copy when the startup count starts a slow repair", async () => {
	const r = await beforeCount();
	const before = r.fake.files.get(originalFile);
	const { rewrite, release } = waitForRewrite(r);
	const repair = vi.spyOn(r.plugin, "resolveDuplicate");
	const first = draw(r, B, "at-launch");
	await pastEveryTimer();
	count(r);
	await pastEveryTimer();
	expect(rewrite).toHaveBeenCalledTimes(1);
	const second = draw(r, B, "while-rewriting");
	await pastEveryTimer();
	expect.soft(r.plugin.store.scheduled.has(SHARED)).toBe(false);
	expect.soft(r.fake.files.get(originalFile)).toBe(before);
	release();
	await repair.mock.results[0]!.value;
	await pastEveryTimer();
	const id = parseMarkdownPage(r.texts.get(B)!).pageId!;
	expect(id).not.toBe(SHARED);
	const page = parsePage(r.fake.files.get(".handwriting/" + id + ".json")!, id).data;
	expect(page.strokes.map(s => s.id)).toEqual(["orig", first.id, second.id]);
	expect(page.strokes.slice(1).map(s => s.points)).toEqual([first.points, second.points]);
	expect(r.fake.files.get(originalFile)).toBe(before);
	blocksUntouched(r, "count and rewrite");
});

it.each(["existing clone", "newer format"])("locks on %s without writing the waiting stroke to the original", async ending => {
	const r = rig([A, B]);
	r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(B);
	const before = r.fake.files.get(originalFile);
	let release!: () => void;
	if (ending === "existing clone") {
		const wait = new Promise<string>(resolve => { release = () => resolve("exists"); });
		vi.spyOn(r.plugin.store, "clone").mockReturnValueOnce(wait);
	} else {
		r.texts.set(B, r.texts.get(B)!.replace("---\n", "---\nhandwriting-version: 999\n"));
		release = waitForRewrite(r).release;
	}
	const repair = r.plugin.resolveDuplicate(B, SHARED, A);
	await pastEveryTimer();
	expect(inlineInk.isDuplicateLocked(B)).toBe(false);
	const stroke = draw(r, B, "waiting");
	await pastEveryTimer();
	expect.soft(r.fake.files.get(originalFile)).toBe(before);
	release();
	await repair;
	await pastEveryTimer();
	expect(inlineInk.isDuplicateLocked(B)).toBe(true);
	expect(inlineInk.strokes(B)).toContainEqual(stroke);
	expect(r.plugin.store.scheduled.has(SHARED)).toBe(false);
	expect(r.fake.files.get(originalFile)).toBe(before);
	blocksUntouched(r, ending);
});

it("the original can save while its copy waits for a new id", async () => {
	const r = rig([A, B]);
	r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(A);
	await inlineInk.ensureLoaded(B);
	const { rewrite, release } = waitForRewrite(r);
	const repair = r.plugin.resolveDuplicate(B, SHARED, A);
	await pastEveryTimer();
	expect(rewrite).toHaveBeenCalledTimes(1);
	draw(r, A, "owner");
	await pastEveryTimer();
	expect(r.onDisk(SHARED)).toEqual(["orig", "owner"]);
	release();
	await repair;
	await pastEveryTimer();
	expect(r.onDisk(SHARED)).toEqual(["orig", "owner"]);
	expect(r.onDisk(parseMarkdownPage(r.texts.get(B)!).pageId!)).toEqual(["orig"]);
});

it("a note repair leaves the PDF's queued save on the PDF id", async () => {
	const r = rig([A, B]);
	const id = "pdf-1234567890abcdef1234567890abcdef";
	for (const path of [A, B]) r.texts.set(path, r.texts.get(path)!.replace(SHARED, id));
	r.plugin.pageIds.register(A, id);
	const { rewrite, release } = waitForRewrite(r);
	const repair = r.plugin.resolveDuplicate(B, id, A);
	await pastEveryTimer();
	expect(rewrite).toHaveBeenCalledTimes(1);
	const pdf = parsePage(r.fake.files.get(originalFile)!, SHARED).data;
	pdf.pageId = id;
	pdf.surface = "pdf";
	pdf.pdfPaths = ["Lesson.pdf"];
	r.plugin.store.schedule(id, pdf);
	release();
	await repair;
	await pastEveryTimer();
	const saved = parsePage(r.fake.files.get(".handwriting/" + id + ".json")!, id).data;
	expect(saved.pageId).toBe(id);
	expect(saved.surface).toBe("pdf");
	expect(saved.pdfPaths).toEqual(["Lesson.pdf"]);
	expect(saved.strokes[0]!.points).toEqual(pdf.strokes[0]!.points);
});

async function closeSession(r: NoteRig, end: string) {
	if (end === "unload") {
		await r.plugin.finishPersistence();
	} else {
		const tasks: Array<() => Promise<void>> = [];
		r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
		await Promise.all(tasks.map(task => task()));
	}
}

it.each(["quit", "unload"])("%s before the count saves held ink when no clone exists", async end => {
	const r = await beforeCount();
	draw(r, B, "early");
	await pastEveryTimer();
	expect.soft(r.onDisk(SHARED)).toEqual(["orig"]);
	await closeSession(r, end);
	expect(r.onDisk(SHARED)).toEqual(["orig", "early"]);
	expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
});

it.each(["quit", "unload"])("%s during the rewrite saves the waiting stroke to the clone", async end => {
	const r = rig([A, B]);
	r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(B);
	const before = r.fake.files.get(originalFile);
	const clone = vi.spyOn(r.plugin.store, "clone");
	const { rewrite, release } = waitForRewrite(r);
	const repair = r.plugin.resolveDuplicate(B, SHARED, A);
	await pastEveryTimer();
	expect(rewrite).toHaveBeenCalledTimes(1);
	const id = String(clone.mock.calls[0]![1]);
	expect(r.onDisk(id)).toEqual(["orig"]);
	draw(r, B, "last");
	await closeSession(r, end);
	expect.soft(r.onDisk(id)).toEqual(["orig", "last"]);
	expect.soft(r.fake.files.get(originalFile)).toBe(before);
	expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
	release();
	await repair;
	await pastEveryTimer();
	expect(r.onDisk(id)).toEqual(["orig", "last"]);
	expect(r.fake.files.get(originalFile)).toBe(before);
	blocksUntouched(r, end);
});

it("holds a first stroke when the claim discovers the shared id before the startup count", async () => {
	const r = rig([A, B]);
	r.plugin.pageIdWatchReady = false;
	r.plugin.settings.pageOwners[SHARED] = A;
	const before = r.fake.files.get(originalFile);
	vi.spyOn(r.plugin.app.metadataCache, "getFileCache").mockReturnValueOnce(null);
	await inlineInk.ensureLoaded(B);
	expect(inlineInk.pageIdOf(B)).toBeNull();
	const first = draw(r, B, "cold");
	await pastEveryTimer();
	expect(inlineInk.pageIdOf(B)).toBe(SHARED);
	expect.soft(r.fake.files.get(originalFile)).toBe(before);
	const repair = vi.spyOn(r.plugin, "resolveDuplicate");
	count(r);
	expect(repair).toHaveBeenCalledWith(B, SHARED, A);
	await repair.mock.results[0]!.value;
	await pastEveryTimer();
	const id = parseMarkdownPage(r.texts.get(B)!).pageId!;
	expect(id).not.toBe(SHARED);
	expect(r.onDisk(id)).toEqual(["orig", first.id]);
	expect(r.fake.files.get(originalFile)).toBe(before);
	blocksUntouched(r, "cold cache");
});

const C = "Original 2.md";
const ends = ["quit", "unload"];
const withoutId = (text: string) => text.replace("handwriting-page-id: " + SHARED + "\n", "");

function mark(r: NoteRig, path: string, id: string, at: number, bytes = r.fake.files.get(originalFile)!) {
	const sample = parsePage(bytes, SHARED).data.strokes[0]!;
	const points = sample.points.map(p => ({ ...p, x: p.x + at }));
	const stroke = { ...sample, id, points, bbox: computeBBox(points, sample.width * 2) };
	inlineInk.commitGesture(path, [stroke]);
	expect(inlineInk.strokes(path)).toContainEqual(stroke);
	return stroke;
}

function refuseLater(r: NoteRig, at: number) {
	expect(inlineInk.isDuplicateLocked(B)).toBe(true);
	const rec = inlineInk.byPath.get(B)!;
	const before = structuredClone(inlineInk.strokes(B));
	const generation = rec.mutationGeneration, history = rec.historyIdentity;
	const sample = parsePage(r.fake.files.get(originalFile)!, SHARED).data.strokes[0]!;
	const points = sample.points.map(p => ({ ...p, x: p.x + at }));
	inlineInk.commitGesture(B, [{ ...sample, id: "later", points, bbox: computeBBox(points, sample.width * 2) }]);
	expect(inlineInk.byPath.get(B)).toBe(rec);
	expect(inlineInk.strokes(B)).toEqual(before);
	expect(rec.mutationGeneration).toBe(generation);
	expect(rec.historyIdentity).toBe(history);
}

async function checkLockedFiles(r: NoteRig, id: string, expected: InkStroke[], bytes: string) {
	const inventory = Object.values((await coldCopy(r)).inventory).flat();
	expect(inventory.filter(s => s === "later")).toHaveLength(expected.some(s => s.id === "later") ? 1 : 0);
	expect(inventory.filter(s => s === "waiting")).toHaveLength(1);
	const page = await new PageStore({ vault: { adapter: r.fake } } as never).load(id);
	expect(page?.data.strokes).toEqual(expected);
	expect(page?.data.attachments).toEqual(parsePage(bytes, SHARED).data.attachments);
}

async function reopen(r: NoteRig, id: string, expected: InkStroke[]) {
	expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
	blocksUntouched(r, "reopen");
	const loaded = await new PageStore({ vault: { adapter: r.fake } } as never).load(id);
	expect(loaded).not.toBeNull();
	expect(loaded?.damaged).toBeFalsy();
	const marks = (ss: InkStroke[]) => ss.map(s => ({ id: s.id, points: s.points })).sort((a, b) => a.id.localeCompare(b.id));
	expect(marks(loaded!.data.strokes)).toEqual(marks(expected));
}

for (const end of ends) {
	for (const [order, owner] of [
		["BC", "closed"], ["CB", "closed"], ["B", "saved"], ["B", "pending"], ["BC", "pending"], ["BC", "saved"],
	] as const) {
		it(`${end} before the count keeps the strokes from ${order} with the original ${owner}`, async () => {
			const r = await beforeCount([A, B, C]);
			try {
				const expected = parsePage(r.fake.files.get(originalFile)!, SHARED).data.strokes;
				await inlineInk.ensureLoaded(C);
				for (const who of order) expected.push(mark(r, who === "B" ? B : C, who, who === "B" ? 30 : 60));
				await pastEveryTimer();
				expect(r.onDisk(SHARED)).toEqual(["orig"]);
				if (owner !== "closed") {
					await inlineInk.ensureLoaded(A);
					expected.push(mark(r, A, "A", 90));
					if (owner === "saved") {
						await pastEveryTimer();
						expect(r.onDisk(SHARED)).toEqual(["orig", "A"]);
					} else expect(r.plugin.store.hasQueuedWrite(SHARED)).toBe(true);
				}
				await closeSession(r, end);
				await reopen(r, SHARED, expected);
			} finally {
				inlineInk.handleDelete(C);
			}
		});
	}

	it(`${end} keeps the original's erasure and its unknown fields when a copy still shows the erased stroke`, async () => {
		const r = await beforeCount();
		const local = mark(r, B, "copy", 30);
		const page = parsePage(r.fake.files.get(originalFile)!, SHARED).data;
		page.strokes = [];
		page.unknownTop = { ...page.unknownTop, future: { keep: true } };
		await r.plugin.store.saveNow(SHARED, page);
		await closeSession(r, end);
		await reopen(r, SHARED, [local]);
		expect(parsePage(r.fake.files.get(originalFile)!, SHARED).data.unknownTop?.future).toEqual({ keep: true });
	});

	it.each(["saved", "pending"])(`${end} during a rewrite with no sidecar keeps the original's %s stroke`, async state => {
		const r = rig([A, B]);
		const bytes = r.fake.files.get(originalFile)!;
		r.fake.files.delete(originalFile);
		r.fake.mtimes.delete(originalFile);
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(A);
		await inlineInk.ensureLoaded(B);
		const clone = vi.spyOn(r.plugin.store, "clone");
		const { rewrite, release } = waitForRewrite(r);
		const repair = r.plugin.resolveDuplicate(B, SHARED, A);
		await pastEveryTimer();
		expect(rewrite).toHaveBeenCalledTimes(1);
		expect(await clone.mock.results[0]!.value).toBe("none");
		const a = mark(r, A, "owner", 30, bytes);
		if (state === "saved") await pastEveryTimer();
		expect(r.plugin.store.hasQueuedWrite(SHARED)).toBe(state === "pending");
		const b = mark(r, B, "copy", 60, bytes);
		try {
			await closeSession(r, end);
			await reopen(r, SHARED, [a, b]);
		} finally {
			release();
			await repair;
			await pastEveryTimer();
			expect(await inlineInk.settle()).toBe(true);
		}
		await reopen(r, SHARED, [a, b]);
	});


	it(`${end} holds a duplicate claim before the count even without a remembered owner`, async () => {
		const r = rig([A, B]);
		r.plugin.pageIdWatchReady = false;
		r.plugin.pageIds.register(A, SHARED);
		const bytes = r.fake.files.get(originalFile)!;
		const register = vi.spyOn(r.plugin.pageIds, "register");
		vi.spyOn(r.plugin.app.metadataCache, "getFileCache").mockReturnValueOnce(null);
		await inlineInk.ensureLoaded(B);
		expect(inlineInk.pageIdOf(B)).toBeNull();
		const first = mark(r, B, "early-claim", 30);
		await pastEveryTimer();
		expect(register.mock.results[0]!.value.kind).toBe("duplicate");
		expect.soft(r.fake.files.get(originalFile)).toBe(bytes);
		r.plugin.settings.pageOwners[SHARED] = A;
		const repair = vi.spyOn(r.plugin, "resolveDuplicate");
		count(r);
		await repair.mock.results[0]!.value;
		await closeSession(r, end);
		expect(r.fake.files.get(originalFile)).toBe(bytes);
		await reopen(r, parseMarkdownPage(r.texts.get(B)!).pageId!, [...parsePage(bytes, SHARED).data.strokes, first]);
	});

	it(`${end} keeps the copy's scale when the first stroke has no page file yet`, async () => {
		const r = rig([A, B]);
		const bytes = r.fake.files.get(originalFile)!;
		r.fake.files.delete(originalFile);
		r.fake.mtimes.delete(originalFile);
		r.plugin.pageIdWatchReady = false;
		r.plugin.settings.pageOwners[SHARED] = A;
		await inlineInk.ensureLoaded(B);
		expect(inlineInk.setFontRefPx(B, 21)).toBe(true);
		const first = mark(r, B, "first", 30, bytes);
		await closeSession(r, end);
		await reopen(r, SHARED, [first]);
		expect(parsePage(r.fake.files.get(originalFile)!, SHARED).data.fontRefPx).toBe(21);
	});

	it(`${end} keeps an original save requested while the copy reads the shared page`, async () => {
		const r = await beforeCount();
		await inlineInk.ensureLoaded(A);
		const copy = mark(r, B, "copy", 30);
		const load = r.plugin.store.load.bind(r.plugin.store);
		let owner!: InkStroke;
		vi.spyOn(r.plugin.store, "load").mockImplementationOnce(async () => {
			const read = await load(SHARED);
			owner = mark(r, A, "author", 60);
			return read;
		});
		await closeSession(r, end);
		expect(owner).toBeDefined();
		await reopen(r, SHARED, [inlineInk.strokes(A)[0]!, owner, copy]);
	});

	it(`${end} never replaces an unreadable original with the copy`, async () => {
		const r = await beforeCount();
		mark(r, B, "copy", 30);
		const bytes = r.fake.files.get(originalFile);
		vi.spyOn(r.plugin.store, "load").mockResolvedValueOnce({ transient: true, damaged: true });
		await closeSession(r, end);
		expect(r.fake.files.get(originalFile)).toBe(bytes);
		expect(r.plugin.store.scheduled.has(SHARED)).toBe(false);
		expect(inlineInk.strokes(B).map(s => s.id)).toContain("copy");
	});

	it(`${end} keeps the first stroke off the original when claiming the id reveals a copy`, async () => {
		const r = rig([A]);
		r.plugin.pageIdWatchReady = false;
		r.plugin.settings.pageOwners[SHARED] = A;
		count(r);
		r.texts.set(B, r.texts.get(A)!);
		const bytes = r.fake.files.get(originalFile)!;
		const registered = vi.spyOn(r.plugin.pageIds, "register");
		const repair = vi.spyOn(r.plugin, "resolveDuplicate");
		vi.spyOn(r.plugin.app.metadataCache, "getFileCache").mockReturnValueOnce(null);
		await inlineInk.ensureLoaded(B);
		expect(inlineInk.pageIdOf(B)).toBeNull();
		const first = mark(r, B, "cold", 30);
		await pastEveryTimer();
		expect(registered.mock.results[0]!.value.kind).toBe("duplicate");
		expect.soft(r.fake.files.get(originalFile)).toBe(bytes);
		expect.soft(r.plugin.store.scheduled.has(SHARED)).toBe(false);
		r.plugin.checkPageIdentity(B);
		await repair.mock.results[0]!.value;
		await closeSession(r, end);
		expect(r.fake.files.get(originalFile)).toBe(bytes);
		await reopen(r, parseMarkdownPage(r.texts.get(B)!).pageId!, [...parsePage(bytes, SHARED).data.strokes, first]);
	});

	it.each(["one stroke", "another stroke", "both before lock"])(`${end} after a rejected rewrite keeps %s on the locked copy's clone`, async action => {
		const r = rig([A, B]);
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		const bytes = r.fake.files.get(originalFile)!;
		const clone = vi.spyOn(r.plugin.store, "clone");
		const gate = waitForRewrite(r);
		const repair = r.plugin.resolveDuplicate(B, SHARED, A);
		await pastEveryTimer();
		expect(gate.rewrite).toHaveBeenCalledTimes(1);
		const cloneId = String(clone.mock.calls[0]![1]);
		expect(r.onDisk(cloneId)).toEqual(["orig"]);
		const waiting = mark(r, B, "waiting", 30);
		const expected = [...parsePage(bytes, SHARED).data.strokes, waiting];
		if (action === "both before lock") expected.push(mark(r, B, "later", 60));
		gate.reject();
		await repair.catch((e: unknown) => expect(e).toEqual(new Error("rewrite refused")));
		expect.soft(inlineInk.isDuplicateLocked(B)).toBe(true);
		if (action === "another stroke") refuseLater(r, 60);
		await pastEveryTimer();
		expect.soft(r.onDisk(cloneId)).toEqual(expected.map(s => s.id));
		await closeSession(r, end);
		expect.soft(r.fake.files.get(originalFile)).toBe(bytes);
		await reopen(r, cloneId, expected);
		await checkLockedFiles(r, cloneId, expected, bytes);
	});

	it.each(["missing id", "missing cache", "neither id"])(`${end} keeps the copy waiting through a count with %s`, async state => {
		const r = await beforeCount();
		const bytes = r.fake.files.get(originalFile)!;
		const markdown = r.texts.get(B)!;
		const waiting = mark(r, B, "held", 30);
		await pastEveryTimer();
		const repair = vi.spyOn(r.plugin, "resolveDuplicate");
		if (state === "missing cache") {
			const cache = r.plugin.app.metadataCache;
			const byFile = cache.getFileCache;
			const byPath = cache.getCache;
			cache.getFileCache = (f: { path: string }) => f.path === B ? null : byFile(f);
			cache.getCache = (p: string) => p === B ? null : byPath(p);
			let resolved!: () => void;
			r.plugin.app.workspace.layoutReady = true;
			r.plugin.registerEvent = r.plugin.app.vault.on = () => {};
			cache.on = (event: string, run: () => void) => { if (event === "resolved") resolved = run; };
			r.plugin.onloadPageIdWatch();
			expect(r.plugin.pageIdWatchReady).toBe(false);
			resolved();
			expect(r.plugin.pageIdWatchReady).toBe(true);
			cache.getFileCache = byFile;
			cache.getCache = byPath;
		} else {
			r.texts.set(B, withoutId(markdown));
			if (state === "neither id") r.texts.set(A, withoutId(markdown));
			count(r);
		}
		expect(repair).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1200);
		expect.soft(r.fake.files.get(originalFile)).toBe(bytes);
		expect.soft(r.plugin.store.scheduled.has(SHARED)).toBe(false);
		if (state === "neither id") {
			r.texts.set(A, markdown);
			r.plugin.checkPageIdentity(A);
		}
		r.texts.set(B, markdown);
		r.plugin.checkPageIdentity(B);
		expect(repair).toHaveBeenCalledWith(B, SHARED, A);
		await repair.mock.results[0]!.value;
		await closeSession(r, end);
		expect(r.fake.files.get(originalFile)).toBe(bytes);
		await reopen(r, parseMarkdownPage(r.texts.get(B)!).pageId!, [...parsePage(bytes, SHARED).data.strokes, waiting]);
	});

	for (const edit of ["removed", "replaced"]) {
		it.each(["close at 4999", "draw at 3000", "idle to 5001", "idle to 21000", "draw at 5001"])(`${end} after the id is ${edit} during repair with %s`, async action => {
			const { r, bytes, cloneId, expected } = await removeWhileWaiting();
			if (edit === "replaced") {
				await vi.advanceTimersByTimeAsync(100);
				r.texts.set(B, r.texts.get(A)!.replace(SHARED, "edited-id"));
				r.plugin.checkPageIdentity(B);
			}
			const started = Date.now();
			const until = (ms: number) => vi.advanceTimersByTimeAsync(ms - (Date.now() - started));
			if (action === "draw at 3000") {
				await until(3000);
				expected.push(mark(r, B, "during", 60));
				await vi.advanceTimersByTimeAsync(1);
				expect.soft(parseMarkdownPage(r.texts.get(B)!).pageId).toBeTruthy();
			}
			await until(4999);
			expect.soft(inlineInk.strokes(B)).toContainEqual(expected[0]);
			if (action !== "close at 4999") {
				await until(action === "idle to 21000" ? 21000 : 5001);
				expect.soft(inlineInk.strokes(B)).toContainEqual(expected[0]);
				expect.soft(parseMarkdownPage(r.texts.get(B)!).pageId).toBeTruthy();
				if (action === "draw at 5001") expected.push(mark(r, B, "after", 90));
			}
			expect.soft(r.fake.files.get(originalFile)).toBe(bytes);
			await closeSession(r, end);
			expect.soft(r.fake.files.get(originalFile)).toBe(bytes);
			const id = parseMarkdownPage(r.texts.get(B)!).pageId;
			expect(id).toBeTruthy();
			expect(id).not.toBe(SHARED);
			if (edit === "replaced") expect(id).toBe("edited-id");
			await reopen(r, id!, expected);
			expect(r.onDisk(cloneId)).toBeNull();
		});
	}

	it(`${end} adds the copy's strokes if the new id cannot be written`, async () => {
		const { r, expected, bytes, cloneId } = await removeWhileWaiting();
		r.plugin.app.vault.process = async () => { throw new Error("cannot write id"); };
		await inlineInk.ensureLoaded(A);
		const owner = mark(r, A, "owner", 60);
		await closeSession(r, end);
		await reopen(r, SHARED, [...parsePage(bytes, SHARED).data.strokes, owner, ...expected]);
		expect(r.onDisk(cloneId)).toBeNull();
	});
}

async function removeWhileWaiting(scale?: number) {
	const r = rig([A, B]);
	const bytes = r.fake.files.get(originalFile)!;
	r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(B);
	const clone = vi.spyOn(r.plugin.store, "clone");
	const { rewrite, release } = waitForRewrite(r);
	const repair = r.plugin.resolveDuplicate(B, SHARED, A);
	await vi.advanceTimersByTimeAsync(100);
	expect(rewrite).toHaveBeenCalledTimes(1);
	const cloneId = String(clone.mock.calls[0]![1]);
	expect(r.onDisk(cloneId)).toEqual(["orig"]);
	if (scale) expect(inlineInk.setFontRefPx(B, scale)).toBe(true);
	const expected = [mark(r, B, "waiting", 30)];
	await vi.advanceTimersByTimeAsync(1200);
	r.texts.set(B, withoutId(r.texts.get(B)!));
	r.plugin.checkPageIdentity(B);
	expect(r.plugin.declaimTimers.has(B)).toBe(true);
	release();
	await repair;
	expect.soft(r.onDisk(cloneId), "keep the clone until the waiting stroke is safe").toEqual(["orig"]);
	return { r, bytes, expected, cloneId };
}

for (const end of ends) {
	it(`${end} uses only the clone if it arrives during the closing read`, async () => {
		const r = rig([A, B]);
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		const bytes = r.fake.files.get(originalFile)!;
		const pending = gate();
		const clone = r.plugin.store.clone.bind(r.plugin.store);
		const copying = vi.spyOn(r.plugin.store, "clone").mockImplementationOnce(async (id, target) => {
			await pending.promise;
			return clone(id, target);
		});
		const rewrite = waitForRewrite(r);
		const repair = r.plugin.resolveDuplicate(B, SHARED, A).catch((e: unknown) => expect(e).toEqual(new Error("rewrite refused")));
		const waiting = mark(r, B, "waiting", 30);
		const read = gate();
		const load = r.plugin.store.load.bind(r.plugin.store);
		const closingRead = vi.spyOn(r.plugin.store, "load").mockImplementationOnce(async () => {
			await read.promise;
			return load(SHARED);
		});
		const closing = closeSession(r, end);
		await vi.advanceTimersByTimeAsync(0);
		expect(closingRead).toHaveBeenCalledWith(SHARED);
		pending.release();
		await vi.advanceTimersByTimeAsync(0);
		expect(rewrite.rewrite).toHaveBeenCalledOnce();
		rewrite.reject();
		await repair;
		read.release();
		await closing;
		await pastEveryTimer();
		expect(r.fake.files.get(originalFile)).toBe(bytes);
		await reopen(r, String(copying.mock.calls[0]![1]), [...parsePage(bytes, SHARED).data.strokes, waiting]);
	});

	it(`${end} recovers a stroke when the rewrite outlasts the grace and the fresh id fails`, async () => {
		const r = rig([A, B]);
		const bytes = r.fake.files.get(originalFile)!;
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		const clone = vi.spyOn(r.plugin.store, "clone");
		const rewrite = waitForRewrite(r);
		const repair = r.plugin.resolveDuplicate(B, SHARED, A);
		await vi.advanceTimersByTimeAsync(100);
		expect(rewrite.rewrite).toHaveBeenCalledOnce();
		const id = String(clone.mock.calls[0]![1]);
		const waiting = mark(r, B, "waiting", 30);
		r.texts.set(B, withoutId(r.texts.get(B)!));
		r.plugin.checkPageIdentity(B);
		r.plugin.app.vault.process = async () => { throw new Error("cannot write id"); };
		await vi.advanceTimersByTimeAsync(5001);
		rewrite.release();
		await repair;
		expect.soft(r.onDisk(id)).toEqual(["orig"]);
		await closeSession(r, end);
		await reopen(r, SHARED, [...parsePage(bytes, SHARED).data.strokes, waiting]);
		expect(r.onDisk(id)).toBeNull();
	});

	it(`${end} holds the first save across a rename during the duplicate claim`, async () => {
		const r = rig([A]);
		r.plugin.pageIdWatchReady = false;
		count(r);
		r.texts.set(B, r.texts.get(A)!);
		const bytes = r.fake.files.get(originalFile)!;
		const getFile = r.plugin.app.vault.getFileByPath;
		const file = getFile(B);
		r.plugin.app.vault.getFileByPath = (path: string) => path === file.path ? file : getFile(path);
		vi.spyOn(r.plugin.app.metadataCache, "getFileCache").mockReturnValueOnce(null);
		await inlineInk.ensureLoaded(B);
		expect(inlineInk.pageIdOf(B)).toBeNull();
		const claim = waitForRewrite(r);
		const first = mark(r, B, "renamed", 30);
		await vi.advanceTimersByTimeAsync(0);
		expect(claim.rewrite).toHaveBeenCalledOnce();
		try {
			file.path = C;
			r.texts.set(C, r.texts.get(B)!);
			r.texts.delete(B);
			inlineInk.handleRename(B, C);
			r.plugin.pageIds.handleRename(B, C);
			claim.release();
			await pastEveryTimer();
			expect.soft(r.fake.files.get(originalFile)).toBe(bytes);
			const repair = vi.spyOn(r.plugin, "resolveDuplicate");
			r.plugin.checkPageIdentity(C);
			await repair.mock.results[0]!.value;
			await closeSession(r, end);
			expect(r.fake.files.get(originalFile)).toBe(bytes);
			await reopen(r, parseMarkdownPage(r.texts.get(C)!).pageId!, [...parsePage(bytes, SHARED).data.strokes, first]);
		} finally {
			inlineInk.handleDelete(C);
		}
	});

	it.each(["unreadable", "stalled"])(`${end} keeps a recoverable page for both copies when reading the original is %s`, async state => {
		const r = await beforeCount([A, B, C]);
		const bytes = r.fake.files.get(originalFile)!;
		await inlineInk.ensureLoaded(C);
		const b = mark(r, B, "b", 30);
		const c = mark(r, C, "c", 60);
		const read = gate();
		const load = r.plugin.store.load.bind(r.plugin.store);
		vi.spyOn(r.plugin.store, "load").mockImplementation(async id => {
			if (id !== SHARED) return load(id);
			if (state === "unreadable") return { transient: true, damaged: true };
			await read.promise;
			return load(id);
		});
		try {
			let done = false;
			const close = closeSession(r, end).then(() => { done = true; });
			await vi.advanceTimersByTimeAsync(2900);
			expect.soft(done).toBe(true);
			const saved = [...r.fake.files.keys()].filter(path => path.endsWith(".json") && !r.blocks.has(path) && path !== originalFile);
			const reopened = new PageStore({ vault: { adapter: r.fake } } as never);
			const pages = await Promise.all(saved.map(path => reopened.load(path.split("/").pop()!.slice(0, -5))));
			const recovered = pages.flatMap(page => {
				expect(page?.damaged).toBeFalsy();
				return page!.data.strokes;
			});
			expect.soft(recovered.map(s => s.id).sort()).toEqual([b.id, c.id]);
			read.release();
			await close;
			await pastEveryTimer();
			expect(r.fake.files.get(originalFile)).toBe(bytes);
			blocksUntouched(r, end);
		} finally {
			read.release();
			inlineInk.handleDelete(C);
		}
	});

	it.each(["saved", "new"])(`${end} keeps just the right highlighter marks after cutting and moving a %s stroke`, async state => {
		const r = rig([A, B]);
		r.plugin.pageIdWatchReady = false;
		r.plugin.settings.pageOwners[SHARED] = A;
		const page = parsePage(r.fake.files.get(originalFile)!, SHARED).data;
		const orig = page.strokes[0]!;
		orig.tool = "highlighter";
		orig.points[1]!.x = 105;
		orig.bbox = computeBBox(orig.points, orig.width * 2);
		const bytes = serializePage(page);
		r.fake.externalWrite(originalFile, bytes);
		await inlineInk.ensureLoaded(B);
		const source = state === "saved" ? inlineInk.strokes(B)[0]! : mark(r, B, "local", 0);
		let n = 0;
		const pieces = splitStrokeByCircle(source, 55, 15, 5, () => "piece-" + n++);
		expect(pieces).toHaveLength(2);
		inlineInk.takeLive(B, [source.id]);
		inlineInk.reinsertLive(B, [{ parent: source.id, pieces, index: 0 }]);
		inlineInk.moveStrokes(B, [pieces[0]!.id], 10, 10);
		inlineInk.save(B);
		await closeSession(r, end);
		const cut = parsePage(serializePage({ ...page, strokes: pieces }), SHARED).data.strokes;
		await reopen(r, SHARED, state === "saved" ? [orig] : [orig, ...cut]);
		if (state === "saved") expect(r.fake.files.get(originalFile)).toBe(bytes);
	});

	it(`${end} keeps the copy's position and width when the original first saves at a larger scale`, async () => {
		const r = rig([A, B]);
		const bytes = r.fake.files.get(originalFile)!;
		r.fake.files.delete(originalFile);
		r.fake.mtimes.delete(originalFile);
		r.plugin.pageIdWatchReady = false;
		r.plugin.settings.pageOwners[SHARED] = A;
		await inlineInk.ensureLoaded(B);
		expect(inlineInk.setFontRefPx(B, 16)).toBe(true);
		const b = mark(r, B, "copy", 75, bytes);
		await inlineInk.ensureLoaded(A);
		expect(inlineInk.setFontRefPx(A, 20)).toBe(true);
		const a = mark(r, A, "owner", 30, bytes);
		await pastEveryTimer();
		await closeSession(r, end);
		const page = (await new PageStore({ vault: { adapter: r.fake } } as never).load(SHARED))!.data;
		expect(page.fontRefPx).toBe(20);
		expect(page.strokes[0]!.points).toEqual(a.points);
		expect(page.strokes[1]!.points[0]).toEqual({ ...b.points[0], x: 100, y: 12.5 });
		expect(page.strokes[1]!.width).toBe(2.5);
		expect(b.points[0]!.x).toBe(80);
	});

	it(`${end} keeps the waiting stroke at the same size on a replacement page`, async () => {
		const { r, bytes } = await removeWhileWaiting(16);
		await vi.advanceTimersByTimeAsync(100);
		const page = parsePage(bytes, SHARED).data;
		r.fake.externalWrite(".handwriting/edited-id.json", serializePage({ ...page, pageId: "edited-id", fontRefPx: 20 }));
		r.texts.set(B, r.texts.get(A)!.replace(SHARED, "edited-id"));
		r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(5001);
		await closeSession(r, end);
		const reopened = (await new PageStore({ vault: { adapter: r.fake } } as never).load("edited-id"))!.data;
		expect(reopened.fontRefPx).toBe(20);
		const stroke = reopened.strokes.find(s => s.id === "waiting")!;
		expect(stroke.points[0]).toMatchObject({ x: 43.75, y: 12.5, pressure: 0.5, t: 0 });
		expect(stroke.width).toBe(2.5);
		expect(r.fake.files.get(originalFile)).toBe(bytes);
	});

	it.each(["waiting", "later", "both before lock"])(`${end} keeps the newest original ink beside a %s stroke after the rewrite fails`, async action => {
		const r = rig([A, B]);
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		await inlineInk.ensureLoaded(A);
		mark(r, A, "new-original", 60);
		await pastEveryTimer();
		const bytes = r.fake.files.get(originalFile)!;
		const clone = vi.spyOn(r.plugin.store, "clone");
		const rewrite = waitForRewrite(r);
		const repair = r.plugin.resolveDuplicate(B, SHARED, A);
		await pastEveryTimer();
		expect(rewrite.rewrite).toHaveBeenCalledOnce();
		const id = String(clone.mock.calls[0]![1]);
		expect(r.onDisk(id)).toEqual(["orig", "new-original"]);
		const expected = [...parsePage(bytes, SHARED).data.strokes, mark(r, B, "waiting", 30)];
		if (action === "both before lock") expected.push(mark(r, B, "later", 90));
		rewrite.reject();
		await repair.catch((e: unknown) => expect(e).toEqual(new Error("rewrite refused")));
		expect(inlineInk.isDuplicateLocked(B)).toBe(true);
		if (action === "later") refuseLater(r, 90);
		await pastEveryTimer();
		await closeSession(r, end);
		expect(r.fake.files.get(originalFile)).toBe(bytes);
		await reopen(r, id, expected);
		await checkLockedFiles(r, id, expected, bytes);
	});
}

import { attachmentSelection, attachGroup, targetAt } from "../inline/InkAttachments";
import { AttachFollow } from "../inline/AttachFollow";
import { inkToSvg } from "../ink/SvgExport";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { BODY } from "./blockDuplicateMoveRig.test.util";

import { findInkOffPage } from "../recover/FindInk";
import { canRecover, recoverRow } from "../recover/RecoverInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { recoverRig } from "../../test/recover/recoverHarness";

function additions(path: string, strokes: InkStroke[]): PageData {
	const page: PageData = {
		...emptyPage(SHARED), surface: "inline", strokes,
		fontRefPx: inlineInk.fontRefPx(path) ?? undefined,
		columnRefPx: inlineInk.columnRefPx(path) ?? undefined,
		attachments: inlineInk.attachments(path).filter(g =>
			"strokeIds" in g && g.strokeIds.every(id => strokes.some(s => s.id === id))),
	};
	return parsePage(serializePage(page), SHARED).data;
}

async function recoverAdditions(r: NoteRig, expected: PageData[]) {
	const disk = new ListingAdapter();
	for (const dir of r.fake.dirs) disk.dirs.add(dir);
	for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
	const notes: Record<string, string[]> = {};
	for (const [path, text] of r.texts) {
		disk.externalWrite(path, text);
		const id = parseMarkdownPage(text).pageId;
		if (id) (notes[id] ??= []).push(path);
	}
	const before = new Map(disk.files);
	const { host, store, opened } = recoverRig(disk, ".handwriting", Date.now, { notes });
	const found = await findInkOffPage(disk, store.inkFolders(), host.lookups);
	expect(found).toMatchObject({ ready: true, unchecked: false });
	const rows = found.rows.filter(row => row.kind === "live" && canRecover(row));
	expect(rows).toHaveLength(expected.length);
	const remaining = new Map(expected.map(p => [p.strokes[0]!.id, p]));
	const seen = new Set<string>();
	const cold = () => new PageStore({ vault: { adapter: disk } });
	const shown = (p: PageData) => {
		const follow = new AttachFollow();
		follow.setList(p.attachments ?? []);
		return p.strokes.map(s => follow.exported(s));
	};
	for (const row of rows) {
		expect(row).toMatchObject({ notes: [], where: "none-found", readable: true });
		expect(row.readStamp).toBeTruthy();
		const parsed = parsePage(await disk.read(row.path), row.pageId!);
		expect(parsed.damaged || parsed.recovered || parsed.futureVersion !== undefined).toBeFalsy();
		const key = parsed.data.strokes[0]!.id;
		const wanted = remaining.get(key)!;
		expect(remaining.delete(key)).toBe(true);
		expect(serializePage(parsed.data)).toBe(serializePage({ ...wanted, pageId: row.pageId! }));
		const made = await recoverRow(row, { ...host, store, newPageId });
		expect(made).toMatchObject({ recovered: true, line: null });
		if (!made.recovered) throw new Error(made.reason);
		expect(opened.at(-1)).toBe(made.path);
		const id = parseMarkdownPage(await disk.read(made.path)).pageId!;
		expect(id).toBe(made.pageId);
		expect(id).not.toBe(row.pageId);
		expect(id).not.toBe(SHARED);
		expect(seen.has(id)).toBe(false);
		seen.add(id);
		for (let pass = 0; pass < 2; pass++) {
			const fresh = cold();
			const result = await fresh.load(id);
			expect(result?.damaged || result?.futureVersion !== undefined).toBeFalsy();
			const actual = result!.data;
			expect(serializePage(actual)).toBe(serializePage({ ...wanted, pageId: id }));
			expect(shown(actual)).toEqual(shown(wanted));
			expect(inkToSvg(shown(actual))).toBe(inkToSvg(shown(wanted)));
			if (pass === 1) await fresh.saveNow(id, { ...actual, strokes: [], attachments: [] });
		}
		await findInkOffPage(disk, store.inkFolders(), host.lookups);
		expect((await cold().load(id))!.data.strokes).toEqual([]);
	}
	expect(remaining.size).toBe(0);
	expect(opened).toHaveLength(expected.length);
	for (const [path, bytes] of before) expect(await disk.read(path)).toBe(bytes);
}

async function coldCopy(r: NoteRig, path = B) {
	const text = r.texts.get(path)!;
	expect(text.endsWith(BODY)).toBe(true);
	const id = parseMarkdownPage(text).pageId;
	const disk = new FakeAdapter();
	disk.dirs.add(".handwriting");
	const inventory: Record<string, string[]> = {};
	for (const [name, raw] of r.fake.files) {
		disk.externalWrite(name, raw);
		if (name.endsWith(".json") && !name.includes(".block")) {
			const key = name.slice(name.lastIndexOf("/") + 1, -5);
			inventory[key] = parsePage(raw, key).data.strokes.map(s => s.id);
		}
	}
	const store = new PageStore({ vault: { adapter: disk } } as never);
	const page = id ? await store.load(id) : null;
	return { id, page, inventory, ids: page?.data.strokes.map(s => s.id) ?? [] };
}

for (const end of ends) {
	it.each(["loose", "attached", "two members"])(`${end} keeps attached handwriting in place when adding ink to a copy (%s)`, async mode => {
		const r = rig([A, B]);
		r.plugin.pageIdWatchReady = false;
		r.plugin.settings.pageOwners[SHARED] = A;
		const doc = r.texts.get(A)!, at = doc.indexOf("Body");
		const page = parsePage(r.fake.files.get(originalFile)!, SHARED).data;
		if (mode === "two members") {
			const first = page.strokes[0]!;
			const points = first.points.map(p => ({ ...p, x: p.x + 15 }));
			page.strokes.push({ ...first, id: "second", points, bbox: computeBBox(points, first.width * 2) });
		}
		const members = page.strokes.map(s => s.id);
		const group = {
			v: 1 as const, id: "att-G", strokeIds: members, target: targetAt(doc, at, at + 4, "range"),
			ref: { x: 0, y: 10 }, layout: { width: 672, font: 19 }, probe: { id: "orig", x: 5, y: 10 },
		};
		page.attachments = [group];
		r.fake.externalWrite(originalFile, serializePage(page));
		await inlineInk.ensureLoaded(B);
		const added = mark(r, B, "local", 40);
		if (mode !== "loose") {
			const list = inlineInk.attachments(B);
			const sel = attachmentSelection(list, [...members, added.id]);
			expect(sel.groupIds).toEqual([group.id]);
			const out = attachGroup(list, { ...group, strokeIds: sel.expandedIds });
			expect(out.step).toBeTruthy();
			inlineInk.setAttachments(B, out.list, true);
			expect(inlineInk.attachments(B)[0]).toMatchObject({ strokeIds: [...members, added.id] });
		}
		await closeSession(r, end);
		blocksUntouched(r, end);
		const cold = await coldCopy(r);
		expect(cold.id).toBe(SHARED);
		expect(cold.page?.damaged).toBeFalsy();
		const saved = cold.page!.data;
		const groups = saved.attachments!;
		const follow = new AttachFollow();
		follow.setList(groups);
		follow.measure({ inView: () => true, refAt: () => ({ x: 0, y: 34 }), blockTop: () => 34 });
		const shown = saved.strokes.map(s => follow.exported(s));
		const expected = [...page.strokes, added];
		expect.soft(saved.strokes).toEqual(parsePage(serializePage({ ...page, strokes: expected }), SHARED).data.strokes);
		expect.soft(new Set(groups.map(g => g.id)).size).toBe(groups.length);
		expect.soft(groups[0]).toEqual(parsePage(serializePage(page), SHARED).data.attachments![0]);
		if (mode !== "loose") {
			expect.soft(groups[1]).toMatchObject({ strokeIds: [added.id] });
			expect.soft(groups[1]).toMatchObject({ probe: { id: added.id } });
		}
		for (const id of members) {
			expect.soft(follow.groupOf(id)).toBe(group.id);
			expect.soft(follow.offsetOf(id)?.dy).toBe(24);
		}
		const moved = expected.map(s => {
			if (mode === "loose" && s === added) return s;
			const points = s.points.map(p => ({ ...p, y: p.y + 24 }));
			return { ...s, points, bbox: computeBBox(points, s.width * 2) };
		});
		expect.soft(shown.map(s => s.points)).toEqual(moved.map(s => s.points));
		expect.soft(inkToSvg(shown)).toEqual(inkToSvg(moved));
	});

	it.each(["early", "late"])(`${end} refuses a new stroke on a locked copy opened %s`, async opened => {
		const r = rig([A, B]);
		const original = r.fake.files.get(originalFile)!;
		r.plugin.pageIdWatchReady = false;
		r.plugin.settings.pageOwners[SHARED] = A;
		if (opened === "early") await inlineInk.ensureLoaded(B);
		const repairs = vi.spyOn(r.plugin, "resolveDuplicate");
		const rewrite = waitForRewrite(r);
		count(r);
		await vi.advanceTimersByTimeAsync(200);
		expect(repairs).toHaveBeenCalledOnce();
		expect(rewrite.rewrite).toHaveBeenCalledOnce();
		rewrite.reject();
		await expect(repairs.mock.results[0]!.value).rejects.toThrow("rewrite refused");
		expect(inlineInk.isDuplicateLocked(B)).toBe(true);
		await inlineInk.ensureLoaded(B);
		expect(inlineInk.isDuplicateLocked(B)).toBe(true);
		const before = structuredClone(inlineInk.strokes(B));
		draw(r, B, "refused");
		const live = inlineInk.strokes(B).map(s => s.id);
		expect.soft(inlineInk.strokes(B)).toEqual(before);
		await pastEveryTimer();
		await closeSession(r, end);
		const cold = await coldCopy(r);
		expect.soft(cold.ids).toEqual(["orig"]);
		expect.soft(Object.values(cold.inventory).flat()).not.toContain("refused");
		expect(r.fake.files.get(originalFile)).toBe(original);
		blocksUntouched(r, end);
	});

	it.each(["finished", "pending"])(`${end} links waiting ink after the ID is removed with a %s rewrite`, async state => {
		const r = rig([A, B]);
		const original = r.fake.files.get(originalFile)!;
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		const process = vi.fn(r.plugin.app.vault.process);
		const rewrite = waitForRewrite(r);
		const repair = r.plugin.resolveDuplicate(B, SHARED, A);
		await vi.advanceTimersByTimeAsync(100);
		expect(rewrite.rewrite).toHaveBeenCalledOnce();
		r.plugin.app.vault.process = process;
		const waiting = mark(r, B, "waiting", 30);
		await vi.advanceTimersByTimeAsync(1200);
		r.texts.set(B, withoutId(r.texts.get(B)!));
		r.plugin.checkPageIdentity(B);
		expect(r.plugin.declaimTimers.has(B)).toBe(true);
		if (state === "finished") { rewrite.release(); await repair; }
		await vi.advanceTimersByTimeAsync(3000);
		await closeSession(r, end);
		const atClose = await coldCopy(r);
		const attempts = process.mock.calls.length;
		if (state === "pending") { rewrite.release(); await repair; }
		const after = await coldCopy(r);
		expect.soft(attempts).toBeGreaterThan(0);
		for (const read of [atClose, after]) {
			expect.soft(read.id).toBeTruthy();
			expect.soft(read.id).not.toBe(SHARED);
			expect.soft(read.ids.filter(id => id === waiting.id)).toHaveLength(1);
			expect.soft(read.page?.data.strokes.find(s => s.id === waiting.id)?.points).toEqual(waiting.points);
		}
		expect(r.fake.files.get(originalFile)).toBe(original);
		blocksUntouched(r, end);
	});
}

for (const end of ends) {
	it.each([
		["no memory", "none", "held"],
		["old name", "vanished", "held"],
		["counted", "index", "queued"],
		["remembered", "settings", "queued"],
		["counted saved", "index", "saved"],
		["remembered saved", "settings", "saved"],
	] as const)(`${end} keeps newer original ink before a copy is repaired (%s)`, async (state, proof, stage) => {
		const r = rig([A, B]);
		const counted = proof === "index";
		r.plugin.pageIdWatchReady = counted;
		if (counted) r.plugin.pageIds.register(A, SHARED);
		if (proof === "settings") r.plugin.settings.pageOwners[SHARED] = A;
		if (proof === "vanished") r.plugin.settings.pageOwners[SHARED] = "Earlier.md";
		await inlineInk.ensureLoaded(B);
		await inlineInk.ensureLoaded(A);
		expect(r.plugin.notePageId(A)).toBe(SHARED);
		expect(r.plugin.notePageId(B)).toBe(SHARED);
		const verified = stage !== "held";
		const holder = counted ? r.plugin.pageIds.owner(SHARED) : r.plugin.settings.pageOwners[SHARED];
		expect(holder === A).toBe(verified);
		if (proof === "vanished") expect(r.plugin.app.vault.getFileByPath(holder)).toBeNull();

		const store = r.plugin.store as PageStore;
		const disk = () => parsePage(r.fake.files.get(originalFile)!, SHARED).data;
		const original = disk().strokes[0]!;
		const schedule = store.schedule.bind(store);
		const hands: { phase: string; ids: string[]; groups: string[][] }[] = [];
		let phase = "A draws";
		vi.spyOn(store, "schedule").mockImplementation((id, page, writer) => {
			if (id === SHARED) hands.push({
				phase, ids: page.strokes.map(s => s.id),
				groups: (page.attachments ?? []).map(g => "strokeIds" in g ? [g.id, ...g.strokeIds] : [g.id]),
			});
			schedule(id, page, writer);
		});
		const owner = structuredClone(mark(r, A, "owner", 30));
		const doc = r.texts.get(A)!, at = doc.indexOf("Body");
		const group = {
			v: 1 as const, id: "owner-group", strokeIds: ["orig", owner.id], target: targetAt(doc, at, at + 4, "range"),
			ref: { x: 0, y: 10 }, layout: { width: 672, font: 19 }, probe: { id: "orig", x: 5, y: 10 },
			shown: { dx: 3, dy: 7 },
		};
		phase = "A attaches";
		inlineInk.setAttachments(A, [structuredClone(group)], true);
		if (stage === "saved") await store.flush();
		const before = structuredClone(store.latestUnlanded(SHARED) ?? disk());
		if (verified) {
			expect(store.latestUnlanded(SHARED) === null).toBe(stage === "saved");
			expect(before.strokes.map(s => s.id)).toEqual(["orig", owner.id]);
			expect(before.attachments?.find(g => g.id === group.id)).toEqual(group);
		} else {
			expect.soft(hands.slice(), "A cannot hand off a whole page before ownership is known").toEqual([]);
		}

		phase = "B draws";
		const waiting = structuredClone(mark(r, B, "waiting", 60));
		const queued = structuredClone(store.latestUnlanded(SHARED));
		expect.soft(hands.filter(h => h.ids.includes(waiting.id))).toEqual([]);
		if (verified) {
			const latest = queued ?? disk();
			expect.soft(latest.strokes).toEqual(before.strokes);
			expect.soft(latest.attachments).toEqual(before.attachments);
		}
		phase = end;
		await closeSession(r, end);
		const a = await coldCopy(r, A), b = await coldCopy(r);
		for (const [path, note] of [[A, a], [B, b]] as const) {
			expect.soft(note.id, path).toBeTruthy();
			expect.soft(note.page?.data.pageId, path).toBe(note.id);
			expect.soft(note.page?.damaged, path).toBeFalsy();
			expect.soft(note.ids, path).toEqual(["orig", owner.id, waiting.id]);
			for (const stroke of [original, owner, waiting]) {
				expect.soft(note.page?.data.strokes.find(s => s.id === stroke.id)?.points, path).toEqual(stroke.points);
			}
			const groups = note.page?.data.attachments ?? [];
			const attached = groups.find(g => "strokeIds" in g && g.strokeIds.includes(owner.id));
			expect.soft(groups, path).toHaveLength(1);
			expect.soft(attached, path).toEqual(verified ? group : {
				...group, id: expect.stringMatching(/.+/), strokeIds: [owner.id], probe: { id: owner.id, x: 35, y: 10 },
			});
			if (!verified) expect.soft(attached?.id, path).not.toBe(group.id);
		}
		blocksUntouched(r, end);
	});

	it.each(["owner unreadable", "copy unreadable", "both readable"])(`${end} protects ink through a partial startup count (%s)`, async state => {
		const r = await beforeCount();
		const waiting = mark(r, B, "waiting", 30);
		const page = parsePage(r.fake.files.get(originalFile)!, SHARED).data;
		const newer = { ...page.strokes[0]!, id: "newer", color: "#007722" };
		r.fake.externalWrite(originalFile, serializePage({ ...page, strokes: [...page.strokes, newer] }));
		const cache = r.plugin.app.metadataCache;
		const missing = state === "owner unreadable" ? A : state === "copy unreadable" ? B : "";
		const get = cache.getFileCache, byPath = cache.getCache;
		cache.getFileCache = (f: { path: string }) => f.path === missing ? null : get(f);
		cache.getCache = (path: string) => path === missing ? null : byPath(path);
		let resolved!: () => void;
		r.plugin.app.workspace.layoutReady = true;
		r.plugin.registerEvent = r.plugin.app.vault.on = () => {};
		cache.on = (name: string, run: () => void) => { if (name === "resolved") resolved = run; };
		r.plugin.onloadPageIdWatch();
		if (!r.plugin.pageIdWatchReady) resolved();
		await pastEveryTimer();
		const holder = r.plugin.pageIds.owner(SHARED);
		const disk = r.onDisk(SHARED);
		await closeSession(r, end);
		const a = await coldCopy(r, A), b = await coldCopy(r);
		expect.soft(holder).not.toBe(B);
		expect.soft(disk).toEqual(["orig", newer.id]);
		expect.soft(a.ids).toContain(newer.id);
		expect.soft(b.ids.filter(id => id === waiting.id)).toHaveLength(1);
		if (!missing) expect.soft(b.id).not.toBe(SHARED);
		blocksUntouched(r, end);
	});

	it.each(["before count", "ambiguous", "clone refused", "slides refused", "target exists"])(`${end} saves only strokes accepted before a copy was held (%s)`, async state => {
		const r = await beforeCount();
		try {
			const added = mark(r, B, "accepted", 30);
			if (state === "ambiguous") {
				r.texts.set(C, r.texts.get(A)!);
				r.texts.delete(A);
				count(r);
			} else if (state !== "before count") {
				const store = r.plugin.store as PageStore;
				const clone = store.clone.bind(store);
				vi.spyOn(store, "clone").mockImplementation(async (from, to) => {
					if (state === "target exists") return "exists";
					if (state === "clone refused") throw new Error("Clone failed");
					return from === SHARED ? clone(from, to) : "unreadable";
				});
				count(r);
			}
			await pastEveryTimer();
			const locked = inlineInk.isDuplicateLocked(B);
			if (state !== "before count") {
				expect(locked).toBe(true);
				draw(r, B, "refused");
				expect.soft(inlineInk.strokes(B).map(s => s.id)).not.toContain("refused");
			}
			await closeSession(r, end);
			const cold = await coldCopy(r);
			expect.soft(cold.ids).toEqual(["orig", added.id]);
			expect.soft(Object.values(cold.inventory).flat()).not.toContain("refused");
			blocksUntouched(r, end);
		} finally {
			inlineInk.handleDelete(C);
		}
	});

	it.each(["unreadable", "stalled", "readable"])(`${end} recovers both copies' strokes when the original is %s`, async state => {
		const r = await beforeCount([A, B, C]);
		const original = r.fake.files.get(originalFile)!;
		await inlineInk.ensureLoaded(C);
		const beforeNotes = new Map(r.texts);
		const wanted = [additions(B, [mark(r, B, "on-b", 30)]), additions(C, [mark(r, C, "on-c", 60)])];
		const hold = gate();
		const load = r.plugin.store.load.bind(r.plugin.store);
		const read = vi.spyOn(r.plugin.store, "load").mockImplementation(async id => {
			if (id === SHARED && state === "unreadable") return { transient: true, damaged: true };
			if (id === SHARED && state === "stalled") await hold.promise;
			return load(id);
		});
		try {
			let done = false;
			const closing = closeSession(r, end).then(() => { done = true; });
			await vi.advanceTimersByTimeAsync(2900);
			const b = await coldCopy(r), c = await coldCopy(r, C);
			expect.soft(done).toBe(true);
			if (state === "readable") {
				for (const [saved, own] of [[b, wanted[0]!], [c, wanted[1]!]] as const) {
					expect(saved.ids).toContain("orig");
					expect(saved.page?.data.strokes.filter(s => s.id === own.strokes[0]!.id)).toEqual(own.strokes);
				}
			} else {
				expect(r.texts).toEqual(beforeNotes);
				expect(r.fake.files.get(originalFile)).toBe(original);
				await recoverAdditions(r, wanted);
			}
			for (const id of ["on-b", "on-c"]) expect.soft(Object.values(b.inventory).flat().filter(s => s === id)).toHaveLength(1);
			const files = new Map(r.fake.files);
			hold.release();
			await closing;
			await pastEveryTimer();
			if (state !== "readable") {
				expect(r.fake.files).toEqual(files);
				expect(r.texts).toEqual(beforeNotes);
				expect(r.fake.files.get(originalFile)).toBe(original);
			}
			blocksUntouched(r, end);
		} finally {
			hold.release();
			inlineInk.handleDelete(C);
		}
	});
}

it.each(["refused", "acknowledgment lost", "rename and reuse"])(
	"recovers one copy once with its own frame and attachment after %s", async mode => {
		const r = await beforeCount();
		const pages: PageStore = r.plugin.store;
		const note = r.texts.get(B)!;
		const at = note.indexOf("Body");
		inlineInk.setFontRefPx(B, 19);
		const first = mark(r, B, "first", 30), second = mark(r, B, "second", 70);
		const group = {
			v: 1 as const, id: "copy-members", strokeIds: [first.id, second.id], target: targetAt(note, at, at + 4, "range"),
			ref: { x: 0, y: 10 }, layout: { width: 672, font: 19 }, probe: { id: "first", x: first.points[0]!.x, y: first.points[0]!.y },
		};
		inlineInk.setAttachments(B, [group], true);
		const wanted = additions(B, [first, second]);
		expect(wanted.attachments).toHaveLength(1);
		const bytes = r.fake.files.get(originalFile)!;
		const save = pages.saveNow.bind(pages), load = pages.load.bind(pages);
		vi.spyOn(pages, "load").mockImplementation(async id => {
			if (id === SHARED) throw new Error("Source unreadable");
			return load(id);
		});
		const writes = vi.spyOn(pages, "saveNow");
		if (mode !== "rename and reuse") {
			writes.mockImplementationOnce(async (id, page) => {
				if (mode === "acknowledgment lost") await save(id, page);
				throw Error("Copy write interrupted");
			});
		}
		await closeCopySaves(inlineInk, pages);
		expect(copySavePending(inlineInk)).toBe(true);
		const destination = writes.mock.calls[0]![0];
		if (mode === "refused") expect(r.onDisk(destination)).toBeNull();
		if (mode === "rename and reuse") {
			r.texts.set(C, note);
			r.texts.set(B, note.replace(SHARED, "different-id"));
			inlineInk.handleRename(B, C);
			r.plugin.pageIds.handleRename(B, C);
		}
		const notes = new Map(r.texts);
		try {
			await closeCopySaves(inlineInk, pages);
			await pastEveryTimer();
			expect(new Set(writes.mock.calls.map(([id]) => id))).toEqual(new Set([destination]));
			expect(r.onDisk(destination)).toEqual(["first", "second"]);
			expect(r.onDisk("different-id")).toBeNull();
			expect(r.fake.files.get(originalFile)).toBe(bytes);
			expect(r.texts).toEqual(notes);
			await recoverAdditions(r, [wanted]);
			blocksUntouched(r, mode);
		} finally { inlineInk.handleDelete(C); }
	});

async function apartAtHide(r: NoteRig, stroke: ReturnType<typeof mark>) {
	const { ids, inventory } = await coldCopy(r);
	expect(ids, "not on the note").toEqual(["orig"]);
	const at = Object.keys(inventory).filter(id => inventory[id]!.includes(stroke.id));
	expect(at, "one page of its own").toHaveLength(1);
	expect(at[0]).not.toBe(SHARED);
	expect(parsePage(r.fake.files.get(`.handwriting/${at[0]}.json`)!, at[0]!).data.strokes, "whole, and nothing else").toEqual([stroke]);
}

it("hiding a note keeps its waiting stroke on a page of its own, and the close saves it through the note's own ID", async () => {
	const r = await beforeCount();
	const waiting = mark(r, B, "waiting", 30);
	r.plugin.flushOnHide();
	await apartAtHide(r, waiting);
	await vi.advanceTimersByTimeAsync(2900);
	await apartAtHide(r, waiting);
	blocksUntouched(r, "hide");
	await closeSession(r, "quit");
	const settled = await coldCopy(r);
	expect.soft(settled.ids).toEqual(["orig", waiting.id]);
	blocksUntouched(r, "close");
});

for (const end of ends) {
	it.each(["pending", "finished", "empty", "empty with old cache", "stale removal"])(
		`${end} reopens accepted ink by the copy's current ID after repair (%s)`, async state => {
			const r = rig([A, B]);
			const original = r.fake.files.get(originalFile)!;
			const empty = state.startsWith("empty");
			if (empty) {
				r.fake.files.delete(originalFile);
				r.fake.mtimes.delete(originalFile);
			}
			r.plugin.pageIds.register(A, SHARED);
			await inlineInk.ensureLoaded(B);
			const cache = r.plugin.app.metadataCache, old = cache.getFileCache({ path: B });
			const process = vi.fn(r.plugin.app.vault.process);
			const rewrite = waitForRewrite(r);
			const repair = r.plugin.resolveDuplicate(B, SHARED, A);
			await vi.advanceTimersByTimeAsync(100);
			expect(rewrite.rewrite).toHaveBeenCalledOnce();
			r.plugin.app.vault.process = process;
			const waiting = mark(r, B, "waiting", 30, original);
			if (state === "empty with old cache" || state === "stale removal") cache.getFileCache = () => old;
			if (state === "stale removal") r.texts.set(B, withoutId(r.texts.get(B)!));
			if (state !== "pending") { rewrite.release(); await repair; }
			await vi.advanceTimersByTimeAsync(100);
			await closeSession(r, end);
			const cold = await coldCopy(r);
			if (state === "pending") { rewrite.release(); await repair; }
			await vi.advanceTimersByTimeAsync(100);
			const after = await coldCopy(r);
			for (const opened of [cold, after]) {
				expect.soft(opened.ids.filter(id => id === waiting.id)).toHaveLength(1);
				expect.soft(opened.page?.data.strokes.find(s => s.id === waiting.id)?.points).toEqual(waiting.points);
			}
			if (state === "stale removal") expect.soft(process.mock.calls.length).toBeGreaterThan(0);
			if (empty) expect.soft(r.onDisk(SHARED) ?? []).not.toContain(waiting.id);
			else expect.soft(r.fake.files.get(originalFile)).toBe(original);
			blocksUntouched(r, end);
		});

	it.each(["erase", "move", "recolour", "paste", "add"])(
		`${end} keeps the waiting stroke unchanged after a locked %s`, async action => {
			const r = rig([A, B]);
			const original = parsePage(r.fake.files.get(originalFile)!, SHARED).data;
			const sample = original.strokes[0]!;
			const points = sample.points.map(p => ({ ...p, x: p.x + 80 }));
			original.strokes.push({ ...sample, id: "newest", points, bbox: computeBBox(points, sample.width * 2) });
			const doc = r.texts.get(B)!, at = doc.indexOf("Body");
			original.attachments = [{
				v: 1, id: "inherited", strokeIds: ["orig", "newest"], target: targetAt(doc, at, at + 4, "range"),
				ref: { x: 0, y: 10 }, layout: { width: 672, font: 19 }, probe: { id: "orig", x: 5, y: 10 },
			}];
			const bytes = serializePage(original), notes = new Map(r.texts);
			r.fake.externalWrite(originalFile, bytes);
			r.plugin.pageIds.register(A, SHARED);
			await inlineInk.ensureLoaded(B);
			const rewrite = waitForRewrite(r);
			const repair = r.plugin.resolveDuplicate(B, SHARED, A);
			await vi.advanceTimersByTimeAsync(100);
			const waiting = mark(r, B, "waiting", 30);
			rewrite.reject();
			await expect(repair).rejects.toThrow("rewrite refused");
			expect(inlineInk.isDuplicateLocked(B)).toBe(true);
			const prior = structuredClone(inlineInk.strokes(B));
			const rec = inlineInk.byPath.get(B)!;
			const { historyIdentity, mutationGeneration } = rec;
			if (action === "erase") inlineInk.applyRemove(B, [waiting.id]);
			if (action === "move") inlineInk.moveStrokes(B, [waiting.id], 100, 10);
			if (action === "recolour") inlineInk.recolourStrokes(B, [waiting.id], ["#ff0000"]);
			if (action === "paste") inlineInk.applyAdd(B, [{ ...waiting, id: "paste" }]);
			if (action === "add") draw(r, B, "later");
			inlineInk.save(B);
			const live = structuredClone(inlineInk.strokes(B));
			await closeSession(r, end);
			const cold = await coldCopy(r);
			expect.soft(live).toEqual(prior);
			expect(rec.mutationGeneration).toBe(mutationGeneration);
			expect(rec.historyIdentity).toBe(historyIdentity);
			expect(cold.id).toBe(SHARED);
			expect(cold.ids).toEqual(["orig", "newest"]);
			expect(r.texts).toEqual(notes);
			expect(Object.values(cold.inventory).flat().filter(id => id === waiting.id)).toHaveLength(1);
			expect(Object.values(cold.inventory).flat()).not.toContain("later");
			expect(Object.values(cold.inventory).flat()).not.toContain("paste");
			const wanted = { ...original, strokes: [...original.strokes, waiting] };
			await recoverAdditions(r, [wanted]);
			expect(rewrite.rewrite.mock.calls.length).toBeGreaterThan(1);
			expect.soft(r.fake.files.get(originalFile)).toBe(bytes);
			blocksUntouched(r, end);
		});

	it.each(["delayed", "ready"])(`${end} retains the copy's own stroke when cloning is %s`, async state => {
		const r = await beforeCount();
		const waiting = mark(r, B, "waiting", 30);
		const hold = gate();
		const store: PageStore = r.plugin.store;
		const clone = store.clone.bind(store);
		const entered = vi.spyOn(store, "clone").mockImplementation(async (from, to) => {
			if (from === SHARED) await hold.promise;
			return clone(from, to);
		});
		const start = vi.spyOn(r.plugin, "resolveDuplicate");
		count(r);
		await vi.advanceTimersByTimeAsync(50);
		expect(entered).toHaveBeenCalled();
		const repair = start.mock.results[0]!.value;
		if (state === "ready") { hold.release(); await repair; }
		await closeSession(r, end);
		const boundary = await coldCopy(r);
		if (state === "delayed") { hold.release(); await repair; }
		await pastEveryTimer();
		const after = await coldCopy(r);
		for (const result of [boundary, after]) expect.soft(result.ids.filter(id => id === waiting.id)).toHaveLength(1);
		blocksUntouched(r, end);
	});

	it.each(["before", "after"])(`${end} protects a note recreated %s the former copy's repair fails`, async order => {
		const r = rig([A, B]);
		const original = r.fake.files.get(originalFile)!;
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		const process = r.plugin.app.vault.process;
		const rewrite = waitForRewrite(r);
		const repair = r.plugin.resolveDuplicate(B, SHARED, A);
		await vi.advanceTimersByTimeAsync(100);
		expect(rewrite.rewrite).toHaveBeenCalledOnce();
		r.texts.delete(B);
		inlineInk.handleDelete(B);
		r.plugin.pageIds.handleDelete(B);
		const recreate = async () => {
			r.texts.set(B, r.texts.get(A)!.replace(SHARED, "replacement-id"));
			r.plugin.pageIds.register(B, "replacement-id");
			await inlineInk.ensureLoaded(B);
		};
		if (order === "before") await recreate();
		rewrite.reject();
		await expect(repair).rejects.toThrow("rewrite refused");
		r.plugin.app.vault.process = process;
		if (order === "after") await recreate();
		const locked = inlineInk.isDuplicateLocked(B);
		draw(r, B, "replacement");
		await closeSession(r, end);
		const saved = await coldCopy(r);
		expect.soft(locked).toBe(false);
		expect.soft(saved.ids).toEqual(["replacement"]);
		expect.soft(Object.entries(saved.inventory).filter(([, ids]) => ids.includes("replacement")).map(([id]) => id)).toEqual(["replacement-id"]);
		expect(r.fake.files.get(originalFile)).toBe(original);
		blocksUntouched(r, end);
	});
}

async function pageInState(state: string) {
	const r = rig([A]);
	r.plugin.pageIds.register(A, SHARED);
	const original = r.fake.files.get(originalFile)!;
	const raw = JSON.parse(original);
	if (state === "legacy") delete raw.surface;
	if (state === "future") raw.schemaVersion = 999;
	const bytes = state === "damaged" ? "{broken" : JSON.stringify(raw);
	r.fake.externalWrite(originalFile, bytes);
	await inlineInk.ensureLoaded(A);
	if (state === "damaged") expect(inlineInk.isDamagedLocked(A)).toBe(true);
	if (state === "legacy" || state === "future") expect(inlineInk.deleteAllReadiness(A)).toMatchObject({ kind: "blocked", lock: state });
	return { r, bytes, sample: parsePage(original, SHARED).data.strokes[0]! };
}

function holders(r: NoteRig, id: string): Array<[string, number]> {
	return [...r.fake.files].flatMap(([name, raw]): Array<[string, number]> => {
		const times = raw.split(JSON.stringify(id)).length - 1;
		return times > 0 ? [[name, times]] : [];
	});
}

async function inOneSpare(r: NoteRig, before: Map<string, string>, strokes: InkStroke[]): Promise<string> {
	for (const [path, raw] of before) expect(r.fake.files.get(path), `${path} is not byte-same`).toBe(raw);
	const files = strokes.map(s => {
		const held = holders(r, s.id);
		expect(held, `${s.id} is saved once`).toHaveLength(1);
		expect(held[0]![1], `${s.id} is saved once`).toBe(1);
		return held[0]![0];
	});
	const spare = files[0]!;
	expect(new Set(files)).toEqual(new Set([spare]));
	expect(before.has(spare)).toBe(false);
	const cold = new FakeAdapter();
	cold.dirs.add(".handwriting");
	for (const [name, raw] of r.fake.files) cold.externalWrite(name, raw);
	const page = await new PageStore({ vault: { adapter: cold } } as never).load(spare.slice(spare.lastIndexOf("/") + 1, -".json".length));
	expect(page?.damaged || page?.futureVersion !== undefined).toBeFalsy();
	expect(page?.data.strokes).toEqual(asSaved(strokes));
	return spare;
}

function asSaved(strokes: InkStroke[]): InkStroke[] {
	return parsePage(serializePage({ ...emptyPage("as-saved"), surface: "inline", strokes }), "as-saved").data.strokes;
}

const strokeOnPage = async (state: string) => {
	const { r, bytes, sample } = await pageInState(state);
	inlineInk.commitGesture(A, [{ ...sample, id: "new" }]);
	const shown = inlineInk.strokes(A).map(s => s.id);
	await closeSession(r, "quit");
	const saved = await coldCopy(r, A);
	return { r, bytes, shown, saved };
};

function notePen(path: string) {
	const v = Object.create(InkOverlayPlugin.prototype) as any;
	const ctx = { beginPath: vi.fn(), moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, closePath() {}, arc() {}, ellipse() {}, rect() {}, clip() {},
		fill: vi.fn(), stroke: vi.fn(), fillRect: vi.fn(), clearRect() {}, setTransform() {}, save() {}, restore() {} };
	const wet = { clear() {}, clearStroke() {}, countPainted: () => 0, appendPoint: vi.fn(), beginStroke: vi.fn(), contactHalfWidth: () => 1, head: () => null };
	const tail = { clear: vi.fn(), clearAll() {}, drawHead: vi.fn(), configureInlineBacking() {}, placeInline() {}, restoreFullSurface() {}, prepareLive: vi.fn() };
	const view = { hasFocus: true, state: { doc: Text.of(["Body"]), field: () => undefined },
		dom: { ownerDocument: { defaultView: { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) } } } };
	Object.assign(v, { mode: "ink", strokePenGesture: true, strokeRawMax: 0, mouseStroke: false, strokeGain: 1,
		builder: null, frameTicking: false, scrollsDuringStroke: 0, scale: 1, cssScale: 1, cssWidth: 800, cssHeight: 900,
		container: {}, wet, penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
		strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false, activeWet: wet, highlightWet: wet,
		highlightWetCanvas: { setCssStyles() {} }, tail, committedCtx: ctx, highlightCtx: ctx,
		damage: { addRect() {}, addAll() {} }, eraserEl: null, frame: { end() {}, cancel() {}, begin() {} },
		viewportPan: { x: 0, y: 0 }, previewInkOffset: 0,
		boundReadout: { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0, dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false, restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false },
		selection: { clear() {}, prune() {}, isEmpty: true }, selectionDeleteKeys: { reset() {} },
		erased: [], erasePieces: new Set(), eraseFrom: [], eraseWhole: true, predReal: [], predLastTail: [],
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		view, filePath: () => path, anchorNewInk() {}, updateHandwritingPageClass() {}, repaintPath() {}, updateExtent() {}, recordCommitDiagnostics() {},
		scheduleRepaint() {}, hidePenCursor() {}, hideEraserCursor() {}, showEraserCursor() {}, schedulePresentProbe() {}, drawPredictedTail() {},
		syncCamera() {}, recordPenDownState() {}, ensurePenTools() {}, startFrameTicker() {}, stopFrameTicker() {}, probeSample() {},
		backingNow: () => 1, dispatchInk() {},
	});
	return {
		wet,
		stroke(dx: number): InkStroke {
			const had = new Set(inlineInk.strokes(path).map(s => s.id));
			const points: Array<[number, number]> = [[40 + dx, 40], [60 + dx, 50], [80 + dx, 60]];
			const [x0, y0] = points[0]!;
			v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: x0, clientY: y0 });
			points.slice(1).forEach(([x, y], i) => v.penRaw([{ x, y, pressure: 0.5, timestamp: (i + 1) * 8 }], { timeStamp: (i + 1) * 8, shiftKey: false }));
			v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
			const taken = inlineInk.strokes(path).filter(s => !had.has(s.id));
			expect(taken, "the pen stroke was not taken").toHaveLength(1);
			return structuredClone(taken[0]!);
		},
	};
}

it.each(["legacy", "future", "damaged", "writable"])("saves a new stroke or refuses it on a %s page", async state => {
	if (state === "writable") {
		const { r, shown, saved } = await strokeOnPage(state);
		expect.soft(shown.includes("new")).toBe(saved.ids.includes("new"));
		expect(saved.ids).toEqual(["orig", "new"]);
		blocksUntouched(r, state);
		return;
	}
	const { r, bytes } = await pageInState(state);
	const before = new Map(r.fake.files);
	const pen = notePen(A);
	const first = pen.stroke(0);
	expect(pen.wet.beginStroke, "the stroke did not draw under the pen").toHaveBeenCalledTimes(1);
	await pastEveryTimer();
	expect(inlineInk.strokes(A)).toContainEqual(first);
	expect([...r.fake.files.keys()].sort()).toEqual([...before.keys()].sort());
	for (const [path, raw] of before) expect(r.fake.files.get(path), `${path} is not byte-same`).toBe(raw);
	const hold = gate();
	r.fake.writeGate = hold.promise;
	const attempts = r.fake.writeAttempts;
	const closing = closeSession(r, "quit");
	for (let i = 0; i < 100 && r.fake.writeAttempts === attempts; i++) await vi.advanceTimersByTimeAsync(10);
	expect(r.fake.writeAttempts, "the first stroke's save is under way").toBeGreaterThan(attempts);
	const meanwhile = pen.stroke(30);
	r.fake.writeGate = null;
	hold.release();
	await closing;
	const spare = await inOneSpare(r, before, [first, meanwhile]);
	expect(r.fake.files.get(originalFile)).toBe(bytes);
	const later = pen.stroke(60);
	await closeSession(r, "unload");
	expect(await inOneSpare(r, before, [first, meanwhile, later])).toBe(spare);
	expect(r.fake.files.get(originalFile)).toBe(bytes);
	expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
	await recoverAdditions(r, [additions(A, [first, meanwhile, later])]);
	blocksUntouched(r, state);
});

it.each(["before carry", "after carry", "failed claim"])("keeps undo on the note that received the waiting stroke (%s)", async order => {
	const { EditorState, Transaction } = await import("@codemirror/state");
	const { history, undo, undoDepth, redoDepth } = await import("@codemirror/commands");
	const { inkHistorySupport, inkEffect, inkApplied } = await import("../inline/InkHistory");
	const { InkOverlayPlugin } = await import("../inline/InkOverlay");
	const { r, bytes, expected } = await removeWhileWaiting();
	let state = EditorState.create({ doc: "Body", extensions: [history(), inkHistorySupport()] });
	const v = Object.create(InkOverlayPlugin.prototype);
	const dispatch = (input: import("@codemirror/state").Transaction | import("@codemirror/state").TransactionSpec) => {
		const tr = input instanceof Transaction ? input : state.update(input);
		state = tr.state;
		for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) v.applyInkOp(e.value);
	};
	Object.assign(v, { filePath: () => B, selection: { prune() {} }, scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {},
		view: { get state() { return state; }, dispatch } });
	v.dispatchInk({ type: "add", path: B, strokes: expected });
	const identity = inlineInk.captureHistoryIdentity(B);
	expect(undoDepth(state)).toBe(1);
	if (order === "failed claim") r.plugin.app.vault.process = async () => { throw new Error("ID refused"); };
	if (order === "before carry") expect(undo({ state, dispatch })).toBe(true);
	await vi.advanceTimersByTimeAsync(5001);
	const same = inlineInk.captureHistoryIdentity(B) === identity;
	if (order === "after carry") {
		expect(inlineInk.strokes(B).map(s => s.id)).toContain("waiting");
		expect(undo({ state, dispatch })).toBe(true);
	}
	const live = inlineInk.strokes(B).map(s => s.id);
	await closeSession(r, "quit");
	const a = await coldCopy(r, A), b = await coldCopy(r);
	if (order === "failed claim") {
		expect(a.ids).toEqual(["orig", "waiting"]);
	} else {
		expect.soft(live).not.toContain("waiting");
		expect.soft(b.ids).not.toContain("waiting");
		expect.soft([undoDepth(state), redoDepth(state)]).toEqual([0, 1]);
		expect(r.fake.files.get(originalFile)).toBe(bytes);
	}
	blocksUntouched(r, order);
});

for (const end of ["quit", "unload", "hide"]) {
	it.each(["after count", "skipped by count"])(`${end} keeps the stroke whose claim identified a duplicate (%s)`, async state => {
		const r = rig([A, B]);
		r.plugin.pageIdWatchReady = state === "after count";
		r.plugin.pageIds.register(A, SHARED);
		r.plugin.settings.pageOwners[SHARED] = A;
		const cache = r.plugin.app.metadataCache;
		const register = vi.spyOn(r.plugin.pageIds, "register");
		const repair = vi.spyOn(r.plugin, "resolveDuplicate");
		vi.spyOn(cache, "getFileCache").mockReturnValueOnce({ frontmatter: {}, sections: [] });
		await inlineInk.ensureLoaded(B);
		expect(inlineInk.pageIdOf(B)).toBeNull();
		const accepted = mark(r, B, "accepted", 30);
		await vi.advanceTimersByTimeAsync(100);
		expect(register.mock.results[0]!.value.kind).toBe("duplicate");
		expect(r.plugin.store.hasQueuedWrite(SHARED)).toBe(false);
		if (state === "skipped by count") {
			const get = cache.getFileCache, byPath = cache.getCache;
			cache.getFileCache = (f: { path: string }) => f.path === B ? null : get(f);
			cache.getCache = (p: string) => p === B ? null : byPath(p);
			let resolved!: () => void;
			r.plugin.registerEvent = r.plugin.app.vault.on = () => {};
			r.plugin.app.workspace.layoutReady = true;
			cache.on = (name: string, run: () => void) => { if (name === "resolved") resolved = run; };
			r.plugin.onloadPageIdWatch();
			if (!r.plugin.pageIdWatchReady) resolved();
			expect(r.plugin.pageIds.owner(SHARED)).toBe(A);
			expect(r.plugin.notePageId(B)).toBeNull();
		}
		expect(repair).not.toHaveBeenCalled();
		expect(r.onDisk(SHARED)).toEqual(["orig"]);
		if (end === "hide") {
			r.plugin.flushOnHide();
			await vi.advanceTimersByTimeAsync(2900);
			await apartAtHide(r, accepted);
			await closeSession(r, "quit");
		} else await closeSession(r, end);
		const boundary = await coldCopy(r);
		await vi.advanceTimersByTimeAsync(2900);
		const after = await coldCopy(r);
		expect.soft(after.ids).toEqual(["orig", accepted.id]);
		expect.soft(after.page?.data.strokes.at(-1)?.points).toEqual(accepted.points);
		blocksUntouched(r, end);
	});
}

for (const end of ends) {
	it.each(["damaged", "future"])(`${end} keeps the copy discoverable when a %s file replaces the original`, async mode => {
		const r = await beforeCount();
		const accepted = mark(r, B, "waiting", 30);
		const original = r.fake.files.get(originalFile)!;
		const beforeNotes = new Map(r.texts);
		const wanted = additions(B, [accepted]);
		const incoming = mode === "damaged" ? "{broken" : JSON.stringify({ ...JSON.parse(original), schemaVersion: 999 });
		r.fake.externalWrite(originalFile, incoming);
		await closeSession(r, end);
		const saved = await coldCopy(r);
		expect(r.fake.files.get(originalFile)).toBe(incoming);
		expect.soft(Object.values(saved.inventory).flat().filter(id => id === accepted.id)).toHaveLength(1);
		expect(r.texts).toEqual(beforeNotes);
		await recoverAdditions(r, [wanted]);
		blocksUntouched(r, end);
	});
}

it.each(ends)("a temporary refusal reconnects the saved complete clone at %s", async end => {
	const r = rig([A, B]);
	const vault = r.plugin.app.vault, lookup = vault.getFileByPath;
	const file = lookup(B), owner = lookup(A);
	vault.getFileByPath = (p: string) => p === B ? file : p === A ? owner : lookup(p);
	r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(B);
	const before = r.fake.files.get(originalFile)!;
	const process = vi.fn(vault.process);
	const blocked = waitForRewrite(r);
	const copying = vi.spyOn(r.plugin.store, "clone");
	const repair = r.plugin.resolveDuplicate(B, SHARED, A);
	await vi.advanceTimersByTimeAsync(100);
	const waiting = mark(r, B, "waiting", 30);
	blocked.reject();
	await expect(repair).rejects.toThrow("rewrite refused");
	const id = String(copying.mock.calls[0]![1]);
	expect(r.onDisk(id)).toEqual(["orig", "waiting"]);
	vault.process = process;
	await closeSession(r, end);
	const cold = await coldCopy(r);
	expect(process).toHaveBeenCalledOnce();
	expect(cold.id).toBe(id);
	expect(cold.ids).toEqual(["orig", "waiting"]);
	expect(cold.page!.data.strokes[1]).toEqual(waiting);
	expect(Object.values(cold.inventory).flat().filter(s => s === waiting.id)).toHaveLength(1);
	expect(r.fake.files.get(originalFile)).toBe(before);
	expect((await coldCopy(r)).inventory).toEqual(cold.inventory);
	blocksUntouched(r, end);
});

it.each(["initial first", "verified first", "late refusal", "competing ID", "future", "changed record", "changed generation"])(
	"a repair confirms only its own exact write (%s)", async order => {
		const r = rig([A, B]);
		const vault = r.plugin.app.vault, lookup = vault.getFileByPath;
		const owner = lookup(A), copy = lookup(B);
		vault.getFileByPath = (path: string) => path === B ? copy : path === A ? owner : lookup(path);
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		const original = r.fake.files.get(originalFile)!;
		const note = r.texts.get(B)!;
		const process = vault.process;
		const blocked = waitForRewrite(r);
		const cloning = vi.spyOn(r.plugin.store, "clone");
		const repair = r.plugin.resolveDuplicate(B, SHARED, A);
		await vi.advanceTimersByTimeAsync(100);
		expect(blocked.rewrite).toHaveBeenCalledOnce();
		const id = String(cloning.mock.calls[0]![1]);
		const waiting = mark(r, B, "waiting", 30);
		const extra = order === "changed generation";
		const stale = extra || order === "changed record";
		let incoming = note;
		if (order === "competing ID") incoming = note.replace(SHARED, "peer-id");
		if (order === "future") incoming = note.replace("---\n", "---\nhandwriting-version: 999\n");
		let entered = 0;
		vault.process = async (file: unknown, change: (data: string) => string) => {
			entered++;
			if (entered === 1) {
				r.texts.set(B, incoming);
				if (order === "changed record") inlineInk.handleDelete(B);
				if (extra) mark(r, B, "second", 75);
			}
			return process(file, change);
		};
		if (order === "initial first") blocked.release();
		r.plugin.flushOnHide();
		await vi.advanceTimersByTimeAsync(2900);
		if (order !== "initial first") {
			expect(entered).toBeGreaterThan(0);
			const read = await new PageStore({ vault: { adapter: r.fake } } as never).load(id);
			expect(read!.data.strokes.filter(s => s.id === waiting.id)).toEqual([waiting]);
			expect(r.texts.get(B)).toBe(stale || incoming !== note ? incoming : note.replace(SHARED, id));
		}
		if (order === "late refusal") {
			blocked.reject();
			await expect(repair).rejects.toThrow("rewrite refused");
		} else {
			blocked.release();
			await repair;
		}
		await vi.advanceTimersByTimeAsync(100);
		expect(r.fake.files.get(originalFile)).toBe(original);
		if (incoming !== note || order === "changed record") {
			expect(r.texts.get(B)).toBe(incoming);
			expect(r.plugin.pageIds.owner(id)).toBeUndefined();
		} else {
			const cold = await coldCopy(r);
			expect(r.texts.get(B)).toBe(note.replace(SHARED, id));
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			expect(r.plugin.pageIds.owner(id)).toBe(B);
			expect(cold.id).toBe(id);
			await closeSession(r, "quit");
			expect((await coldCopy(r)).ids).toEqual(extra ? ["orig", "waiting", "second"] : ["orig", "waiting"]);
		}
		blocksUntouched(r, order);
	});

it("hiding during repair keeps the waiting stroke available before the rewrite returns", async () => {
	const r = rig([A, B]);
	r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(B);
	const rewrite = waitForRewrite(r);
	const repair = r.plugin.resolveDuplicate(B, SHARED, A);
	await vi.advanceTimersByTimeAsync(100);
	expect(rewrite.rewrite).toHaveBeenCalledOnce();
	const waiting = mark(r, B, "waiting", 30);
	r.plugin.flushOnHide();
	const boundary = await coldCopy(r);
	await vi.advanceTimersByTimeAsync(2900);
	const settled = await coldCopy(r);
	const destinations = Object.keys(settled.inventory).filter(id => settled.inventory[id]!.includes(waiting.id));
	expect(destinations).toHaveLength(1);
	const clone = destinations[0]!;
	expect(clone).not.toBe(SHARED);
	expect(settled.id).toBe(SHARED);
	expect(settled.ids).toEqual(["orig"]);
	expect(rewrite.rewrite.mock.calls.length).toBeGreaterThan(1);
	expect.soft(copySavePending(inlineInk)).toBe(true);
	const disk = new PageStore({ vault: { adapter: r.fake } } as never);
	const original = parsePage(r.fake.files.get(originalFile)!, SHARED).data;
	expect((await disk.load(clone))!.data.strokes).toEqual([...original.strokes, waiting]);
	rewrite.release();
	await repair;
	await pastEveryTimer();
	const after = await coldCopy(r);
	expect(after.id).toBe(clone);
	expect(after.ids).toEqual(["orig", waiting.id]);
	expect(after.page!.data.strokes[1]).toEqual(waiting);
	expect(after.inventory).toEqual(settled.inventory);
	blocksUntouched(r, "hide");
});

it.each(["refuse", "throw", "replace before callback", "replace during clone"])(
	"checks the saved stroke at the end of repair before any cleanup (%s)", async mode => {
		const r = rig([A, B]);
		const vault = r.plugin.app.vault;
		const lookup = vault.getFileByPath, first = lookup(B), owner = lookup(A);
		let current = first;
		vault.getFileByPath = (p: string) => p === B ? current : p === A ? owner : lookup(p);
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		const waiting = mark(r, B, "waiting", 30);
		const bytes = r.fake.files.get(originalFile)!;
		const notes = new Map(r.texts);
		const store: PageStore = r.plugin.store, clone = store.clone.bind(store);
		const removal = vi.spyOn(store, "remove");
		const copying = vi.spyOn(store, "clone").mockImplementation(async (from, to) => {
			const result = await clone(from, to);
			if (mode === "replace during clone" && from === SHARED) current = lookup(B);
			return result;
		});
		vault.process = async () => {
			if (mode === "throw") throw new Error("Refused");
			if (mode === "replace before callback") current = lookup(B);
			return r.texts.get(B);
		};
		const attempt = r.plugin.resolveDuplicate(B, SHARED, A);
		if (mode === "throw") await expect(attempt).rejects.toThrow("Refused");
		else await attempt;
		const target = copying.mock.calls[0]![1];
		expect.soft(removal).not.toHaveBeenCalled();
		const atEnd = await coldCopy(r);
		const files = Object.keys(atEnd.inventory).filter(key => atEnd.inventory[key]!.includes(waiting.id));
		expect(files).toHaveLength(1);
		expect(files[0]).not.toBe(SHARED);
		const disk = new PageStore({ vault: { adapter: r.fake } } as never);
		const saved = await disk.load(files[0]!);
		expect(saved!.data.strokes.filter(s => s.id === waiting.id)).toEqual([waiting]);
		if (mode.startsWith("replace")) expect(files[0]).not.toBe(target);
		else expect(files[0]).toBe(target);
		expect(r.texts).toEqual(notes);
		expect(r.fake.files.get(originalFile)).toBe(bytes);
		await closeSession(r, "quit");
		expect((await coldCopy(r)).inventory).toEqual(atEnd.inventory);
		blocksUntouched(r, mode);
	});

it.each(["clone exists", "clone throws", "slides clone exists", "slides clone unreadable", "newer format", "id line gone"])(
	"a stroke waiting on the copy is in one saved file when the repair ends (%s)", async mode => {
		const r = rig([A, B]);
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		if (mode === "newer format") r.texts.set(B, r.texts.get(B)!.replace("---\n", "---\nhandwriting-version: 999\n"));
		const waiting = mark(r, B, "waiting", 30);
		const bytes = r.fake.files.get(originalFile)!;
		const store: PageStore = r.plugin.store, clone = store.clone.bind(store);
		const removal = vi.spyOn(store, "remove");
		vi.spyOn(store, "clone").mockImplementation(async (from, to) => {
			const slides = from !== SHARED;
			if (mode === "clone exists" && !slides) return "exists";
			if (mode === "clone throws" && !slides) throw new Error("Clone refused");
			if (mode === "slides clone exists" && slides) return "exists";
			if (mode === "slides clone unreadable" && slides) return "unreadable";
			return clone(from, to);
		});
		if (mode === "id line gone") {
			const vault = r.plugin.app.vault, process = vault.process;
			vault.process = async (...args: unknown[]) => {
				r.texts.set(B, withoutId(r.texts.get(B)!));
				return process(...args);
			};
		}
		await r.plugin.resolveDuplicate(B, SHARED, A);
		expect.soft(removal, "a clone was removed before the stroke was saved").not.toHaveBeenCalled();
		const atEnd = await coldCopy(r);
		const files = Object.keys(atEnd.inventory).filter(key => atEnd.inventory[key]!.includes(waiting.id));
		expect(files, "saved files that hold the waiting stroke").toHaveLength(1);
		expect(files[0]).not.toBe(SHARED);
		const saved = await new PageStore({ vault: { adapter: r.fake } } as never).load(files[0]!);
		expect(saved!.data.strokes.filter(s => s.id === waiting.id)).toEqual([waiting]);
		expect(r.fake.files.get(originalFile)).toBe(bytes);
		expect(inlineInk.strokes(B)).toContainEqual(waiting);
		const kept = ".handwriting/" + files[0] + ".json", keptBytes = r.fake.files.get(kept);
		expect(keptBytes).toBeDefined();
		await closeSession(r, "quit");
		expect(r.fake.files.get(kept)).toBe(keptBytes);
		const after = (await coldCopy(r)).inventory;
		const holding = Object.keys(after).filter(key => after[key]!.includes(waiting.id));
		expect(holding).toContain(files[0]);
		expect(holding.length, "saved files that hold the stroke after the session ends: " + holding.join(", ")).toBeLessThanOrEqual(2);
		blocksUntouched(r, mode);
	});

it.each(["same file", "replacement", "throw after replacement"])(
	"keeps waiting ink on disk if the copy changes at the property write (%s)", async ending => {
		const r = rig([A, B]);
		const vault = r.plugin.app.vault;
		const lookup = vault.getFileByPath;
		const first = lookup(B), owner = lookup(A);
		let current = first;
		vault.getFileByPath = (path: string) => path === B ? current : path === A ? owner : lookup(path);
		r.plugin.pageIds.register(A, SHARED);
		await inlineInk.ensureLoaded(B);
		const before = new Map(r.texts);
		const original = r.fake.files.get(originalFile)!;
		const waiting = mark(r, B, "waiting", 30);
		const clone = vi.spyOn(r.plugin.store, "clone");
		const process = vault.process;
		let touched = false;
		vault.process = (file: typeof first, transform: (data: string) => string) =>
			process(file, (data: string) => {
				if (ending !== "same file") current = lookup(B);
				touched = true;
				if (ending === "throw after replacement") throw new Error("Write refused");
				return transform(data);
			});
		const attempt = r.plugin.resolveDuplicate(B, SHARED, A);
		if (ending === "throw after replacement") await expect(attempt).rejects.toThrow("Write refused");
		else await attempt;
		expect(touched).toBe(true);
		await pastEveryTimer();
		const copy = await coldCopy(r);
		const target = String(clone.mock.calls[0]![1]);
		expect(r.fake.files.get(originalFile)).toBe(original);
		if (ending === "same file") {
			expect(copy.id).toBe(target);
			expect(copy.ids).toEqual(["orig", "waiting"]);
		} else {
			expect(current).not.toBe(first);
			expect(r.texts).toEqual(before);
			expect(copy.ids).toEqual(["orig"]);
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			expect(copySavePending(inlineInk)).toBe(true);
			expect(r.onDisk(target)).toEqual(["orig"]);
		}
		const written = Object.entries(copy.inventory).filter(([, ids]) => ids.includes("waiting"));
		expect(written).toHaveLength(1);
		const disk = new PageStore({ vault: { adapter: r.fake } } as never);
		const found = await disk.load(written[0]![0]);
		expect(found!.data.strokes.filter(s => s.id === "waiting")).toEqual([waiting]);
		if (ending !== "same file") {
			expect(written[0]![0]).not.toBe(target);
			await closeSession(r, "quit");
			expect((await coldCopy(r)).inventory).toEqual(copy.inventory);
		}
		blocksUntouched(r, ending);
	});

function traceCopyCount() {
	const r = rig([A, B]);
	const p = r.plugin, store = p.store as PageStore, cache = p.app.metadataCache;
	p.pageIdWatchReady = false;
	p.settings.pageOwners[SHARED] = A;
	delete p.persistOwners;
	const unreadable = new Set<string>();
	const events: Array<{ step: string; owner: string | null; clue: string | null; detail: unknown }> = [];
	const record = (step: string, detail: unknown = null) => {
		events.push({ step, owner: p.pageIds.owner(SHARED) ?? null, clue: p.settings.pageOwners[SHARED] ?? null, detail });
	};
	const fileCache = cache.getFileCache, pathCache = cache.getCache;
	const read = (kind: string, path: string, value: { frontmatter?: Record<string, unknown> } | null) => {
		const result = unreadable.has(path) ? null : value;
		record(kind, { path, present: !!p.app.vault.getFileByPath(path), cache: !!result, id: result?.frontmatter?.["handwriting-page-id"] ?? null });
		return result;
	};
	cache.getFileCache = (file: { path: string }) => read("file", file.path, fileCache(file));
	cache.getCache = (path: string) => read("path", path, pathCache(path));
	const rebuild = p.pageIds.rebuild.bind(p.pageIds);
	p.pageIds.rebuild = (entries: Iterable<{ path: string; id: string }>) => {
		const input = [...entries];
		record("rebuild", structuredClone(input));
		const result = rebuild(input);
		record("rebuilt");
		return result;
	};
	p.pageIds.onChange(() => record("listener"));
	const persist = p.persistOwners.bind(p);
	p.persistOwners = () => {
		record("persist before");
		persist();
		record("persist after");
	};
	const disk = () => parsePage(r.fake.files.get(originalFile)!, SHARED).data;
	const ink = (page: ReturnType<typeof disk> | null) => page && ({
		ids: page.strokes.map(s => s.id), groups: structuredClone(page.attachments ?? []),
	});
	const snapshot = (step: string) => record(step, { disk: ink(disk()), queue: ink(store.latestUnlanded(SHARED)) });
	const schedule = store.schedule.bind(store), saveNow = store.saveNow.bind(store);
	vi.spyOn(store, "schedule").mockImplementation((id, page, writer) => {
		record("schedule", { id, ...ink(page) });
		schedule(id, page, writer);
	});
	vi.spyOn(store, "saveNow").mockImplementation((id, page, writer) => {
		record("saveNow", { id, ...ink(page) });
		return saveNow(id, page, writer);
	});
	let resolve!: () => void, changed!: (file: { path: string }) => void;
	p.app.workspace.layoutReady = true;
	p.registerEvent = p.app.vault.on = () => {};
	cache.on = (name: string, callback: () => void) => {
		if (name === "resolved") resolve = callback;
		if (name === "changed") changed = callback;
	};
	const start = () => {
		snapshot("before count");
		p.onloadPageIdWatch();
		if (!p.pageIdWatchReady) resolve();
		snapshot("after count");
		expect(p.pageIdWatchReady).toBe(true);
	};
	const change = (path: string) => changed(p.app.vault.getFileByPath(path));
	const addNewer = () => {
		const page = disk();
		const newer = { ...page.strokes[0]!, id: "newer", color: "#007722" };
		page.strokes.push(newer);
		r.fake.externalWrite(originalFile, serializePage(page));
		snapshot("newer saved");
		return page.strokes;
	};
	return { r, p, unreadable, events, record, snapshot, start, change, addNewer };
}

for (const end of ends) {
	it.each(["first draw", "held draw"])(`${end} keeps an unreadable owner's ink through the count (%s)`, async state => {
		const { r, unreadable, events, snapshot, start, addNewer } = traceCopyCount();
		await inlineInk.ensureLoaded(B);
		snapshot("B loaded");
		let waiting: InkStroke;
		if (state === "held draw") {
			waiting = mark(r, B, "waiting", 30);
			snapshot("held draw");
		}
		const prior = addNewer();
		unreadable.add(A);
		start();
		if (state === "first draw") waiting = mark(r, B, "waiting", 30);
		snapshot("before timers");
		await pastEveryTimer();
		snapshot("after timers");
		const beforeClose = events.slice();
		const disk = r.onDisk(SHARED);
		await closeSession(r, end);
		snapshot("closed");
		const a = await coldCopy(r, A), b = await coldCopy(r);
		expect.soft(beforeClose.filter(e => e.owner === B).map(e => e.step)).toEqual([]);
		expect.soft(beforeClose.filter(e => e.clue !== A).map(e => e.step)).toEqual([]);
		expect.soft(beforeClose.filter(e => e.step === "schedule" || e.step === "saveNow")).toEqual([]);
		expect.soft(disk).toEqual(["orig", "newer"]);
		for (const note of [a, b]) {
			expect.soft(note.id).toBe(SHARED);
			expect.soft(note.ids).toEqual(["orig", "newer", "waiting"]);
			for (const stroke of [...prior, waiting!]) {
				expect.soft(note.page?.data.strokes.find(s => s.id === stroke.id)).toMatchObject({ color: stroke.color, points: stroke.points });
			}
		}
		blocksUntouched(r, end);
	});
}

function traceLaterOwner() {
	const trace = traceCopyCount();
	const { p, record, snapshot } = trace;
	const register = p.pageIds.register.bind(p.pageIds);
	p.pageIds.register = (path: string, id: string, minted = false) => {
		record("register", { path, id, minted });
		const result = register(path, id, minted);
		record("registered", { path, id, ...result });
		return result;
	};
	const repair = p.resolveDuplicate.bind(p);
	p.resolveDuplicate = async (path: string, id: string, owner: string) => {
		record("repair", { path, id, owner });
		await repair(path, id, owner);
		snapshot("repair returned");
	};
	const countHeldWrites = () => trace.events.filter(e =>
		(e.step === "schedule" || e.step === "saveNow") &&
		(e.detail as { ids: string[] }).ids.includes("waiting")).length;
	return { ...trace, countHeldWrites };
}

for (const end of ends) {
	it.each(["B metadata", "B claim", "other persist", "A reread", "both missed then B metadata", "both missed then B claim", "both missed then first draw"])(
		`${end} keeps a missing owner unresolved across a later event (%s)`, async state => {
			const { r, p, events, unreadable, snapshot, start, change, addNewer, countHeldWrites } = traceLaterOwner();
			await inlineInk.ensureLoaded(B);
			snapshot("B loaded");
			const first = state.endsWith("first draw");
			if (!first) mark(r, B, "waiting", 30);
			addNewer();
			unreadable.add(A);
			if (state.startsWith("both missed")) unreadable.add(B);
			start();
			unreadable.delete(B);
			snapshot("before event");
			if (state.endsWith("metadata")) {
				change(B);
				snapshot("after first B event");
				change(B);
			} else if (state.endsWith("claim")) {
				const result = await p.claimNotePageId(B, "unused-id");
				snapshot("claim returned");
				expect(result.pageId).toBe(SHARED);
			} else if (state === "other persist") {
				r.texts.set(C, r.texts.get(A)!.replace(SHARED, "unrelated-id"));
				change(C);
			} else if (state === "A reread") {
				unreadable.delete(A);
				change(A);
			} else mark(r, B, "waiting", 30);
			snapshot("before timers");
			await pastEveryTimer();
			snapshot("after timers");
			const disk = r.onDisk(SHARED), writes = countHeldWrites();
			const unresolved = events.slice(0, state === "A reread" ? events.findIndex(e => e.step === "before event") + 1 : events.length);
			const holder = p.pageIds.owner(SHARED);
			await closeSession(r, end);
			snapshot("closed");
			const a = await coldCopy(r, A);
			snapshot("A reopened");
			const b = await coldCopy(r);
			expect.soft(unresolved.filter(e => e.owner === B || e.clue !== A).map(e => e.step)).toEqual([]);
			expect.soft(unresolved.filter(e => e.step === "schedule" || e.step === "saveNow")).toEqual([]);
			expect.soft(disk).toEqual(["orig", "newer"]);
			expect.soft(a.id).toBe(SHARED);
			if (state === "A reread") {
				expect.soft(holder).toBe(A);
				expect.soft(a.ids).toEqual(["orig", "newer"]);
				expect.soft(b.id).not.toBe(SHARED);
				expect.soft(b.ids.filter(id => id === "waiting")).toHaveLength(1);
			} else {
				expect.soft(writes).toBe(0);
				expect.soft(b.id).toBe(SHARED);
				expect.soft(a.ids).toEqual(["orig", "newer", "waiting"]);
				expect.soft(b.ids).toEqual(["orig", "newer", "waiting"]);
			}
			blocksUntouched(r, end);
		});

	it.each(["copy missed", "both readable", "A changed"])(`${end} resolves the count with positive owner evidence (%s)`, async state => {
		const { r, p, events, unreadable, snapshot, start, change, addNewer, countHeldWrites } = traceLaterOwner();
		if (state === "A changed") addNewer();
		await inlineInk.ensureLoaded(B);
		snapshot("B loaded");
		mark(r, B, "waiting", 30);
		if (state !== "A changed") addNewer();
		if (state === "copy missed") unreadable.add(B);
		if (state === "A changed") r.texts.set(A, r.texts.get(A)!.replace(SHARED, "different-id"));
		start();
		if (state === "A changed") change(B);
		snapshot("before timers");
		await pastEveryTimer();
		snapshot("after timers");
		const holder = p.pageIds.owner(SHARED), disk = r.onDisk(SHARED), writes = countHeldWrites();
		await closeSession(r, end);
		snapshot("closed");
		const a = await coldCopy(r, A);
		snapshot("A reopened");
		const b = await coldCopy(r);
		expect(holder).toBe(state === "A changed" ? B : A);
		expect(b.ids.filter(id => id === "waiting")).toHaveLength(1);
		if (state === "A changed") {
			expect(a.id).toBe("different-id");
			expect(b.id).toBe(SHARED);
			expect(writes).toBe(1);
			expect(countHeldWrites()).toBe(1);
			expect(disk).toEqual(["orig", "newer", "waiting"]);
			expect(b.ids).toEqual(disk);
		} else {
			expect(disk).toEqual(["orig", "newer"]);
			expect(a.id).toBe(SHARED);
			if (state === "copy missed") {
				expect(writes).toBe(0);
				expect(countHeldWrites()).toBe(1);
				expect(a.ids).toEqual(["orig", "newer", "waiting"]);
				expect(b.ids).toEqual(a.ids);
			} else {
				expect(b.id).not.toBe(SHARED);
				expect(a.ids).toEqual(disk);
			}
		}
		blocksUntouched(r, end);
	});
}

for (const end of ends) {
	for (const enumeration of ["AB", "BA"]) {
		for (const opened of ["AB", "BA"]) {
			it.each(["AB", "BA"])(`${end} keeps acceptance order after a vanished name (listed ${enumeration}, opened ${opened}, drawn %s)`, async drawn => {
				const paths = (order: string) => order === "AB" ? [A, B] : [B, A];
				const r = rig(paths(enumeration));
				const p = r.plugin, store = p.store as PageStore;
				p.pageIdWatchReady = false;
				p.settings.pageOwners[SHARED] = "Earlier.md";
				expect(p.app.vault.getFileByPath("Earlier.md")).toBeNull();
				expect(p.app.vault.getMarkdownFiles().map((f: { path: string }) => f.path)).toEqual(paths(enumeration));
				const initial = parsePage(r.fake.files.get(originalFile)!, SHARED).data;
				expect(initial.attachments ?? []).toEqual([]);
				const hands: Array<{ phase: string; ids: string[]; groups: unknown }> = [];
				let phase = "load";
				const schedule = store.schedule.bind(store);
				vi.spyOn(store, "schedule").mockImplementation((id, page, writer) => {
					if (id === SHARED) hands.push({
						phase, ids: page.strokes.map(s => s.id), groups: structuredClone(page.attachments ?? []),
					});
					schedule(id, page, writer);
				});
				for (const path of paths(opened)) {
					await inlineInk.ensureLoaded(path);
					expect(p.notePageId(path)).toBe(SHARED);
					expect(inlineInk.pageIdOf(path)).toBe(SHARED);
				}
				const doc = r.texts.get(A)!, at = doc.indexOf("Body");
				const group = {
					v: 1 as const, id: "owner-group", strokeIds: ["orig", "owner"], target: targetAt(doc, at, at + 4, "range"),
					ref: { x: 0, y: 10 }, layout: { width: 672, font: 19 }, probe: { id: "orig", x: 5, y: 10 },
					shown: { dx: 3, dy: 7 },
				};
				const accepted = [...initial.strokes];
				for (const path of paths(drawn)) {
					phase = path === A ? "A draws" : "B draws";
					accepted.push(structuredClone(path === A ? mark(r, A, "owner", 30) : mark(r, B, "waiting", 60)));
					if (path === A) {
						phase = "A attaches";
						inlineInk.setAttachments(A, [structuredClone(group)], true);
					}
				}
				const queued = structuredClone(store.latestUnlanded(SHARED));
				const early = hands.slice();
				phase = end;
				await closeSession(r, end);
				const a = await coldCopy(r, A), b = await coldCopy(r);
				expect.soft(early, "neither carrier has proven ownership").toEqual([]);
				for (const [path, note] of [[A, a], [B, b]] as const) {
					expect.soft(note.id, path).toBe(SHARED);
					expect.soft(note.page?.damaged, path).toBeFalsy();
					expect.soft(note.ids, path).toEqual(accepted.map(s => s.id));
					for (const stroke of accepted) {
						expect.soft(note.page?.data.strokes.find(s => s.id === stroke.id)?.points, path).toEqual(stroke.points);
					}
					const groups = note.page?.data.attachments ?? [];
					const own = groups.find(g => "strokeIds" in g && g.strokeIds.includes("owner"));
					expect.soft(groups, path).toHaveLength(1);
					expect.soft(own, path).toEqual({
						...group, id: expect.stringMatching(/.+/), strokeIds: ["owner"], probe: { id: "owner", x: 35, y: 10 },
					});
					if (own) expect.soft(own.id, path).not.toBe(group.id);
				}
				blocksUntouched(r, end);
			});
		}
	}
}

import { closeCopySaves, copySavePending, resumeCopySaves } from "../inline/InlineInkStorePersist";

for (const end of ends) {
	it.each(["same ID", "different ID", "different ID then resume"])(
		`${end} resumes once on complete readings after both were skipped (%s)`, async state => {
			const { r, p, events, unreadable, snapshot, start, change, addNewer, countHeldWrites } = traceLaterOwner();
			await inlineInk.ensureLoaded(B);
			snapshot("B loaded");
			const waiting = mark(r, B, "waiting", 30);
			addNewer();
			unreadable.add(A);
			unreadable.add(B);
			start();
			const early = countHeldWrites();
			const same = state === "same ID";
			if (!same) r.texts.set(A, r.texts.get(A)!.replace(SHARED, "different-id"));
			unreadable.clear();
			expect(p.notePageId(A)).toBe(same ? SHARED : "different-id");
			expect(p.notePageId(B)).toBe(SHARED);
			change(A);
			snapshot("positive A");
			await pastEveryTimer();
			snapshot("after A timers");
			const afterA = countHeldWrites();
			change(B);
			await pastEveryTimer();
			snapshot("after B timers");
			const afterB = countHeldWrites();
			if (state === "different ID then resume") {
				expect(p.pageIds.owner(SHARED)).toBe(B);
				resumeCopySaves(inlineInk);
				snapshot("explicit resume");
				await pastEveryTimer();
				snapshot("resume settled");
			}
			change(A);
			change(B);
			await pastEveryTimer();
			snapshot("after repeat");
			const repeated = countHeldWrites(), disk = r.onDisk(SHARED);
			await closeSession(r, end);
			snapshot("closed");
			const a = await coldCopy(r, A);
			snapshot("A reopened");
			const b = await coldCopy(r);
			expect.soft(early).toBe(0);
			expect.soft(afterA, "both current ids are readable at A's event").toBe(1);
			expect.soft(afterB).toBe(1);
			expect.soft(repeated).toBe(1);
			expect.soft(countHeldWrites()).toBe(1);
			expect.soft(p.pageIds.owner(SHARED)).toBe(same ? A : B);
			expect.soft(b.ids.filter(id => id === waiting.id)).toHaveLength(1);
			expect.soft(b.page?.data.strokes.find(s => s.id === waiting.id)?.points).toEqual(waiting.points);
			if (same) {
				expect.soft(a.id).toBe(SHARED);
				expect.soft(a.ids).toEqual(["orig", "newer"]);
				expect.soft(b.id).not.toBe(SHARED);
			} else {
				expect.soft(a.id).toBe("different-id");
				expect.soft(b.id).toBe(SHARED);
				expect.soft(disk).toEqual(["orig", "newer", "waiting"]);
				expect.soft(b.ids).toEqual(["orig", "newer", "waiting"]);
			}
			blocksUntouched(r, end);
		});
}
