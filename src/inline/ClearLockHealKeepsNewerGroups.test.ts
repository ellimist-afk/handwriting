import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { copySaveHold } from "../persistence/PageIdentity";
import { inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { targetAt, type AttachmentData, type AttachmentRecord } from "./InkAttachments";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";

const N = "Original.md";
const C = "Original 1.md";
const X = "shared-id";
const FILE = `.handwriting/${X}.json`;

function line(id: string, x0: number, y0: number, x1: number, y1: number): InkStroke {
	const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / 2;
	const points: InkStroke["points"] = [];
	for (let i = 0; i <= n; i++) points.push({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n, pressure: 0.5, t: i });
	const x = Math.min(x0, x1), y = Math.min(y0, y1);
	return { id, tool: "pen", color: "#000000", width: 2, points, bbox: { x, y, width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }, createdAt: 0 };
}
const A = (): InkStroke => line("A", 0, 100, 200, 100);
const B = (): InkStroke => line("B", 150, 40, 150, 160);
const D = (): InkStroke => line("D", 0, 400, 100, 400);

const DOC = "One line.\nThe word benzene here.\n";

function group(id: string, strokeIds: string[]): AttachmentRecord {
	const from = DOC.indexOf("benzene");
	return {
		v: 1, id, strokeIds, target: targetAt(DOC, from, from + 7, "range"), ref: { x: 0, y: 20 },
		layout: { width: 600, font: 16 }, probe: { id: strokeIds[0]!, x: 0, y: 100 },
	};
}
const groupNames = (list: readonly AttachmentData[]): string[] =>
	list.map((a) => `${a.id}:${(a as AttachmentRecord).strokeIds.join(",")}`);

function rig(opts: { strokes?: InkStroke[]; groups?: AttachmentData[] } = {}) {
	const fake = new FakeAdapter();
	let throwing = false;
	let hold: Promise<void> | null = null;
	let heldNow = false;
	const read = fake.read.bind(fake);
	fake.read = async (path: string): Promise<string> => {
		if (throwing && path === FILE) {
			throwing = false;
			throw new Error("EBUSY: the ink file is being written");
		}
		if (hold && path === FILE) {
			const wait = hold;
			hold = null;
			heldNow = true;
			await wait;
			heldNow = false;
		}
		return read(path);
	};
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const shared = emptyPage(X);
	shared.surface = "inline";
	shared.strokes = opts.strokes ?? [A(), B(), D()];
	shared.attachments = opts.groups ?? [group("g0", ["A", "D"])];
	fake.files.set(FILE, serializePage(shared));
	const sent: string[][] = [];
	const notices: string[] = [];
	const files = new Map<string, TFile>();
	for (const path of [N, C]) files.set(path, Object.assign(new TFile(), { path, extension: "md", basename: path.slice(0, -3) }));
	const listed = new Set([N, C]);
	const cache = (path: string) => (files.has(path) ? { frontmatter: { "handwriting-page-id": X }, sections: [{ type: "yaml" }] } : null);
	const plugin: any = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		pageIdWatchReady: false,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		settings: { pageOwners: {}, cameras: {} },
		store,
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => (listed.has(p) ? files.get(p)! : null),
				getAbstractFileByPath: (p: string) => (listed.has(p) ? files.get(p)! : null),
				getMarkdownFiles: () => [...listed].map((p) => files.get(p)!),
				getFiles: () => [...listed].map((p) => files.get(p)!),
			},
			metadataCache: {
				getCache: (p: string) => cache(p),
				getFileCache: (f: { path: string }) => cache(f.path),
			},
		},
	});
	const host: InlineInkHost = {
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId) => plugin.claimNotePageId(path, proposedId),
		loadSidecar: async (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => {
			sent.push(groupNames(page.attachments ?? []));
			store.schedule(pageId, page);
		},
		scheduleSidecarNow: (pageId, page) => {
			sent.push(groupNames(page.attachments ?? []));
			return store.saveNow(pageId, page);
		},
		sidecarLanded: (page) => store.hasLanded(page),
		prepareExternalAdoption: async () => ({ kind: "unavailable" }) as never,
		acceptExternalAdoption: () => undefined,
		notify: (text: string) => {
			notices.push(text);
		},
	};
	inlineInk.attachHost(host);
	const filePage = () => {
		const t = fake.files.get(FILE);
		return t === undefined ? null : parsePage(t, X).data;
	};
	const onDisk = (): string[] => (filePage()?.strokes ?? []).map((s) => s.id);
	const groupsOnDisk = (): string[] => groupNames(filePage()?.attachments ?? []);
	const deleteOriginal = async (): Promise<void> => {
		listed.delete(N);
		const handled = plugin.onFileDeleted(files.get(N));
		inlineInk.handleDelete(N);
		await handled;
	};
	const throwNext = (): void => {
		throwing = true;
	};
	const drain = async (): Promise<void> => {
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);
		await store.flush();
		for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(2000);
	};
	const holdNext = (): (() => void) => {
		let release = (): void => undefined;
		hold = new Promise<void>((resolve) => {
			release = resolve;
		});
		return () => release();
	};
	const held = (): boolean => heldNow;
	const removeFile = (): void => {
		fake.files.delete(FILE);
	};
	return { plugin, fake, onDisk, groupsOnDisk, deleteOriginal, throwNext, holdNext, held, removeFile, sent, notices, drain };
}

function acceptGroupBeforeLock(r: ReturnType<typeof rig>, groups: AttachmentData[]) {
	const host = inlineInk.host!;
	expect(inlineInk.isDuplicateLocked(C)).toBe(false);
	expect(inlineInk.strokes(C).some(s => s.id === "A")).toBe(true);
	const sent = r.sent.length, bytes = r.fake.files.get(FILE);
	host.copySaveHold = (path, id, waiting) => copySaveHold(r.plugin, path, id, waiting);
	inlineInk.setAttachments(C, groups, true);
	expect(groupNames(inlineInk.attachments(C))).toEqual(groupNames(groups));
	const rec = inlineInk.byPath.get(C)!;
	const history = rec.historyIdentity, generation = rec.mutationGeneration;
	const before = structuredClone({ ink: rec.strokes, groups: rec.attachments });
	inlineInk.markDuplicateLocked(C, N);
	delete host.copySaveHold;
	expect(inlineInk.isDuplicateLocked(C)).toBe(true);
	inlineInk.setAttachments(C, [], true);
	expect({ ink: rec.strokes, groups: rec.attachments }).toEqual(before);
	expect(rec.historyIdentity).toBe(history);
	expect(rec.mutationGeneration).toBe(generation);
	expect(r.sent).toHaveLength(sent);
	expect(r.fake.files.get(FILE)).toBe(bytes);
}

async function bothChangeGroups(r: ReturnType<typeof rig>): Promise<void> {

	await inlineInk.ensureLoaded(C);
	await inlineInk.ensureLoaded(N);

	inlineInk.setAttachments(N, [group("g0", ["A", "D"]), group("g1", ["B"])], true);
	await r.drain();
	expect(r.groupsOnDisk(), "precondition: the original's new group reached the file").toEqual(["g0:A,D", "g1:B"]);
	acceptGroupBeforeLock(r, [group("g0", ["A"])]);
}

async function clear(r: ReturnType<typeof rig>): Promise<void> {
	await r.deleteOriginal();
	await r.drain();
	expect(inlineInk.isDuplicateLocked(C), "precondition: the delete cleared the copy's lock").toBe(false);
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	inlineInk.handleDelete(N);
	inlineInk.handleDelete(C);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("a group the original attached while the copy was locked stays after the clear, whichever read lands", () => {
	it("the clear's own read lands: the original's new group stays beside the copy's version of g0, in the copy and in the file", async () => {
		const r = rig();
		await bothChangeGroups(r);

		await clear(r);

		expect(groupNames(inlineInk.attachments(C)), "the copy lost the original's new group, or its own g0").toEqual(["g0:A", "g1:B"]);
		expect(r.groupsOnDisk(), "the file lost the original's new group, or the copy's g0").toEqual(["g0:A", "g1:B"]);
		expect(r.onDisk(), "the file lost a stroke").toEqual(["A", "B", "D"]);
	});

	it("the clear's read throws and a later read heals: the original's new group stays beside the copy's version of g0, in the copy and in the file", async () => {
		const r = rig();
		await bothChangeGroups(r);
		r.throwNext();
		await clear(r);
		expect(inlineInk.isDamagedLocked(C), "precondition: the clear's read threw and holds the copy").toBe(true);
		expect(r.groupsOnDisk(), "precondition: nothing was written while the read could not land").toEqual(["g0:A,D", "g1:B"]);

		await inlineInk.ensureLoaded(C);
		await r.drain();

		expect(inlineInk.isDamagedLocked(C), "precondition: the read healed").toBe(false);
		healed(r);
	});

	it("the clear's read throws and the sync poll's read heals: the same, in the copy and in the file", async () => {
		const r = rig();
		await bothChangeGroups(r);
		r.throwNext();
		await clear(r);
		expect(inlineInk.isDamagedLocked(C), "precondition: the clear's read threw and holds the copy").toBe(true);

		const adopted = await inlineInk.adoptExternal(C, () => true);
		await r.drain();

		expect(adopted.outcome, "precondition: the poll's read healed the copy").toBe("adopted");
		healed(r);
	});

	it("the clear's read throws, a second read throws too, and the third heals: the same, in the copy and in the file", async () => {
		const r = rig();
		await bothChangeGroups(r);
		r.throwNext();
		await clear(r);
		r.throwNext();
		await inlineInk.ensureLoaded(C);
		await r.drain();
		expect(inlineInk.isDamagedLocked(C), "precondition: the second read threw too").toBe(true);
		expect(r.groupsOnDisk(), "precondition: nothing was written while no read could land").toEqual(["g0:A,D", "g1:B"]);

		await inlineInk.ensureLoaded(C);
		await r.drain();

		expect(inlineInk.isDamagedLocked(C), "precondition: the third read healed").toBe(false);
		healed(r);
	});
});

function healed(r: ReturnType<typeof rig>): void {
	expect.soft(r.groupsOnDisk(), "the heal's save dropped the original's new group from the file, or the copy's g0").toEqual(["g0:A", "g1:B"]);
	expect.soft(r.onDisk(), "the file lost a stroke").toEqual(["A", "B", "D"]);
	expect(groupNames(inlineInk.attachments(C)), "the heal dropped the original's new group from the copy, or the copy's g0").toEqual(["g0:A", "g1:B"]);
}

describe("the read that heals a clear's thrown read merges the groups before anything is saved, and only then", () => {
	it("a stroke drawn on the copy while the heal's read is out: every save after it holds the original's new group, and so does the copy", async () => {
		const r = rig();
		await bothChangeGroups(r);
		r.throwNext();
		await clear(r);
		expect(inlineInk.isDamagedLocked(C), "precondition: the clear's read threw and holds the copy").toBe(true);
		const release = r.holdNext();
		const healing = inlineInk.ensureLoaded(C);
		await vi.advanceTimersByTimeAsync(0);
		expect(r.held(), "precondition: the heal's read is out").toBe(true);
		const from = r.sent.length;
		inlineInk.commit(C, line("E", 0, 300, 100, 300));

		release();
		await healing;
		await r.drain();

		expect(inlineInk.isDamagedLocked(C), "precondition: the read healed").toBe(false);
		const after = r.sent.slice(from);
		expect(after.length, "precondition: the copy saved after the heal").toBeGreaterThan(0);
		for (const groups of after) expect.soft(groups, "a save went out before the heal's merge, without the original's new group").toEqual(["g0:A", "g1:B"]);
		expect.soft(r.groupsOnDisk(), "the file lost the original's new group, or the copy's g0").toEqual(["g0:A", "g1:B"]);
		expect.soft(r.onDisk(), "the file lost a stroke, or the one drawn while the read was out").toEqual(["A", "B", "D", "E"]);
		expect(groupNames(inlineInk.attachments(C)), "the copy lost the original's new group, or its own g0").toEqual(["g0:A", "g1:B"]);
	});

	it("a stroke of a group the file changed, erased by the original while the copy was locked, is not drawn again by the heal", async () => {
		const E = line("E", 0, 300, 100, 300);
		const r = rig({ strokes: [A(), B(), D(), E], groups: [group("g0", ["A", "D"]), group("g2", ["B", "E"])] });

		await inlineInk.ensureLoaded(C);
		await inlineInk.ensureLoaded(N);

		inlineInk.takeLive(N, ["E"]);
		inlineInk.setAttachments(N, [group("g0", ["A", "D"]), group("g2", ["B"])], true);
		inlineInk.save(N);
		await r.drain();
		expect(r.onDisk(), "precondition: the original erased E").toEqual(["A", "B", "D"]);
		expect(r.groupsOnDisk(), "precondition: the original's g2 lost E").toEqual(["g0:A,D", "g2:B"]);
		acceptGroupBeforeLock(r, inlineInk.attachments(C).map((g) => (g.id === "g0" ? group("g0", ["A"]) : g)));
		r.throwNext();
		await clear(r);
		expect(inlineInk.isDamagedLocked(C), "precondition: the clear's read threw and holds the copy").toBe(true);

		await inlineInk.ensureLoaded(C);
		await r.drain();

		expect(inlineInk.isDamagedLocked(C), "precondition: the read healed").toBe(false);
		expect.soft(r.onDisk(), "the heal wrote back E, which the original erased").toEqual(["A", "B", "D"]);
		expect.soft(r.groupsOnDisk(), "the file lost the original's g2, or the copy's g0").toEqual(["g0:A", "g2:B"]);
		expect(inlineInk.strokes(C).map((s) => s.id), "the copy draws E again, which the original erased").toEqual(["A", "B", "D"]);
		expect(groupNames(inlineInk.attachments(C)), "the copy lost the original's g2, or its own g0").toEqual(["g0:A", "g2:B"]);
	});

	it("the file is gone when the heal reads it: the copy's ink and groups start it again, and the user is told once", async () => {
		const r = rig();
		await bothChangeGroups(r);
		r.throwNext();
		await clear(r);
		expect(inlineInk.isDamagedLocked(C), "precondition: the clear's read threw and holds the copy").toBe(true);
		r.removeFile();
		const told = r.notices.length;
		const sent = r.sent.length;

		await inlineInk.ensureLoaded(C);
		await r.drain();
		expect(inlineInk.isDamagedLocked(C)).toBe(true);
		expect(r.sent).toHaveLength(sent);
		expect(r.onDisk()).toEqual([]);
		expect(groupNames(inlineInk.attachments(C))).toEqual(["g0:A"]);
		expect(inlineInk.strokes(C).map(s => s.id)).toEqual(["A", "B", "D"]);
		expect(r.notices.slice(told).filter(n => n.includes("is gone"))).toHaveLength(0);
		await inlineInk.ensureLoaded(C);
		await r.drain();

		expect(inlineInk.isDamagedLocked(C), "precondition: the read found no file and lifted the hold").toBe(false);
		expect.soft(r.groupsOnDisk(), "the copy's groups did not start the file again").toEqual(["g0:A"]);
		expect.soft(r.onDisk(), "the copy's ink did not start the file again").toEqual(["A", "B", "D"]);
		expect(r.notices.slice(told).filter((n) => n.includes("is gone")), "the file being gone was not told once").toHaveLength(1);
	});
});


describe("pending copy edits across a failed read and a second lock", () => {
	for (const mode of ["own group", "known membership"] as const) {
		it.each(["before", "during", "after"] as const)(mode + ": clear %s healing", async order => {
			const r = rig();
			const host = inlineInk.host!;
			const load = host.loadSidecar.bind(host);
			let release = () => {};
			const wait = new Promise<void>(done => { release = done; });
			let reading = false;
			function failHeldRead() {
				r.throwNext();
				host.loadSidecar = async id => {
					host.loadSidecar = load;
					expect(id).toBe(X);
					reading = true;
					await wait;
					return load(id);
				};
			}
			const start = r.fake.files.get(FILE);
			if (mode === "own group") {
				failHeldRead();
				const loading = inlineInk.ensureLoaded(C);
				await vi.advanceTimersByTimeAsync(0);
				expect(reading).toBe(true);
				const e = line("E", 0, 300, 100, 300);
				inlineInk.commit(C, e);
				inlineInk.setAttachments(C, [group("gE", ["E"])], true);
				expect(inlineInk.strokes(C)).toEqual([e]);
				expect(groupNames(inlineInk.attachments(C))).toEqual(["gE:E"]);
				inlineInk.markDuplicateLocked(C, N);
				expect(inlineInk.isDuplicateLocked(C)).toBe(true);
				const rec = inlineInk.byPath.get(C)!;
				const history = rec.historyIdentity, generation = rec.mutationGeneration;
				inlineInk.setAttachments(C, [group("g0", ["A"])], true);
				expect(groupNames(inlineInk.attachments(C))).toEqual(["gE:E"]);
				expect(rec.historyIdentity).toBe(history);
				expect(rec.mutationGeneration).toBe(generation);
				release();
				await loading;
				expect(inlineInk.isDamagedLocked(C)).toBe(true);
				expect(r.sent).toHaveLength(0);
				expect(r.fake.files.get(FILE)).toBe(start);
				await inlineInk.ensureLoaded(N);
				inlineInk.setAttachments(N, [group("g0", ["A", "D"]), group("g1", ["B"])], true);
				await r.drain();
			} else {
				await bothChangeGroups(r);
				const bytes = r.fake.files.get(FILE), sent = r.sent.length;
				failHeldRead();
				await r.deleteOriginal();
				await vi.advanceTimersByTimeAsync(10);
				expect(reading).toBe(true);
				inlineInk.markDuplicateLocked(C, "Original 2.md");
				release();
				await r.drain();
				expect(r.sent).toHaveLength(sent);
				expect(r.fake.files.get(FILE)).toBe(bytes);
			}
			expect(r.groupsOnDisk()).toEqual(["g0:A,D", "g1:B"]);
			expect(inlineInk.isDamagedLocked(C)).toBe(true);
			expect(inlineInk.isDuplicateLocked(C)).toBe(true);
			const from = r.sent.length;
			const lift = async () => {
				if (mode === "own group") await r.deleteOriginal();
				else inlineInk.clearDuplicateLock(C);
			};
			if (order === "before") { await lift(); await r.drain(); }
			const finish = order === "during" ? r.holdNext() : null;
			const healing = inlineInk.ensureLoaded(C);
			if (finish) {
				await vi.advanceTimersByTimeAsync(0);
				expect(r.held()).toBe(true);
				await lift();
				finish();
			}
			await healing;
			await r.drain();
			if (order === "after") {
				expect(r.sent).toHaveLength(from);
				await lift();
				await r.drain();
			}
			expect(inlineInk.isDuplicateLocked(C)).toBe(false);
			expect(inlineInk.isDamagedLocked(C)).toBe(false);
			const expected = mode === "own group" ? ["g0:A,D", "g1:B", "gE:E"] : ["g0:A", "g1:B"];
			const ink = mode === "own group" ? ["A", "B", "D", "E"] : ["A", "B", "D"];
			expect(r.sent.length).toBeGreaterThan(from);
			for (const sent of r.sent.slice(from)) expect(sent).toEqual(expected);
			expect(r.groupsOnDisk()).toEqual(expected);
			expect(r.onDisk()).toEqual(ink);
			expect(groupNames(inlineInk.attachments(C))).toEqual(expected);
			expect(inlineInk.strokes(C).map(s => s.id)).toEqual(ink);
		});
	}
});

describe("a copy unreadable when it opened refuses changes to an unseen group through healing", () => {
	async function damagedCopyAndNewGroup(r: ReturnType<typeof rig>): Promise<void> {
		inlineInk.markDuplicateLocked(C, N);
		r.throwNext();
		await inlineInk.ensureLoaded(C);
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.isDamagedLocked(C), "precondition: the copy's read at open threw").toBe(true);
		expect(inlineInk.isDuplicateLocked(C), "precondition: the copy is locked").toBe(true);
		inlineInk.setAttachments(N, [group("g0", ["A", "D"]), group("g1", ["B"])], true);
		await r.drain();
		expect(r.groupsOnDisk(), "precondition: the original's new group reached the file").toEqual(["g0:A,D", "g1:B"]);
		const rec = inlineInk.byPath.get(C)!;
		expect(inlineInk.strokes(C)).toEqual([]);
		expect(inlineInk.attachments(C)).toEqual([]);
		const state = () => structuredClone({
			strokes: rec.strokes, groups: rec.attachments, generation: rec.mutationGeneration,
			edits: rec.attachOnlyEdits, local: rec.localStrokeIds, queued: r.plugin.store.latestUnlanded(X),
			sent: r.sent, bytes: r.fake.files.get(FILE),
		});
		const history = rec.historyIdentity, before = state();
		inlineInk.setAttachments(C, [group("g0", ["A"])], true);
		expect(state()).toEqual(before);
		expect(rec.historyIdentity).toBe(history);
	}

	function healedWithBoth(r: ReturnType<typeof rig>): void {
		expect(inlineInk.isDuplicateLocked(C), "precondition: the clear lifted the lock").toBe(false);
		expect(inlineInk.isDamagedLocked(C), "precondition: the heal healed").toBe(false);
		expect.soft(r.groupsOnDisk(), "the file must retain both saved groups").toEqual(["g0:A,D", "g1:B"]);
		expect.soft(r.onDisk(), "the file lost a stroke").toEqual(["A", "B", "D"]);
		expect.soft(groupNames(inlineInk.attachments(C)), "the copy must show both saved groups").toEqual(["g0:A,D", "g1:B"]);
		expect(inlineInk.strokes(C).map(s => s.id)).toEqual(["A", "B", "D"]);
	}

	it("the clear lands while the heal reads the file", async () => {
		const r = rig();
		await damagedCopyAndNewGroup(r);
		const release = r.holdNext();
		const healing = inlineInk.ensureLoaded(C);
		await vi.advanceTimersByTimeAsync(0);
		expect(r.held(), "precondition: the heal's read is out").toBe(true);
		await r.deleteOriginal();
		release();
		await healing;
		await r.drain();
		healedWithBoth(r);
	});

	it("the clear lands before the heal", async () => {
		const r = rig();
		await damagedCopyAndNewGroup(r);
		await r.deleteOriginal();
		await r.drain();
		await inlineInk.ensureLoaded(C);
		await r.drain();
		healedWithBoth(r);
	});

	it("the clear lands after the heal", async () => {
		const r = rig();
		await damagedCopyAndNewGroup(r);
		await inlineInk.ensureLoaded(C);
		await r.drain();
		await r.deleteOriginal();
		await r.drain();
		healedWithBoth(r);
	});
});
