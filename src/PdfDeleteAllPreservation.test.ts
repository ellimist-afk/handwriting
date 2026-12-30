import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, undo, undoDepth } from "@codemirror/commands";

const signals = vi.hoisted(() => ({ notices: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: string) {
			signals.notices.push(message);
		}
	},
}));

import HandwritingPlugin from "./main";
import { PageStore } from "./persistence/PageStore";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { PdfInkStore } from "./pdf/PdfInkStore";
import { PdfInkController } from "./pdf/PdfInkController";
import { PdfInkHistory, applyOp } from "./pdf/PdfInkHistory";
import { InkOverlayPlugin, inlineInk } from "./inline/InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "./inline/InkHistory";
import { emptyPage, parsePage, serializePage } from "./model/PageData";
import { computeBBox, type InkStroke } from "./ink/Stroke";

const NOT_READY = "Handwriting: this PDF's ink storage is not ready. nothing was deleted.";
const CHANGED =
	"Handwriting: the ink changed while its backup was being made. nothing was deleted. run Delete all ink again if you still want to remove it.";
const DISK_ERROR =
	"Handwriting: could not copy this PDF's ink to the trash (disk error). Nothing was deleted.";
const UNREADABLE =
	"Handwriting: this PDF's ink file could not be read yet. New ink on it is not saved until it loads.";
const FUTURE =
	"Handwriting: this PDF's ink was written by a newer version of Handwriting. ink drawn on it is not saved.";

const ID = "pdf-delete-preservation";
const SIDECAR = `.handwriting/${ID}.json`;
const SAVE_TMP = `.handwriting/${ID}+save-local.json.tmp`;

const cleanup: (() => void)[] = [];
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	signals.notices.length = 0;
});
afterEach(() => {
	for (const fn of cleanup.splice(0)) fn();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function persisted(s: InkStroke): string {
	const p = emptyPage("fingerprint");
	p.strokes = [s];
	return serializePage(p);
}

function stroke(id: string, x0 = 10): InkStroke {
	const points = [
		{ x: x0, y: 20, pressure: 0.5, t: 0 },
		{ x: x0 + 10, y: 30, pressure: 0.6, t: 4 },
		{ x: x0 + 20, y: 40, pressure: 0.75, t: 8 },
	];
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		createdAt: 7,
		points,
		bbox: computeBBox(points, 4),
		page: 1,
	};
}

interface Stage {
	path: string;
	bytes: string;
	reject: boolean;
	release: () => void;
}

class BackupGateAdapter extends FakeAdapter {
	paused = false;
	readonly stages: Stage[] = [];
	private waiters: Array<((s: Stage) => void) | undefined> = [];

	stage(n: number): Promise<Stage> {
		const existing = this.stages[n];
		if (existing) return Promise.resolve(existing);
		return new Promise<Stage>((resolve) => {
			this.waiters[n] = resolve;
		});
	}

	override async write(path: string, bytes: string): Promise<void> {
		if (this.paused && path.includes("/trash/")) {
			let release!: () => void;
			const gate = new Promise<void>((r) => {
				release = r;
			});
			const stage: Stage = { path, bytes, reject: false, release };
			const index = this.stages.length;
			this.stages.push(stage);
			this.waiters[index]?.(stage);
			await gate;
			if (stage.reject) throw new Error("EIO synthetic backup write");
		}
		await super.write(path, bytes);
	}
}

describe("audit recovery B1-002", () => {
	it.each([true, false])("backup covers B after an already-consumed write (fail: %s)", async (fail) => {
		vi.useFakeTimers();
		let release = () => {};
		try {
			const r = await rig({ lock: "none", host: true });
			await r.store.flush();
			const a = r.adapter.files.get(SIDECAR)!;
			drawWithPen(r, stroke("audit-B", 70));
			const before = clone(r.live());
			expect(before.map((s) => s.id)).toEqual(["old", "audit-B"]);
			expect(r.depth().done).toBeGreaterThan(0);
			let entered!: () => void;
			const entry = new Promise<void>((resolve) => { entered = resolve; });
			const gate = new Promise<void>((resolve) => { release = resolve; });
			const write = r.adapter.write.bind(r.adapter);
			const events: string[] = [];
			let held = false;
			let requeuedAtBackup: string[] = [];
			r.adapter.write = async (path, bytes) => {
				events.push(`enter ${path}`);
				if (!held && path === SAVE_TMP) {
					held = true;
					expect(parsePage(bytes, ID).data.strokes.map((s) => s.id)).toContain("audit-B");
					entered();
					await gate;
					if (fail) {
						events.push(`fail ${path}`);
						throw new Error("audit B1-002 normal tmp before mutation");
					}
				}
				if (path.includes("/trash/")) {
					requeuedAtBackup = (r.store as any).pending.get(ID)?.strokes.map((s: InkStroke) => s.id) ?? [];
				}
				await write(path, bytes);
				events.push(`complete ${path}`);
			};
			const normal = r.store.flush();
			await entry;
			expect((r.store as any).pending.has(ID)).toBe(false);
			expect(r.store.hasQueuedWrite(ID)).toBe(true);
			expect(r.adapter.files.get(SIDECAR)).toBe(a);
			expect(r.adapter.files.has(SAVE_TMP)).toBe(false);
			const chain = vi.spyOn(r.store as any, "chain");
			const deletion = r.deleteAll();
			for (let i = 0; i < 50 && chain.mock.calls.length === 0; i++) await Promise.resolve();
			expect(chain.mock.calls).toHaveLength(1);
			expect(chain.mock.calls[0]![0]).toBe(ID);
			expect((r.store as any).pending.has(ID)).toBe(false);
			events.push("preserve joined page chain");
			release();
			await Promise.all([normal, deletion]);
			const notice = signals.notices.find((n) => n.includes("A copy is kept in "));
			const kept = notice?.match(/A copy is kept in (.+)\.$/)?.[1];
			const backup = kept ? parsePage(r.adapter.files.get(kept)!, ID).data.strokes : [];
			if (fail) {
				expect(events.filter((e) => e.startsWith("fail "))).toEqual([`fail ${SAVE_TMP}`]);
				expect(requeuedAtBackup).toContain("audit-B");
			}
			await r.store.flush();
			const coldStore = new PageStore({ vault: { adapter: r.adapter } } as any);
			const coldPdf = new PdfInkStore();
			coldPdf.attachHost({ load: (id) => coldStore.load(id), schedule: () => {}, notice: () => {} });
			await coldPdf.ensureLoaded(ID);
			const recoveryIds = r.recoverable().map((s) => s.id);
			console.log("AUDIT-B1-002", JSON.stringify({ fail, events, requeuedAtBackup, kept, backupIds: backup.map((s) => s.id), liveIds: r.live().map((s) => s.id), coldIds: coldPdf.strokes(ID).map((s) => s.id), depth: r.depth(), recoveryIds }));
			const protectedB = backup.some((s) => persisted(s) === persisted(before.find((s) => s.id === "audit-B")!));
			const refusedWithB = !notice && r.live().some((s) => s.id === "audit-B") && r.depth().done > 0;
			expect.soft(protectedB || refusedWithB, "backup holds B or wipe refuses with B/history intact").toBe(true);
			expect.soft(recoveryIds, "B recoverable after writes resume without replay").toContain("audit-B");
			if (!fail) {
				expect(backup.map(persisted)).toEqual(before.map(persisted));
				expect(coldPdf.strokes(ID)).toEqual([]);
			}
		} finally {
			release();
			vi.clearAllTimers();
			vi.useRealTimers();
		}
	});
});

type Lock = "none" | "damaged" | "future";

interface Rig {
	drainFrame: () => void;
	adapter: BackupGateAdapter;
	store: PageStore;
	pdf: PdfInkStore;
	plugin: any;
	controller: any;
	errors: unknown[][];
	deleteAll: () => Promise<void>;
	live: () => readonly InkStroke[];
	depth: () => { done: number; undone: number };
	undoOnce: () => boolean;
	redoOnce: () => boolean;
	files: () => [string, string][];
	recoverable: () => InkStroke[];
	freshRead: () => Promise<readonly InkStroke[]>;
}

async function rig(options: { lock: Lock; host: boolean }): Promise<Rig> {
	const adapter = new BackupGateAdapter();
	const store = new PageStore({ vault: { adapter } } as any);

	const page = emptyPage(ID);
	page.surface = "pdf";
	page.strokes = [stroke("old")];
	const seed = JSON.parse(serializePage(page));
	if (options.lock === "future") seed.schemaVersion = 999;
	const original =
		options.lock === "damaged" ? '{"schemaVersion":1,"strokes":[' : JSON.stringify(seed);
	adapter.externalWrite(SIDECAR, original);

	const pdf = new PdfInkStore();
	if (options.host) {
		pdf.attachHost({
			load: (pageId) => store.load(pageId),
			schedule: (pageId, data) => store.schedule(pageId, data),
			notice: (message) => signals.notices.push(message),
		});
		await pdf.ensureLoaded(ID);
	}

	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	const frames = new Map<number, () => void>();
	let frameId = 0;
	const drainFrame = () => {
		const pending = [...frames.keys()];
		for (const id of pending) {
			const fn = frames.get(id);
			frames.delete(id);
			fn?.();
		}
	};
	const controller = Object.create(PdfInkController.prototype) as any;
	Object.assign(controller, {
		editFrame: null,
		editPaint: null,
		editTarget: null,
		editDelta: { dx: 0, dy: 0 },
		win: {
			requestAnimationFrame: (fn: () => void) => { frames.set(++frameId, fn); return frameId; },
			cancelAnimationFrame: (id: number) => { frames.delete(id); },
		},
		history: new PdfInkHistory(),
		pageSize: new Map(),
		rotated: new Set(),
		warnedRotated: new Set(),
		router: null,
		pinchBridge: { penLifted() {}, forgetSettle() {} },
		resetGestureState() {},
		refresh() {},
		refreshStrip() {},
		clearSelection() {},
		syntheticSources: () => false,
		documentId: () => ID,
		allStrokes: () => pdf.strokes(ID),
		strokes: (page: number) => pdf.strokes(ID).filter((s) => s.page === page),
		persist: (pageId: string) => pdf.save(pageId),
		onOp: (op: any, how: string) => {
			const next = applyOp(pdf.strokes(op.path), op);
			if (how === "live") pdf.replaceAllLive(op.path, next);
			else pdf.replaceAll(op.path, next);
		},
		endMetrics() {},
		tools: null,
		frame: null,
		panLast: null,
		spaceLineY: null,
		dragFrom: null,
		lassoPts: [],
		erasing: false,
		builder: null,
		strokePageNumber: 1,
		overlays: new Map(),
		wetOn: () => null,
		frameBox: () => null,
		sync() {},
		undressWet() {},
		drawLasso() {},
		hideLassoCursor() {},
		refreshPage() {},
	});
	const root = {};
	Object.assign(plugin, {
		store,
		pdfStore: pdf,
		pdfInk: new Map([[root, controller]]),
		pdfIds: new Map([[root, ID]]),
	});

	const errors: unknown[][] = [];
	vi.spyOn(console, "error").mockImplementation((...args) => {
		errors.push(args);
	});

	return {
		drainFrame,
		adapter,
		store,
		pdf,
		plugin,
		controller,
		errors,
		deleteAll: () => plugin.deleteAllPdfInk(ID),
		live: () => pdf.strokes(ID),
		depth: () => clone(controller.history.depth),
		undoOnce: () => controller.historyStep(false),
		redoOnce: () => controller.historyStep(true),
		files: () => [...adapter.files.entries()],
		recoverable: () =>
			[...adapter.files.entries()].flatMap(([, bytes]) => parsePage(bytes, ID).data.strokes),
		freshRead: async () => {
			const reader = new PdfInkStore();
			reader.attachHost({
				load: (pageId) => store.load(pageId),
				schedule: () => {},
				notice: () => {},
			});
			await reader.ensureLoaded(ID);
			return reader.strokes(ID);
		},
	};
}

function drawWithPen(r: Rig, s: InkStroke): void {
	r.controller.builder = { finish: () => s };
	r.controller.penUp();
	r.controller.builder = null;
}

describe("readiness: a store that cannot write must not be told it made a backup", () => {
	it.each([
		["damaged", UNREADABLE],
		["future", FUTURE],
	] as const)(
		"%s lock, real completed pen: refuses BEFORE any backup and keeps ink, history and bytes",
		async (lock, lockNotice) => {
			const r = await rig({ lock, host: true });
			const original = r.adapter.files.get(SIDECAR)!;
			drawWithPen(r, stroke("session", 70));

			expect(r.pdf.canPersist(ID)).toBe(false);
			expect(signals.notices).toContain(lockNotice);
			const before = clone(r.live());
			expect(before.some((s) => s.id === "session")).toBe(true);
			const depthBefore = r.depth();
			const filesBefore = r.files();
			signals.notices.length = 0;

			const preserveSpy = vi.spyOn(r.store, "preserve");
			await r.deleteAll();

			expect(preserveSpy).not.toHaveBeenCalled();
			expect(signals.notices).toEqual([NOT_READY]);
			expect(signals.notices.some((n) => n.includes("removed"))).toBe(false);
			expect(signals.notices.some((n) => n.includes("A copy is kept"))).toBe(false);

			expect(clone(r.live())).toEqual(before);
			expect(r.depth()).toEqual(depthBefore);
			expect(r.files()).toEqual(filesBefore);
			expect(r.adapter.files.get(SIDECAR), "locked bytes untouched").toBe(original);
			expect(r.errors).toEqual([]);

			expect(r.undoOnce()).toBe(true);
			expect(r.live().some((s) => s.id === "session")).toBe(false);
			expect(r.redoOnce()).toBe(true);
			expect(clone(r.live())).toEqual(before);
		}
	);

	it("session-memory mode (no host attached) refuses conservatively", async () => {
		const r = await rig({ lock: "none", host: false });
		drawWithPen(r, stroke("session", 70));
		expect(r.pdf.canPersist(ID)).toBe(false);
		const before = clone(r.live());

		const preserveSpy = vi.spyOn(r.store, "preserve");
		await r.deleteAll();

		expect(preserveSpy).not.toHaveBeenCalled();
		expect(signals.notices).toEqual([NOT_READY]);
		expect(clone(r.live())).toEqual(before);
		expect(r.undoOnce()).toBe(true);
	});

	it("a document whose sidecar has not been read yet refuses conservatively", async () => {
		const r = await rig({ lock: "none", host: false });
		r.pdf.attachHost({
			load: (pageId) => r.store.load(pageId),
			schedule: (pageId, data) => r.store.schedule(pageId, data),
			notice: (message) => signals.notices.push(message),
		});
		drawWithPen(r, stroke("session", 70));
		expect(r.pdf.canPersist(ID)).toBe(false);
		const before = clone(r.live());

		const preserveSpy = vi.spyOn(r.store, "preserve");
		await r.deleteAll();

		expect(preserveSpy).not.toHaveBeenCalled();
		expect(signals.notices).toEqual([NOT_READY]);
		expect(clone(r.live())).toEqual(before);
	});

	it("a read still in flight refuses conservatively, and succeeds once it lands", async () => {
		const r = await rig({ lock: "none", host: false });
		let releaseLoad!: () => void;
		const held = new Promise<void>((resolve) => {
			releaseLoad = resolve;
		});
		r.pdf.attachHost({
			load: async (pageId) => {
				await held;
				return r.store.load(pageId);
			},
			schedule: (pageId, data) => r.store.schedule(pageId, data),
			notice: (message) => signals.notices.push(message),
		});
		const loading = r.pdf.ensureLoaded(ID);
		expect(r.pdf.canPersist(ID)).toBe(false);

		drawWithPen(r, stroke("session", 70));
		const before = clone(r.live());
		const preserveSpy = vi.spyOn(r.store, "preserve");
		await r.deleteAll();

		expect(preserveSpy).not.toHaveBeenCalled();
		expect(signals.notices).toEqual([NOT_READY]);
		expect(clone(r.live())).toEqual(before);

		releaseLoad();
		await loading;
		await r.store.flush();
		expect(r.pdf.canPersist(ID)).toBe(true);
		signals.notices.length = 0;
		await r.deleteAll();
		expect(r.live()).toEqual([]);
		expect(signals.notices.some((n) => n.includes("A copy is kept"))).toBe(true);
	});

	it("readiness lost DURING the backup cancels before the clear, with no stroke changed", async () => {
		const r = await rig({ lock: "none", host: true });
		drawWithPen(r, stroke("session", 70));
		await r.store.flush();
		const before = clone(r.live());
		const depthBefore = r.depth();
		const snapshotBefore = JSON.stringify(r.live());

		r.adapter.paused = true;
		const deletion = r.deleteAll();
		const stage = await r.adapter.stage(0);

		r.adapter.externalWrite(SIDECAR, '{"schemaVersion":1,"strokes":[');
		const reloaded = await r.pdf.reloadExternal(ID);
		expect(reloaded).toBe(false);
		expect(r.pdf.canPersist(ID)).toBe(false);
		expect(JSON.stringify(r.live()), "content is identical; only readiness moved").toBe(
			snapshotBefore
		);

		stage.release();
		await deletion;

		expect(signals.notices).toContain(NOT_READY);
		expect(signals.notices.some((n) => n.includes("removed"))).toBe(false);
		expect(signals.notices.some((n) => n.includes("A copy is kept"))).toBe(false);
		expect(clone(r.live())).toEqual(before);
		expect(r.depth()).toEqual(depthBefore);

		expect(r.adapter.files.has(stage.path)).toBe(true);
		expect(r.adapter.files.get(stage.path)).toBe(stage.bytes);

		expect(r.undoOnce()).toBe(true);
		expect(r.redoOnce()).toBe(true);
		expect(clone(r.live())).toEqual(before);
	});
});

describe("content: ink that changes while the backup runs is not cleared", () => {
	it("a late stroke finished during the backup cancels the wipe and survives a reload", async () => {
		const r = await rig({ lock: "none", host: true });
		drawWithPen(r, stroke("old2", 40));
		await r.store.flush();
		const filesBefore = r.files();

		r.adapter.paused = true;
		const deletion = r.deleteAll();
		const stage = await r.adapter.stage(0);
		expect(stage.bytes).toBe(filesBefore.find(([p]) => p === SIDECAR)![1]);

		drawWithPen(r, stroke("late", 70));
		const beforeClear = clone(r.live());
		expect(beforeClear.some((s) => s.id === "late")).toBe(true);
		const depthBefore = r.depth();

		expect(r.pdf.canPersist(ID), "readiness is NOT what stops this one").toBe(true);
		stage.release();
		await deletion;
		await r.store.flush();

		expect(signals.notices).toContain(CHANGED);
		expect(signals.notices.some((n) => n.includes("removed"))).toBe(false);
		expect(signals.notices.some((n) => n.includes("A copy is kept"))).toBe(false);
		expect(clone(r.live())).toEqual(beforeClear);
		expect(r.depth()).toEqual(depthBefore);

		expect(r.adapter.files.get(stage.path)).toBe(stage.bytes);

		expect(clone(await r.freshRead()).map(persisted)).toEqual(beforeClear.map(persisted));

		expect(r.undoOnce()).toBe(true);
		expect(r.live().some((s) => s.id === "late")).toBe(false);
		expect(r.redoOnce()).toBe(true);
		expect(clone(r.live())).toEqual(beforeClear);
	});

	it("same-array mutation through the store's own commit is seen", async () => {
		const r = await rig({ lock: "none", host: true });
		drawWithPen(r, stroke("old2", 40));
		await r.store.flush();
		const arrayBefore = r.live();

		r.adapter.paused = true;
		const deletion = r.deleteAll();
		const stage = await r.adapter.stage(0);

		r.pdf.commit(ID, stroke("committed", 90));
		expect(r.live()).toBe(arrayBefore);

		const beforeClear = clone(r.live());
		stage.release();
		await deletion;

		expect(signals.notices).toContain(CHANGED);
		expect(clone(r.live())).toEqual(beforeClear);
		expect(r.live().some((s) => s.id === "committed")).toBe(true);
	});

	it("live replacement through replaceAllLive is seen, and retention is not yet a save", async () => {
		const r = await rig({ lock: "none", host: true });
		drawWithPen(r, stroke("old2", 40));
		await r.store.flush();

		r.adapter.paused = true;
		const deletion = r.deleteAll();
		const stage = await r.adapter.stage(0);

		r.pdf.replaceAllLive(ID, [...r.live(), stroke("dragging", 120)]);
		const beforeClear = clone(r.live());
		stage.release();
		await deletion;

		expect(signals.notices).toContain(CHANGED);
		expect(clone(r.live())).toEqual(beforeClear);

		await r.store.flush();
		expect((await r.freshRead()).some((s) => s.id === "dragging")).toBe(false);

		r.pdf.save(ID);
		await r.store.flush();
		expect((await r.freshRead()).some((s) => s.id === "dragging")).toBe(true);
	});

	it("one interior coordinate moving 0.001 is seen, though the disk cannot show it", async () => {
		const r = await rig({ lock: "none", host: true });
		await r.store.flush();
		const beforeClear = clone(r.live());
		expect(beforeClear).toHaveLength(1);
		const target = r.live()[0]!;
		const bboxBefore = clone(target.bbox);
		const persistedBefore = persisted(target);
		const movedFrom = target.points[1]!.x;

		r.adapter.paused = true;
		const deletion = r.deleteAll();
		const stage = await r.adapter.stage(0);

		target.points[1]!.x = movedFrom + 0.001;

		expect(clone(target.bbox)).toEqual(bboxBefore);
		expect(persisted(target), "on-disk form is byte-identical").toBe(persistedBefore);
		expect(r.live()).toHaveLength(beforeClear.length);
		expect(r.live().map((s) => s.id)).toEqual(beforeClear.map((s) => s.id));

		stage.release();
		await deletion;

		expect(signals.notices).toContain(CHANGED);
		expect(signals.notices.some((n) => n.includes("removed"))).toBe(false);
		expect(r.live()).toHaveLength(1);
		expect(r.live()[0]!.points[1]!.x).toBeCloseTo(movedFrom + 0.001, 6);
	});
});

describe("the deletions that should still happen, still happen", () => {
	it("a queued pen write does not read as unready: preserve settles it and the wipe proceeds", async () => {
		const r = await rig({ lock: "none", host: true });
		drawWithPen(r, stroke("session", 70));

		expect(r.store.hasQueuedWrite(ID)).toBe(true);
		expect(r.pdf.canPersist(ID)).toBe(true);
		const beforeClear = clone(r.live());

		await r.deleteAll();
		await r.store.flush();

		expect(r.live()).toEqual([]);
		const kept = signals.notices.find((n) => n.includes("A copy is kept"));
		expect(kept).toBeDefined();
		const keptPath = kept!.match(/A copy is kept in (.+)\.$/)![1]!;
		expect(parsePage(r.adapter.files.get(keptPath)!, ID).data.strokes.map(persisted)).toEqual(
			beforeClear.map(persisted)
		);
	});

	it("a completed lasso gesture deletes, with the whole current document in the copy", async () => {
		const r = await rig({ lock: "none", host: true });
		Object.assign(r.controller, {
			dragFrom: { x: 0, y: 0 },
			dragTotal: { dx: 0, dy: 0 },
			selected: ["old"],
			selectionPage: 1,
			pagePoint: () => ({ x: 25, y: 10 }),
		});
		r.controller.lassoMove({ pageNumber: 1 }, 1, {}, {});
		r.drainFrame();
		expect(r.controller.liveDirty).toBe(true);
		r.controller.penUp();
		await r.store.flush();

		const beforeClear = clone(r.live());
		await r.deleteAll();
		await r.store.flush();

		expect(r.live()).toEqual([]);
		const kept = signals.notices.find((n) => n.includes("A copy is kept"));
		expect(kept).toBeDefined();
		const keptPath = kept!.match(/A copy is kept in (.+)\.$/)![1]!;
		expect(parsePage(r.adapter.files.get(keptPath)!, ID).data.strokes.map(persisted)).toEqual(
			beforeClear.map(persisted)
		);
	});

	it("unchanged ink clears, with the exact existing count-and-path notice", async () => {
		const r = await rig({ lock: "none", host: true });
		drawWithPen(r, stroke("session", 70));
		await r.store.flush();
		const beforeClear = clone(r.live());
		expect(beforeClear).toHaveLength(2);

		r.adapter.paused = true;
		const deletion = r.deleteAll();
		const stage = await r.adapter.stage(0);
		stage.release();
		await deletion;
		await r.store.flush();

		const keptPath = stage.path;
		expect(signals.notices).toEqual([
			`Handwriting: removed 2 strokes. A copy is kept in ${keptPath}.`,
		]);
		expect(r.live()).toEqual([]);
		expect(r.depth()).toEqual({ done: 0, undone: 0 });
		expect(r.undoOnce()).toBe(false);
		expect(r.redoOnce()).toBe(false);
		expect(r.errors).toEqual([]);
		expect(parsePage(r.adapter.files.get(keptPath)!, ID).data.strokes.map(persisted)).toEqual(
			beforeClear.map(persisted)
		);
	});

	it("the singular notice is still singular", async () => {
		const r = await rig({ lock: "none", host: true });
		await r.store.flush();
		expect(r.live()).toHaveLength(1);
		await r.deleteAll();
		expect(signals.notices.some((n) => n.includes("removed 1 stroke."))).toBe(true);
	});

	it("a rejected backup still refuses the wipe and keeps undo and redo working", async () => {
		const r = await rig({ lock: "none", host: true });
		drawWithPen(r, stroke("session", 70));
		await r.store.flush();
		const beforeClear = clone(r.live());
		const depthBefore = r.depth();

		r.adapter.paused = true;
		const deletion = r.deleteAll();
		const stage = await r.adapter.stage(0);
		stage.reject = true;
		stage.release();
		await deletion;

		expect(signals.notices).toEqual([DISK_ERROR]);
		expect(signals.notices.some((n) => n.includes("removed"))).toBe(false);
		expect(clone(r.live())).toEqual(beforeClear);
		expect(r.depth()).toEqual(depthBefore);
		expect(
			r.errors.map((a) => a.map(String)).some((a) => a.join(" ").includes("EIO"))
		).toBe(true);

		expect(r.undoOnce()).toBe(true);
		expect(r.live().some((s) => s.id === "session")).toBe(false);
		expect(r.redoOnce()).toBe(true);
		expect(clone(r.live())).toEqual(beforeClear);
	});
});

describe("two confirmed deletions on the same PDF", () => {
	it("the second cannot erase ink drawn after the first one finished", async () => {
		const r = await rig({ lock: "none", host: true });
		await r.store.flush();

		r.adapter.paused = true;
		const first = r.deleteAll();
		const second = r.deleteAll();

		const stage0 = await r.adapter.stage(0);
		stage0.release();
		await first;
		expect(r.live()).toEqual([]);

		drawWithPen(r, stroke("after", 150));
		const afterFirst = clone(r.live());

		const stage1 = await r.adapter.stage(1);
		stage1.release();
		await second;
		await r.store.flush();

		expect(clone(r.live()), "ink drawn after the first wipe survives").toEqual(afterFirst);
		expect(signals.notices).toContain(CHANGED);
		expect(signals.notices.filter((n) => n.includes("removed")).length).toBe(1);
		expect(r.adapter.stages).toHaveLength(2);
		expect(new Set(r.adapter.stages.map((s) => s.path)).size).toBe(2);
		for (const s of r.adapter.stages) expect(r.adapter.files.get(s.path)).toBe(s.bytes);
	});
});

describe("calibration: this harness can see a complete undo when one exists", () => {
	it("the inline surface's real registry and CodeMirror history restore everything a wipe removed", async () => {
		const adapter = new FakeAdapter();
		const store = new PageStore({ vault: { adapter } } as any);
		const plugin = Object.create(HandwritingPlugin.prototype) as any;
		plugin.store = store;
		plugin.app = { vault: { adapter } };
		const id = "inline-calibration";
		const path = "calibration.md";
		const page = emptyPage(id);
		page.surface = "inline";
		adapter.externalWrite(`.handwriting/${id}.json`, serializePage(page));

		inlineInk.attachHost({
			readPageId: () => id,
			claimId: async (_p: string, pageId: string) => ({ pageId }),
			loadSidecar: (pageId: string) => store.load(pageId),
			scheduleSidecar: (pageId: string, data: any) => store.schedule(pageId, data),
			notify: (message: string) => signals.notices.push(message),
		} as any);
		await inlineInk.ensureLoaded(path);

		let state = EditorState.create({
			doc: "synthetic note",
			extensions: [history(), inkHistorySupport()],
		});
		vi.spyOn(InkOverlayPlugin.prototype, "mount").mockImplementation(() => {});
		const view: any = {
			get state() {
				return state;
			},
			dispatch(input: Transaction | TransactionSpec) {
				const tr = input instanceof Transaction ? input : state.update(input);
				state = tr.state;
				for (const effect of tr.effects) {
					if (effect.is(inkEffect) && !tr.annotation(inkApplied)) {
						overlay.applyInkOp(effect.value);
					}
				}
			},
		};
		const overlay = new InkOverlayPlugin(view) as any;
		Object.assign(overlay, {
			filePath: () => path,
			selection: { clear() {}, prune() {} },
			scheduleRepaint() {},
			repaintPath() {},
			redrawSelectionUI() {},
			unmount() {},
		});
		cleanup.push(() => {
			overlay.destroy();
			inlineInk.handleDelete(path);
			(inlineInk as any).host = null;
		});

		const s = stroke("inline-old");
		delete (s as { page?: number }).page;
		inlineInk.commit(path, s);
		overlay.dispatchInk({ type: "add", path, strokes: [s] });
		await store.flush();

		const beforeClear = clone(inlineInk.strokes(path));
		expect(beforeClear).toHaveLength(1);
		expect(undoDepth(state)).toBeGreaterThan(0);

		const noteFile = { path, extension: "md" };
		Object.assign(plugin, {
			unloaded: false,
			app: {
				...(plugin.app ?? {}),
				vault: {
					...(plugin.app?.vault ?? {}),
					getFileByPath: (p: string) => (p === path ? noteFile : null),
					getAbstractFileByPath: (p: string) => (p === path ? noteFile : null),
				},
				metadataCache: { getFileCache: () => ({}) },
			},
		});

		await plugin.deleteAllInk({ file: noteFile, path });
		await store.flush();
		expect(clone(inlineInk.strokes(path))).toEqual([]);

		expect(undo({ state, dispatch: view.dispatch })).toBe(true);
		await store.flush();
		expect(clone(inlineInk.strokes(path)).map(persisted)).toEqual(beforeClear.map(persisted));
	});
});

describe("explicitly NOT a proven user reproduction", () => {
	it("an unfinished lasso drag that no copy holds makes the wipe refuse", async () => {
		const r = await rig({ lock: "none", host: true });
		Object.assign(r.controller, {
			dragFrom: { x: 0, y: 0 },
			dragTotal: { dx: 0, dy: 0 },
			selected: ["old"],
			selectionPage: 1,
			pagePoint: () => ({ x: 25, y: 10 }),
		});
		r.controller.lassoMove({ pageNumber: 1 }, 1, {}, {});
		r.drainFrame();
		expect(r.controller.liveDirty).toBe(true);

		const beforeClear = clone(r.live());
		await r.deleteAll();
		await r.store.flush();

		const survived = [...r.recoverable(), ...clone(r.live())];
		const missing = beforeClear.filter(
			(s) => !survived.some((t) => persisted(t) === persisted(s))
		);
		expect(r.live().map((s) => s.id)).toEqual(["old"]);
		expect(
			missing.map((s) => s.id),
			"the copy did not hold the on-screen ink, so the wipe refused"
		).toEqual([]);
	});
});

describe("no backup file: a wipe the store could not copy is refused, as the note surface refuses it", () => {
	it("the ink file is gone from disk while strokes are on screen: nothing is deleted and no copy is claimed", async () => {
		const r = await rig({ lock: "none", host: true });
		await r.store.flush();
		await r.adapter.remove(SIDECAR);
		expect(r.store.hasQueuedWrite(ID)).toBe(false);
		expect(r.pdf.canPersist(ID)).toBe(true);
		const before = clone(r.live());
		expect(before.map((s) => s.id)).toEqual(["old"]);

		await r.deleteAll();

		expect(r.live().map((s) => s.id), "the wipe went on with no copy of the ink").toEqual(["old"]);
		expect(signals.notices.some((n) => n.startsWith("Handwriting: removed")), "the user was told ink was removed").toBe(false);
		expect(signals.notices.length, "the refusal said nothing").toBeGreaterThan(0);
		expect(r.files().filter(([p]) => p.includes("/trash/")), "a copy appeared from nowhere").toEqual([]);
	});

	it("the ink file is there: the wipe still copies it and goes on", async () => {
		const r = await rig({ lock: "none", host: true });
		await r.store.flush();
		expect(await r.adapter.exists(SIDECAR)).toBe(true);

		await r.deleteAll();

		expect(r.live()).toEqual([]);
		expect(signals.notices.some((n) => n.includes("A copy is kept in "))).toBe(true);
	});
});
