import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FakeAdapter } from "./FakeAdapter";
import { deviceNamePart, saveTmpFileName } from "./InkFolder";
import { contentStamp, PageStore } from "./PageStore";
import { resetForks, scanForForks, type ForkHost } from "./ForkResolution";

const DIR = ".handwriting";
const ID = "11111111-2222-3333-4444-555555555555";
const LIVE = `${DIR}/${ID}.json`;
const OLD = `${LIVE}.tmp`;
const KEPT = new RegExp(`^${DIR.replace(".", "\\.")}/${ID}\\.conflict-\\d+(?:-\\d+)?\\.json$`);

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	resetForks();
});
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
const ids = (p: { data: PageData } | null | undefined) => (p?.data.strokes ?? []).map((s) => s.id);
const scratchOf = (install: string) => `${DIR}/${saveTmpFileName({ pageId: ID, device: deviceNamePart(install) })}`;
const never = <T>() => new Promise<T>(() => undefined);
declare const setImmediate: (run: () => void) => unknown;
const turns = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>((go) => setImmediate(go));
};

class Disk extends FakeAdapter {
	locals = new Map<string, Map<string, unknown>>();
	hang: ((path: string) => boolean) | null = null;
	hangRename: ((from: string, to: string) => boolean) | null = null;
	beforeRename: ((from: string, to: string) => void) | null = null;
	afterRename: ((from: string, to: string) => void) | null = null;
	afterRead: ((path: string, n: number) => void) | null = null;
	failRead: ((path: string) => boolean) | null = null;
	private reads = new Map<string, number>();
	calls = 0;
	killAt: number | null = null;
	constructor() {
		super();
		this.refuseRenameOntoFile = true;
		this.dirs.add(DIR);
	}
	private killed(): boolean {
		this.calls++;
		return this.killAt !== null && this.calls >= this.killAt;
	}
	async list(dir: string) {
		if (this.killed()) return never<{ files: string[]; folders: string[] }>();
		const direct = (x: string) => x.slice(0, x.lastIndexOf("/")) === dir;
		return { files: [...this.files.keys()].filter(direct), folders: [...this.dirs].filter(direct) };
	}
	override exists(path: string): Promise<boolean> {
		return this.killed() ? never() : super.exists(path);
	}
	override stat(path: string) {
		return this.killed() ? never<Awaited<ReturnType<FakeAdapter["stat"]>>>() : super.stat(path);
	}
	override async read(path: string): Promise<string> {
		if (this.killed() || this.hang?.(path)) return never();
		if (this.failRead?.(path)) throw Object.assign(new Error(`EBUSY ${path}`), { code: "EBUSY" });
		const text = await super.read(path);
		const n = (this.reads.get(path) ?? 0) + 1;
		this.reads.set(path, n);
		this.afterRead?.(path, n);
		return text;
	}
	override write(path: string, data: string): Promise<void> {
		return this.killed() ? never() : super.write(path, data);
	}
	override async rename(from: string, to: string): Promise<void> {
		if (this.killed() || this.hangRename?.(from, to)) return never();
		this.beforeRename?.(from, to);
		await super.rename(from, to);
		this.afterRename?.(from, to);
	}
	override remove(path: string): Promise<void> {
		return this.killed() ? never() : super.remove(path);
	}
	store(install: string): PageStore {
		let local = this.locals.get(install);
		if (!local) this.locals.set(install, (local = new Map()));
		const own = local;
		const app = {
			vault: { adapter: this },
			loadLocalStorage: (key: string) => own.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => { if (value === null || value === undefined) own.delete(key); else own.set(key, value); },
		};
		const s = new PageStore(app as never, DIR);
		s.useDeviceId(install);
		return s;
	}
	restarted(): Disk {
		const d = new Disk();
		for (const dir of this.dirs) d.dirs.add(dir);
		for (const [p, t] of this.files) d.externalWrite(p, t);
		for (const [install, local] of this.locals) d.locals.set(install, new Map(local));
		return d;
	}
	holders(strokeId: string): string[] {
		return [...this.files.entries()].filter(([, t]) => {
			try { return (JSON.parse(t).strokes ?? []).some((s: InkStroke) => s.id === strokeId); } catch { return false; }
		}).map(([p]) => p);
	}
	scratch(): string[] {
		return [...this.files.keys()].filter((p) => p.startsWith(`${DIR}/${ID}`) && p.endsWith(".tmp")).sort();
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

async function liveOrListed(disk: Disk, strokeId: string): Promise<boolean> {
	const kept = await listed(disk);
	return disk.holders(strokeId).some((p) => p === LIVE || kept.includes(p));
}

function cutAtMoveAside(disk: Disk): Promise<void> {
	return new Promise((reached) => {
		disk.hangRename = (from, to) => {
			if (from !== LIVE || !KEPT.test(to)) return false;
			reached();
			return true;
		};
	});
}

async function cutSaveOnB(disk: Disk): Promise<void> {
	const b = disk.store("install-B");
	await b.saveNow(ID, page(1));
	const cut = cutAtMoveAside(disk);
	void b.saveNow(ID, page(1, 2));
	await cut;
	disk.hangRename = null;
	expect(disk.files.get(LIVE)).toBe(text(1));
	expect(disk.files.get(scratchOf("install-B"))).toBe(text(1, 2));
}

function cutBetweenRenames(disk: Disk, install = "install-A"): void {
	disk.externalWrite(`${DIR}/${ID}.conflict-1000.json`, text(1));
	disk.externalWrite(scratchOf(install), text(1, 2));
}

async function killEverywhere(setup: (disk: Disk) => void): Promise<{ lost: number[]; points: number }> {
	const lost: number[] = [];
	for (let at = 1; at < 500; at++) {
		const disk = new Disk();
		setup(disk);
		disk.calls = 0;
		disk.killAt = at;
		const finished = await Promise.race([disk.store("install-A").load(ID).then(() => true, () => true), turns(20).then(() => false)]);
		if (!finished && disk.calls < at) throw new Error(`the wait ended before call ${at}`);
		const again = await disk.restarted().store("install-A").load(ID);
		if (again === null || again.damaged || ids(again).join() !== "s-1,s-2") lost.push(at);
		if (finished && disk.calls < at) return { lost, points: at - 1 };
	}
	throw new Error("the open did not end within 500 calls");
}

describe("F1: a device never takes another device's cut save while that device can still put it in", () => {
	it("F1 control: B's own next open puts its cut save in", async () => {
		const disk = new Disk();
		await cutSaveOnB(disk);
		const reopened = await disk.store("install-B").load(ID);
		expect(ids(reopened)).toEqual(["s-1", "s-2"]);
	});

	it("F1: device A only opens the note first; A leaves B's scratch file, and B's next open puts its cut save in", async () => {
		const disk = new Disk();
		await cutSaveOnB(disk);
		const a = await disk.store("install-A").load(ID);
		expect(ids(a)).toEqual(["s-1"]);
		expect(disk.files.get(scratchOf("install-B")), "A leaves B's scratch file where it lies").toBe(text(1, 2));
		const reopened = await disk.store("install-B").load(ID);
		expect(ids(reopened), "B's own last stroke is back on its note").toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
	});
});

describe("F2: recovery puts a cut save in with one rename", () => {
	it("F2 control: with no kill, the open puts its own cut save in", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk);
		const opened = await disk.store("install-A").load(ID);
		expect(ids(opened)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
	});

	it("F2: killed while the open reads a moved copy of its own scratch file, the next open shows the newest page", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk);
		disk.hang = (p) => KEPT.test(p) && p !== `${DIR}/${ID}.conflict-1000.json`;
		void disk.store("install-A").load(ID);
		await turns(20);
		disk.hang = null;
		const again = await disk.store("install-A").load(ID);
		expect(ids(again), "the next open shows the newest page").toEqual(["s-1", "s-2"]);
	});

	it("F2 kill sweep, load with no live file, this install's own scratch file: every kill point leaves the save for the next open", async () => {
		const { lost, points } = await killEverywhere((disk) => cutBetweenRenames(disk));
		expect(points, "precondition: the open has steps to kill at").toBeGreaterThan(3);
		expect(lost, "kill points after which the next open did not show the save").toEqual([]);
	});

	it("F2 kill sweep, load with no live file, another install's scratch file: every kill point leaves the save for the next open", async () => {
		const { lost, points } = await killEverywhere((disk) => cutBetweenRenames(disk, "install-B"));
		expect(points).toBeGreaterThan(3);
		expect(lost).toEqual([]);
	});

	it("F2 kill sweep, this install's own save on record over the live page it was built on: every kill point leaves the save", async () => {
		const { lost, points } = await killEverywhere((disk) => {
			disk.externalWrite(LIVE, text(1));
			disk.externalWrite(scratchOf("install-A"), text(1, 2));
			disk.store("install-A").writeSaveRecord(ID, { tmp: scratchOf("install-A"), base: contentStamp(text(1)), self: contentStamp(text(1, 2)) });
		});
		expect(points).toBeGreaterThan(3);
		expect(lost).toEqual([]);
	});

	it("F2 kill sweep, the repair of a damaged live file from this install's own scratch file: every kill point leaves the save", async () => {
		const { lost, points } = await killEverywhere((disk) => {
			disk.externalWrite(LIVE, text(1).slice(0, 40));
			disk.externalWrite(scratchOf("install-A"), text(1, 2));
		});
		expect(points).toBeGreaterThan(3);
		expect(lost).toEqual([]);
	});
});

function cutBeforeMoveOnB(disk: Disk): void {
	disk.externalWrite(LIVE, text(1));
	disk.externalWrite(scratchOf("install-B"), text(1, 2));
	disk.store("install-B").writeSaveRecord(ID, { tmp: scratchOf("install-B"), base: contentStamp(text(1)), self: contentStamp(text(1, 2)) });
}

function ownSaveOnRecord(disk: Disk): void {
	disk.externalWrite(LIVE, text(1));
	disk.externalWrite(scratchOf("install-A"), text(1, 2));
	disk.store("install-A").writeSaveRecord(ID, { tmp: scratchOf("install-A"), base: contentStamp(text(1)), self: contentStamp(text(1, 2)) });
}

function landOnOwnBeforeRename(disk: Disk, bytes: string): void {
	let landed = false;
	disk.beforeRename = (from, to) => {
		if (landed || from !== scratchOf("install-A") || to !== LIVE) return;
		landed = true;
		disk.externalWrite(from, bytes);
	};
}

async function sweep(
	setup: (disk: Disk) => void,
	act: (store: PageStore) => Promise<unknown>,
	judge: (left: Disk) => Promise<string | null>,
	arm?: (disk: Disk) => void
): Promise<{ bad: string[]; points: number }> {
	const bad: string[] = [];
	for (let at = 1; at < 500; at++) {
		const disk = new Disk();
		setup(disk);
		arm?.(disk);
		disk.calls = 0;
		disk.killAt = at;
		const finished = await Promise.race([act(disk.store("install-A")).then(() => true, () => true), turns(20).then(() => false)]);
		if (!finished && disk.calls < at) throw new Error(`the wait ended before call ${at}`);
		const why = await judge(disk.restarted());
		if (why !== null) bad.push(`kill at call ${at}: ${why}`);
		if (finished && disk.calls < at) return { bad, points: at - 1 };
	}
	throw new Error("did not end within 500 calls");
}

const opensAs = (strokes: string, install = "install-A") => async (left: Disk): Promise<string | null> => {
	const again = await left.store(install).load(ID);
	if (again === null) return `next open blank; files ${[...left.files.keys()].sort().join(" ")}`;
	if (again.damaged) return "next open damaged";
	return ids(again).join() === strokes ? null : `next open shows [${ids(again).join()}]`;
};

const neverBlank = async (left: Disk): Promise<string | null> => {
	const again = await left.store("install-A").load(ID);
	if (again === null) return `next open blank; files ${[...left.files.keys()].sort().join(" ")}`;
	if (!again.damaged && again.data.strokes.length === 0) return "next open empty and writable";
	return null;
};

describe("R1: another device's cut save beside a live file is that device's", () => {
	it("R1: A opens first and draws s-3; A's save leaves B's file; B's reopen keeps s-2 in a listed copy and tells B; A is told nothing", async () => {
		const disk = new Disk();
		await cutSaveOnB(disk);
		const a = disk.store("install-A");
		expect(ids(await a.load(ID))).toEqual(["s-1"]);
		await a.saveNow(ID, page(1, 3));
		expect(disk.files.get(scratchOf("install-B")), "A's save leaves B's file").toBe(text(1, 2));
		expect(a.pendingConflict.has(ID), "A is told nothing of B's save").toBe(false);
		const b = disk.store("install-B");
		expect(ids(await b.load(ID))).toEqual(["s-1", "s-3"]);
		const holders = disk.holders("s-2");
		expect(holders, "s-2 in one file").toHaveLength(1);
		expect(await listed(disk), "the fork screen lists it").toContain(holders[0]);
		expect(b.pendingConflict.get(ID), "told on B, when B's next save lands").toEqual(holders);
	});

	it("R1a: A opens twice, then B opens: B's stroke is back, nothing kept or waiting on A", async () => {
		const disk = new Disk();
		cutBeforeMoveOnB(disk);
		const a = disk.store("install-A");
		expect(ids(await a.load(ID))).toEqual(["s-1"]);
		expect(ids(await a.load(ID))).toEqual(["s-1"]);
		expect(a.pendingConflict.has(ID)).toBe(false);
		expect(ids(await disk.store("install-B").load(ID))).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
		expect(await listed(disk)).toEqual([]);
	});

	it("R1b: B opens first, then A: both show B's stroke, no scratch file left", async () => {
		const disk = new Disk();
		cutBeforeMoveOnB(disk);
		expect(ids(await disk.store("install-B").load(ID))).toEqual(["s-1", "s-2"]);
		expect(ids(await disk.store("install-A").load(ID))).toEqual(["s-1", "s-2"]);
		expect(disk.scratch()).toEqual([]);
	});

	it("R1d: a kill at any point of A's open leaves B's cut save for B's next open", async () => {
		const { bad, points } = await sweep(cutBeforeMoveOnB, (a) => a.load(ID), opensAs("s-1,s-2", "install-B"));
		expect(points).toBeGreaterThan(3);
		expect(bad).toEqual([]);
	});

	it("R1f: Replace's look beside a live file and B's cut save refuses and moves nothing", async () => {
		const disk = new Disk();
		cutBeforeMoveOnB(disk);
		const before = new Map(disk.files);
		await expect(disk.store("install-A").load(ID, { restore: false, inspectReplace: () => {} })).rejects.toThrow();
		expect(new Map(disk.files)).toEqual(before);
	});
});

describe("R2: after A puts a cut save in, another device's cut save is still that device's", () => {
	it("R2: B's cut save that B can still put in by its record: A leaves it, and B's own open puts it in", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk);
		disk.externalWrite(scratchOf("install-B"), text(1, 2, 3));
		disk.store("install-B").writeSaveRecord(ID, { tmp: scratchOf("install-B"), base: contentStamp(text(1, 2)), self: contentStamp(text(1, 2, 3)) });
		const a = disk.store("install-A");
		expect(ids(await a.load(ID))).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(scratchOf("install-B")), "A leaves B's file where it lies").toBe(text(1, 2, 3));
		expect(a.pendingConflict.has(ID), "A is told nothing of B's save").toBe(false);
		expect(ids(await disk.store("install-B").load(ID)), "B's own last stroke is back on its note").toEqual(["s-1", "s-2", "s-3"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2, 3));
	});

	it("R2b: B's cut save that its record cannot put in (built on s-1): B's own open keeps it in a listed copy and tells B", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk);
		disk.externalWrite(scratchOf("install-B"), text(1, 3));
		disk.store("install-B").writeSaveRecord(ID, { tmp: scratchOf("install-B"), base: contentStamp(text(1)), self: contentStamp(text(1, 3)) });
		const a = disk.store("install-A");
		expect(ids(await a.load(ID))).toEqual(["s-1", "s-2"]);
		expect(a.pendingConflict.has(ID), "A, which did not draw s-3, is told nothing").toBe(false);
		const b = disk.store("install-B");
		expect(ids(await b.load(ID))).toEqual(["s-1", "s-2"]);
		expect(await liveOrListed(disk, "s-3"), "s-3 live or listed").toBe(true);
		expect(b.pendingConflict.get(ID)?.length ?? 0, "B, which drew s-3, is told").toBeGreaterThan(0);
	});

	it("R2 (both saves cut in the save itself): B's own open shows s-3 or tells B", async () => {
		const disk = new Disk();
		const b0 = disk.store("install-B");
		await b0.saveNow(ID, page(1));
		const cut = cutAtMoveAside(disk);
		void b0.saveNow(ID, page(1, 3));
		await cut;
		disk.hangRename = null;
		expect(disk.files.get(scratchOf("install-B"))).toBe(text(1, 3));
		await disk.rename(LIVE, `${DIR}/${ID}.conflict-1000.json`);
		disk.externalWrite(scratchOf("install-A"), text(1, 2));
		const a = disk.store("install-A");
		expect(ids(await a.load(ID))).toEqual(["s-1", "s-2"]);
		expect(a.pendingConflict.has(ID)).toBe(false);
		const b = disk.store("install-B");
		const reopened = await b.load(ID);
		expect(ids(reopened).includes("s-3") || b.pendingConflict.has(ID), "B, which drew s-3, shows it or is told").toBe(true);
		expect(await liveOrListed(disk, "s-3")).toBe(true);
	});
});

describe("R2d: Replace's look puts a cut save in with one rename", () => {
	for (const [name, install, cut] of [
		["this install's own name", "install-A", true],
		["another install's name", "install-B", false],
	] as const) {
		const setup = (disk: Disk) => {
			if (cut) cutBetweenRenames(disk, install);
			else disk.externalWrite(scratchOf(install), text(1, 2));
		};
		it(`R2d control (${name}): with no kill, Replace's look puts the cut save in and is told the page is not empty`, async () => {
			const disk = new Disk();
			setup(disk);
			const answer = await disk.store("install-A").load(ID, { restore: false, inspectReplace: () => {} }).then((r) => r, (e: Error) => e);
			expect(answer instanceof Error && answer.message === "occupied").toBe(true);
			expect(disk.files.get(LIVE)).toBe(text(1, 2));
			expect(disk.scratch()).toEqual([]);
		});
		it(`R2d (${name}): Replace's look killed at any step: the next open shows the cut save`, async () => {
			const { bad, points } = await sweep(setup, (a) => a.load(ID, { restore: false, inspectReplace: () => {} }), opensAs("s-1,s-2"));
			expect(points).toBeGreaterThan(5);
			expect(bad, "kill points after which the next open did not show the save").toEqual([]);
		});
	}
});

describe("R2e: a read that fails right after the record promotion's rename", () => {
	it("R2e: the note opens the save that went in, not the older page, and the next stroke keeps both", async () => {
		const disk = new Disk();
		ownSaveOnRecord(disk);
		let armed = false;
		disk.afterRename = (from, to) => { if (from === scratchOf("install-A") && to === LIVE) armed = true; };
		disk.failRead = (p) => {
			if (!armed || p !== LIVE) return false;
			armed = false;
			return true;
		};
		const a = disk.store("install-A");
		const opened = await a.load(ID);
		disk.failRead = null;
		expect(disk.files.get(LIVE), "the save is the live file").toBe(text(1, 2));
		expect(ids(opened), "the open shows the save the record promotion put in").toEqual(["s-1", "s-2"]);
		await a.saveNow(ID, page(1, 2, 3));
		expect(disk.files.get(LIVE)).toBe(text(1, 2, 3));
		expect(await liveOrListed(disk, "s-1")).toBe(true);
	});
});

describe("R2f, R2g: a page of this note that reads at the live name after the rename stays there", () => {
	it("R2f: a page lands on this install's own name before the record promotion's rename, the app killed where the live page would go back: the next open is not blank", async () => {
		const disk = new Disk();
		ownSaveOnRecord(disk);
		disk.afterRead = (p, n) => { if (p === scratchOf("install-A") && n === 1) disk.externalWrite(p, text(1, 2, 9)); };
		disk.hangRename = (from, to) => to === LIVE && KEPT.test(from);
		void disk.store("install-A").load(ID);
		await turns(20);
		disk.afterRead = null;
		const left = disk.restarted();
		const again = await left.store("install-A").load(ID);
		expect(again, "the next open is not blank").not.toBeNull();
		expect(again!.damaged).toBeFalsy();
		expect(left.files.get(LIVE), "the page that landed is the live file").toBe(text(1, 2, 9));
		expect(await liveOrListed(left, "s-1")).toBe(true);
	});

	it("R2f (no kill): the note opens the save on record; the page that landed stays the live file, and the next save keeps it as a listed copy", async () => {
		const disk = new Disk();
		ownSaveOnRecord(disk);
		landOnOwnBeforeRename(disk, text(1, 2, 3));
		const a = disk.store("install-A");
		const opened = await a.load(ID);
		disk.beforeRename = null;
		expect(ids(opened), "the bytes judged").toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE), "the page that landed is not moved off the live name").toBe(text(1, 2, 3));
		await a.saveNow(ID, page(1, 2, 4));
		expect(disk.files.get(LIVE)).toBe(text(1, 2, 4));
		expect(await liveOrListed(disk, "s-3"), "the page that landed is in a listed copy").toBe(true);
		expect(await liveOrListed(disk, "s-1")).toBe(true);
	});

	for (const [when, hook] of [
		["between the rename and the read", "rename"],
		["after the put-in's read", "read"],
	] as const) {
		it(`R2g (${when}): B's whole save put in with no live file, and B's next live file syncs in: it stays live, A opens B's save, A is told nothing, B opens its page`, async () => {
			const disk = new Disk();
			cutBetweenRenames(disk, "install-B");
			let renamed = false;
			let landed = false;
			const land = () => { if (renamed && !landed) { landed = true; disk.externalWrite(LIVE, text(1, 2, 7)); } };
			disk.afterRename = (from, to) => {
				if (from !== scratchOf("install-B") || to !== LIVE) return;
				renamed = true;
				if (hook === "rename") land();
			};
			disk.afterRead = (p) => { if (hook === "read" && p === LIVE) land(); };
			const a = disk.store("install-A");
			const opened = await a.load(ID);
			disk.afterRead = null;
			disk.afterRename = null;
			expect(landed, "precondition: B's live file landed").toBe(true);
			expect(ids(opened), "A opens the save it judged").toEqual(["s-1", "s-2"]);
			expect(disk.files.get(LIVE), "B's live file stays where it is").toBe(text(1, 2, 7));
			expect(a.pendingConflict.has(ID), "A, which did not draw s-7, is told nothing").toBe(false);
			expect(await listed(disk), "nothing of B's is moved to a copy").toEqual([`${DIR}/${ID}.conflict-1000.json`]);
			expect(ids(await disk.store("install-B").load(ID)), "B opens its page").toEqual(["s-1", "s-2", "s-7"]);
		});
	}
});

describe("R3-R5: kill sweeps the F2 cells do not cover", () => {
	it("R3: no live file, a cut save under the 1.5.4 name", async () => {
		const { bad, points } = await sweep((disk) => {
			disk.externalWrite(`${DIR}/${ID}.conflict-1000.json`, text(1));
			disk.externalWrite(OLD, text(1, 2));
		}, (a) => a.load(ID), opensAs("s-1,s-2"));
		expect(points).toBeGreaterThan(3);
		expect(bad).toEqual([]);
	});

	it("R4: a damaged live file repaired from another install's scratch file", async () => {
		const { bad, points } = await sweep((disk) => {
			disk.externalWrite(LIVE, text(1).slice(0, 40));
			disk.externalWrite(scratchOf("install-B"), text(1, 2));
		}, (a) => a.load(ID), opensAs("s-1,s-2"));
		expect(points).toBeGreaterThan(3);
		expect(bad).toEqual([]);
	});

	it("R5: no live file, this install's own cut save with another install's scratch file beside it", async () => {
		const { bad, points } = await sweep((disk) => {
			cutBetweenRenames(disk);
			disk.externalWrite(scratchOf("install-B"), text(1, 3));
		}, (a) => a.load(ID), async (left) => (await opensAs("s-1,s-2")(left)) ?? (left.holders("s-3").length > 0 ? null : "s-3 on no file"));
		expect(points).toBeGreaterThan(3);
		expect(bad).toEqual([]);
	});
});

describe("R6, R6b: bytes that are not a page of this note land on this install's own name before the rename", () => {
	function killAtPutBack(disk: Disk): void {
		let intoLive = 0;
		disk.hangRename = (_from, to) => to === LIVE && ++intoLive === 2;
	}

	it("R6: record promotion, killed before the live page is back: the next open shows it", async () => {
		const disk = new Disk();
		ownSaveOnRecord(disk);
		landOnOwnBeforeRename(disk, "{\"cut");
		killAtPutBack(disk);
		void disk.store("install-A").load(ID);
		await turns(20);
		const left = disk.restarted();
		const again = await left.store("install-A").load(ID);
		expect(again, "the next open is not blank").not.toBeNull();
		expect(ids(again)).toContain("s-1");
		expect((await listed(left)).map((p) => left.files.get(p)), "the bytes that landed are in a listed copy").toContain("{\"cut");
	});

	it("R6 (no kill): record promotion: the live page is back, the bytes that landed are listed, no scratch file left, and the note opens the save on record", async () => {
		const disk = new Disk();
		ownSaveOnRecord(disk);
		landOnOwnBeforeRename(disk, "{\"cut");
		const opened = await disk.store("install-A").load(ID);
		expect(ids(opened), "the save on record, on no file once the bytes landed on its name").toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1));
		expect((await listed(disk)).map((p) => disk.files.get(p))).toEqual(["{\"cut"]);
		expect(disk.scratch()).toEqual([]);
	});

	it("R6b: repair, killed before the damaged file is back: the note is not opened blank and writable", async () => {
		const disk = new Disk();
		const damaged = text(1).slice(0, 40);
		disk.externalWrite(LIVE, damaged);
		disk.externalWrite(scratchOf("install-A"), text(1, 2));
		landOnOwnBeforeRename(disk, "{\"cut");
		killAtPutBack(disk);
		void disk.store("install-A").load(ID);
		await turns(20);
		const left = disk.restarted();
		const again = await left.store("install-A").load(ID);
		expect(again, "the next open is not blank").not.toBeNull();
		expect(again!.damaged, "it stays read-only").toBe(true);
		expect([...left.files.values()], "the damaged bytes are on disk").toContain(damaged);
		expect((await listed(left)).map((p) => left.files.get(p)), "the bytes that landed are in a listed copy").toContain("{\"cut");
	});
});

describe("sweeps: bytes land on this install's own name before the rename, then a kill at every step", () => {
	it("record promotion, a cut-short save landing: the next open is never blank, and s-1 is live, listed or where the next open reads it", async () => {
		const { bad, points } = await sweep(ownSaveOnRecord, (a) => a.load(ID), async (left) => {
			const why = await neverBlank(left);
			if (why !== null) return why;
			return (await liveOrListed(left, "s-1")) ? null : `s-1 only in ${left.holders("s-1").join(" ")}`;
		}, (disk) => landOnOwnBeforeRename(disk, text(1, 2).slice(0, 50)));
		expect(points).toBeGreaterThan(5);
		expect(bad).toEqual([]);
	});

	it("record promotion, a whole page landing: the next open shows a page of this note with s-1", async () => {
		const { bad, points } = await sweep(ownSaveOnRecord, (a) => a.load(ID), async (left) => {
			const again = await left.store("install-A").load(ID);
			if (again === null || again.damaged) return again === null ? "next open blank" : "next open damaged";
			return ids(again)[0] === "s-1" ? null : `next open shows [${ids(again).join()}]`;
		}, (disk) => landOnOwnBeforeRename(disk, text(1, 2, 3)));
		expect(points).toBeGreaterThan(5);
		expect(bad).toEqual([]);
	});

	it("repair, a cut-short save landing: the next open is never blank and writable", async () => {
		const { bad, points } = await sweep((disk) => {
			disk.externalWrite(LIVE, text(1).slice(0, 40));
			disk.externalWrite(scratchOf("install-A"), text(1, 2));
		}, (a) => a.load(ID), neverBlank, (disk) => landOnOwnBeforeRename(disk, text(1, 2).slice(0, 50)));
		expect(points).toBeGreaterThan(5);
		expect(bad).toEqual([]);
	});

	it("repair, a whole page landing: the next open is never blank", async () => {
		const { bad, points } = await sweep((disk) => {
			disk.externalWrite(LIVE, text(1).slice(0, 40));
			disk.externalWrite(scratchOf("install-A"), text(1, 2));
		}, (a) => a.load(ID), neverBlank, (disk) => landOnOwnBeforeRename(disk, text(1, 2, 3)));
		expect(points).toBeGreaterThan(5);
		expect(bad).toEqual([]);
	});
});

describe("R7, R7b: a sync lands another device's page on the live name inside the put-in", () => {
	for (const [name, install] of [
		["this install's own name", "install-A"],
		["another install's name", "install-B"],
	] as const) {
		it(`R7 (${name}): the page lands right after the rename: the note opens the save it judged, and after the next save both pages are on disk`, async () => {
			const disk = new Disk();
			cutBetweenRenames(disk, install);
			let landed = false;
			disk.afterRename = (_from, to) => {
				if (!landed && to === LIVE) { landed = true; disk.externalWrite(LIVE, text(1, 9)); }
			};
			const a = disk.store("install-A");
			const opened = await a.load(ID);
			disk.afterRename = null;
			expect(landed).toBe(true);
			expect(ids(opened), "the save judged").toEqual(["s-1", "s-2"]);
			expect(disk.files.get(LIVE), "the page that landed stays where it is").toBe(text(1, 9));
			expect(a.pendingConflict.has(ID), "nothing told at the open").toBe(false);
			await a.saveNow(ID, opened!.data);
			expect(await liveOrListed(disk, "s-2"), "the recovered stroke s-2 is live or listed").toBe(true);
			expect(await liveOrListed(disk, "s-9"), "the other device's s-9 is live or listed").toBe(true);
		});
	}

	it("R7b: the page lands after the put-in's read of the live name: the note is not blank and nothing is lost", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk);
		let renamed = false;
		let landed = false;
		disk.afterRename = (_from, to) => { if (to === LIVE) renamed = true; };
		disk.afterRead = (path) => {
			if (renamed && !landed && path === LIVE) { landed = true; disk.externalWrite(LIVE, text(1, 9)); }
		};
		const a = disk.store("install-A");
		const opened = await a.load(ID);
		disk.afterRead = null;
		disk.afterRename = null;
		expect(landed).toBe(true);
		expect(opened, "not blank").not.toBeNull();
		expect(ids(opened)).toEqual(["s-1", "s-2"]);
		await a.saveNow(ID, opened!.data);
		expect(await liveOrListed(disk, "s-2"), "s-2 live or listed").toBe(true);
		expect(await liveOrListed(disk, "s-9"), "s-9 live or listed").toBe(true);
	});
});
