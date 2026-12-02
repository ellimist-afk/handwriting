/** A PDF renamed with no pane while its ink's read is out: the claim moves once that read lands. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(_message: string) {}
	},
}));

import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PdfInkStore } from "./PdfInkStore";
import { parsePage, READ_SCHEMA_VERSION } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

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

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const OLD = "Lecture.pdf";
const NEW = "Lecture (week 1).pdf";
const NEWER = "Lecture (week 2).pdf";

/** The plugin's PDF identification over a real PageStore and PdfInkStore on a fake vault of same-bytes PDFs. */
function rig() {
	const adapter = new FakeAdapter() as FakeAdapter & { list(f: string): Promise<{ files: string[]; folders: string[] }> };
	adapter.list = async (folder: string) => ({
		files: [...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	const store = new PageStore({ vault: { adapter } } as never);
	const pdfStore = new PdfInkStore();
	let held: { id: string; until: Promise<void>; entered: boolean } | null = null;
	pdfStore.attachHost({
		load: async (id, options) => {
			const h = held;
			if (h?.id === id) {
				held = null;
				h.entered = true;
				await h.until;
			}
			return store.load(id, options);
		},
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const bytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n" + "y".repeat(4000) + "\n%%EOF\n");
	const files = new Set<string>([OLD]);
	const leaves: { view: { containerEl: HTMLElement; file: { path: string } } }[] = [];
	const app = {
		vault: {
			adapter,
			readBinary: async () => bytes.slice().buffer,
			getFileByPath: (p: string) => (files.has(p) ? { path: p } : null),
		},
		workspace: { getLeavesOfType: (t: string) => (t === "pdf" ? leaves : []) },
	};
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, { app, store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map() });
	const open = async (path: string) => {
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, unmount() {}, forgetHistory() {}, idle: true };
		leaves.push({ view: { containerEl: root, file: { path } } });
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		await plugin.resolvePdfId({ view: { file: { path } } }, root, controller);
		return { root, id: plugin.pdfIds.get(root) as string };
	};
	const close = (root: HTMLElement) => {
		leaves.splice(
			leaves.findIndex((l) => l.view.containerEl === root),
			1
		);
		(root as unknown as { isConnected: boolean }).isConnected = false;
		plugin.syncPdfControllers();
	};
	/** The next read of `id`'s ink waits until `land` is called. */
	const holdRead = (id: string) => {
		let land!: () => void;
		const h = { id, until: new Promise<void>((resolve) => (land = resolve)), entered: false };
		held = h;
		return { land, entered: () => h.entered };
	};
	/** The file moves in the vault with no pane on it; the claim move is the plugin's own, left running. */
	const renameNoPane = (from: string, to: string): Promise<void> => {
		files.delete(from);
		files.add(to);
		return plugin.movePdfClaimOnRename({ path: to }, from);
	};
	const claims = (id: string) => pdfStore.claimedInstances((i) => i === id)[0]?.paths;
	const sidecar = (id: string) => `.handwriting/${id}.json`;
	const claimsOnDisk = (id: string) => parsePage(adapter.files.get(sidecar(id))!, id).data.pdfPaths;
	return { adapter, store, pdfStore, plugin, files, open, close, holdRead, renameNoPane, claims, sidecar, claimsOnDisk };
}
type Rig = ReturnType<typeof rig>;

/** Lecture.pdf inked, saved and closed: its record is forgotten, and its ink file claims the old name. */
async function inkedAndClosed(r: Rig): Promise<string> {
	const a = await r.open(OLD);
	r.pdfStore.replaceAll(a.id, [stroke("desk1", 10)]);
	await r.store.flush();
	r.close(a.root);
	await vi.waitFor(() => expect(r.pdfStore.generation(a.id), "precondition: the closed PDF's record is forgotten").toBeNull());
	expect(r.claimsOnDisk(a.id), "precondition: the ink file claims the old name").toEqual([OLD]);
	return a.id;
}

/** Another reader has `id`'s read out and the rename's move reached it; returns the read to land and the move. */
async function moveDuringRead(r: Rig, id: string) {
	const read = r.holdRead(id);
	const asked = vi.spyOn(r.pdfStore, "ensureLoaded");
	const reading = r.pdfStore.ensureLoaded(id);
	await vi.waitFor(() => expect(read.entered(), "precondition: the other reader's read is out").toBe(true));
	const moving = r.renameNoPane(OLD, NEW);
	await vi.waitFor(() =>
		expect(asked.mock.calls.filter(([i]) => i === id).length, "precondition: the move reached the ink while the read is out").toBe(2)
	);
	return { land: read.land, reading, moving };
}

describe("a PDF renamed with no pane open while its ink's read is out", () => {
	it("the ink claims the new name once the read lands, in the session and on disk, and a copy at the old name opens blank", async () => {
		const r = rig();
		const k = await inkedAndClosed(r);
		const { land, reading, moving } = await moveDuringRead(r, k);
		land();
		await reading;
		await moving;
		expect(r.claims(k), "the ink still claims the name the file left").toEqual([NEW]);
		await r.store.flush();
		expect(r.claimsOnDisk(k), "the ink file still claims the name the file left").toEqual([NEW]);

		// A file with the same bytes put at the old name later.
		r.files.add(OLD);
		const copy = await r.open(OLD);
		expect(copy.id, "the copy at the old name opened on the renamed file's ink").not.toBe(k);
	});

	it("a read that takes longer than two seconds still moves the claim when it lands", async () => {
		const r = rig();
		const k = await inkedAndClosed(r);
		vi.useFakeTimers();
		const { land, reading, moving } = await moveDuringRead(r, k);
		await vi.advanceTimersByTimeAsync(2500);
		land();
		await reading;
		await moving;
		expect(r.claims(k), "the ink still claims the name the file left").toEqual([NEW]);
		vi.useRealTimers();
		await r.store.flush();
		expect(r.claimsOnDisk(k), "the ink file still claims the name the file left").toEqual([NEW]);
	});

	it("the file renamed again while the read is out: the ink claims the last name once the read lands, in the session and on disk", async () => {
		const r = rig();
		const k = await inkedAndClosed(r);
		const read = r.holdRead(k);
		const asked = vi.spyOn(r.pdfStore, "ensureLoaded");
		const reading = r.pdfStore.ensureLoaded(k);
		await vi.waitFor(() => expect(read.entered(), "precondition: the other reader's read is out").toBe(true));
		// Obsidian hands each rename's handlers the one file object, its path moved in place.
		const file = { path: NEW };
		r.files.delete(OLD);
		r.files.add(NEW);
		const first = r.plugin.movePdfClaimOnRename(file, OLD) as Promise<void>;
		await vi.waitFor(() =>
			expect(asked.mock.calls.filter(([i]) => i === k).length, "precondition: the first move reached the ink while the read is out").toBe(2)
		);
		r.files.delete(NEW);
		r.files.add(NEWER);
		file.path = NEWER;
		await r.plugin.movePdfClaimOnRename(file, NEW);
		read.land();
		await reading;
		await first;
		expect(r.claims(k), "the ink does not claim the file's last name").toEqual([NEWER]);
		await r.store.flush();
		expect(r.claimsOnDisk(k), "the ink file does not claim the file's last name").toEqual([NEWER]);
	});
});

describe("a PDF renamed with no pane open, its ink file a newer version's", () => {
	it("the claim moves to the new name, as it did", async () => {
		const r = rig();
		const k = await inkedAndClosed(r);
		const raw = r.adapter.files.get(r.sidecar(k))!;
		r.adapter.externalWrite(r.sidecar(k), JSON.stringify({ ...(JSON.parse(raw) as object), schemaVersion: READ_SCHEMA_VERSION + 1 }));
		expect(parsePage(r.adapter.files.get(r.sidecar(k))!, k).futureVersion, "precondition: a newer version's file").toBe(READ_SCHEMA_VERSION + 1);
		await r.renameNoPane(OLD, NEW);
		expect(r.pdfStore.hasInk(k) && !r.pdfStore.inkReady(k), "precondition: the record is shown, locked").toBe(true);
		expect(r.claims(k), "the locked ink kept the name the file left").toEqual([NEW]);
	});
});
