// OneDrive keeps a conflict copy as `<id>-<computer name>.json`; the fork scan lists it against its live page like the three tools' copies.
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
	Modal: class { constructor(_app: unknown) {} },
	Notice: class { constructor(_text: string) {} },
}));
import { FakeAdapter } from "./FakeAdapter";
import { applyForkDecision, forkHostFor, listForks, recordFork, refreshForks, resetForks, scanForForks, type ForkHost } from "./ForkResolution";
import { PageStore } from "./PageStore";
import { parsePage, serializePage } from "../model/PageData";

const FOLDER = ".handwriting";
const NOTE = "3b7d9e21-0c4a-4f6e-8a15-2d9c7b4e6f80";
const PDF = "pdf-9f2c41d07a5e6b38";
const PCS = ["SURFACE-PRO", "DESKTOP-4F2K9QX"];
const KINDS = [["note", NOTE], ["PDF", PDF]] as const;

function page(id: string, ...strokes: string[]): string {
	return JSON.stringify({ schemaVersion: 1, pageId: id, surface: "inline", textBoxes: [], images: [],
		strokes: strokes.map((s) => ({ id: s, tool: "pen", color: "#5f6673", width: 2.86, createdAt: 1700000000000,
			pts: [10, 20, 0.5, 0, 11, 21, 0.5, 1] })) });
}

function vault(files: Record<string, string>, owners: Record<string, string> = {}) {
	const disk = new FakeAdapter();
	for (const [p, text] of Object.entries(files)) disk.externalWrite(p, text);
	const host: ForkHost = {
		deviceId: "device-here",
		read: async (p) => (disk.files.has(p) ? disk.read(p) : null),
		stat: (p) => disk.stat(p),
		list: async () => [...disk.files.keys()].map((p) => p.slice(p.lastIndexOf("/") + 1)),
		saveNow: async () => {},
		restore: async (id, data) => disk.externalWrite(`${FOLDER}/${id}.json`, serializePage(data)),
		rename: (from, to) => disk.rename(from, to),
		nameFor: async (id) => owners[id] ?? null,
		noteFor: (id) => owners[id] ?? null,
	};
	return Object.assign(host, { disk });
}

/** The live page and one other file beside it, its pageId field `field`. */
function liveAnd(id: string, other: string, field = id, owners: Record<string, string> = {}) {
	return vault({ [`${FOLDER}/${id}.json`]: page(id, "this-device"), [`${FOLDER}/${other}`]: page(field, "this-device", "other-device") }, owners);
}

function snapshot(host: { disk: FakeAdapter }): [string, string][] {
	return [...host.disk.files.entries()].sort(([a], [b]) => a.localeCompare(b));
}

beforeEach(() => resetForks());

describe("a OneDrive conflict copy of an ink file is listed once as a kept copy against its live page", () => {
	for (const pc of PCS) {
		for (const [kind, id] of KINDS) {
			it(`${pc}, ${kind} page: listed, and nothing on disk changed`, async () => {
				const name = `${id}-${pc}.json`;
				const host = liveAnd(id, name);
				const before = snapshot(host);
				const onDisk = parsePage(host.disk.files.get(`${FOLDER}/${name}`)!, id).data.strokes.map((s) => s.id);
				expect(onDisk, "premise: the other device's stroke is on disk").toContain("other-device");
				const forks = await scanForForks(host, FOLDER);
				expect(forks).toHaveLength(1);
				expect(forks[0]).toMatchObject({ pageId: id, outgoingPath: `${FOLDER}/${id}.json`, incomingPath: `${FOLDER}/${name}`, kept: true });
				expect(snapshot(host), "the scan deletes, renames and merges nothing").toEqual(before);
			});
		}
	}
});

describe("the plugin's own fork host, its owner ask as the command builds it", () => {
	it("PDF page: the copy is listed though the store reads the copy's own PDF paths under its id", async () => {
		const fake = new FakeAdapter();
		const pdfPage = (strokes: string[]) => JSON.stringify({ ...JSON.parse(page(PDF, ...strokes)), surface: "pdf", pdfPaths: ["Docs/a.pdf"] });
		fake.externalWrite(`${FOLDER}/${PDF}.json`, pdfPage(["this-device"]));
		fake.externalWrite(`${FOLDER}/${PDF}-${PCS[0]}.json`, pdfPage(["this-device", "other-device"]));
		const store = new PageStore({ vault: { adapter: fake } } as never, FOLDER);
		const vaultHas = (p: string) => p === "Docs/a.pdf";
		const host = forkHostFor({
			adapter: {
				read: (p) => fake.read(p),
				stat: (p) => fake.stat(p),
				rename: (from, to) => fake.rename(from, to),
				list: async (f) => ({ files: [...fake.files.keys()].filter((p) => p.startsWith(`${f}/`)) }),
			},
			store: { saveNow: async () => {}, preserve: async () => null },
			pathForNote: () => null,
			// As RegisterCommands builds it: the first claimed path that still exists, else the newest claim.
			pathForPdf: async (id) => {
				const claimed = (await store.readPdfPaths(id)) ?? [];
				return claimed.find(vaultHas) ?? claimed[claimed.length - 1] ?? null;
			},
			deviceId: "device-here",
		});
		expect(await store.readPdfPaths(`${PDF}-${PCS[0]}`), "premise: the store reads the copy's claims under its id").toEqual(["Docs/a.pdf"]);
		const forks = await scanForForks(host, FOLDER);
		expect(forks).toHaveLength(1);
		expect(forks[0]).toMatchObject({ pageId: PDF, incomingPath: `${FOLDER}/${PDF}-${PCS[0]}.json`, kept: true });
	});
});

describe("a decision on a OneDrive copy sticks, as on the three tools' copies", () => {
	for (const [kind, id] of KINDS) {
		for (const decision of ["keep-mine", "take-theirs"] as const) {
			it(`${kind} page, ${decision}: no later scan lists the copy, and its bytes are kept`, async () => {
				const name = `${id}-${PCS[0]}.json`;
				const host = liveAnd(id, name);
				const copy = host.disk.files.get(`${FOLDER}/${name}`)!;
				const [rec] = await scanForForks(host, FOLDER);
				expect(rec, "premise: the copy is listed").toBeDefined();
				recordFork(rec!);
				expect(await applyForkDecision(host, rec!, decision)).toMatchObject({ kind: "applied", stillListed: false });
				resetForks();
				await refreshForks(host, FOLDER);
				expect(listForks()).toEqual([]);
				expect(await scanForForks(host, FOLDER)).toEqual([]);
				const kept = [...host.disk.files.keys()].filter((p) => p.includes(".conflict-resolved-sync-"));
				expect(kept).toEqual([`${FOLDER}/${id}.conflict-resolved-sync-${rec!.at}.json`]);
				expect(host.disk.files.get(kept[0]!)).toBe(copy);
				const live = parsePage(host.disk.files.get(`${FOLDER}/${id}.json`)!, id).data.strokes.map((s) => s.id);
				expect(live).toEqual(decision === "keep-mine" ? ["this-device"] : ["this-device", "other-device"]);
			});
		}
	}
});

describe("a file that is not a OneDrive copy is not listed", () => {
	for (const [kind, id] of KINDS) {
		it(`${kind} page: a plain second id \`<id>-2\` stays unlisted`, async () => {
			expect(await scanForForks(liveAnd(id, `${id}-2.json`), FOLDER)).toEqual([]);
		});
		it(`${kind} page: a suffixed file whose own pageId field names itself is a page of its own`, async () => {
			expect(await scanForForks(liveAnd(id, `${id}-${PCS[0]}.json`, `${id}-${PCS[0]}`), FOLDER)).toEqual([]);
		});
		it(`${kind} page: a suffixed file a note owns is not listed`, async () => {
			const stem = `${id}-${PCS[0]}`;
			expect(await scanForForks(liveAnd(id, `${stem}.json`, id, { [stem]: "Notes/owner.md" }), FOLDER)).toEqual([]);
		});
	}
	it("a suffixed file whose pageId field names another page is not listed", async () => {
		const host = vault({
			[`${FOLDER}/${NOTE}.json`]: page(NOTE, "this-device"),
			[`${FOLDER}/${PDF}.json`]: page(PDF, "this-device"),
			[`${FOLDER}/${NOTE}-${PCS[0]}.json`]: page(PDF, "other-device"),
		});
		expect(await scanForForks(host, FOLDER)).toEqual([]);
	});
	it("a suffixed file with no live page beside it is not listed", async () => {
		const host = vault({ [`${FOLDER}/${NOTE}-${PCS[0]}.json`]: page(NOTE, "other-device") });
		expect(await scanForForks(host, FOLDER)).toEqual([]);
	});
	it("a PDF's own page is never a copy, whatever its field names", async () => {
		const host = vault({ [`${FOLDER}/pdf.json`]: page("pdf", "a"), [`${FOLDER}/${PDF}.json`]: page("pdf", "b") });
		expect(await scanForForks(host, FOLDER)).toEqual([]);
	});
	it("a suffixed file that does not parse is not listed", async () => {
		const host = vault({ [`${FOLDER}/${NOTE}.json`]: page(NOTE, "this-device"), [`${FOLDER}/${NOTE}-${PCS[0]}.json`]: '{"pageId":"' });
		expect(await scanForForks(host, FOLDER)).toEqual([]);
	});
	it("a UUID page beside a live page named its first part stays unlisted", async () => {
		const head = NOTE.slice(0, NOTE.indexOf("-"));
		const host = vault({ [`${FOLDER}/${head}.json`]: page(head, "a"), [`${FOLDER}/${NOTE}.json`]: page(NOTE, "b") });
		expect(await scanForForks(host, FOLDER)).toEqual([]);
	});
	it("a PDF's second instance, its own id in its field, stays unlisted", async () => {
		const host = vault({ [`${FOLDER}/${PDF}.json`]: page(PDF, "a"), [`${FOLDER}/${PDF}-2.json`]: page(`${PDF}-2`, "b") });
		expect(await scanForForks(host, FOLDER)).toEqual([]);
	});
	it("a host that cannot ask whether a note owns the name lists no OneDrive copy", async () => {
		const host = liveAnd(NOTE, `${NOTE}-${PCS[0]}.json`);
		delete (host as ForkHost).noteFor;
		expect(await scanForForks(host, FOLDER)).toEqual([]);
	});
});

describe("a OneDrive copy of a PDF's second instance", () => {
	it("is listed against that instance, not the first", async () => {
		const name = `${PDF}-2-${PCS[0]}.json`;
		const host = vault({ [`${FOLDER}/${PDF}.json`]: page(PDF, "a"), [`${FOLDER}/${PDF}-2.json`]: page(`${PDF}-2`, "b"), [`${FOLDER}/${name}`]: page(`${PDF}-2`, "b", "c") });
		const forks = await scanForForks(host, FOLDER);
		expect(forks).toHaveLength(1);
		expect(forks[0]).toMatchObject({ pageId: `${PDF}-2`, outgoingPath: `${FOLDER}/${PDF}-2.json`, incomingPath: `${FOLDER}/${name}`, kept: true });
	});
});
