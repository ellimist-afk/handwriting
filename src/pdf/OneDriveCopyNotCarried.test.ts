// Opening a PDF never reads its OneDrive copy `<id>-<computer name>.json` as another document's old ink.
import { expect, it, vi } from "vitest";
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
	Notice: class { constructor(_text: string) {} },
}));
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { installPdfClaims } from "./PdfClaims";

const FOLDER = ".handwriting";
const PDF = "pdf-9f2c41d07a5e6b38";
const COPY = `${PDF}-SURFACE-PRO`;
const OTHER = "pdf-0a1b2c3d4e5f6071";
const PATH = "Docs/a.pdf";

function page(id: string, ...strokes: string[]): string {
	return JSON.stringify({ schemaVersion: 1, pageId: id, surface: "pdf", pdfPaths: [PATH], textBoxes: [], images: [],
		strokes: strokes.map((s) => ({ id: s, tool: "pen", color: "#5f6673", width: 2.86, createdAt: 1700000000000,
			pts: [10, 20, 0.5, 0, 11, 21, 0.5, 1] })) });
}

async function carry(files: Record<string, string>) {
	const fake = new FakeAdapter();
	const inFolder = (folder: string) => [...fake.files.keys()].filter((p) => p.startsWith(`${folder}/`) && !p.slice(folder.length + 1).includes("/"));
	const adapter = Object.assign(fake, { list: async (folder: string) => ({ files: inFolder(folder), folders: [] as string[] }) });
	for (const [name, text] of Object.entries(files)) await fake.write(`${FOLDER}/${name}`, text);
	const store = new PageStore({ vault: { adapter } } as never, FOLDER);
	const read: string[] = [];
	const readPdfClaim = store.readPdfClaim.bind(store);
	store.readPdfClaim = async (id: string) => {
		read.push(id);
		return readPdfClaim(id);
	};
	const loaded: string[] = [];
	const plugin = {
		store,
		app: { vault: { getFileByPath: () => null } },
		pdfDeleteContext: () => ({ familyForPath: async () => null }),
		pdfStore: {
			waitingOldNames: () => new Map(),
			claimMovedOff: () => null,
			claimsLessMovedOff: async (_id: string, paths: string[]) => paths,
			claimTakenByRename: () => false,
			ensureLoaded: async (id: string) => {
				loaded.push(id);
				throw new Error(`the carry loads ${id}`);
			},
			inkReady: () => true,
			settle: async () => {},
		},
	};
	installPdfClaims(plugin as never);
	const open = (plugin as unknown as { carryFromOldContent(family: string, path: string, now: string, current: () => boolean): Promise<unknown> });
	const result = await open.carryFromOldContent(PDF, PATH, PDF, () => true).catch((e: Error) => e.message);
	return { read, loaded, result };
}

it("opening the PDF reads no claim from its OneDrive copy, and nothing is carried", async () => {
	const got = await carry({ [`${PDF}.json`]: page(PDF, "a"), [`${COPY}.json`]: page(PDF, "a", "b") });
	expect(got.read).not.toContain(COPY);
	expect(got.loaded).toEqual([]);
	expect(got.result).toBe("none");
});

it("control: another document's old ink claiming the path is still read as a carry", async () => {
	const got = await carry({ [`${PDF}.json`]: page(PDF, "a"), [`${OTHER}.json`]: page(OTHER, "b") });
	expect(got.read).toContain(OTHER);
	expect(got.loaded).toEqual([OTHER]);
});
