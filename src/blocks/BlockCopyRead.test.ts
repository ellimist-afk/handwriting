import { expect, it, vi } from "vitest";
import type { HandwritingPlugin } from "../main";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { PageStore, contentStamp } from "../persistence/PageStore";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import { emptyCopySvg, readSvgCopyMarker, strokePathData } from "../ink/SvgExport";
import { PageIdIndex } from "../model/PageIdIndex";

const note = "Case9.md", svg = "Case9.block1.svg", copySvg = "Case9.block100001.svg";
const noteId = "11111111-2222-3333-4444-555555555555";
const original = noteId + ".block1", copy = noteId + ".block100001";
const dir = ".handwriting", key = (id: string) => dir + "/" + id + ".json";

function revision(two: boolean) {
	const page = emptyPage(original);
	page.surface = "block";
	page.blockBox = { width: 600, height: 72 };
	page.unknownTop.caseNine = two ? "F2" : "F1";
	const mark = (id: string, color: string, x: number) => ({
		...strokeFrom(id, [{ x, y: 20 }, { x: x + 60, y: 30 }]), color,
	});
	page.strokes = [mark("old-blue", "#0000ff", 40)];
	if (two) page.strokes.push(mark("incoming-green", "#008000", 180));
	return serializePage(page);
}

it.each(["copied", "picture refused", "page refused"])("keeps incoming ink on the original when copying a block (%s)", async arm => {
	const pinned = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(((into: Uint32Array) => {
		into[0] = 1;
		return into;
	}) as never);
	vi.resetModules();
	const { TFile } = await import("obsidian");
	const { BlockPages } = await import("./BlockEmbedExtension");
	const { BlockSvgWriter } = await import("./BlockSvgWriter");
	const { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves } = await import("./BlockSvgWiring");
	const { liveBlockPage, setBlockSaves } = await import("./BlockInkSession");
	const { BlockPenContact } = await import("./BlockPenContact");
	vi.stubGlobal("window", globalThis);
	const disk = new FakeAdapter();
	const held = gate(), resume = gate(), disposers: Array<() => void> = [];
	const first = revision(false), second = revision(true);
	const [blue, green] = parsePage(second, original).data.strokes;
	const conflicts: string[] = [];
	const reported: Array<{ id: string; path: string }> = [];
	let picturesDenied = 0, writesDenied = 0;
	try {
		disk.refuseRenameOntoFile = true;
		disk.dirs.add(dir);
		Object.assign(disk, { list: async () => ({ files: [...disk.files.keys()].filter(p => p.startsWith(dir + "/")), folders: [] }) });
		const parent = { children: [{ name: svg }] };
		const file = Object.assign(new TFile(), { path: note, name: note, basename: "Case9", extension: "md", parent });
		const image = (path: string) => Object.assign(new TFile(), { path, name: path, basename: path.slice(0, -4), extension: "svg", parent });
		const find = (p: string) => p === note ? file : p.endsWith(".svg") && disk.files.has(p) ? image(p) : null;
		const app = {
			vault: {
				cachedRead: async () => "---\nhandwriting-page-id: " + noteId + "\n---\n![[" + svg + "]]",
				adapter: disk, getAbstractFileByPath: find, getFileByPath: find, getMarkdownFiles: () => [file],
				create: async (path: string, text: string) => {
					if (arm === "picture refused" && path === copySvg) {
						picturesDenied++;
						throw new Error("Picture creation refused");
					}
					if (disk.files.has(path)) throw new Error("File already exists");
					await disk.write(path, text);
					const result = image(path);
					parent.children.push(result);
					return result;
				},
				modify: async (f: { path: string }, text: string) => {
					if (!disk.files.has(f.path)) throw new Error("Missing picture");
					await disk.write(f.path, text);
				},
			},
			workspace: { getLeavesOfType: () => [] },
			metadataCache: {
				getFirstLinkpathDest: find, resolvedLinks: {}, getFileCache: () => ({ embeds: [{ link: svg }] }),
				fileToLinktext: (f: { path: string }) => f.path,
			},
		};
		const store = new PageStore(app as never, dir);
		store.onConflict = (id, path) => { reported.push({ id, path }); if (id === original) conflicts.push(path); };
		const pageIds = new PageIdIndex();
		pageIds.register(note, noteId);
		const plugin = {
			app, store, register: (dispose: () => void) => disposers.push(dispose), notePageId: () => noteId,
			pageIds, pageIdWatchReady: true, settings: { pageOwners: { [noteId]: note } },
		} as unknown as HandwritingPlugin;
		const asked = new Map();
		const writer = new BlockSvgWriter(blockSvgHost(plugin, asked));
		writeBlockPicturesOnSaves(store, writer, asked);
		plugin.blockPictures = writer;
		disposers.push(() => writer.dispose());
		setBlockSaves(writer.savesFor);
		const host = blockEmbedHost(plugin), pages = new BlockPages(host);
		const exists = disk.exists.bind(disk), write = disk.write.bind(disk);
		const carrier = store.carrierFor(key(original));
		let paused = false;
		disk.exists = async path => {
			if (path === carrier && !paused && store.knownHash.get(original) === contentStamp(first)) {
				paused = true;
				held.release();
				await resume.promise;
			}
			return exists(path);
		};
		disk.write = async (path, bytes) => {
			if (arm === "page refused" && bytes.includes(copy) && bytes.includes("incoming-green") && !path.endsWith(".svg")) {
				writesDenied++;
				throw new Error("Populated copy refused");
			}
			await write(path, bytes);
		};
		disk.externalWrite(svg, emptyCopySvg({ pageId: original, stamp: contentStamp(first) }));
		disk.externalWrite(key(original), first);
		const widget = pages.load(original, contentStamp(first));
		await Promise.race([held.promise, widget.then(() => { throw new Error("Read completed before the hold"); })]);
		expect(liveBlockPage(original)).toBeUndefined();
		disk.externalWrite(key(original), second);
		const result = await host.keep!.came(note, () => ({ link: svg, others: [svg], noteId }), {});
		await writer.idle();
		const known = store.knownHash.get(original);
		expect(disk.files.get(key(original))).toBe(second);
		resume.release();
		expect(await widget).toBe(true);
		expect(liveBlockPage(original)?.strokes).toEqual([blue]);
		const hit = {
			pageId: original, sourcePath: note,
			wrap: { isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 72, right: 600, bottom: 72 }) },
			layout: () => ({ rowPx: 24, cap: 1000, reach: 1000, cam: { x: 0, y: 0, zoom: 1 } }),
			pen: { page: () => liveBlockPage(original)!, fontZoom: () => 1, dpr: () => 1, wet: () => null,
				span: () => ({ cap: 1000, reach: 1000 }), cap: () => 1000 },
		};
		const sample = (x: number, timestamp: number) => ({ x, y: 42, pressure: 0.5, timestamp, tiltX: 0, tiltY: 0 });
		const contact = BlockPenContact.start(hit as never, sample(340, 10), { pointerType: "pen", clientX: 340, clientY: 42 }, 1, false);
		expect(contact).toBeTruthy();
		contact!.move([sample(355, 20), sample(370, 30), sample(385, 40), sample(400, 50)]);
		const picture = writer.outcomeOf(original);
		const local = contact!.lift();
		if (local?.type !== "add") throw new Error("No local stroke at lift");
		expect(local.strokes).toHaveLength(1);
		expect(await store.flushPage(original)).toBe(true);
		await store.flush();
		const outcome = await picture;
		expect.soft(outcome.kind).toBe("written");
		await writer.idle();
		expect(store.hasQueuedWrite(original)).toBe(false);
		const snapshot = [...disk.files];
		const fresh = new PageStore(app as never, dir);
		const reopened = await fresh.load(original), duplicate = await fresh.load(copy);
		expect(reopened?.damaged).toBeFalsy();
		const saved = reopened!.data;
		const originalGreen = saved.strokes.some(s => s.id === green!.id) ||
			conflicts.some(path => disk.files.get(path) === second);
		const copyGreen = !!duplicate?.data.strokes.some(s => s.id === green!.id);
		const linked = result.kind === "copied" && result.pageId === copy && result.svgPath === copySvg && copyGreen;
		expect.soft([...disk.files]).toEqual(snapshot);
		expect.soft(duplicate?.damaged).toBeFalsy();
		if (disk.files.has(copySvg)) expect.soft(readSvgCopyMarker(disk.files.get(copySvg)!)?.stamp).toBe(fresh.knownHash.get(copy));
		for (const s of saved.strokes) expect.soft(disk.files.get(svg)).toContain(strokePathData(s));
		expect(picturesDenied > 0).toBe(arm === "picture refused");
		expect(writesDenied > 0).toBe(arm === "page refused");
		expect.soft(saved.strokes.filter(s => s.id !== green!.id)).toEqual(
			parsePage(serializePage({ ...saved, strokes: [blue!, ...local.strokes] }), original).data.strokes);
		expect.soft(readSvgCopyMarker(disk.files.get(svg)!)?.stamp).toBe(fresh.knownHash.get(original));
		expect.soft(disk.files.get(svg)).toContain(strokePathData(blue!));
		if (arm === "picture refused") {
			expect.soft(copyGreen).toBe(true);
			expect.soft(duplicate?.data.strokes).toEqual([blue, green]);
			expect.soft(duplicate?.data.unknownTop).toEqual(parsePage(second, original).data.unknownTop);
		}
		if (arm === "copied") {
			expect.soft(linked).toBe(true);
			expect.soft(duplicate?.data.strokes).toEqual([blue, green]);
			expect.soft(readSvgCopyMarker(disk.files.get(copySvg)!)?.stamp).toBe(fresh.knownHash.get(copy));
			expect.soft(disk.files.get(copySvg)).toContain(strokePathData(green!));
		}
		expect.soft(originalGreen || copyGreen, "Incoming stroke in a saved page or conflict").toBe(true);
		expect.soft(originalGreen, "Original still recoverable without the duplicate").toBe(true);
	} finally {
		resume.release();
		setBlockSaves(null);
		for (const dispose of disposers.reverse()) dispose();
		vi.unstubAllGlobals();
		pinned.mockRestore();
	}
});
