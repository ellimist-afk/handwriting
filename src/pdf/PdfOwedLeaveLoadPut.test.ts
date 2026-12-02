// An owed leave's run (pairedInkLeaves) whose kept ink's claims are not read: no file forgets the leave, a failed look keeps it owed.
// The rig is PdfClaimReadFailNotKept.test.ts's session, with no pane and with local storage for the owed leaves.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PdfInkStore } from "./PdfInkStore";
import { emptyPage, parsePage, serializePage } from "../model/PageData";

const OWED_KEY = "handwriting-pdf-owed-leaves";
const PATH = "Copy.pdf";
const FOUND = "pdf-1a2b3c4d";
const FROM = "pdf-5e6f7a8b";

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const settle = async (until: () => boolean) => {
	for (let i = 0; i < 500 && !until(); i++) await Promise.resolve();
};

/** The kept ink's page, claiming the copy's path. */
function keptPage(): string {
	const p = emptyPage(FROM);
	p.surface = "pdf";
	p.pdfPaths = [PATH];
	p.strokes = [{
		id: "k1", page: 1, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 10, y: 0, pressure: 0.5, t: 8 }],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
	}];
	return serializePage(p);
}

function session() {
	const adapter = new FakeAdapter() as FakeAdapter & { list(folder: string): Promise<{ files: string[]; folders: string[] }> };
	adapter.list = async (folder) => ({
		files: [...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	const local = new Map<string, unknown>();
	const store = new PageStore({ vault: { adapter } } as never);
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id, options) => store.load(id, options),
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, {
		app: {
			workspace: { getLeavesOfType: () => [] },
			vault: {
				adapter,
				readBinary: async () => new ArrayBuffer(0),
				getFileByPath: (path: string) => (path === PATH ? { path, extension: "pdf" } : null),
			},
			loadLocalStorage: (key: string) => local.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => void (value === null ? local.delete(key) : local.set(key, value)),
		},
		store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
	});
	/** The leaves owed now, as saved for the next launch. */
	const owed = () =>
		(JSON.parse((local.get(OWED_KEY) as string | undefined) ?? "[]") as { id: string; path: string; from: string }[]).map((o) => [o.id, o.path, o.from]);
	return { adapter, store, plugin, owed };
}

/** The kept ink's file damaged, with an interrupted save's .tmp beside it that a load promotes over it. */
async function damagedWithTmp(s: ReturnType<typeof session>) {
	const live = await s.store.resolvePath(FROM);
	s.adapter.files.set(live, "{ damaged");
	s.adapter.mtimes.set(live, ++s.adapter.clock);
	s.adapter.files.set(`${live}.tmp`, keptPage());
	s.adapter.mtimes.set(`${live}.tmp`, ++s.adapter.clock);
	return live;
}

it("control: the kept ink's file there but damaged, the run keeps the leave owed", async () => {
	const s = session();
	await damagedWithTmp(s);
	await s.plugin.pairedInkLeaves(FOUND, PATH, FROM);
	expect(s.owed(), "the leave was forgotten with the kept ink's file there").toEqual([[FOUND, PATH, FROM]]);
});

it("control: no file at the kept ink's name and no put out, the run forgets the leave, as before", async () => {
	const s = session();
	await s.plugin.pairedInkLeaves(FOUND, PATH, FROM);
	expect(s.owed(), "a leave was owed with no kept ink file").toEqual([]);
});

it("a run while a load's put has the kept ink's file moved aside keeps the leave owed", async () => {
	const s = session();
	const live = await damagedWithTmp(s);
	const rename = s.adapter.rename.bind(s.adapter);
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	let aside = false;
	s.adapter.rename = async (from: string, to: string) => {
		await rename(from, to);
		if (from !== live || aside) return;
		aside = true;
		await gate;
	};
	const load = s.store.load(FROM);
	await settle(() => aside);
	expect(aside, "precondition: the load's put moved the kept ink's file aside").toBe(true);
	expect(s.adapter.files.has(live), "precondition: no file at the kept ink's name").toBe(false);
	await s.plugin.pairedInkLeaves(FOUND, PATH, FROM);
	release();
	await load;
	expect(parsePage(s.adapter.files.get(live) ?? "", FROM).data.pdfPaths, "precondition: the put landed the kept ink's page").toEqual([PATH]);
	expect(s.owed(), "the leave was forgotten while the put was out").toEqual([[FOUND, PATH, FROM]]);
});
