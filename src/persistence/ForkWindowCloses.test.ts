import { beforeEach, describe, expect, it, vi } from "vitest";
const notices = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
	Modal: class {
		shown = false;
		closes = 0;
		constructor(_app: unknown) {}
		open(): void {
			this.shown = true;
			void (this as unknown as { onOpen(): Promise<void> }).onOpen();
		}
		close(): void {
			this.shown = false;
			this.closes++;
			(this as unknown as { onClose(): void }).onClose();
		}
	},
	Notice: class { constructor(text: string) { notices.push(text); } },
}));
import { serializePage, type PageData } from "../model/PageData";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { FakeAdapter, gate } from "./FakeAdapter";
import {
	FORK_COPY_PLACEHOLDER as COPY,
	listForks, recordFork, resetForks, scanForForks,
	type ForkHost,
} from "./ForkResolution";
import { ForkResolutionModal } from "./ForkResolutionModal";
import { ADOPTED_BY_KEY } from "./PageStore";

const FOLDER = ".handwriting";
const ONE = "3b7d9e21-0c4a-4f6e-8a15-2d9c7b4e6f80";
const TWO = "6f1c2a90-5d3e-4b7a-9c21-0e8f4d6b3a17";
const PDF = "pdf-0123456789abcdef";

const live = (id: string) => `${FOLDER}/${id}.json`;
const copyOf = (id: string) => `${FOLDER}/${id}.conflict-1700000000000.json`;
const outgoing = (id: string) => `${FOLDER}/${id}.conflict-external-t1-outgoing.json`;
const incoming = (id: string) => `${FOLDER}/${id}.conflict-external-t1-incoming.json`;

function page(id: string, strokes: string[], more: Record<string, unknown> = {}): string {
	return JSON.stringify({ schemaVersion: 1, pageId: id, surface: id === PDF ? "pdf" : "inline", textBoxes: [], images: [],
		strokes: strokes.map((s) => ({ id: s, tool: "pen", color: "#5f6673", width: 2.86, createdAt: 1700000000000,
			pts: [10, 20, 0.5, 0, 11, 21, 0.5, 1], ...(id === PDF ? { page: 1 } : {}) })), ...more });
}

const pair = (id: string): Record<string, string> => ({
	[live(id)]: page(id, ["theirs"]),
	[outgoing(id)]: page(id, ["mine"], { [ADOPTED_BY_KEY]: "device-here" }),
	[incoming(id)]: page(id, ["theirs"]),
});
const kept = (id: string): Record<string, string> => ({
	[live(id)]: page(id, ["on-the-page"]),
	[copyOf(id)]: page(id, ["only-in-the-copy"]),
});
const unreadable = (id: string): Record<string, string> => ({
	[live(id)]: page(id, ["on-the-page"]),
	[copyOf(id)]: page(id, [], { strokes: [{ id: "newer", tool: "pen", color: "#5f6673", width: 2.86, createdAt: 1700000000000, ptsNext: [1] }] }),
});

function vault(files: Record<string, string>) {
	const disk = new FakeAdapter();
	for (const [p, text] of Object.entries(files)) disk.externalWrite(p, text);
	const save = async (id: string, data: PageData) => { await disk.write(live(id), serializePage(data)); };
	const host: ForkHost = {
		deviceId: "device-here",
		read: async (p) => (disk.files.has(p) ? disk.read(p) : null),
		stat: (p) => disk.stat(p),
		list: async () => [...disk.files.keys()].map((p) => p.slice(p.lastIndexOf("/") + 1)),
		saveNow: save,
		restore: save,
		rename: (from, to) => disk.rename(from, to),
	};
	return { disk, host };
}

async function settle() { for (let i = 0; i < 300; i++) await Promise.resolve(); }

const inside = (el: FakeEl): FakeEl[] => [...el.children].flatMap((c) => [c as FakeEl, ...inside(c as FakeEl)]);

async function openWindow(host: ForkHost) {
	for (const rec of await scanForForks(host, FOLDER)) recordFork(rec);
	const modal = new ForkResolutionModal({} as never, host) as unknown as { contentEl: FakeEl; shown: boolean; closes: number; open(): void; close(): void };
	modal.contentEl = new FakeEl("div", new FakeDoc());
	modal.open();
	await settle();
	const texts = (tag: string) => inside(modal.contentEl).filter((e) => e.tagName === tag).map((e) => e.textContent);
	return {
		close: () => modal.close(),
		state: () => ({ shown: modal.shown, closes: modal.closes }),
		lines: () => texts("p"),
		pages: () => texts("h3"),
		buttons: (id: string) => {
			const box = modal.contentEl.children.find((c) => inside(c as FakeEl).some((e) => e.tagName === "h3" && e.textContent === id));
			return box ? inside(box as FakeEl).filter((e) => e.tagName === "button") : [];
		},
	};
}

const OPEN = { shown: true, closes: 0 };
const CLOSED = { shown: false, closes: 1 };

beforeEach(() => { resetForks(); notices.length = 0; });

describe("the last pick closes the window", () => {
	for (const [what, files] of [["a pair", pair(ONE)], ["a kept copy", kept(ONE)]] as const) {
		for (const [pick, at] of [["keep this version", 0], ["take the other", 1]] as const) {
			it(`${what}, ${pick}: closed once, with no notice`, async () => {
				const v = vault(files);
				const w = await openWindow(v.host);
				expect(w.pages(), "precondition: listed").toEqual([ONE]);
				w.buttons(ONE)[at]!.fire("click");
				await settle();
				expect(listForks(), "precondition: the pick was applied").toEqual([]);
				expect(w.state(), "the window is still open after the last pick").toEqual(CLOSED);
				expect(w.lines()).toEqual([]);
				expect(notices).toEqual([]);
			});
		}
	}

	it("keep both, when the copy has gone from the folder since: nothing is left to list, so it closes", async () => {
		const v = vault(kept(ONE));
		const w = await openWindow(v.host);
		expect(w.pages(), "precondition: listed").toEqual([ONE]);
		await v.disk.remove(copyOf(ONE));
		w.buttons(ONE)[2]!.fire("click");
		await settle();
		expect(w.state()).toEqual(CLOSED);
		expect(notices).toEqual([]);
	});
});

describe("the window stays while something is listed", () => {
	it("the first of two picks leaves the other page listed, and the second closes it", async () => {
		const v = vault({ ...pair(ONE), ...kept(TWO) });
		const w = await openWindow(v.host);
		expect(w.pages().sort(), "precondition: both listed").toEqual([ONE, TWO]);
		w.buttons(ONE)[0]!.fire("click");
		await settle();
		expect(w.state(), "closed with a page still to decide").toEqual(OPEN);
		expect(w.pages()).toEqual([TWO]);
		expect(w.buttons(TWO)).toHaveLength(3);
		w.buttons(TWO)[0]!.fire("click");
		await settle();
		expect(w.state()).toEqual(CLOSED);
	});

	it("a copy that cannot be decided here is still listed after the last pick", async () => {
		const v = vault({ ...pair(ONE), ...unreadable(TWO) });
		const w = await openWindow(v.host);
		w.buttons(ONE)[0]!.fire("click");
		await settle();
		expect(w.state()).toEqual(OPEN);
		expect(w.pages()).toEqual([TWO]);
		expect(w.lines()).toContain(`Version B: ${COPY.unreadable}`);
	});

	for (const [what, files] of [["a pair", pair(ONE)], ["a kept copy", kept(ONE)]] as const) {
		it(`keep both leaves ${what} listed`, async () => {
			const v = vault(files);
			const w = await openWindow(v.host);
			w.buttons(ONE)[2]!.fire("click");
			await settle();
			expect(w.state()).toEqual(OPEN);
			expect(w.pages()).toEqual([ONE]);
			expect(w.buttons(ONE)).toHaveLength(3);
		});
	}
});

it("opened with nothing to fix, the window says so and stays", async () => {
	const w = await openWindow(vault({ [live(ONE)]: page(ONE, ["on-the-page"]) }).host);
	expect(w.lines()).toEqual([COPY.empty]);
	expect(w.state()).toEqual(OPEN);
});

describe("a pick that did not happen never closes the window", () => {
	it("refused: the notice shows and the pair stays listed", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const v = vault(pair(ONE));
		v.host.restore = async () => { throw new Error("the copy of the current page could not be made"); };
		const w = await openWindow(v.host);
		w.buttons(ONE)[0]!.fire("click");
		await settle();
		vi.restoreAllMocks();
		expect(notices).toEqual([COPY.refused]);
		expect(w.state()).toEqual(OPEN);
		expect(w.pages()).toEqual([ONE]);
	});

	it("a PDF pair replaced by one with nothing to decide: the window stays and says there is nothing to fix", async () => {
		const v = vault(pair(PDF));
		v.host.pdfRestoreGuard = async () => undefined;
		const w = await openWindow(v.host);
		expect(w.pages(), "precondition: listed").toEqual([PDF]);
		const [shown] = listForks();
		v.disk.externalWrite(incoming(PDF), page(PDF, ["mine", "theirs"]));
		recordFork({ ...shown!, at: shown!.at + 1 });
		const before = [...v.disk.files];
		w.buttons(PDF)[1]!.fire("click");
		await settle();
		expect([...v.disk.files], "precondition: the old button changed nothing").toEqual(before);
		expect(w.state(), "closed on a pick that did nothing").toEqual(OPEN);
		expect(w.lines()).toEqual([COPY.empty]);
	});
});

describe("a window the user closed is left alone", () => {
	for (const [what, files] of [["the last pick", kept(ONE)], ["the first of two picks", { ...kept(ONE), ...kept(TWO) }]] as const) {
		it(`closed while ${what} is still running: not drawn in or closed again`, async () => {
			const v = vault(files);
			const w = await openWindow(v.host);
			const held = gate();
			v.disk.renameGate = held.promise;
			w.buttons(ONE)[0]!.fire("click");
			await settle();
			expect(v.disk.files.has(copyOf(ONE)), "precondition: the pick is still running").toBe(true);
			w.close();
			held.release();
			await settle();
			expect(v.disk.files.has(copyOf(ONE)), "precondition: the pick went through").toBe(false);
			expect(w.state()).toEqual(CLOSED);
			expect([...w.lines(), ...w.pages()], "drawn in after it was closed").toEqual([]);
		});
	}

	it("closed while the list is read again after a pick: not drawn in", async () => {
		const v = vault({ ...kept(ONE), ...kept(TWO) });
		const w = await openWindow(v.host);
		const held = gate();
		v.host.rename = async (from, to) => {
			await v.disk.rename(from, to);
			v.disk.readGate = held.promise;
		};
		w.buttons(ONE)[0]!.fire("click");
		await settle();
		expect(v.disk.files.has(copyOf(ONE)), "precondition: the pick went through").toBe(false);
		expect(w.pages(), "precondition: the list is still being read").toEqual([]);
		w.close();
		held.release();
		await settle();
		expect(w.state()).toEqual(CLOSED);
		expect([...w.lines(), ...w.pages()], "drawn in after it was closed").toEqual([]);
	});
});
