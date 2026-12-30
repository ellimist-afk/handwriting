import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HandwritingPlugin from "./main";
import { draftSaveOwed, holdDraftSave, makeDraft, openDrafts, saveDraftsAtQuit, type DraftSaveHost } from "./blocks/BlockMake";
import { computeBBox, type InkStroke } from "./ink/Stroke";
import { inlineInk } from "./inline/InkOverlayRegistry";
import { emptyPage } from "./model/PageData";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { PageStore } from "./persistence/PageStore";
import { A, PLAIN, WITH_ID, idIn, setUpStart, start, tearDownStart, type Start } from "./persistence/unreadNoteRig.test.util";

const CAP_MS = 3000;
const DIR = ".obsidian/plugins/handwriting";
const OWNERS = { "note-1": "Note.md" };

const wait = (ms: number): Promise<void> => new Promise((done) => window.setTimeout(done, ms));

class Disk {
	order: string[] = [];
	pace = 1;
	late = 0;
	begun = 0;
	most = 0;
	private out = 0;
	left = Infinity;
	failAfter: number[] = [];
	gone = 0;
	private turn: Promise<unknown> = Promise.resolve();

	constructor(public text: string, public slow: number) {}

	get steps(): string[] {
		return this.order.filter((step) => !step.includes(" "));
	}

	private async step(name: string, ms: number, act: () => void): Promise<void> {
		if (ms !== Infinity) await wait(ms);
		if (ms === Infinity || this.left <= 0) return new Promise<void>(() => {});
		this.left--;
		this.order.push(name);
		act();
	}

	share(on: Record<string, any>, names: string[]): void {
		for (const name of names) {
			const act = on[name].bind(on) as (...args: unknown[]) => Promise<unknown>;
			on[name] = (...args: [string | { path: string }]) =>
				this.queue(async () => {
					await this.step(`${name} ${typeof args[0] === "string" ? args[0] : args[0].path}`, this.pace, () => {});
					return act(...args);
				});
		}
	}

	private queue<T>(work: () => Promise<T>): Promise<T> {
		const mine = this.turn.then(work, work);
		this.turn = mine.catch(() => undefined);
		return mine;
	}

	read(): Promise<unknown> {
		return this.queue(async () => {
			let text: string | null = null;
			await this.step("read", 1 + this.late, () => (text = this.gone > 0 ? null : this.text));
			if (this.gone > 0) this.gone--;
			if (text === null) return null;
			try {
				return JSON.parse(text) as unknown;
			} catch {
				return undefined;
			}
		});
	}

	write(data: unknown): Promise<void> {
		const body = JSON.stringify(data);
		this.most = Math.max(this.most, ++this.out);
		const saved = this.queue(async () => {
			this.begun++;
			const failing = this.failAfter.shift();
			if (failing !== undefined) {
				await wait(failing);
				throw new Error("EBUSY injected");
			}
			await this.step("empty", 1 + this.late, () => (this.text = ""));
			await this.step("bytes", this.slow, () => (this.text = body));
		});
		const ended = (): void => void this.out--;
		saved.then(ended, ended);
		return saved;
	}
}

type Handler = (...args: unknown[]) => unknown;

async function device(text = JSON.stringify({ inkFolder: ".handwriting", hideStatusBarOnInkedNotes: true }), slow = 20, r?: Start) {
	const disk = new Disk(text, slow);
	const adapter = r?.fake ?? new FakeAdapter();
	if (!r) adapter.files.set(`${DIR}/data.json`, text);
	disk.share(adapter as unknown as Record<string, any>, ["exists", "read", "write", "rename", "remove", "stat", "mkdir"]);
	const handlers = new Map<string, Handler[]>();
	const listen = (name: string, run: Handler): void => void handlers.set(name, [...(handlers.get(name) ?? []), run]);
	const p = (r?.plugin ?? Object.create(HandwritingPlugin.prototype)) as Record<string, any>;
	const workspace = { on: (name: string, run: Handler) => (listen(name, run), {}), onLayoutReady: () => {}, iterateAllLeaves: () => {} };
	if (r) {
		disk.share(p.app.vault, ["read", "process"]);
		Object.assign(p.app.workspace, workspace);
		delete p.flushSettings;
	} else {
		Object.assign(p, {
			app: { workspace, vault: { adapter } },
			store: new PageStore({ vault: { adapter } } as never),
			pageIds: { snapshot: () => ({ ...OWNERS }), owner: () => undefined },
		});
	}
	Object.assign(p, {
		manifest: { version: "1.6.0", dir: DIR },
		pdfStore: { attachHost: () => {}, settle: async () => true, parkedInk: () => false },
		loadData: () => disk.read(),
		saveData: (data: unknown) => disk.write(data),
		settingsTimer: null,
		settingsDirty: false,
		settingsReadFailed: false,
		settingsWriting: null,
		settingsWriteAgain: false,
		settingsReading: false,
		settingsHideWrite: null,
		settingsHideSent: 0,
		gatedCommandDefs: new Map(),
		applyPaperTo: () => {},
		applyBooxMode: () => {},
		refreshHeaderActions: () => {},
		applyStatusBarVisibility: () => {},
		applyGatedCommandRegistration: () => {},
		register: () => {},
		registerEvent: () => {},
		registerDomEvent: (_on: unknown, name: string, run: Handler) => listen(name, run),
	});
	const loading = p.loadSettings() as Promise<void>;
	await vi.advanceTimersByTimeAsync(1000);
	await loading;
	p.onloadFlushAndForeground();
	disk.order = [];
	const fire = (name: string, ...args: unknown[]): void => {
		for (const run of handlers.get(name) ?? []) run(...args);
	};
	return { p, disk, adapter, fire };
}
type Device = Awaited<ReturnType<typeof device>>;

async function close(d: Device, { cut = Infinity, hide = true }: { cut?: number; hide?: boolean } = {}) {
	const from = Date.now();
	const tasks: Promise<unknown>[] = [];
	const end = { tasks: 0, held: -1, rejected: false, textAtGo: "", begunAtGo: -1, after: [] as string[] };
	let stepsAtGo = 0;
	const go = (): void => {
		end.held = Date.now() - from;
		end.textAtGo = d.disk.text;
		end.begunAtGo = d.disk.begun;
		stepsAtGo = d.disk.steps.length;
		d.disk.left = cut;
		if (!hide) return;
		d.fire("pagehide", { persisted: false });
		d.fire("visibilitychange");
	};
	d.fire("quit", { add: (run: () => Promise<unknown>) => void tasks.push(run()) });
	end.tasks = tasks.length;
	if (tasks.length === 0) go();
	else void Promise.all(tasks).then(go, () => (end.rejected = true));
	await vi.advanceTimersByTimeAsync(20_000);
	end.after = d.disk.steps.slice(stepsAtGo);
	return end;
}

function found(text: string): string {
	if (text === "") return "empty";
	try {
		const saved = JSON.parse(text) as { hideStatusBarOnInkedNotes?: unknown; pageOwners?: Record<string, string> };
		if (saved.hideStatusBarOnInkedNotes !== true) return "choice gone";
		return saved.pageOwners?.["note-1"] === "Note.md" ? "new" : "old";
	} catch {
		return "damaged";
	}
}

function strokeOf(id: string): InkStroke {
	const points = [{ x: 10, y: 20, pressure: 0.5, t: 0 }, { x: 20, y: 30, pressure: 0.6, t: 4 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 7, points, bbox: computeBBox(points, 4), page: 1 };
}

function inkPending(ms: number | null, at = 0, claim?: () => void): void {
	let owed = claim;
	vi.mocked(inlineInk.parkedInk).mockReturnValue(true);
	vi.mocked(inlineInk.settle).mockImplementation(async () => {
		if (owed) void wait(at).then(owed);
		owed = undefined;
		await (ms === null ? new Promise<void>(() => {}) : wait(ms));
		return true;
	});
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("document", {
		visibilityState: "hidden",
		body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } },
	});
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(inlineInk, "settle").mockResolvedValue(true);
	vi.spyOn(inlineInk, "parkedInk").mockReturnValue(false);
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("closing Obsidian while settings are owed", () => {
	for (const cut of [0, 1, 2, 3]) {
		it(`owed by the start, closed 1.3 s later, the process ends ${cut} disk steps after the window: data.json holds the change`, async () => {
			const d = await device();
			d.p.persistOwners();
			await vi.advanceTimersByTimeAsync(1300);
			expect(d.disk.steps, "premise: the save is still owed").toEqual([]);

			const end = await close(d, { cut });

			expect(found(d.disk.text), "what the next launch finds in data.json").toBe("new");
			expect(end.tasks).toBe(1);
			expect(end.after, "steps on data.json after the window went").toEqual([]);
		});
	}

	it("a write is on its way at the close, no board: the window waits for its bytes", async () => {
		const d = await device();
		d.p.settings.pageOwners = { ...OWNERS };
		d.p.saveSettingsNow();
		await vi.advanceTimersByTimeAsync(5);
		expect(d.disk.text, "premise: the write has emptied the file").toBe("");

		await close(d, { cut: 0 });

		expect(found(d.disk.text), "what the next launch finds in data.json").toBe("new");
	});

	it("closed at any moment 0 to 3 s after the start, each write 400 ms slow: data.json is never empty and holds the change", async () => {
		const moments = [0, 1, 1999, 2000, 2001, 2002, 2003, 2200, 2401, 2402, 2403];
		let seed = 20261224;
		while (moments.length < 45) moments.push((seed = (seed * 48271) % 2147483647) % 3001);
		const bad: string[] = [];
		for (const [i, moment] of moments.entries()) {
			const d = await device(undefined, 400);
			d.p.persistOwners();
			await vi.advanceTimersByTimeAsync(moment);
			await close(d, { cut: i % 3 });
			if (found(d.disk.text) !== "new") bad.push(`${moment} ms, ${i % 3} steps: ${found(d.disk.text)}`);
		}
		expect(bad).toEqual([]);
	});

	it("nothing owed: no task, no step on data.json", async () => {
		const d = await device();
		const end = await close(d);
		expect(end).toMatchObject({ tasks: 0, held: 0, after: [] });
		expect(d.disk.steps).toEqual([]);
	});
});

describe("settings and ink at one close", () => {
	it("a page of ink and the settings both owed: one task, the ink's file first, data.json once, both before the window goes", async () => {
		const d = await device();
		const page = emptyPage("note-1");
		page.strokes = [strokeOf("s1")];
		d.p.store.schedule("note-1", page);
		d.p.persistOwners();
		const end = await close(d, { cut: 0 });
		expect(end.tasks).toBe(1);
		expect(found(d.disk.text)).toBe("new");
		expect(d.adapter.files.get(d.p.store.path("note-1")), "the ink's file").toContain('"s1"');
		expect(d.disk).toMatchObject({ begun: 1, most: 1 });
		const inPlace = d.disk.order.findIndex((step) => step.startsWith("rename "));
		expect(inPlace, "premise: the ink's file was put in its place").toBeGreaterThanOrEqual(0);
		expect(d.disk.order.indexOf("read"), "the first step on data.json").toBeGreaterThan(inPlace);
	});

	it("the ink's claim owes them too, 500 ms into the close: one write after the ink holds both", async () => {
		const d = await device();
		inkPending(600, 500, () => {
			d.p.pageIds.snapshot = () => ({ ...OWNERS, "note-2": "Other.md" });
			d.p.persistOwners();
		});
		d.p.persistOwners();
		const end = await close(d);
		expect((JSON.parse(end.textAtGo) as { pageOwners?: unknown }).pageOwners).toEqual({ ...OWNERS, "note-2": "Other.md" });
		expect(d.disk).toMatchObject({ begun: 1, most: 1 });
		expect(end.after).toEqual([]);
	});

	it.each([
		{ name: "is saved after 1.9 s", ms: 1900, begun: 1, left: "new" },
		{ name: "takes all but 300 ms of the cap", ms: 2700, begun: 1, left: "new" },
		{ name: "takes all but 100 ms of the cap", ms: 2900, begun: 0, left: "old" },
		{ name: "never saves", ms: null, begun: 0, left: "old" },
	])("ink that $name: the settings go after it while the window is held, or not at all", async ({ ms, begun, left }) => {
		const d = await device();
		inkPending(ms);
		for (const at of [0, 1000, 2000]) void wait(at).then(() => d.p.persistOwners());
		d.p.persistOwners();
		const end = await close(d, { hide: false });
		expect(end.tasks).toBe(1);
		expect(end.begunAtGo, "writes of data.json begun before the window went").toBe(begun);
		expect(found(end.textAtGo)).toBe(left);
		expect(end.held).toBeLessThanOrEqual(CAP_MS);
	});

	it("the ink is saved 100 ms before the cap and data.json is slow: no write of it begins, it is whole, and the ink is in its file", async () => {
		const d = await device(undefined, 400);
		const page = emptyPage("note-1");
		page.strokes = [strokeOf("s1")];
		d.p.store.schedule("note-1", page);
		inkPending(2900);
		for (const at of [0, 1000, 2000]) void wait(at).then(() => d.p.persistOwners());
		d.p.persistOwners();
		const end = await close(d, { cut: 0 });
		expect(found(d.disk.text)).toBe("old");
		expect(d.adapter.files.get(d.p.store.path("note-1")), "the ink's file").toContain('"s1"');
		expect(end.held).toBeLessThanOrEqual(CAP_MS);
	});

	it("a claim made while the ink is saved owes them again: written before the window goes", async () => {
		const d = await device();
		inkPending(50, 10, () => d.p.persistOwners());
		const end = await close(d, { cut: 0 });
		expect(found(d.disk.text)).toBe("new");
		expect(end.tasks, "still one task").toBe(1);
		expect(end.held).toBeLessThan(200);
	});

	it("a claim whose save is on its way when the ink is done: the window waits for it", async () => {
		const d = await device();
		inkPending(5, 3, () => {
			d.p.settings.pageOwners = { ...OWNERS };
			d.p.saveSettingsNow();
		});
		await close(d, { cut: 0 });
		expect(found(d.disk.text)).toBe("new");
	});

	it.each([
		{ name: "settings alone", ink: null },
		{ name: "settings after ink", ink: 5 },
	])("a data.json that never answers, $name: the window goes at the cap", async ({ ink }) => {
		const d = await device();
		if (ink !== null) inkPending(ink);
		d.disk.late = Infinity;
		d.p.persistOwners();
		const end = await close(d);
		expect(end).toMatchObject({ tasks: 1, held: CAP_MS, rejected: false });
	});
});

describe("a stroke not yet with the page store at the close goes before the settings", () => {
	beforeEach(() => {
		vi.mocked(inlineInk.settle).mockRestore();
		vi.mocked(inlineInk.parkedInk).mockRestore();
		setUpStart();
	});
	afterEach(() => {
		openDrafts();
		tearDownStart();
	});

	async function onNote(text: string) {
		const r = start({ [A]: text }, text === PLAIN ? { files: new Map() } : {});
		const d = await device(undefined, 20, r);
		r.reads(A);
		r.resolved();
		await vi.advanceTimersByTimeAsync(6000);
		expect(d.p.settingsDirty, "premise: nothing is owed yet").toBe(false);
		return { ...d, r };
	}
	type OnNote = Awaited<ReturnType<typeof onNote>>;

	async function draw(d: OnNote, read: boolean): Promise<OnNote> {
		void inlineInk.ensureLoaded(A);
		if (read) await vi.advanceTimersByTimeAsync(5000);
		inlineInk.commitGesture(A, [strokeOf("s1")]);
		return d;
	}

	function owe(d: OnNote): void {
		d.p.pageIds.register("Note.md", "note-1");
		d.p.persistOwners();
		expect(d.p.settingsDirty, "premise: the settings are owed").toBe(true);
	}

	function placeOf(d: OnNote): string {
		const places = [...d.r.fake.files].filter(([, text]) => text.includes('"s1"')).map(([path]): string => {
			if (path === `.handwriting/${idIn(d.r, A)}.json`) return "note";
			if (/\.block\d+\.json$/.test(path)) return "block";
			return /^\.handwriting\/[^/]+\.json$/.test(path) ? "own page" : "beside";
		});
		return ["note", "block", "own page", "beside"].find((place) => places.includes(place)) ?? "nowhere";
	}

	const strokes: { name: string; place: string; make: () => Promise<OnNote> }[] = [
		{ name: "a first stroke on a note that is still getting its id", place: "note", make: async () => draw(await onNote(PLAIN), true) },
		{ name: "a stroke drawn while the note's ink is read", place: "note", make: async () => draw(await onNote(WITH_ID), false) },
		{
			name: "a stroke whose save is held back",
			place: "note",
			make: async () => {
				const d = await onNote(WITH_ID);
				d.p.pageIdWatchReady = false;
				return draw(d, true);
			},
		},
		{
			name: "a new block's first stroke, its first try failed",
			place: "block",
			make: async () => {
				const d = await onNote(PLAIN);
				openDrafts();
				Object.assign(d.p, { blockDraftsOwed: draftSaveOwed, blockDraftsAtQuit: saveDraftsAtQuit });
				const ledger = { tries: 0, held: false, claim: async (_note: string, id: string) => {
					if (++ledger.tries === 1) throw new Error("EBUSY injected");
					ledger.held = true;
					return { pageId: id };
				} };
				d.disk.share(ledger, ["claim"]);
				const host: DraftSaveHost = {
					canSave: () => ledger.held,
					claimId: (note, id) => ledger.claim(note, id),
					save: (id, page) => d.p.store.schedule(id, page),
					freeNumber: () => Promise.reject(new Error("no other number")),
					sleep: wait,
				};
				const make = { readPageId: () => null, newPageId: () => "new-id", inkFileNames: async () => [], namesBesideNote: async () => [], placedIds: () => [] };
				const { pageId, page } = await makeDraft(make, () => A, { width: 640, rowPx: 24 });
				holdDraftSave(host, pageId, { ...page, strokes: [strokeOf("s1")] }, A);
				await vi.advanceTimersByTimeAsync(5);
				expect([ledger.tries, draftSaveOwed()], "premise: tried once, and only memory holds the stroke").toEqual([1, true]);
				return d;
			},
		},
	];

	for (const { name, place, make } of strokes) {
		it.each([
			{ slow: "one second slow at each step", late: 1000, left: "new" },
			{ slow: "that never answers", late: Infinity, left: "old" },
		])(`${name}, and a data.json $slow: the stroke is in its file when the window goes`, async ({ late, left }) => {
			const d = await make();
			d.disk.late = late;
			owe(d);
			const end = await close(d, { cut: 0 });
			expect(placeOf(d)).toBe(place);
			expect(found(end.textAtGo)).toBe(left);
			expect(end.held).toBeLessThanOrEqual(CAP_MS);
		});
	}

	it("an ink folder move outlasts the close: the stroke's page is whole beside the folder's one disk step after the window went, and data.json holds the row", async () => {
		const d = await draw(await onNote(PLAIN), true);
		d.disk.pace = 50;
		owe(d);
		d.p.store.holdWrites();
		const end = await close(d, { cut: 1 });
		expect(placeOf(d)).toBe("beside");
		expect(found(end.textAtGo)).toBe("new");
	});

	for (const cut of [0, 1, 2, 3]) {
		it(`nothing drawn and the note's ink still being read, closed 1.3 s after the start, the process ends ${cut} disk steps after the window: data.json holds the change`, async () => {
			const d = await onNote(WITH_ID);
			owe(d);
			await vi.advanceTimersByTimeAsync(1300);
			d.disk.pace = 100;
			void inlineInk.ensureLoaded(A);
			const end = await close(d, { cut });
			expect(end.tasks).toBe(1);
			expect(found(d.disk.text)).toBe("new");
			expect(end.held).toBeLessThan(CAP_MS);
		});
	}
});

describe("a save of the settings at a close that does not succeed", () => {
	it("the file could not be read at the start: no task, and no write at the close or the hide behind it", async () => {
		const broken = '{"inkFolder": ".handwr';
		const d = await device(broken);
		expect(d.p.settingsReadFailed, "premise").toBe(true);
		d.p.settingsDirty = true;
		const alone = await close(d);
		expect(alone).toMatchObject({ tasks: 0, held: 0 });
		inkPending(5);
		d.p.settingsDirty = true;
		await close(d);
		expect(d.disk.begun).toBe(0);
		expect(d.disk.text).toBe(broken);
	});

	it("the file is not there at each read: two reads, no write, and the window is not held to the cap", async () => {
		const d = await device();
		d.disk.gone = 1000;
		d.p.persistOwners();
		const end = await close(d);
		expect(d.disk.steps).toEqual(["read", "read"]);
		expect(d.disk.begun).toBe(0);
		expect(end.held).toBeLessThan(50);
	});

	it("the file is not there at the first read only: the second try writes the change", async () => {
		const d = await device();
		d.disk.gone = 1;
		d.p.persistOwners();
		await close(d, { cut: 0 });
		expect(found(d.disk.text)).toBe("new");
	});

	it("every write fails: two tries, then the window goes", async () => {
		const d = await device();
		d.disk.failAfter = [1, 1, 1, 1, 1, 1];
		d.p.persistOwners();
		const end = await close(d, { hide: false });
		expect(d.disk.begun).toBe(2);
		expect(end.held).toBeLessThan(50);
		expect(end.rejected).toBe(false);
	});

	it.each([
		{ ms: 2000, begun: 2, left: "new" },
		{ ms: 2900, begun: 1, left: "old" },
		{ ms: 3200, begun: 1, left: "old" },
	])("the first write fails after $ms ms: $begun writes begin in all, none without time left to wait for it", async ({ ms, begun, left }) => {
		const d = await device();
		d.disk.failAfter = [ms];
		d.p.persistOwners();
		const end = await close(d, { hide: false });
		expect(d.disk.begun).toBe(begun);
		expect(found(end.textAtGo)).toBe(left);
		expect(end.held).toBeLessThanOrEqual(CAP_MS);
	});
});

describe("one write at a time, and none after the window", () => {
	it("a change made while a write runs: the window waits for the write after it too", async () => {
		const d = await device();
		d.p.saveSettingsNow();
		await vi.advanceTimersByTimeAsync(5);
		d.p.settings.pageOwners = { ...OWNERS };
		d.p.saveSettingsNow();
		expect(d.p.settingsWriteAgain, "premise").toBe(true);
		const end = await close(d);
		expect(found(end.textAtGo)).toBe("new");
		expect(end.begunAtGo).toBe(2);
		expect(end.after).toEqual([]);
	});

	it("a hide's write is still on its way at the quit: waited for, and the hide behind the quit sends no second one", async () => {
		const d = await device();
		d.p.persistOwners();
		d.fire("visibilitychange");
		await vi.advanceTimersByTimeAsync(5);
		expect(d.disk.text, "premise: the hide's write has emptied the file").toBe("");
		const end = await close(d);
		expect(found(end.textAtGo)).toBe("new");
		expect(d.disk.begun).toBe(1);
		expect(end.after).toEqual([]);
	});

	it.each([
		{ name: "nothing else owed", owed: false, ink: false, tasks: 1 },
		{ name: "other settings owed too", owed: true, ink: false, tasks: 1 },
		{ name: "beside ink that never saves", owed: false, ink: true, tasks: 2 },
	])("a deleted board's claim goes at the quit, $name: one write, and the claim is out of data.json", async ({ owed, ink, tasks }) => {
		const row = { "a.board": "b/A.canvas" };
		const d = await device(JSON.stringify({ inkFolder: ".handwriting", hideStatusBarOnInkedNotes: true, boardOwners: row }));
		expect(d.p.settings.boardOwners, "premise").toEqual(row);
		d.p.boardStore = {
			keepDrawnOnLeaving: () => {},
			dropTakenClaims: () => delete d.p.settings.boardOwners["a.board"],
		};
		if (owed) d.p.persistOwners();
		if (ink) inkPending(null);
		const end = await close(d, { cut: 0 });
		expect(end.tasks).toBe(tasks);
		expect(d.disk.begun).toBe(1);
		expect(found(d.disk.text)).toBe(owed ? "new" : "old");
		expect((JSON.parse(d.disk.text) as { boardOwners?: unknown }).boardOwners).toEqual({});
	});
});

describe("a plugin made by hand for a test", () => {
	const bare = (fields: Record<string, unknown>): Record<string, any> =>
		Object.assign(Object.create(HandwritingPlugin.prototype) as Record<string, any>, {
			store: new PageStore({ vault: { adapter: new FakeAdapter() } } as never),
			pdfStore: { parkedInk: () => false },
			...fields,
		});

	it("without the settings fields: nothing throws and no task is added", () => {
		const tasks: unknown[] = [];
		bare({}).flushOnQuit({ add: (run: unknown) => tasks.push(run) });
		expect(tasks).toEqual([]);
	});

	it("with a settings save that throws: the task still ends well", async () => {
		const tasks: Promise<unknown>[] = [];
		const flushSettings = (): never => {
			throw new Error("no settings here");
		};
		bare({ settingsDirty: true, flushSettings }).flushOnQuit({ add: (run: () => Promise<unknown>) => tasks.push(run()) });
		expect(tasks.length).toBe(1);
		await expect(Promise.all(tasks)).resolves.toBeDefined();
	});
});
