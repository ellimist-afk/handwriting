import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSvgCopyMarker } from "../ink/SvgExport";
import { contentStamp, PageStore } from "../persistence/PageStore";
import { setEraserWholeStrokes } from "../inline/InkOverlayToolState";
import { BlockSvgWriter, type BlockSvgHost } from "./BlockSvgWriter";
import {
	blockFile, blockId, dark, blue, doc, line, liveFile, mount, namesIn, note, owner, pageOf, picture, pictureOf, rigAfter, rigBefore,
	type Device, type Files, type Mounted,
} from "./blockDirectWriteRig.test.util";

vi.mock("obsidian", async (original) => (await import("./blockDirectWriteDialog.test.util")).rigObsidian(original as never));

beforeEach(rigBefore);
afterEach(() => {
	setEraserWholeStrokes(true);
	rigAfter();
});

const first = blockFile([line("X", 75, 24, dark), line("Y", 405, 72, blue)]);
const erased = blockFile([line("Y", 405, 72, blue)]);

type Kept = Device & { values: Map<string, string> };

function newDevice(): Kept {
	const values = new Map<string, string>();
	return {
		values,
		load: (key) => (values.has(key) ? (JSON.parse(values.get(key)!) as unknown) : null),
		save: (key, value) => void (value === null ? values.delete(key) : values.set(key, JSON.stringify(value))),
	};
}

const settled = (): Promise<unknown> => vi.advanceTimersByTimeAsync(15_000);

const withPicture = async (): Promise<Files> => new Map([[note, doc], [liveFile, first], [picture, await pictureOf(first)]]);

async function opened(device: Device): Promise<Mounted> {
	const run = await mount(await withPicture(), 1, device);
	await run.settle();
	expect(run.disk.files.get(picture), "the picture is the live file's as opened").toBe(await pictureOf(first));
	return run;
}

function eraseX(run: Mounted): void {
	setEraserWholeStrokes(true);
	expect(run.ed.eraser([[105, 25]]).lift(), "the eraser took X").toBe(true);
}

async function pluginOff(run: Mounted): Promise<void> {
	const flushed = run.store.flush();
	run.plugin.blockPictures!.dispose();
	await flushed;
	await vi.advanceTimersByTimeAsync(3000);
	run.close();
}

async function quit(run: Mounted, device: Kept): Promise<Files> {
	Object.assign(run.plugin.pdfStore, { parkedInk: () => false, settle: async () => true });
	Object.assign(run.plugin, { flushSettings: async () => undefined });
	const tasks: Array<() => Promise<unknown>> = [];
	run.plugin.flushOnQuit({ add: (task: () => Promise<unknown>) => tasks.push(task) } as never);
	expect(tasks.length, "the queued block page holds the window").toBeGreaterThan(0);
	let atClose: Files | null = null;
	let kept = new Map<string, string>();
	void Promise.all(tasks.map((task) => task())).then(() => {
		atClose = new Map(run.disk.files);
		kept = new Map(device.values);
	});
	for (let i = 0; i < 5000 && atClose === null; i++) await vi.advanceTimersByTimeAsync(1);
	expect(atClose, "the quit tasks settle").not.toBeNull();
	run.close();
	await settled();
	device.values.clear();
	for (const [key, value] of kept) device.values.set(key, value);
	return atClose!;
}

async function closedOwing(device: Kept, files: Files): Promise<Files> {
	const run = await mount(files, 0, device);
	run.store.schedule(blockId, pageOf(erased));
	const left = await quit(run, device);
	expect(namesIn(left.get(liveFile)!), "the page landed without X").toEqual(["Y"]);
	return left;
}

async function nextStart(files: Files, device: Device): Promise<{ run: Mounted; reads: () => number }> {
	const load = vi.spyOn(PageStore.prototype, "load");
	const run = await mount(new Map(files), 0, device);
	return { run, reads: () => load.mock.calls.filter((c) => c[0] === blockId).length };
}

describe("a block's picture after an erase and a plugin off or a quit", () => {
	it("erase X, plugin off inside the save wait: the page lands without X, and so does the picture", async () => {
		const run = await opened(newDevice());
		eraseX(run);
		await vi.advanceTimersByTimeAsync(200);
		await pluginOff(run);
		const live = run.disk.files.get(liveFile)!;
		expect(namesIn(live), "the erase is saved: X is not in the block's page").toEqual(["Y"]);
		const svg = run.disk.files.get(picture)!;
		expect.soft(svg === (await pictureOf(first)), "the picture is still the one with X in it").toBe(false);
		expect(readSvgCopyMarker(svg)?.stamp, "the picture is the live file's (the page without X)").toBe(contentStamp(live));
	});

	it("then on again, the note not opened in Live Preview: the picture Reading view, an embed and an export show is without X", async () => {
		const device = newDevice();
		const run = await opened(device);
		eraseX(run);
		await vi.advanceTimersByTimeAsync(200);
		await pluginOff(run);
		const { run: again } = await nextStart(run.disk.files, device);
		await settled();
		const live = again.disk.files.get(liveFile)!;
		expect(namesIn(live)).toEqual(["Y"]);
		expect(readSvgCopyMarker(again.disk.files.get(picture)!)?.stamp).toBe(contentStamp(live));
	});

	it("erase X, Obsidian closed inside the save wait: the next start writes the picture without X", async () => {
		const device = newDevice();
		const run = await opened(device);
		eraseX(run);
		await vi.advanceTimersByTimeAsync(200);
		const left = await quit(run, device);
		expect(namesIn(left.get(liveFile)!), "the quit saved the erase").toEqual(["Y"]);
		const { run: again } = await nextStart(left, device);
		await settled();
		expect(again.disk.files.get(picture)).toBe(await pictureOf(again.disk.files.get(liveFile)!));
		expect(device.values.size, "nothing is owed any more").toBe(0);
	});

	it("control: erase X, the save and picture land, then plugin off: the picture is the page without X", async () => {
		const run = await opened(newDevice());
		eraseX(run);
		await run.settle();
		await pluginOff(run);
		const live = run.disk.files.get(liveFile)!;
		expect(namesIn(live)).toEqual(["Y"]);
		expect(run.disk.files.get(picture)).toBe(await pictureOf(live));
	});
});

describe("the start after it", () => {
	it("control: with nothing owed, no block page is read and no picture is written", async () => {
		const files = await withPicture();
		const { run, reads } = await nextStart(files, newDevice());
		await settled();
		expect(reads()).toBe(0);
		expect(run.slow.started, "pictures written").toBe(0);
		expect(run.disk.files).toEqual(files);
	});

	it("a picture that already matches its page is not written again, and is owed no more", async () => {
		const device = newDevice();
		const files = await closedOwing(device, await withPicture());
		files.set(picture, await pictureOf(files.get(liveFile)!));
		const { run, reads } = await nextStart(files, device);
		await settled();
		expect(reads(), "the owed page is read once").toBe(1);
		expect(run.slow.started, "pictures written").toBe(0);
		expect(run.disk.files).toEqual(files);
		expect(device.values.size).toBe(0);
	});

	it("a new block closed before its first picture gets it", async () => {
		const device = newDevice();
		const plain = doc.replace("![[" + picture + "]]", "");
		const files = await closedOwing(device, new Map([[note, plain]]));
		expect(files.has(picture), "no picture yet").toBe(false);
		const { run } = await nextStart(files, device);
		await settled();
		expect(run.disk.files.get(picture)).toBe(await pictureOf(files.get(liveFile)!));
	});

	it("a block read before the page ids are known is not read again, and its picture is written once they are", async () => {
		const device = newDevice();
		const files = await closedOwing(device, await withPicture());
		device.idsKnown = false;
		const { run, reads } = await nextStart(files, device);
		await run.store.load(blockId, { reloadRead: true });
		await vi.advanceTimersByTimeAsync(2000);
		expect(run.disk.files.get(picture), "not written while no note is known to hold the block").toBe(files.get(picture));
		run.plugin.pageIds.register(note, owner);
		run.plugin.pageIdWatchReady = true;
		await settled();
		expect(reads(), "only the open's own read").toBe(1);
		expect(run.disk.files.get(picture)).toBe(await pictureOf(files.get(liveFile)!));
	});

	it("a block deleted since stays in the trash and gets no picture", async () => {
		const device = newDevice();
		const files = await closedOwing(device, await withPicture());
		const between = await mount(files, 0, newDevice());
		await between.store.remove(blockId);
		between.disk.files.delete(picture);
		const gone = new Map(between.disk.files);
		between.close();
		expect([...gone.keys()].some((p) => p.includes("trash") && p.includes(blockId)), "the page is in the trash").toBe(true);
		const { run } = await nextStart(gone, device);
		await settled();
		expect(run.disk.files).toEqual(gone);
		expect(device.values.size).toBe(0);
	});

	it("a picture the note embeds but no file holds is looked for a bounded time, and stays owed", async () => {
		const device = newDevice();
		const files = await closedOwing(device, await withPicture());
		files.delete(picture);
		const { run } = await nextStart(files, device);
		await settled();
		expect(run.pictureWaiting(), "no look is left waiting").toBe(false);
		expect(vi.getTimerCount()).toBe(0);
		expect(device.values.size, "the next start looks again").toBe(1);
	});

	it("an unloaded copy that could not write its picture leaves it owed, whatever the copy started since found", async () => {
		const device = newDevice();
		const host: BlockSvgHost = {
			noteForId: (_id, source) => source,
			svgEmbedsOf: () => [],
			hasQueuedWrite: () => true,
			landedPage: () => null,
			exists: async () => false,
			read: async () => "",
			stat: async () => null,
			create: async () => undefined,
			modify: async () => undefined,
		};
		const old = new BlockSvgWriter(host);
		await old.keepOwed(device, () => true, async () => null);
		void old.saved(blockId, note);
		old.dispose();
		expect(device.values.size).toBe(1);
		device.values.clear();
		await settled();
		expect(device.values.size).toBe(1);
		expect(vi.getTimerCount(), "the unloaded copy has stopped").toBe(0);
	});
});
