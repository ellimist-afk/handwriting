import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore, contentStamp } from "./PageStore";
import { PageData, emptyPage, parsePage, serializePage } from "../model/PageData";

// Flush recovery whose carrier remove fails on every try: the loads in a row, then the load where it works.

(globalThis as { window?: unknown }).window = globalThis;

const LIVE = ".handwriting/p1.json";
const CARRIER = `${LIVE}.flush`;
const TMP = `${LIVE}.tmp`;

function pageWith(...ids: string[]): PageData {
	const p = emptyPage("p1");
	p.surface = "inline";
	p.strokes = ids.map((id) => ({
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	}));
	return p;
}

const idsIn = (text: string | undefined): string[] => (text === undefined ? [] : parsePage(text, "p1").data.strokes.map((s) => s.id));

function put(d: FakeAdapter, path: string, text: string): void {
	d.files.set(path, text);
	d.mtimes.set(path, ++d.clock);
}

class Disk extends FakeAdapter {
	/** The carrier's remove throws, as for a file another process holds open. */
	removeFails = false;
	/** A page that lands at the live name just before the .tmp is moved there, once. */
	landOnce: string | null = null;
	override async rename(from: string, to: string): Promise<void> {
		if (from === TMP && to === LIVE && this.landOnce !== null) {
			put(this, LIVE, this.landOnce);
			this.landOnce = null;
		}
		if (this.files.has(to)) throw new Error("Destination file already exists!");
		return super.rename(from, to);
	}
	override async remove(path: string): Promise<void> {
		if (this.removeFails && path === CARRIER) throw Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
		return super.remove(path);
	}
}

const A = serializePage(pageWith("a0"));
const carrier = (base: string, page: PageData): string => `{"flushBase":${JSON.stringify(contentStamp(base))},"page":${serializePage(page)}}`;

type Arm = {
	name: string;
	lay: (d: Disk) => void;
	/** Which notice names the kept copy, and a stroke that copy holds and the live file lacks. */
	notice: "promoted" | "keptAside";
	lacked: string;
};

// One arm per remove of the carrier: after a promote, after a copy kept aside, after a file landed at the live name.
const arms: Arm[] = [
	{
		name: "the carrier's page is promoted (it erased a0)",
		lay: (d) => {
			put(d, LIVE, A);
			put(d, CARRIER, carrier(A, pageWith("b1")));
		},
		notice: "promoted",
		lacked: "a0",
	},
	{
		name: "the carrier was built on other bytes and is kept aside",
		lay: (d) => {
			put(d, LIVE, A);
			put(d, CARRIER, carrier(serializePage(pageWith("x9")), pageWith("b1")));
		},
		notice: "keptAside",
		lacked: "b1",
	},
	{
		name: "a page lands at the live name during the promote and the carrier is kept aside",
		lay: (d) => {
			put(d, LIVE, A);
			put(d, CARRIER, carrier(A, pageWith("a0", "b1")));
			d.landOnce = serializePage(pageWith("z7"));
		},
		notice: "keptAside",
		lacked: "b1",
	},
];

let disk: Disk;

function storeOn(d: Disk): { store: PageStore; said: { promoted: string[]; keptAside: string[] } } {
	const store = new PageStore({ vault: { adapter: d } } as never, ".handwriting");
	const said = { promoted: [] as string[], keptAside: [] as string[] };
	store.onFlushPromoted = (_id, keptAs) => said.promoted.push(keptAs);
	store.onFlushKeptAside = (_id, keptAs) => said.keptAside.push(keptAs);
	return { store, said };
}

const names = (): string[] => [...disk.files.keys()].sort();

beforeEach(() => {
	disk = new Disk();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("flush recovery: the carrier's remove fails on three loads in a row", () => {
	for (const arm of arms) {
		it(`${arm.name}: loads two and three add no file beside the page`, async () => {
			arm.lay(disk);
			disk.removeFails = true;
			const { store } = storeOn(disk);
			const after: string[][] = [];
			for (let i = 1; i <= 3; i++) {
				const loaded = await store.load("p1");
				expect(loaded?.damaged, `precondition: load ${i} is served locked`).toBe(true);
				expect(disk.files.has(CARRIER), `precondition: load ${i} leaves the carrier`).toBe(true);
				after.push(names());
			}
			expect(after[2], "the files beside the page after load three, against load one").toEqual(after[0]);
		});
	}
});

describe("flush recovery: the carrier's remove fails three times, then works", () => {
	for (const arm of arms) {
		it(`${arm.name}: the carrier goes and no file is added`, async () => {
			arm.lay(disk);
			disk.removeFails = true;
			const { store } = storeOn(disk);
			await store.load("p1");
			const first = names();
			await store.load("p1");
			await store.load("p1");
			disk.removeFails = false;
			const loaded = await store.load("p1");
			expect(loaded?.damaged ?? false, "the fourth load is not locked").toBe(false);
			expect(names(), "the files after the fourth load: load one's, less the carrier").toEqual(first.filter((k) => k !== CARRIER));
		});

		it(`${arm.name}: the kept copy holding ${arm.lacked} is named once, by the notice it had before`, async () => {
			arm.lay(disk);
			disk.removeFails = true;
			const { store, said } = storeOn(disk);
			for (let i = 1; i <= 3; i++) await store.load("p1");
			disk.removeFails = false;
			await store.load("p1");
			expect(idsIn(disk.files.get(LIVE)), `precondition: the live file lacks ${arm.lacked}`).not.toContain(arm.lacked);
			const other = arm.notice === "promoted" ? said.keptAside : said.promoted;
			expect(other, "the other notice").toEqual([]);
			const named = said[arm.notice];
			expect(named.length, "times named").toBe(1);
			expect(idsIn(disk.files.get(named[0] ?? "")), "the named copy").toContain(arm.lacked);
		});
	}

	for (const arm of arms) {
		it(`control, ${arm.name}: the remove works on load one, one copy, named once`, async () => {
			arm.lay(disk);
			const { store, said } = storeOn(disk);
			const loaded = await store.load("p1");
			expect(loaded?.damaged ?? false, "load one is not locked").toBe(false);
			expect(disk.files.has(CARRIER), "the carrier").toBe(false);
			const named = said[arm.notice];
			expect(named.length, "times named").toBe(1);
			expect(idsIn(disk.files.get(named[0] ?? "")), "the named copy").toContain(arm.lacked);
		});
	}
});

describe("flush recovery: a carrier whose page is already the live file's bytes", () => {
	it("on a first load the carrier goes, no file is added, nothing is named, and the page is served", async () => {
		const page = pageWith("a0", "b1");
		// The live file as the load writes a promoted page: the carrier's page read back and written out.
		put(disk, LIVE, serializePage(parsePage(serializePage(page), "p1").data));
		put(disk, CARRIER, carrier(A, page));
		const before = names();
		const { store, said } = storeOn(disk);
		const loaded = await store.load("p1");
		expect(loaded?.damaged ?? false, "the load is not locked").toBe(false);
		expect(loaded?.data.strokes.map((s) => s.id), "the page served").toEqual(["a0", "b1"]);
		expect(names(), "the files after the load: as before, less the carrier").toEqual(before.filter((k) => k !== CARRIER));
		expect(said, "notices").toEqual({ promoted: [], keptAside: [] });
	});
});
