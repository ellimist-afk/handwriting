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
import { PdfInkStore } from "../pdf/PdfInkStore";
import { parsePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const ORIGINAL = "Template.pdf";
const COPY = "Template 1.pdf";

function stroke(x: number, id: string): InkStroke {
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
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function harness() {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	adapter.list = async (folder: string) => {
		const files = [...adapter.files.keys()].filter(
			(p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")
		);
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
	const pdfBytes = new TextEncoder().encode(
		"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n" + "x".repeat(5000) + "\n%%EOF\n"
	);
	const vaultFiles = new Set<string>();
	const app = {
		vault: {
			adapter,
			readBinary: async (_file: { path: string }) => pdfBytes.slice().buffer,
			getFileByPath: (p: string) => (vaultFiles.has(p) ? { path: p } : null),
		},
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, {
		app,
		store,
		pdfStore,
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfFiles: new Map(),
	});
	const listIds = vi.spyOn(store, "listIds");

	async function open(path: string) {
		vaultFiles.add(path);
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, idle: true };
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		await plugin.resolvePdfId({ view: { file: { path } } }, root, controller);
		return { root, id: plugin.pdfIds.get(root) as string };
	}
	function close(root: HTMLElement) {
		(root as unknown as { isConnected: boolean }).isConnected = false;
		plugin.pdfInk.delete(root);
		plugin.pdfIds.delete(root);
		plugin.pdfFiles.delete(root);
	}
	function draw(id: string, s: InkStroke) {
		pdfStore.replaceAll(id, [...pdfStore.strokes(id), s]);
	}
	function sidecar(id: string) {
		const bytes = adapter.files.get(`.handwriting/${id}.json`);
		return bytes === undefined ? undefined : parsePage(bytes, id).data;
	}
	return { adapter, store, pdfStore, plugin, open, close, draw, sidecar, listIds };
}

describe("PdfCore-2: a copy opened in the same session must start blank", () => {
	it("CONTROL: when the original's sidecar is on disk, the copy gets its own instance", async () => {
		const h = harness();
		const a = await h.open(ORIGINAL);
		h.draw(a.id, stroke(10, "orig-stroke"));
		await h.store.flush();
		expect(h.sidecar(a.id)?.pdfPaths).toEqual([ORIGINAL]);
		h.close(a.root);

		const b = await h.open(COPY);
		expect(b.id).not.toBe(a.id);
		expect(h.pdfStore.strokes(b.id)).toEqual([]);
	});

	it("original opened, never drawn on, pane closed; the byte-identical copy must not share its id or ink", async () => {
		const h = harness();
		const a = await h.open(ORIGINAL);
		await h.store.flush();
		expect(h.adapter.writes()).toEqual([]);
		expect([...h.adapter.files.keys()].filter((p) => p.startsWith(".handwriting/"))).toEqual([]);
		h.close(a.root);

		const b = await h.open(COPY);
		const family = h.listIds.mock.calls[0]![0];
		const familyCalls = h.listIds.mock.calls.flatMap((c, i) => (c[0] === family ? [i] : []));
		expect(familyCalls).toHaveLength(2);
		expect(await h.listIds.mock.results[familyCalls[1]!]!.value).toEqual([]);

		expect.soft(b.id, "copy resolved to the original's instance id").not.toBe(a.id);

		h.draw(b.id, stroke(50, "copy-stroke"));
		await h.store.flush();

		expect.soft(
			h.pdfStore.strokes(a.id).map((s) => s.id),
			"original's live stroke list holds the copy's ink"
		).toEqual([]);
		expect.soft(h.sidecar(b.id)?.pdfPaths, "copy's sidecar claims both files").toEqual([COPY]);
	});
});
