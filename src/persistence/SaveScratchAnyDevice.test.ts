import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FakeAdapter } from "./FakeAdapter";
import { deviceNamePart, saveTmpFileName } from "./InkFolder";
import { PageStore } from "./PageStore";
import { resetForks, scanForForks, type ForkHost } from "./ForkResolution";

const DIR = ".handwriting";
const ID = "11111111-2222-3333-4444-555555555555";
const LIVE = `${DIR}/${ID}.json`;
const KEPT = new RegExp(`^${DIR.replace(".", "\\.")}/${ID}\\.conflict-\\d+(?:-\\d+)?\\.json$`);

beforeEach(() => { vi.stubGlobal("window", globalThis); resetForks(); });
afterEach(() => { resetForks(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mark(i: number): InkStroke {
	const points = [
		{ x: i + 0.17, y: 123.01, pressure: 0.412, t: 0 },
		{ x: i + 4.92, y: 104.25 + i, pressure: 0.893, t: 21 },
	];
	return { id: "s-" + i, createdAt: 900 + i, tool: "pen", color: "#235aa1", width: 1.219, points, bbox: computeBBox(points, 2.438) };
}
const page = (...marks: number[]): PageData => ({ ...emptyPage(ID), surface: "inline", strokes: marks.map(mark) });
const text = (...marks: number[]) => serializePage(page(...marks));
const ids = (p: PageData) => p.strokes.map((s) => s.id);
const scratchOf = (install: string) => `${DIR}/${saveTmpFileName({ pageId: ID, device: deviceNamePart(install) })}`;

class Disk extends FakeAdapter {
	local = new Map<string, unknown>();
	lists = 0;
	constructor() {
		super();
		this.refuseRenameOntoFile = true;
		this.dirs.add(DIR);
	}
	async list(dir: string) {
		this.lists++;
		const direct = (x: string) => x.slice(0, x.lastIndexOf("/")) === dir;
		return { files: [...this.files.keys()].filter(direct), folders: [...this.dirs].filter(direct) };
	}
	store(install: string): PageStore {
		const local = this.local;
		const app = {
			vault: { adapter: this },
			loadLocalStorage: (key: string) => local.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => { if (value === null || value === undefined) local.delete(key); else local.set(key, value); },
		};
		const s = new PageStore(app as never, DIR);
		s.useDeviceId(install);
		return s;
	}
	copy(): Disk {
		const d = new Disk();
		for (const [p, t] of this.files) d.externalWrite(p, t);
		return d;
	}
	holders(strokeId: string): string[] {
		return [...this.files.entries()].filter(([, t]) => {
			try { return (JSON.parse(t).strokes ?? []).some((s: InkStroke) => s.id === strokeId); } catch { return false; }
		}).map(([p]) => p);
	}
	beside(): string[] {
		return [...this.files.keys()].filter((p) => p.startsWith(`${DIR}/${ID}`)).sort();
	}
}

async function listed(disk: Disk): Promise<string[]> {
	const host = {
		list: async (folder: string) => (await disk.list(folder)).files,
		read: (p: string) => disk.read(p),
		stat: (p: string) => disk.stat(p),
	} as unknown as ForkHost;
	return (await scanForForks(host, DIR)).filter((r) => r.pageId === ID).map((r) => r.incomingPath).sort();
}

describe("a save's scratch file from any device is picked up", () => {
	it("A: the live file moved aside and device B's scratch file synced to device A: A opens both strokes", async () => {
		const disk = new Disk();
		disk.externalWrite(`${DIR}/${ID}.conflict-1000.json`, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const a = await disk.store("install-A").load(ID);
		expect(a !== null && !a.damaged, "device A opens a page").toBe(true);
		expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE), "B's page is the live file").toBe(text(1, 2));
		expect(disk.files.has(scratchOf("install-B"))).toBe(false);
	});

	it("A2: device A's live file damaged beside device B's whole scratch file: the repair puts B's page in", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1).slice(0, 40));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const a = await disk.store("install-A").load(ID);
		expect(a !== null && !a.damaged, "the note is not locked").toBe(true);
		expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
		expect([...disk.files.keys()].some((p) => p.includes(".damaged-")), "the damaged bytes are kept").toBe(true);
	});

	it("B: two other devices' scratch files, no live file: the newer opens, the older is left for its device, whose next open keeps it listed and tells it", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.externalWrite(scratchOf("install-C"), text(1, 3));
		const store = disk.store("install-A");
		const a = await store.load(ID);
		expect(a !== null && !a.damaged).toBe(true);
		expect(ids(a!.data), "the newer scratch file opens").toEqual(["s-1", "s-3"]);
		expect(disk.files.get(scratchOf("install-B")), "B's file is left where it lies, for B").toBe(text(1, 2));
		expect(await listed(disk), "nothing of B's is kept here").toEqual([]);
		expect(store.pendingConflict.has(ID), "and this device, which did not draw s-2, is told nothing").toBe(false);
		const b = disk.store("install-B");
		expect(ids((await b.load(ID))!.data)).toEqual(["s-1", "s-3"]);
		const kept = await listed(disk);
		for (const s of ["s-1", "s-2", "s-3"]) {
			const where = disk.holders(s);
			expect(where.includes(LIVE) || where.some((p) => kept.includes(p)), `${s} is live or in a listed copy`).toBe(true);
		}
		expect(disk.holders("s-2").filter((p) => KEPT.test(p) && kept.includes(p))).toHaveLength(1);
		expect(b.pendingConflict.get(ID), "told on B").toEqual(disk.holders("s-2"));
		expect(disk.beside().filter((p) => p.endsWith(".tmp")), "no scratch file left").toEqual([]);
	});

	it("C: device B's scratch file with a new stroke beside a valid live file: A opens the live file and leaves B's for B", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const a = await disk.store("install-A").load(ID);
		expect(ids(a!.data), "never promoted over a valid live file").toEqual(["s-1"]);
		expect(disk.files.get(LIVE)).toBe(text(1));
		expect(disk.files.get(scratchOf("install-B")), "B's scratch file is left where it lies").toBe(text(1, 2));
		expect(await listed(disk), "nothing of B's is kept here").toEqual([]);
	});

	it("C2: device B's scratch file holding exactly the live bytes: dropped, one file left", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1, 2));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const a = await disk.store("install-A").load(ID);
		expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.beside()).toEqual([LIVE]);
		expect(await listed(disk)).toEqual([]);
	});

	it("D: the note deleted on device A beside device B's scratch file: none left, B's page in the ink trash", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const a = disk.store("install-A");
		expect(await a.remove(ID)).toBe(true);
		expect(disk.beside(), "nothing of the page left beside it").toEqual([]);
		expect(disk.holders("s-2").filter((p) => p.startsWith(`${DIR}/trash/${ID}-`)), "B's page is in the ink trash").toHaveLength(1);
		const back = await disk.store("install-A").load(ID);
		expect(ids(back!.data)).toEqual(["s-1"]);
	});

	it("R: Replace's look at the page with only device B's scratch file: not empty, and B's page is put in", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const said: Array<boolean | undefined> = [];
		const a = disk.store("install-A");
		const answer = await a.load(ID, { inspectReplace: (occupied) => said.push(occupied) }).then((r) => r, (e: Error) => e);
		expect(answer instanceof Error && answer.message === "occupied", "Replace is told the page is not empty").toBe(true);
		expect(said).toContain(true);
		expect(disk.files.get(LIVE), "B's page is the live file").toBe(text(1, 2));
	});

	it("restored: install X's last rename refused, session lost, vault restored on install Y: Y opens both strokes", async () => {
		const disk = new Disk();
		const x = disk.store("install-X");
		await x.saveNow(ID, page(1));
		expect(disk.files.get(LIVE)).toBe(text(1));
		disk.failRenameTimes = 1;
		disk.failRenameWhen = (from, to) => from === scratchOf("install-X") && to === LIVE;
		await x.saveNow(ID, page(1, 2));
		expect(x.hasQueuedWrite(ID), "the save waits for a retry the lost session never makes").toBe(true);
		const restored = disk.copy();
		expect(restored.files.has(scratchOf("install-X"))).toBe(true);
		expect(parsePage(restored.files.get(scratchOf("install-X"))!, ID).data.strokes).toHaveLength(2);
		const y = await restored.store("install-Y").load(ID);
		expect(y !== null && !y.damaged, "install Y opens a page").toBe(true);
		expect(ids(y!.data)).toEqual(["s-1", "s-2"]);
		expect(restored.files.get(LIVE)).toBe(text(1, 2));
	});

	it("control: the install that made the scratch file promotes it, and a look with nothing to find adds nothing", async () => {
		const disk = new Disk();
		disk.externalWrite(`${DIR}/${ID}.conflict-1000.json`, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const b = await disk.store("install-B").load(ID);
		expect(ids(b!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
		const plain = new Disk();
		plain.externalWrite(LIVE, text(1));
		const p = await plain.store("install-A").load(ID);
		expect(ids(p!.data)).toEqual(["s-1"]);
		expect(plain.beside()).toEqual([LIVE]);
	});
});
