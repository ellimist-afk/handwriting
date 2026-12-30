import { transformSync } from "esbuild";
import { TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import onloadSource from "../PluginOnload.ts?raw";
import { draws, hostOn } from "../blocks/blockCopyHost.test.util";
import { A, B, BLOCK_1, BLOCK_2, SHARED, pastEveryTimer, setUpRig, tearDownRig } from "../blocks/blockDuplicateMoveRig.test.util";
import { applyImageChange } from "../images/NoteImageStore";
import { splitStrokeByCircle } from "../ink/Eraser";
import { RECYCLE_GRACE_MS } from "../ink/RecycleOnDelete";
import { newStrokeId } from "../ink/Stroke";
import { targetAt } from "../inline/InkAttachments";
import { inlineInk } from "../inline/InkOverlay";
import { inlineReloadBindings } from "../inline/InkOverlayRegistry";
import { mountOverlay } from "../inline/mountRig.test.util";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { emptyPage, type PageData, parsePage, serializePage } from "../model/PageData";
import { copySaveHold } from "./PageIdentity";

const C = "Original 2.md";
const PAGE = `.handwriting/${SHARED}.json`;
const PICTURE = "the picture's bytes";
const unload: (() => void)[] = [];
beforeEach(() => {
	setUpRig();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	for (const stop of unload.splice(0)) stop();
	inlineInk.handleDelete(C);
	tearDownRig();
});

type Built = ReturnType<typeof hostOn> & {
	rename: (from: string, to: string) => void;
	remove: (path: string) => Promise<void>;
};

function notes(paths: string[]): Built {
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
	r.plugin.pageIds.register(A, SHARED);
	const orig = parsePage(r.fake.files.get(PAGE)!, SHARED).data.strokes[0]!;
	const page: PageData = { ...emptyPage(SHARED), surface: "inline", strokes: [orig, { ...orig, id: "second" }] };
	page.images = [{ id: "pic", x: 10, y: 10, width: 20, height: 20, z: 0 }] as PageData["images"];
	const at = orig.points[0]!;
	page.attachments = [{ v: 1, id: "on-a-word", strokeIds: ["orig"], target: targetAt("Body", 0, 4, "range"), ref: { x: 0, y: 0 }, layout: { width: 800, font: 16 }, probe: { id: "orig", x: at.x, y: at.y } }];
	r.fake.externalWrite(PAGE, serializePage(page));
	r.fake.externalWrite(`.handwriting/${SHARED}+pic.hwi`, PICTURE);
	const disk = r.fake as unknown as { files: Map<string, string>; mtimes: Map<string, number>; clock: number } & Record<string, unknown>;
	disk.appendBinary = async (p: string, b: ArrayBuffer) => {
		disk.files.set(p, (disk.files.get(p) ?? "") + String.fromCharCode(...new Uint8Array(b)));
		disk.mtimes.set(p, ++disk.clock);
	};
	disk.readBinary = async (p: string) => {
		const text = disk.files.get(p);
		if (text === undefined) throw new Error(`ENOENT ${p}`);
		return Uint8Array.from(text, (c) => c.charCodeAt(0)).buffer;
	};
	return {
		...built,
		rename: (from, to) => {
			const f = file(from)!;
			r.texts.set(to, r.texts.get(from)!);
			r.texts.delete(from);
			kept.delete(from);
			kept.set(to, Object.assign(f, { path: to, name: to, basename: to.slice(0, -3) }));
			for (const index of [inlineInk, r.plugin.pageIds]) index.handleRename(from, to);
		},
		remove: async (path) => {
			const old = file(path);
			r.texts.delete(path);
			kept.delete(path);
			await r.plugin.onFileDeleted(old);
			inlineInk.handleDelete(path);
		},
	};
}

async function copied(): Promise<Built> {
	const b = notes([A, B]);
	await inlineInk.ensureLoaded(A);
	b.r.plugin.checkPageIdentity(B);
	return b;
}

async function startAgain({ r }: Built): Promise<Built> {
	vi.clearAllTimers();
	for (const p of [A, B]) inlineInk.handleDelete(p);
	const again = notes([A, B]);
	Object.assign(again.r.fake, { files: new Map(r.fake.files), mtimes: new Map(r.fake.mtimes) });
	for (const p of [A, B]) again.r.texts.set(p, r.texts.get(p)!);
	again.r.plugin.settings.pageOwners = r.plugin.pageIds.snapshot();
	again.r.plugin.buildPageIdIndex();
	await pastEveryTimer();
	return again;
}

const idOf = ({ r }: Built, path: string): string => parseMarkdownPage(r.texts.get(path)!).pageId!;
const onDisk = ({ r }: Built, id: string): string[] => parsePage(r.fake.files.get(`.handwriting/${id}.json`)!, id).data.strokes.map((s) => s.id);
const shown = (path: string): string[] => inlineInk.strokes(path).map((s) => s.id);
const pages = ({ r }: Built): string[] => [...r.fake.files.keys()].filter((p) => /^\.handwriting\/[^/]+\.json$/.test(p) && !p.includes(".block")).sort();
const draw = (path: string, id: string): void => inlineInk.commitGesture(path, [{ ...inlineInk.strokes(path)[0]!, id }]);

function hasPage(b: Built, before: string, path = B): void {
	const id = idOf(b, path);
	expect(id, "the copy has an id of its own").not.toBe(SHARED);
	const text = b.r.fake.files.get(`.handwriting/${id}.json`);
	expect(text, "the copy has a page").toBeDefined();
	expect.soft({ ...parsePage(text!, id).data, pageId: SHARED }, "the copy's page").toEqual(parsePage(before, SHARED).data);
	if (parsePage(before, SHARED).data.images.length) expect.soft(b.r.fake.files.get(`.handwriting/${id}+pic.hwi`), "its own picture file").toBe(PICTURE);
}

async function erasePart(): Promise<void> {
	const [out] = inlineInk.takeLive(A, ["orig"]);
	const [from, to] = [out!.stroke.points[0]!, out!.stroke.points.at(-1)!];
	const pieces = splitStrokeByCircle(out!.stroke, (from.x + to.x) / 2, (from.y + to.y) / 2, 2, newStrokeId);
	expect(pieces, "precondition: two ends are left").toHaveLength(2);
	inlineInk.reinsertLive(A, [{ index: out!.index, pieces, parent: "orig" }]);
	await vi.advanceTimersByTimeAsync(400);
	inlineInk.save(A);
}

async function deleteAllInk(b: Built): Promise<void> {
	const pane = mountOverlay(A);
	try {
		await b.r.plugin.deleteAllInk({ path: A, file: b.r.plugin.app.vault.getFileByPath(A) });
	} finally {
		pane.destroy();
	}
	expect(shown(A), "precondition: the original's ink is deleted").toEqual([]);
}

function takePictureOut(): void {
	expect(applyImageChange(inlineInk.record(A), { before: [...inlineInk.images(A)], after: [] }), "precondition: the picture is taken out").toBe(true);
	inlineInk.save(A);
}

const TAKEN: [string, (b: Built) => void | Promise<void>][] = [
	["one stroke erased", () => void inlineInk.applyRemove(A, ["orig"])],
	["part of a stroke erased", erasePart],
	["Delete all ink", deleteAllInk],
	["a picture taken out", takePictureOut],
];

describe("ink is taken out of the original while a copy nobody opened waits", () => {
	it.each(TAKEN.flatMap(([what, change]) => (["open before the copy", "first opened after it"] as const).map((when) => [what, when, change] as const)))("%s, the original %s: the copy has the ink as it stood, the original the change", async (_what, when, change) => {
		const b = notes([A, B]);
		const before = b.r.fake.files.get(PAGE)!;
		if (when === "open before the copy") await inlineInk.ensureLoaded(A);
		b.r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(1000);
		if (when === "first opened after it") await inlineInk.ensureLoaded(A);
		await vi.advanceTimersByTimeAsync(1000);
		await change(b);
		const left = { strokes: shown(A), images: inlineInk.images(A).map((i) => i.id) };
		await pastEveryTimer();
		hasPage(b, before);
		const page = parsePage(b.r.fake.files.get(PAGE)!, SHARED).data;
		expect({ strokes: page.strokes.map((s) => s.id), images: page.images.map((i) => i.id) }, "the original's page").toEqual(left);
		expect(b.r.fake.files.get(PAGE), "the original's page has changed").not.toBe(before);
	});

	it.each(TAKEN)("%s at two seconds, the copy opened at three: it shows and keeps the ink as it stood", async (_what, change) => {
		const b = await copied();
		const before = b.r.fake.files.get(PAGE)!;
		await vi.advanceTimersByTimeAsync(2000);
		await change(b);
		await vi.advanceTimersByTimeAsync(1000);
		await inlineInk.ensureLoaded(B);
		expect.soft(shown(B), "the copy as shown").toEqual(["orig", "second"]);
		expect.soft(inlineInk.images(B).map((i) => i.id), "its picture as shown").toEqual(["pic"]);
		draw(B, "on-copy");
		await pastEveryTimer();
		expect.soft(onDisk(b, idOf(b, B)), "the copy's page, drawn on").toEqual(["orig", "second", "on-copy"]);
		expect(onDisk(b, SHARED), "the original's page").toEqual(shown(A));
		expect(b.r.fake.files.get(PAGE), "the original's page has changed").not.toBe(before);
	});

	it("a stroke erased, then one erased on the copy too: each note lacks its own alone", async () => {
		const b = await copied();
		await vi.advanceTimersByTimeAsync(2000);
		inlineInk.applyRemove(A, ["orig"]);
		await vi.advanceTimersByTimeAsync(1000);
		await inlineInk.ensureLoaded(B);
		inlineInk.applyRemove(B, ["second"]);
		await pastEveryTimer();
		expect.soft(onDisk(b, idOf(b, B)), "the copy's page").toEqual(["orig"]);
		expect(onDisk(b, SHARED), "the original's page").toEqual(["second"]);
	});

	it.each(["hidden", "quit"] as const)("Delete all ink, the app %s at once, and started again: the copy has the ink as it stood", async (how) => {
		const b = await copied();
		const before = b.r.fake.files.get(PAGE)!;
		await vi.advanceTimersByTimeAsync(2000);
		await deleteAllInk(b);
		if (how === "hidden") b.r.plugin.flushOnHide();
		else {
			const tasks: (() => Promise<void>)[] = [];
			b.r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
			void Promise.all(tasks.map((task) => task()));
		}
		await vi.advanceTimersByTimeAsync(2900);
		const again = await startAgain(b);
		hasPage(again, before);
		await inlineInk.ensureLoaded(A);
		expect(shown(A), "the original as shown").toEqual([]);
	});

	it("the copy made, then its id line reads the original's id again: it is made once more, from the page of that time", async () => {
		const b = await copied();
		await vi.advanceTimersByTimeAsync(2000);
		inlineInk.applyRemove(A, ["orig"]);
		await pastEveryTimer();
		const first = idOf(b, B);
		b.r.texts.set(B, b.r.texts.get(B)!.replace(first, SHARED));
		b.r.plugin.checkPageIdentity(B);
		await pastEveryTimer();
		const second = idOf(b, B);
		expect([SHARED, first], "a third id").not.toContain(second);
		expect(onDisk(b, first), "the first copy's page stays").toEqual(["orig", "second"]);
		expect(onDisk(b, second), "the copy's page").toEqual(["second"]);
	});

	it("two copies wait when one stroke is erased: both have the ink as it stood", async () => {
		const b = await copied();
		const before = b.r.fake.files.get(PAGE)!;
		b.r.texts.set(C, b.r.texts.get(A)!);
		b.r.plugin.checkPageIdentity(C);
		await vi.advanceTimersByTimeAsync(2000);
		inlineInk.applyRemove(A, ["orig"]);
		await pastEveryTimer();
		hasPage(b, before);
		hasPage(b, before, C);
		expect(idOf(b, B), "each has its own id").not.toBe(idOf(b, C));
		expect(onDisk(b, SHARED), "the original's page").toEqual(["second"]);
	});

	it("two copies of two moments: each has the ink of its own", async () => {
		const b = await copied();
		const first = b.r.fake.files.get(PAGE)!;
		await vi.advanceTimersByTimeAsync(2000);
		inlineInk.applyRemove(A, ["orig"]);
		await vi.advanceTimersByTimeAsync(2000);
		b.r.texts.set(C, b.r.texts.get(A)!);
		const then = b.r.fake.files.get(PAGE)!;
		b.r.plugin.checkPageIdentity(C);
		await vi.advanceTimersByTimeAsync(2000);
		inlineInk.applyRemove(A, ["second"]);
		await pastEveryTimer();
		hasPage(b, first);
		hasPage(b, then, C);
		expect(onDisk(b, SHARED), "the original's page").toEqual([]);
	});

	it("a stroke erased, then the original deleted: the copy has the ink as it stood", async () => {
		const b = await copied();
		const before = b.r.fake.files.get(PAGE)!;
		await vi.advanceTimersByTimeAsync(2000);
		inlineInk.applyRemove(A, ["orig"]);
		await vi.advanceTimersByTimeAsync(2000);
		await b.remove(A);
		await pastEveryTimer();
		hasPage(b, before);
	});

	it.each(["after the ten seconds", "a second later"] as const)("a stroke erased, and put back by Undo %s: it is once on each note", async (when) => {
		const b = await copied();
		const before = b.r.fake.files.get(PAGE)!;
		await vi.advanceTimersByTimeAsync(2000);
		const [erased] = inlineInk.applyRemove(A, ["orig"]);
		await vi.advanceTimersByTimeAsync(when === "a second later" ? 1000 : RECYCLE_GRACE_MS);
		inlineInk.applyAdd(A, [erased!.stroke], [erased!.index]);
		await pastEveryTimer();
		hasPage(b, before);
		expect(onDisk(b, SHARED), "the original's page").toEqual(["orig", "second"]);
	});

	it("the original renamed in the app, then erased on: the copy has the ink as it stood", async () => {
		const b = await copied();
		const before = b.r.fake.files.get(PAGE)!;
		await vi.advanceTimersByTimeAsync(1000);
		b.rename(A, C);
		await vi.advanceTimersByTimeAsync(1000);
		inlineInk.applyRemove(C, ["orig"]);
		await pastEveryTimer();
		hasPage(b, before);
		expect(idOf(b, C), "the original keeps its id").toBe(SHARED);
		expect(onDisk(b, SHARED), "the original's page").toEqual(["second"]);
	});
});

describe("nothing is taken out of the original: the wait goes on as it did", () => {
	const KEPT: [string, (b: Built) => void | Promise<void>][] = [
		["a stroke drawn", () => draw(A, "later")],
		["a stroke moved", () => { inlineInk.moveStrokes(A, ["orig"], 5, 5); inlineInk.save(A); }],
		["a stroke recoloured", () => { inlineInk.recolourStrokes(A, ["orig"], ["#ff0000"]); inlineInk.save(A); }],
		["a picture moved", () => {
			const [pic] = inlineInk.images(A);
			applyImageChange(inlineInk.record(A), { before: [pic!], after: [{ ...pic!, x: 40 }] });
			inlineInk.save(A);
		}],
		["a removal of no stroke", () => void inlineInk.applyRemove(A, [])],
		["a stroke erased on another note", async (b) => {
			b.r.texts.set(C, b.r.texts.get(A)!.replace(SHARED, "another-id"));
			b.r.plugin.pageIds.register(C, "another-id");
			await inlineInk.ensureLoaded(C);
			inlineInk.commitGesture(C, [{ ...inlineInk.strokes(A)[0]!, id: "elsewhere" }]);
			await vi.advanceTimersByTimeAsync(1000);
			inlineInk.applyRemove(C, ["elsewhere"]);
		}],
	];

	it.each(KEPT)("%s, then the old name goes inside the ten seconds: the new name is the note, with the change, and nothing is cloned", async (_what, change) => {
		const b = await copied();
		await vi.advanceTimersByTimeAsync(2000);
		await change(b);
		await vi.advanceTimersByTimeAsync(2000);
		const page = b.r.fake.files.get(PAGE)!;
		const others = pages(b).filter((p) => p !== PAGE);
		expect(idOf(b, B), "it still waits").toBe(SHARED);
		await b.remove(A);
		await pastEveryTimer();
		expect(idOf(b, B), "the renamed note keeps its id").toBe(SHARED);
		expect(b.r.fake.files.get(PAGE), "the note's page is as it was left").toBe(page);
		expect(draws(b.r, b.host, B), "it draws its blocks").toEqual([BLOCK_1, BLOCK_2]);
		expect(pages(b).filter((p) => p !== PAGE), "no clone was made").toEqual(others);
	});

	it("a stroke drawn on the old name, whose delete comes after the ten seconds: the new name has the stroke", async () => {
		const b = await copied();
		await vi.advanceTimersByTimeAsync(2000);
		draw(A, "last-on-old");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS);
		await b.remove(A);
		await pastEveryTimer();
		await inlineInk.ensureLoaded(B);
		expect(shown(B)).toEqual(["orig", "second", "last-on-old"]);
		expect(onDisk(b, idOf(b, B))).toEqual(["orig", "second", "last-on-old"]);
	});

	it("nobody has the original open: nothing of it is read while the copy waits, and the copy gets its ink at the end", async () => {
		const b = notes([A, B]);
		const before = b.r.fake.files.get(PAGE)!;
		const read = vi.spyOn(b.r.fake, "read");
		b.r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS - 500);
		expect(read, "no page is read").not.toHaveBeenCalled();
		await pastEveryTimer();
		hasPage(b, before);
	});

	it.each(["is not there", "is half written"] as const)("the original's ink file %s when the copy comes in, and whole again after: the copy gets it whole", async (how) => {
		const b = notes([A, B]);
		const whole = b.r.fake.files.get(PAGE)!;
		if (how === "is not there") b.r.fake.files.delete(PAGE);
		else b.r.fake.externalWrite(PAGE, whole.slice(0, whole.length / 2));
		b.r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(3000);
		b.r.fake.externalWrite(PAGE, whole);
		await pastEveryTimer();
		hasPage(b, whole);
		expect(b.r.fake.files.get(PAGE), "the original's page").toBe(whole);
	});
});

function attachRealHost({ r }: Built): void {
	const start = "\t\tinlineInk.attachHost({", end = "\n\t\t});";
	const source = onloadSource.replace(/\r\n/g, "\n"), at = source.indexOf(start);
	expect(source.split(start), "precondition: the plugin attaches its host once").toHaveLength(2);
	const code = transformSync(source.slice(at, source.indexOf(end, at) + end.length), { loader: "ts", target: "es2022" }).code;
	const attach = new Function("inlineInk", "blockNotice", "copySaveHold", "inlineReloadBindings", code) as (this: unknown, ...parts: unknown[]) => void;
	attach.call(r.plugin, inlineInk, () => undefined, copySaveHold, inlineReloadBindings);
}

describe("through the host the plugin attaches", () => {
	it.each(TAKEN)("%s: the copy has the ink as it stood", async (_what, change) => {
		const b = notes([A, B]);
		attachRealHost(b);
		const before = b.r.fake.files.get(PAGE)!;
		await inlineInk.ensureLoaded(A);
		b.r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(2000);
		await change(b);
		await pastEveryTimer();
		hasPage(b, before);
		expect(onDisk(b, SHARED), "the original's page").toEqual(shown(A));
	});

	it("a stroke another device erased comes in on the original: the wait goes on, and the old name's delete makes a renamed note", async () => {
		const b = notes([A, B]);
		attachRealHost(b);
		await inlineInk.ensureLoaded(A);
		b.r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(2000);
		const page = parsePage(b.r.fake.files.get(PAGE)!, SHARED).data;
		b.r.fake.externalWrite(PAGE, serializePage({ ...page, strokes: page.strokes.slice(1) }));
		expect((await inlineInk.adoptExternal(A, () => true)).outcome, "precondition: the other device's page is taken").toBe("adopted");
		expect(shown(A), "precondition: the stroke is gone from the original").toEqual(["second"]);
		await vi.advanceTimersByTimeAsync(2000);
		expect(idOf(b, B), "the copy still waits").toBe(SHARED);
		await b.remove(A);
		await pastEveryTimer();
		expect(idOf(b, B), "the renamed note keeps its id").toBe(SHARED);
		expect(onDisk(b, SHARED)).toEqual(["second"]);
	});
});
