import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, type PageData, serializePage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FakeAdapter } from "./FakeAdapter";
import { deviceNamePart } from "./InkFolder";
import { PageStore, WRITE_ATTEMPTS, WRITE_RETRY_MS } from "./PageStore";
import { resetForks } from "./ForkResolution";

const folder = ".handwriting", id = "page-swap", live = `${folder}/${id}.json`, oldTmp = `${live}.tmp`;
const DEV = "a1b2c3d4-0000-4000-8000-000000000001";
const KEPT = new RegExp(`^${folder.replace(".", "\\.")}/${id}\\.conflict-\\d+(?:-\\d+)?\\.json$`);

beforeEach(() => { vi.stubGlobal("window", globalThis); resetForks(); });
afterEach(() => { resetForks(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mark(i: number): InkStroke {
	const points = [
		{ x: i + 0.17, y: 123.01, pressure: 0.412, t: 0 },
		{ x: i + 4.92, y: 104.25 + i, pressure: 0.893, t: 21 },
	];
	return { id: "s-" + i, createdAt: 900 + i, tool: "pen", color: "#235aa1", width: 1.219, points, bbox: computeBBox(points, 2.438) };
}
const page = (...marks: number[]): PageData => ({ ...emptyPage(id), surface: "inline", strokes: marks.map(mark) });
const ids = (p: PageData) => p.strokes.map((s) => s.id);
const isTmpOfPage = (path: string) => path.startsWith(`${folder}/${id}`) && path.endsWith(".tmp");

class Disk extends FakeAdapter {
	afterWrite: ((path: string, text: string) => void) | null = null;
	afterRename: ((from: string, to: string) => void) | null = null;
	beforeRename: ((from: string, to: string) => void) | null = null;
	onExists: ((path: string) => void) | null = null;
	liveReads = 0;
	readFailsOnce: string | null = null;
	cutAt: ((from: string, to: string) => boolean) | null = null;
	cutReached!: Promise<void>;
	private reach!: () => void;
	constructor(text: string | null = serializePage(page(1))) {
		super();
		this.refuseRenameOntoFile = true;
		this.dirs.add(folder);
		if (text !== null) this.externalWrite(live, text);
		this.cutReached = new Promise((r) => (this.reach = r));
	}
	override async write(path: string, text: string) {
		await super.write(path, text);
		this.afterWrite?.(path, text);
	}
	override async exists(path: string) {
		this.onExists?.(path);
		return super.exists(path);
	}
	override async read(path: string) {
		if (path === live) this.liveReads++;
		if (this.readFailsOnce === path) {
			this.readFailsOnce = null;
			throw new Error(`EBUSY injected read ${path}`);
		}
		return super.read(path);
	}
	override async rename(from: string, to: string) {
		this.beforeRename?.(from, to);
		if (this.cutAt?.(from, to)) {
			this.cutAt = null;
			this.reach();
			return new Promise<void>(() => {});
		}
		await super.rename(from, to);
		this.afterRename?.(from, to);
	}
	async list(dir: string) {
		const direct = (x: string) => x.slice(0, x.lastIndexOf("/")) === dir;
		return { files: [...this.files.keys()].filter(direct), folders: [...this.dirs].filter(direct) };
	}
	local = new Map<string, unknown>();
	store(): PageStore {
		const local = this.local;
		const app = {
			vault: { adapter: this },
			loadLocalStorage: (key: string) => local.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => { if (value === null || value === undefined) local.delete(key); else local.set(key, value); },
		};
		const s = new PageStore(app as never);
		s.useDeviceId(DEV);
		return s;
	}
	holders(strokeId: string): string[] {
		return [...this.files.entries()].filter(([, text]) => {
			try { return (JSON.parse(text).strokes ?? []).some((s: InkStroke) => s.id === strokeId); } catch { return false; }
		}).map(([path]) => path);
	}
}

function listen(store: PageStore) {
	const said: string[] = [];
	store.onConflict = (_p, kept) => said.push(`conflict ${kept}`);
	store.onFlushKeptAside = (_p, kept) => said.push(`kept-aside ${kept}`);
	store.onWriteError = ((_p: string, err: string) => said.push(`error ${err}`)) as never;
	return said;
}

async function loaded(store: PageStore): Promise<PageData> {
	const p = await store.load(id);
	expect(p !== null && !p.damaged && p.futureVersion === undefined).toBe(true);
	return p!.data;
}

const peerText = serializePage(page(1, 3));

describe("a save lands only when the live file reads back as its bytes", () => {
	it("swap: another device's bytes on this save's temporary file are never acked as landed", async () => {
		const a = new Disk();
		let swaps = 0;
		a.afterWrite = (path) => {
			if (swaps === 0 && isTmpOfPage(path)) { a.externalWrite(path, peerText); swaps++; }
		};
		const left = a.store();
		await loaded(left);
		const mine = page(1, 2);
		await left.saveNow(id, mine);
		expect(swaps).toBe(1);
		expect(left.hasLanded(mine)).toBe(false);
		expect(left.hasQueuedWrite(id)).toBe(true);
		expect(a.files.get(live)).toBe(peerText);
		await left.flush();
		const cold = await loaded(a.store());
		expect(ids(cold)).toEqual(["s-1", "s-2"]);
		expect(a.holders("s-2")).toContain(live);
		expect(a.holders("s-3").filter((p) => KEPT.test(p))).toHaveLength(1);
		expect([...a.files.keys()].filter(isTmpOfPage)).toEqual([]);
	});

	it("replaced: the live file replaced right after the rename is kept, and the save is not landed", async () => {
		const a = new Disk();
		let hits = 0;
		a.afterRename = (from, to) => {
			if (hits === 0 && to === live && isTmpOfPage(from)) { a.externalWrite(live, peerText); hits++; }
		};
		const left = a.store();
		await loaded(left);
		const mine = page(1, 2);
		await left.saveNow(id, mine);
		expect(hits).toBe(1);
		expect(left.hasLanded(mine)).toBe(false);
		expect(left.hasQueuedWrite(id)).toBe(true);
		expect(a.files.get(live)).toBe(peerText);
		expect(a.holders("s-1").filter((p) => KEPT.test(p))).toHaveLength(1);
		await left.flush();
		const cold = await loaded(a.store());
		expect(ids(cold)).toEqual(["s-1", "s-2"]);
		expect(a.holders("s-3").filter((p) => KEPT.test(p))).toHaveLength(1);
		expect([...a.files.keys()].filter((p) => KEPT.test(p))).toHaveLength(1);
	});

	it("poll: the change check stays shut while a save is unverified", async () => {
		const a = new Disk();
		let swaps = 0;
		a.afterWrite = (path) => {
			if (swaps === 0 && isTmpOfPage(path)) { a.externalWrite(path, peerText); swaps++; }
		};
		const left = a.store();
		await loaded(left);
		await left.saveNow(id, page(1, 2));
		expect(swaps).toBe(1);
		expect(await left.externallyChanged(id)).toBe(false);
		expect(left.hasQueuedWrite(id)).toBe(true);
		await left.flush();
	});

	it("cold-new: a cold load with only a new-name temporary file promotes it", async () => {
		const a = new Disk(null);
		const name = `${folder}/${id}+save-${deviceNamePart(DEV)}.json.tmp`;
		a.externalWrite(name, serializePage(page(1, 2)));
		const b = a.store();
		const said = listen(b);
		const cold = await loaded(b);
		expect(ids(cold)).toEqual(["s-1", "s-2"]);
		expect([...a.files.keys()]).toEqual([live]);
		expect(said).toEqual([]);
	});

	it("cut-own: temporary file whole, live file not moved, app gone; cold load opens the new stroke", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		a.cutAt = (from) => from === live;
		void left.saveNow(id, page(1, 2));
		await a.cutReached;
		expect([...a.files.keys()].filter(isTmpOfPage)).toHaveLength(1);
		expect(a.files.get(live)).toBe(serializePage(page(1)));
		const b = a.store();
		const said = listen(b);
		const cold = await loaded(b);
		expect(ids(cold)).toEqual(["s-1", "s-2"]);
		expect([...a.files.keys()]).toEqual([live]);
		expect(said).toEqual([]);
	});

	it("cut-moved: the same cut, then another device replaces the live file; both are kept, the leftover offered", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		a.cutAt = (from) => from === live;
		void left.saveNow(id, page(1, 2));
		await a.cutReached;
		a.externalWrite(live, peerText);
		const b = a.store();
		const cold = await loaded(b);
		expect(ids(cold)).toEqual(["s-1", "s-3"]);
		expect(a.files.get(live)).toBe(peerText);
		expect(a.holders("s-2").filter((p) => KEPT.test(p))).toHaveLength(1);
		expect([...a.files.keys()].filter(isTmpOfPage)).toEqual([]);
	});

	it("old-name: a whole 1.5.4-name leftover beside a valid live file is offered, never promoted", async () => {
		const a = new Disk();
		a.externalWrite(oldTmp, serializePage(page(1, 2)));
		const cold = await loaded(a.store());
		expect(ids(cold)).toEqual(["s-1"]);
		expect(a.files.get(live)).toBe(serializePage(page(1)));
		expect(a.holders("s-2").filter((p) => KEPT.test(p))).toHaveLength(1);
		expect(a.files.has(oldTmp)).toBe(false);
	});

	it("old-same: a 1.5.4-name leftover equal to the live file is dropped", async () => {
		const a = new Disk();
		a.externalWrite(oldTmp, serializePage(page(1)));
		const cold = await loaded(a.store());
		expect(ids(cold)).toEqual(["s-1"]);
		expect([...a.files.keys()]).toEqual([live]);
	});

	it("control: a clean save leaves one file and says nothing", async () => {
		const a = new Disk();
		const left = a.store();
		const said = listen(left);
		const errors = vi.spyOn(console, "error");
		await loaded(left);
		const mine = page(1, 2);
		await left.saveNow(id, mine);
		expect(left.hasLanded(mine)).toBe(true);
		expect(left.hasQueuedWrite(id)).toBe(false);
		expect([...a.files.keys()]).toEqual([live]);
		expect(a.files.get(live)).toBe(serializePage(mine));
		expect(said).toEqual([]);
		expect(errors).not.toHaveBeenCalled();
	});

	it("control: a cut with no live file is promoted at the next cold load", async () => {
		const a = new Disk(null);
		const left = a.store();
		a.cutAt = (from, to) => to === live && isTmpOfPage(from);
		void left.saveNow(id, page(1, 2));
		await a.cutReached;
		const b = a.store();
		const said = listen(b);
		const cold = await loaded(b);
		expect(ids(cold)).toEqual(["s-1", "s-2"]);
		expect([...a.files.keys()]).toEqual([live]);
		expect(said).toEqual([]);
	});

	it("name: a routine save writes this install's one scratch name and makes no other new name", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		const created: string[][] = [], removed: string[][] = [];
		for (const n of [2, 3, 4]) {
			const before = new Set(a.files.keys()), seen = new Set<string>(), gone = new Set<string>();
			a.log.length = 0;
			await left.saveNow(id, page(1, n));
			for (const line of a.log) {
				const m = /^(write|rename|remove) (\S+)(?: -> (\S+))?$/.exec(line);
				if (!m) continue;
				const made = m[1] === "rename" ? m[3]! : m[1] === "write" ? m[2]! : null;
				if (made !== null && !before.has(made)) seen.add(made);
				if (m[1] === "remove" || m[1] === "rename") gone.add(m[2]!);
			}
			created.push([...seen].sort());
			removed.push([...gone].filter((p) => !a.files.has(p)).sort());
		}
		const scratch = `${folder}/${id}+save-${deviceNamePart(DEV)}.json.tmp`;
		for (const [i, names] of created.entries()) {
			expect(names.filter((p) => p.endsWith(".tmp"))).toEqual([scratch]);
			expect(names.filter((p) => !p.endsWith(".tmp"))).toHaveLength(1);
			expect(names.filter((p) => !p.endsWith(".tmp")).every((p) => KEPT.test(p))).toBe(true);
			expect(removed[i]).toEqual(expect.arrayContaining([scratch, ...names.filter((p) => KEPT.test(p))]));
		}
		expect([...a.files.keys()]).toEqual([live]);
	});

	it("retry: a retry's rename of this store's whole scratch file is landed only when the live file reads back", async () => {
		const a = new Disk(null);
		const left = a.store();
		a.failRenameTimes = 1;
		a.failRenameWhen = (from, to) => to === live && isTmpOfPage(from);
		const mine = page(1, 2);
		await left.saveNow(id, mine);
		expect(left.hasLanded(mine)).toBe(false);
		expect([...a.files.keys()].filter(isTmpOfPage)).toHaveLength(1);
		let hits = 0;
		a.afterRename = (from, to) => {
			if (hits === 0 && to === live && isTmpOfPage(from)) { a.externalWrite(live, peerText); hits++; }
		};
		await left.flush();
		expect(hits).toBe(1);
		expect(left.hasLanded(mine)).toBe(false);
		expect(left.hasQueuedWrite(id)).toBe(true);
		expect(a.files.get(live)).toBe(peerText);
		await left.flush();
		expect(left.hasLanded(mine)).toBe(true);
		const cold = await loaded(a.store());
		expect(ids(cold)).toEqual(["s-1", "s-2"]);
		expect(a.holders("s-3").filter((p) => KEPT.test(p))).toHaveLength(1);
	});

	it("lost: with this device's record gone, a cut leftover beside the live file is offered, never promoted", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		a.cutAt = (from) => from === live;
		void left.saveNow(id, page(1, 2));
		await a.cutReached;
		a.local.clear();
		const cold = await loaded(a.store());
		expect(ids(cold)).toEqual(["s-1"]);
		expect(a.files.get(live)).toBe(serializePage(page(1)));
		expect(a.holders("s-2").filter((p) => KEPT.test(p))).toHaveLength(1);
		expect([...a.files.keys()].filter(isTmpOfPage)).toEqual([]);
	});

	it("stale: this install's leftover whose bytes are not the recorded ones is offered, never promoted", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		a.cutAt = (from) => from === live;
		void left.saveNow(id, page(1, 2));
		await a.cutReached;
		const scratch = [...a.files.keys()].filter(isTmpOfPage);
		expect(scratch).toHaveLength(1);
		a.externalWrite(scratch[0]!, serializePage(page(1, 5)));
		const cold = await loaded(a.store());
		expect(ids(cold)).toEqual(["s-1"]);
		expect(a.holders("s-5").filter((p) => KEPT.test(p))).toHaveLength(1);
		expect([...a.files.keys()].filter(isTmpOfPage)).toEqual([]);
	});

	it("notice: a save that never reads back hands the notice the live file's path and no word of the error", async () => {
		const a = new Disk();
		let hits = 0;
		a.afterRename = (from, to) => {
			if (to === live && isTmpOfPage(from)) { a.externalWrite(live, peerText); hits++; }
		};
		const left = a.store();
		await loaded(left);
		const said = listen(left);
		const mine = page(1, 2);
		vi.useFakeTimers();
		try {
			const saving = left.saveNow(id, mine);
			for (let i = 0; i <= WRITE_ATTEMPTS; i++) await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 500);
			await saving;
		} finally {
			vi.useRealTimers();
		}
		expect(hits).toBeGreaterThanOrEqual(WRITE_ATTEMPTS);
		expect(left.hasLanded(mine)).toBe(false);
		const told = said.filter((s) => s.startsWith("error "));
		expect(told).toEqual([`error ${live}`]);
		expect(told.join(" ")).not.toMatch(/SaveNotLanded|read back|bytes|different|unreadable/);
		expect(left.hasQueuedWrite(id)).toBe(true);
		expect(a.files.get(live)).toBe(peerText);
	});

	it("promote-moved: the live file replaced just before the promotion moves it aside is kept and offered", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		a.cutAt = (from) => from === live;
		void left.saveNow(id, page(1, 2));
		await a.cutReached;
		let swapped = 0;
		a.beforeRename = (from, to) => {
			if (swapped === 0 && from === live && KEPT.test(to)) { a.externalWrite(live, peerText); swapped++; }
		};
		const b = a.store();
		const cold = await loaded(b);
		expect(swapped, "premise: the live file was replaced just before the move aside").toBe(1);
		expect(ids(cold)).toEqual(["s-1", "s-2"]);
		expect(a.files.get(live)).toBe(serializePage(page(1, 2)));
		expect(a.holders("s-3").filter((p) => KEPT.test(p)), "the other device's bytes, moved aside, are kept").toHaveLength(1);
		expect([...a.files.keys()].filter(isTmpOfPage)).toEqual([]);
	});

	it("drop-moved: a leftover equal to the live file the load read stays when the live file changes before the queue settles it", async () => {
		const a = new Disk();
		a.externalWrite(oldTmp, serializePage(page(1)));
		const ownScratch = `${folder}/${id}+save-${deviceNamePart(DEV)}.json.tmp`;
		let swapped = 0, last = "";
		a.onExists = (path) => {
			if (swapped === 0 && path === oldTmp && last === ownScratch && a.liveReads > 0) { a.externalWrite(live, peerText); swapped++; }
			last = path;
		};
		const cold = await loaded(a.store());
		expect(swapped, "premise: the live file was replaced after the load read it").toBe(1);
		expect(ids(cold)).toEqual(["s-1"]);
		expect(a.files.get(live), "the other device's live file is untouched").toBe(peerText);
		expect(a.files.get(oldTmp), "the leftover stays for the next load").toBe(serializePage(page(1)));
	});

	function failReadBackOnce(a: Disk): () => boolean {
		let fired = false;
		a.afterRename = (from, to) => {
			if (!fired && isTmpOfPage(from) && to === live) { fired = true; a.readFailsOnce = live; }
		};
		return () => fired;
	}

	it("unreadable: a live file that cannot be read back is not landed, the save stays queued, and nothing is said", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		const said = listen(left);
		const fired = failReadBackOnce(a);
		const mine = page(1, 2);
		await left.saveNow(id, mine);
		expect(fired(), "premise: the read-back met the failing read").toBe(true);
		expect(left.hasLanded(mine), "an unreadable read-back is not landed").toBe(false);
		expect(left.hasQueuedWrite(id), "the save stays queued").toBe(true);
		expect(said).toEqual([]);
	});

	it("own-retry: after an unreadable read-back of this session's own bytes, the retry lands with no conflict notice and no copy", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		const said = listen(left);
		const fired = failReadBackOnce(a);
		const mine = page(1, 2);
		await left.saveNow(id, mine);
		expect(fired(), "premise: the read-back met the failing read").toBe(true);
		expect(left.hasLanded(mine), "premise: not landed").toBe(false);
		expect(ids(JSON.parse(a.files.get(live)!)), "premise: this session's bytes are live").toEqual(["s-1", "s-2"]);
		await left.flush();
		expect(left.hasLanded(mine), "premise: the retry landed").toBe(true);
		expect(said, "no notice names this session's own bytes as changed outside it").toEqual([]);
		expect([...a.files.keys()], "no conflict copy of this session's own bytes").toEqual([live]);
	});

	it("own-whole: the same when the bytes renamed in are a failed landing's whole scratch file", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		const said = listen(left);
		a.failRenameTimes = 1;
		a.failRenameWhen = (from, to) => to === live && isTmpOfPage(from);
		const mine = page(1, 2);
		await left.saveNow(id, mine);
		expect(a.files.has(live), "premise: the landing failed with nothing at the live path").toBe(false);
		const fired = failReadBackOnce(a);
		await left.flush();
		expect(fired(), "premise: the whole scratch file's read-back met the failing read").toBe(true);
		expect(left.hasLanded(mine), "premise: not landed").toBe(false);
		await left.flush();
		expect(left.hasLanded(mine), "premise: the retry landed").toBe(true);
		expect(said, "no notice names this session's own bytes as changed outside it").toEqual([]);
		expect([...a.files.keys()], "no conflict copy of this session's own bytes").toEqual([live]);
	});

	it("own-other: after an unreadable read-back, another device's bytes on the live file are kept and named once", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		const said = listen(left);
		const fired = failReadBackOnce(a);
		const mine = page(1, 2);
		await left.saveNow(id, mine);
		expect(fired(), "premise: the read-back met the failing read").toBe(true);
		a.externalWrite(live, peerText);
		await left.flush();
		expect(left.hasLanded(mine), "premise: the retry landed").toBe(true);
		expect(a.holders("s-3").filter((p) => KEPT.test(p)), "the other device's bytes are kept").toHaveLength(1);
		expect(said.filter((s) => s.startsWith("conflict ")), "and named once").toHaveLength(1);
	});

	it("own-forgot: after a delete and the page's return, the bytes not read back are a loaded page's, kept and named on a moved time", async () => {
		const a = new Disk();
		const left = a.store();
		await loaded(left);
		const said = listen(left);
		const fired = failReadBackOnce(a);
		await left.saveNow(id, page(1, 2));
		expect(fired(), "premise: the read-back met the failing read").toBe(true);
		const old = a.files.get(live)!;
		expect(ids(JSON.parse(old)), "premise: the save's bytes are live").toEqual(["s-1", "s-2"]);
		await left.remove(id);
		expect(left.hasQueuedWrite(id), "premise: the delete emptied the queue").toBe(false);
		expect(a.files.has(live), "premise: the live file went to the trash").toBe(false);
		expect(ids(await loaded(left)), "premise: the page came back").toEqual(["s-1", "s-2"]);
		a.externalWrite(live, old);
		said.splice(0);
		const next = page(1, 2, 3);
		await left.saveNow(id, next);
		expect(left.hasLanded(next), "premise: the save landed").toBe(true);
		expect(said.filter((s) => s.startsWith("conflict ")), "the live file is named, as a loaded page's is on a moved time").toHaveLength(1);
		const kept = [...a.files.keys()].filter((p) => KEPT.test(p)).map((p) => ids(JSON.parse(a.files.get(p)!)));
		expect(kept, "and kept").toContainEqual(["s-1", "s-2"]);
	});
});
