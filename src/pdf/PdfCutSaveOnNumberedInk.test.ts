// A save cut off on a PDF's ink file, then the PDF opened with another ink file of the same bytes beside it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(_message: string) {}
	},
}));

import HandwritingPlugin from "../main";
import { Notice, TFile } from "obsidian";
import pluginSettingsSource from "../settings/PluginSettings.ts?raw";
import { contentStamp, PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { SYNCED_INK_FOLDER } from "../persistence/InkFolder";
import { PdfInkStore } from "./PdfInkStore";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const PDF = "Scan.pdf";
const COPY = "Scan copy.pdf";
const GONE = "Old scan.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n" + "z".repeat(4000) + "\n%%EOF\n");

function stroke(id: string, x: number): InkStroke {
	return {
		id,
		page: 1,
		tool: "pen",
		color: "#111111",
		width: 2,
		createdAt: 0,
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x, y: 10, width: 10, height: 10 },
	};
}

function page(id: string, paths: string[], ids: string[]): PageData {
	const p = emptyPage(id);
	p.surface = "pdf";
	p.coordSpace = "page-css@1";
	p.pdfPaths = paths;
	p.strokes = ids.map((s, i) => stroke(s, 10 + 50 * i));
	return p;
}

// A background flush's carrier for the page, built on the bytes the cut save moved aside.
function carrier(p: PageData): string {
	const base = contentStamp(serializePage(page(p.pageId, p.pdfPaths ?? [], ["own1"])));
	return `{"flushBase":${JSON.stringify(base)},"flushInFlight":[],"page":${serializePage(p)}}`;
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

interface HarnessOptions {
	/** A folder that is there and whose listing rejects every time. */
	rejectList?: string;
	/** Run once, when a listing first names `name`, before that listing is answered. */
	afterList?: { name: string; run: (adapter: FakeAdapter) => Promise<void> };
}

function harness(inVault: string[], opts: HarnessOptions = {}) {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	if (opts.rejectList) adapter.dirs.add(opts.rejectList);
	let after = opts.afterList;
	adapter.list = async (folder: string) => {
		if (folder === opts.rejectList) throw Object.assign(new Error(`EBUSY ${folder}`), { code: "EBUSY" });
		const files = [...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/"));
		if (after && files.includes(after.name)) {
			const run = after.run;
			after = undefined;
			await run(adapter);
		}
		return { files, folders: [] };
	};
	const store = new PageStore({ vault: { adapter } } as never);
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id) => store.load(id),
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const leaves: { view: { containerEl: HTMLElement; file: { path: string } } }[] = [];
	const app = {
		vault: {
			adapter,
			readBinary: async () => BYTES.slice().buffer,
			getFileByPath: (p: string) => (inVault.includes(p) ? { path: p } : null),
		},
		workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) },
	};
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, { app, store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map() });

	// A pane opens the PDF through the real resolvePdfId.
	async function open(path = PDF) {
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, unmount() {}, forgetHistory() {}, idle: true };
		leaves.push({ view: { containerEl: root, file: { path } } });
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		await plugin.resolvePdfId({ view: { file: { path } } }, root, controller);
		return plugin.pdfIds.get(root) as string;
	}
	const live = (id: string) => `.handwriting/${id}.json`;
	const inkFiles = () => [...adapter.files.keys()].filter((p) => p.startsWith(".handwriting/")).sort();
	return { adapter, pdfStore, open, live, inkFiles };
}

// The family id of BYTES, as an open on an empty vault hands it out.
async function familyOfBytes(): Promise<string> {
	return harness([PDF]).open();
}

interface Row {
	row: string;
	inVault: string[];
	cutId: (family: string) => string;
	beside: (family: string) => PageData[];
}

const ROWS: Row[] = [
	{ row: "row 1, the plain id has no file", inVault: [PDF], cutId: (f) => `${f}-2`, beside: () => [] },
	{ row: "row 2, the plain id's file is another PDF's", inVault: [PDF, COPY], cutId: (f) => `${f}-2`, beside: (f) => [page(f, [COPY], ["copy1"])] },
	{ row: "row 3, the plain id cut while -2 claims a gone file", inVault: [PDF], cutId: (f) => f, beside: (f) => [page(`${f}-2`, [GONE], ["gone1"])] },
];

const SHAPES = ["tmp", "flush"] as const;

describe("AUDIT2-F9: a save cut off on a PDF's ink file, then the PDF opened", () => {
	for (const r of ROWS) {
		for (const shape of SHAPES) {
			it(`AUDIT2-F9 ${r.row}, .json.${shape} alone: the PDF shows its ink`, async () => {
				const family = await familyOfBytes();
				expect(family, "precondition: the family id has no instance number").not.toMatch(/-\d+$/);
				const h = harness(r.inVault);
				for (const p of r.beside(family)) h.adapter.externalWrite(h.live(p.pageId), serializePage(p));
				const own = page(r.cutId(family), [PDF], ["own1", "own2"]);
				const cut = `${h.live(own.pageId)}.${shape}`;
				h.adapter.externalWrite(cut, shape === "tmp" ? serializePage(own) : carrier(own));
				expect(h.adapter.files.has(h.live(own.pageId)), "precondition: the cut id has no live file").toBe(false);
				const before = h.inkFiles();

				const id = await h.open();
				const shown = h.pdfStore.strokes(id).map((s) => s.id);
				const named = (s: string) => s.replace(family, "<plain>");
				console.log(`[AUDIT2-F9] ${r.row}, ${shape}: ink files before [${before.map(named).join(", ")}]; opened on ${named(id)}; shows [${shown.join(", ")}]; ink files after [${h.inkFiles().map(named).join(", ")}]`);
				expect(shown, `${r.row}, ${shape}: the PDF shows its ink`).toEqual(["own1", "own2"]);
			});
		}
	}
});

const COPY2 = "Scan copy 2.pdf";
const GONE1 = "Gone1.pdf";
const inkPath = (id: string) => `.handwriting/${id}.json`;
const cutText = (p: PageData, shape: (typeof SHAPES)[number]) => (shape === "tmp" ? serializePage(p) : carrier(p));

describe("AUDIT2-F9 fix: where the open ends, and what it leaves as today", () => {
	const strokesIn = (h: ReturnType<typeof harness>, path: string) =>
		(JSON.parse(h.adapter.files.get(path) ?? "{}") as { strokes?: { id: string }[] }).strokes?.map((s) => s.id);

	for (const shape of SHAPES) {
		it(`AUDIT2-F9 ends row 1, ${shape}: live under -2, the plain id gets no file`, async () => {
			const family = await familyOfBytes();
			const two = `${family}-2`;
			const h = harness([PDF]);
			h.adapter.externalWrite(`${inkPath(two)}.${shape}`, cutText(page(two, [PDF], ["own1", "own2"]), shape));
			const id = await h.open();
			expect(id, "opened on -2").toBe(two);
			expect(h.pdfStore.strokes(id).map((s) => s.id), "shows the cut save's strokes").toEqual(["own1", "own2"]);
			expect(h.inkFiles(), "ink files after: -2 live, nothing else").toEqual([inkPath(two)]);
			expect(strokesIn(h, inkPath(two)), "-2's file holds them").toEqual(["own1", "own2"]);
		});

		it(`AUDIT2-F9 ends row 3, ${shape}: live under the plain id, -2 not taken and byte-same`, async () => {
			const family = await familyOfBytes();
			const two = `${family}-2`;
			const h = harness([PDF]);
			const twoText = serializePage(page(two, [GONE], ["gone1"]));
			h.adapter.externalWrite(inkPath(two), twoText);
			h.adapter.externalWrite(`${inkPath(family)}.${shape}`, cutText(page(family, [PDF], ["own1", "own2"]), shape));
			const id = await h.open();
			expect(id, "opened on the plain id").toBe(family);
			expect(h.pdfStore.strokes(id).map((s) => s.id), "shows its own strokes").toEqual(["own1", "own2"]);
			expect(h.adapter.files.get(inkPath(two)), "-2's file byte-same").toBe(twoText);
			expect(h.inkFiles(), "ink files after").toEqual([inkPath(family), inkPath(two)].sort());
			expect(strokesIn(h, inkPath(family)), "the plain id's file holds them").toEqual(["own1", "own2"]);
		});

		it(`AUDIT2-F9 F2, ${shape}: a third copy opens blank on -3, not on another PDF's cut save`, async () => {
			const family = await familyOfBytes();
			const two = `${family}-2`;
			const h = harness([PDF, COPY, COPY2]);
			h.adapter.externalWrite(inkPath(family), serializePage(page(family, [PDF], ["a1"])));
			const cutPath = `${inkPath(two)}.${shape}`;
			const cutBody = cutText(page(two, [COPY], ["b1", "b2"]), shape);
			h.adapter.externalWrite(cutPath, cutBody);
			const id = await h.open(COPY2);
			expect(id, "opened on -3").toBe(`${family}-3`);
			expect(h.pdfStore.strokes(id).map((s) => s.id), "blank").toEqual([]);
			expect(h.adapter.files.get(cutPath), "the other PDF's cut save byte-same").toBe(cutBody);
			expect(h.adapter.files.has(inkPath(two)), "no -2 file").toBe(false);
		});

		it(`AUDIT2-F9 bound 6, ${shape}: a cut save read for the choice and not chosen is left as it is`, async () => {
			const family = await familyOfBytes();
			const two = `${family}-2`;
			const h = harness([PDF, COPY]);
			h.adapter.externalWrite(inkPath(family), serializePage(page(family, [PDF], ["p1"])));
			const cutPath = `${inkPath(two)}.${shape}`;
			const cutBody = cutText(page(two, [COPY], ["c1"]), shape);
			h.adapter.externalWrite(cutPath, cutBody);
			const id = await h.open();
			expect(id, "opened on the plain id").toBe(family);
			expect(h.pdfStore.strokes(id).map((s) => s.id), "shows its own strokes").toEqual(["p1"]);
			expect(h.adapter.files.get(cutPath), "the cut save byte-same").toBe(cutBody);
			expect(h.adapter.files.has(inkPath(two)), "no -2 file").toBe(false);
		});

		it(`AUDIT2-F9 bound 7, ${shape}: a second ink folder that will not list leaves the open as today`, async () => {
			const family = await familyOfBytes();
			const two = `${family}-2`;
			const h = harness([PDF], { rejectList: SYNCED_INK_FOLDER });
			const cutPath = `${inkPath(two)}.${shape}`;
			const cutBody = cutText(page(two, [PDF], ["own1", "own2"]), shape);
			h.adapter.externalWrite(cutPath, cutBody);
			const id = await h.open();
			expect(id, "opened on the plain id").toBe(family);
			expect(h.pdfStore.strokes(id).map((s) => s.id), "blank").toEqual([]);
			expect(h.adapter.files.get(cutPath), "the cut save byte-same").toBe(cutBody);
			expect(h.adapter.files.has(inkPath(two)), "no -2 file").toBe(false);
		});
	}

	const BOUND5: { name: string; shape: (typeof SHAPES)[number]; body: (family: string) => string }[] = [
		{ name: "a .tmp cut short", shape: "tmp", body: (f) => serializePage(page(`${f}-2`, [PDF], ["own1"])).slice(0, 40) },
		{ name: "a whole .tmp of another id", shape: "tmp", body: (f) => serializePage(page(`${f}-3`, [PDF], ["x1"])) },
		{ name: "a carrier of another id", shape: "flush", body: (f) => carrier(page(`${f}-3`, [PDF], ["x1"])) },
		{
			name: "a carrier with no flushBase",
			shape: "flush",
			body: (f) => `{"flushInFlight":[],"page":${serializePage(page(`${f}-2`, [PDF], ["own1"]))}}`,
		},
	];
	for (const b of BOUND5) {
		it(`AUDIT2-F9 bound 5, ${b.name}: counts for nothing, the open as today, the file untouched`, async () => {
			const family = await familyOfBytes();
			const h = harness([PDF]);
			const cutPath = `${inkPath(`${family}-2`)}.${b.shape}`;
			const cutBody = b.body(family);
			h.adapter.externalWrite(cutPath, cutBody);
			const id = await h.open();
			expect(id, "opened on the plain id").toBe(family);
			expect(h.pdfStore.strokes(id).map((s) => s.id), "blank").toEqual([]);
			expect(h.adapter.files.get(cutPath), "the cut file byte-same").toBe(cutBody);
			expect(h.inkFiles(), "ink files after: the cut file only").toEqual([cutPath]);
		});
	}

	it("AUDIT2-F9 F3: a cut save that goes live between the listing and the read still counts", async () => {
		const family = await familyOfBytes();
		const two = `${family}-2`;
		const tmp = `${inkPath(two)}.tmp`;
		const h = harness([PDF], { afterList: { name: tmp, run: (a) => a.rename(tmp, inkPath(two)) } });
		h.adapter.externalWrite(tmp, serializePage(page(two, [PDF], ["own1", "own2"])));
		const id = await h.open();
		expect(id, "opened on -2").toBe(two);
		expect(h.pdfStore.strokes(id).map((s) => s.id), "shows its strokes").toEqual(["own1", "own2"]);
	});

	it("AUDIT2-F9 F4: a whole .tmp with a carrier the load puts back over it counts with the carrier's claims", async () => {
		const family = await familyOfBytes();
		const two = `${family}-2`;
		const h = harness([PDF]);
		h.adapter.externalWrite(inkPath(family), serializePage(page(family, [GONE1], ["g1"])));
		const tmpText = serializePage(page(two, [GONE], ["t1"]));
		h.adapter.externalWrite(`${inkPath(two)}.tmp`, tmpText);
		h.adapter.externalWrite(
			`${inkPath(two)}.flush`,
			`{"flushBase":null,"flushInFlight":[${JSON.stringify(contentStamp(tmpText))}],"page":${serializePage(page(two, [PDF], ["t1", "c1"]))}}`
		);
		const id = await h.open();
		expect(id, "opened on -2").toBe(two);
		expect(h.pdfStore.strokes(id).map((s) => s.id), "shows the carrier's strokes").toEqual(["t1", "c1"]);
	});
});

// The production PDF host, run on a session whose vault adds and deletes files through the plugin's own handlers.
const settingsSource = pluginSettingsSource.replace(/\r\n/g, "\n");
const hostAt = settingsSource.indexOf("\t\tthis.pdfStore.attachHost({");
const installPdfHost = new Function("Notice", settingsSource.slice(hostAt, settingsSource.indexOf("\n\t\t});", hostAt) + "\n\t\t});".length));

function waitSession() {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	adapter.list = async (folder: string) => ({
		files: [...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	const files = new Set<string>();
	const store = new PageStore({ vault: { adapter } } as never);
	const pdfStore = new PdfInkStore();
	const vaultOn = new Map<string, ((...a: unknown[]) => unknown)[]>();
	const app = {
		vault: {
			adapter,
			getFiles: () => [...files].map((path) => ({ path, extension: "pdf" })),
			readBinary: async () => BYTES.slice().buffer,
			getFileByPath: (p: string) => (files.has(p) ? { path: p, extension: "pdf" } : null),
			on: (name: string, handler: (...a: unknown[]) => unknown) => {
				vaultOn.set(name, [...(vaultOn.get(name) ?? []), handler]);
				return {};
			},
		},
		workspace: { layoutReady: true },
		loadLocalStorage: () => null,
		saveLocalStorage: () => {},
	};
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, { app, store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(), registerEvent: () => {}, register: () => {} });
	installPdfHost.call(plugin, Notice);
	plugin.onloadVaultEvents();
	const asFile = (path: string) => Object.assign(new TFile(), { path, extension: "pdf", name: path.split("/").pop(), basename: path.replace(/\.[^.]+$/, "") });
	async function open(path: string) {
		const root = { isConnected: true } as unknown as HTMLElement;
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, { refresh() {}, refreshStrip() {}, idle: true });
		await plugin.resolvePdfId({ view: { file: { path } } }, root, plugin.pdfInk.get(root));
		return { root, id: plugin.pdfIds.get(root) as string };
	}
	function close(root: HTMLElement) {
		(root as unknown as { isConnected: boolean }).isConnected = false;
		plugin.pdfInk.delete(root);
		plugin.pdfIds.delete(root);
		plugin.pdfFiles.delete(root);
	}
	async function deleteFile(path: string) {
		files.delete(path);
		await plugin.onFileDeleted(asFile(path));
	}
	async function createFile(path: string) {
		files.add(path);
		for (const handler of vaultOn.get("create") ?? []) await handler(asFile(path));
	}
	return { adapter, files, store, pdfStore, open, close, deleteFile, createFile };
}

describe("AUDIT2-F9 bound 10: a cut save is no waiting claim", () => {
	// A and B inked, both deleted, Two/A.pdf and Two/B.pdf created inside the grace, then Two/A.pdf opened.
	async function openInWait(cutSave: boolean) {
		const s = waitSession();
		const ids: string[] = [];
		for (const [i, p] of ["One/A.pdf", "One/B.pdf"].entries()) {
			s.files.add(p);
			const o = await s.open(p);
			s.pdfStore.replaceAll(o.id, [stroke(`ink-${i}`, 10 + 10 * i)]);
			await s.store.flush();
			s.close(o.root);
			ids.push(o.id);
		}
		const cutId = `${ids[0]}-3`;
		if (cutSave) s.adapter.externalWrite(`${inkPath(cutId)}.tmp`, serializePage(page(cutId, ["One/A.pdf"], ["cut1"])));
		vi.useFakeTimers();
		try {
			await s.deleteFile("One/A.pdf");
			await s.deleteFile("One/B.pdf");
			await s.createFile("Two/A.pdf");
			await s.createFile("Two/B.pdf");
			const waiting = s.pdfStore.waitingDeletions().size;
			const o = await s.open("Two/A.pdf");
			const held = [...s.pdfStore.heldPaths()].map(([d, p]) => `${d} -> ${[...p].sort().join(", ")}`);
			return { ids, cutId, waiting, id: o.id, shows: s.pdfStore.strokes(o.id).map((x) => x.id), held };
		} finally {
			vi.useRealTimers();
		}
	}

	it("AUDIT2-F9 bound 10: an open in a deletion's wait that pairs by name names the ink and holds the paths it does with the cut save absent", async () => {
		const absent = await openInWait(false);
		const cut = await openInWait(true);
		const named = (r: typeof absent) => (r.id === r.ids[0] ? "A's ink" : r.id === r.ids[1] ? "B's ink" : r.id === r.cutId ? "the cut save's id" : "a blank");
		console.log(`[AUDIT2-F9] bound 10: cut save absent: ${named(absent)}, shows [${absent.shows.join(", ")}], holds [${absent.held.join("; ")}]; cut save present: ${named(cut)}, shows [${cut.shows.join(", ")}], holds [${cut.held.join("; ")}]`);
		expect(absent.waiting, "precondition: two deletions wait").toBe(2);
		expect(absent.id, "precondition: with no cut save, Two/A.pdf takes A's ink by name").toBe(absent.ids[0]);
		expect(cut.ids, "precondition: the same ink files in both runs").toEqual(absent.ids);
		expect(cut.id, "names the ink it names with the cut save absent:").toBe(absent.id);
		expect(cut.shows, "shows what it shows with the cut save absent:").toEqual(absent.shows);
		expect(cut.held, "holds the paths it holds with the cut save absent:").toEqual(absent.held);
	});

	// One/B.pdf renamed to Two/B.pdf by a sync (delete, then create), its ink only a cut save, opened in the wait.
	for (const shape of SHAPES) {
		it(`AUDIT2-F9 bound 10 sync rename, ${shape}: a PDF renamed by delete and create, its ink only a cut save, opened in the wait, shows that ink`, async () => {
			const family = await familyOfBytes();
			const s = waitSession();
			s.files.add("One/B.pdf");
			s.adapter.externalWrite(`${inkPath(family)}.${shape}`, cutText(page(family, ["One/B.pdf"], ["b1", "b2"]), shape));
			vi.useFakeTimers();
			try {
				await s.deleteFile("One/B.pdf");
				await s.createFile("Two/B.pdf");
				expect(s.pdfStore.waitingDeletions().size, "precondition: One/B.pdf's deletion waits").toBe(1);
				const o = await s.open("Two/B.pdf");
				const named = (x: string) => x.split(family).join("<plain>");
				expect(named(o.id), "opened on the plain id, as at b025f59a:").toBe("<plain>");
				expect(s.pdfStore.strokes(o.id).map((x) => x.id), "Two/B.pdf shows One/B.pdf's ink:").toEqual(["b1", "b2"]);
			} finally {
				vi.useRealTimers();
			}
		});
	}
});

describe("AUDIT2-F9 send-back 1: a cut save in a wait counts for nothing; other cut saves count as bound 2", () => {
	// One/A.pdf and One/B.pdf inked and deleted; Two/A.pdf and Three/A.pdf created in the wait; Two/A.pdf opened.
	async function tieInWait(cutSave: boolean) {
		const s = waitSession();
		const ids: string[] = [];
		for (const [i, p] of ["One/A.pdf", "One/B.pdf"].entries()) {
			s.files.add(p);
			const o = await s.open(p);
			s.pdfStore.replaceAll(o.id, [stroke(`ink-${i}`, 10 + 10 * i)]);
			await s.store.flush();
			s.close(o.root);
			ids.push(o.id);
		}
		const cutId = `${ids[0]}-5`;
		if (cutSave) s.adapter.externalWrite(`${inkPath(cutId)}.tmp`, serializePage(page(cutId, ["One/A.pdf", "Three/A.pdf"], ["cut1"])));
		vi.useFakeTimers();
		try {
			await s.deleteFile("One/A.pdf");
			await s.deleteFile("One/B.pdf");
			await s.createFile("Two/A.pdf");
			await s.createFile("Three/A.pdf");
			const waiting = s.pdfStore.waitingDeletions().size;
			const o = await s.open("Two/A.pdf");
			const held = [...s.pdfStore.heldPaths()].map(([d, p]) => `${d} -> ${[...p].sort().join(", ")}`);
			return { ids, cutId, waiting, id: o.id, shows: s.pdfStore.strokes(o.id).map((x) => x.id), held };
		} finally {
			vi.useRealTimers();
		}
	}

	it("AUDIT2-F9 N1 pairing: a cut save on a waiting path that claims a new path leaves the pairing as with it absent", async () => {
		const absent = await tieInWait(false);
		const cut = await tieInWait(true);
		const named = (r: typeof absent) => (r.id === r.ids[0] ? "A's ink" : r.id === r.ids[1] ? "B's ink" : r.id === r.cutId ? "the cut save's id" : "a blank");
		console.log(`[AUDIT2-F9] N1: cut save absent: ${named(absent)}, shows [${absent.shows.join(", ")}], holds [${absent.held.join("; ")}]; cut save present: ${named(cut)}, shows [${cut.shows.join(", ")}], holds [${cut.held.join("; ")}]`);
		expect(absent.waiting, "precondition: two deletions wait").toBe(2);
		expect(absent.shows, "precondition: with no cut save, Two/A.pdf ties with Three/A.pdf for A's ink and opens blank").toEqual([]);
		expect(cut.ids, "precondition: the same ink files in both runs").toEqual(absent.ids);
		expect(cut.id, "names the ink it names with the cut save absent:").toBe(absent.id);
		expect(cut.shows, "shows what it shows with the cut save absent:").toEqual(absent.shows);
		expect(cut.held, "holds the paths it holds with the cut save absent:").toEqual(absent.held);
	});

	it("AUDIT2-F9 N3 own path: in a wait, ink only in a cut save that claims this path and a waiting path opens on that save", async () => {
		const family = await familyOfBytes();
		const two = `${family}-2`;
		const s = waitSession();
		s.files.add(PDF);
		s.files.add(GONE);
		s.adapter.externalWrite(`${inkPath(two)}.tmp`, serializePage(page(two, [PDF, GONE], ["own1", "own2"])));
		vi.useFakeTimers();
		try {
			await s.deleteFile(GONE);
			expect(s.pdfStore.waitingDeletions().size, "precondition: Old scan.pdf's deletion waits").toBe(1);
			const o = await s.open(PDF);
			expect(o.id, "opened on the cut save's id").toBe(two);
			expect(s.pdfStore.strokes(o.id).map((x) => x.id), "shows the cut save's strokes").toEqual(["own1", "own2"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("AUDIT2-F9 N4 take-back blocked: a fresh open whose take-back finds its id gone live skips another PDF's cut save number", async () => {
		const family = await familyOfBytes();
		const two = `${family}-2`;
		const trashFile = `.handwriting/trash/${family}-1757700000000.json`;
		const h = harness([PDF, COPY], {
			afterList: { name: trashFile, run: async (a) => a.externalWrite(inkPath(family), serializePage(page(family, [GONE], ["l1"]))) },
		});
		h.adapter.externalWrite(trashFile, serializePage(page(family, [PDF], ["t1"])));
		const cutPath = `${inkPath(two)}.tmp`;
		const cutBody = serializePage(page(two, [COPY], ["c1", "c2"]));
		h.adapter.externalWrite(cutPath, cutBody);
		const id = await h.open();
		expect(h.adapter.files.has(inkPath(family)), "precondition: the plain id went live during the take-back").toBe(true);
		expect(h.adapter.files.has(trashFile), "precondition: the take-back was blocked, its copy stays in the trash").toBe(true);
		expect(id, "opened on -3, past the other PDF's cut save").toBe(`${family}-3`);
		expect(h.pdfStore.strokes(id).map((s) => s.id), "blank").toEqual([]);
		expect(h.adapter.files.get(cutPath), "the other PDF's cut save byte-same").toBe(cutBody);
	});

	it("AUDIT2-F9 next number: in a wait, a copy opened fresh beside a cut save whose path still has its file gets the number after it", async () => {
		const s = waitSession();
		const ids: string[] = [];
		for (const [i, p] of [PDF, GONE].entries()) {
			s.files.add(p);
			const o = await s.open(p);
			s.pdfStore.replaceAll(o.id, [stroke(`ink-${i}`, 10 + 10 * i)]);
			await s.store.flush();
			s.close(o.root);
			ids.push(o.id);
		}
		const family = ids[0]!;
		const three = `${family}-3`;
		expect(ids, "precondition: the plain id and -2 are live").toEqual([family, `${family}-2`]);
		s.files.add(COPY);
		s.files.add(COPY2);
		const cutPath = `${inkPath(three)}.tmp`;
		const cutBody = serializePage(page(three, [COPY], ["c1", "c2"]));
		s.adapter.externalWrite(cutPath, cutBody);
		vi.useFakeTimers();
		try {
			await s.deleteFile(GONE);
			expect(s.pdfStore.waitingDeletions().size, "precondition: Old scan.pdf's deletion waits").toBe(1);
			const o = await s.open(COPY2);
			expect(o.id, "opened on -4, the number after the cut save's").toBe(`${family}-4`);
			expect(s.pdfStore.strokes(o.id).map((x) => x.id), "shows none of the cut save's strokes").toEqual([]);
			expect(s.adapter.files.get(cutPath), "the cut save byte-same").toBe(cutBody);
		} finally {
			vi.useRealTimers();
		}
	});
});
