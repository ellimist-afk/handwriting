import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import persistSrc from "./InlineInkStorePersist.ts?raw";
import { codeOnly } from "../CodeOnly";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const notices = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: string) {
				notices.list.push(message);
			}
			hide(): void {
			}
		},
	};
});

import { copySaveHold } from "../persistence/PageIdentity";
import { PageIdIndex } from "../model/PageIdIndex";
import HandwritingPlugin from "../main";

const PATH = "locked-note.md";
const PAGE_ID = "locked-note-id";
const FUTURE_SCHEMA = 9_999;

let teardown: Array<() => void> = [];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	notices.list.length = 0;
	vi.spyOn(InkOverlayPlugin.prototype, "mount").mockImplementation(() => {});
});

afterEach(() => {
	for (const undo of teardown.splice(0)) undo();
	inlineInk.handleDelete(PATH);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 10, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 10 },
		createdAt: 0,
	};
}

type Mode = "plain" | "future" | "legacy";

async function note(mode: Mode): Promise<{
	writes: string[];
	said: string[];
	undoOnce: () => boolean;
	reload: () => Promise<void>;
}> {
	const page = emptyPage(PAGE_ID);
	page.surface = (mode === "legacy" ? "canvas" : "inline") as PageData["surface"];
	page.strokes = [stroke("s1"), stroke("s2")];
	const bytes = serializePage(page, mode === "future" ? FUTURE_SCHEMA : undefined);
	const writes: string[] = [];
	const said: string[] = [];

	const host = {
		readPageId: (p: string) => (p === PATH ? PAGE_ID : null),
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: async () => parsePage(bytes, PAGE_ID),
		scheduleSidecar: (id: string) => void writes.push(id),
		notify: (m: string) => void said.push(m),
	} as unknown as InlineInkHost;
	inlineInk.attachHost(host);
	await inlineInk.ensureLoaded(PATH);

	let state = EditorState.create({
		doc: "body",
		extensions: [history(), inkHistorySupport()],
	});
	const view = {
		get state() {
			return state;
		},
		dispatch(input: Transaction | TransactionSpec) {
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			for (const e of tr.effects) {
				if (e.is(inkEffect) && !tr.annotation(inkApplied)) {
					(overlay as unknown as { applyInkOp(op: unknown): void }).applyInkOp(e.value);
				}
			}
		},
	};
	const overlay = new InkOverlayPlugin(view as never);
	Object.assign(overlay, {
		filePath: () => PATH,
		selection: { clear() {}, prune() {} },
		scheduleRepaint() {},
		repaintPath() {},
		redrawSelectionUI() {},
		unmount() {},
	});
	teardown.push(() => (overlay as unknown as { destroy(): void }).destroy());
	const reload = async (): Promise<void> => {
		inlineInk.handleDelete(PATH);
		inlineInk.attachHost(host);
		await inlineInk.ensureLoaded(PATH);
	};

	return { writes, said, undoOnce: () => undo(view as never), reload };
}

const noteFile = { path: PATH, extension: "md" };
const targetForPath = { file: noteFile, path: PATH };
const vaultBits = {
	unloaded: false,
	app: {
		vault: {
			getFileByPath: (p: string) => (p === PATH ? noteFile : null),
			getAbstractFileByPath: (p: string) => (p === PATH ? noteFile : null),
		},
		metadataCache: { getFileCache: () => ({}) },
	},
};

type Deleter = { deleteAllInk(target: unknown): Promise<void> };

const TRASH = ".handwriting/trash/kept.json";
const runDeleteAll = (): Promise<void> => {
	const files = new Map<string, string>();
	return (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
		Object.assign(Object.create(HandwritingPlugin.prototype) as object, vaultBits, {
			store: {
				preserve: async () => {
					const page = emptyPage(inlineInk.pageIdOf(PATH) ?? PAGE_ID);
					page.surface = "inline";
					page.strokes = [...inlineInk.strokes(PATH)];
					files.set(TRASH, serializePage(page));
					return TRASH;
				},
			},
			app: {
				...vaultBits.app,
				vault: {
					...vaultBits.app.vault,
					adapter: {
						read: async (at: string) => {
							const text = files.get(at);
							if (text === undefined) throw new Error(`no such file: ${at}`);
							return text;
						},
					},
				},
			},
		}) as unknown as HandwritingPlugin,
		targetForPath
	);
};

const told = (): string => notices.list.join(" ").toLowerCase();

describe("delete all ink on a note the store may not write", () => {
	it("CONTROL: an unlocked note really is wiped, and the write is scheduled", async () => {
		const { writes } = await note("plain");

		await runDeleteAll();

		expect(inlineInk.strokes(PATH)).toHaveLength(0);
		expect(writes.length).toBeGreaterThan(0);
		expect(told()).toContain("removed 2 strokes");
	});

	it("RULED: a future-locked note is REFUSED - no clear, no history, no success", async () => {
		const { writes, said } = await note("future");

		await runDeleteAll();

		expect(said).toEqual([]);

		expect(told()).not.toContain("removed");
		expect(told()).not.toContain("a copy is kept");

		expect(inlineInk.strokes(PATH)).toHaveLength(2);
		expect(writes).toEqual([]);
	});

	it("THE COMMAND NOW SPEAKS: the store is silent, and the refusal says so itself", async () => {
		const { writes, said } = await note("future");
		inlineInk.applyAdd(PATH, [stroke("s3")]);
		expect(said).toHaveLength(1);

		const before = said.length;
		await runDeleteAll();

		expect(said).toHaveLength(before);
		expect(writes).toEqual([]);
		expect(told()).not.toContain("removed");
		expect(told().length, "the refusal is not silent any more").toBeGreaterThan(0);
		expect(inlineInk.strokes(PATH)).toHaveLength(3);
	});

	it("the strokes now STAY in memory: nothing is cleared under the lock", async () => {
		await note("future");

		await runDeleteAll();

		expect(inlineInk.strokes(PATH)).toHaveLength(2);
	});

	it("SETTLES IT: session ink drawn under the lock is no longer wiped at all", async () => {
		const { writes, undoOnce } = await note("future");
		inlineInk.applyAdd(PATH, [stroke("session-only")]);
		expect(inlineInk.strokes(PATH).map((x) => x.id)).toContain("session-only");
		expect(writes).toEqual([]);

		await runDeleteAll();

		expect(inlineInk.strokes(PATH).map((x) => x.id)).toContain("session-only");

		expect(undoOnce()).toBe(false);
		expect(writes).toEqual([]);
	});

	it("the await gap is closed: a locked note never reaches `preserve` at all", async () => {
		const { undoOnce } = await note("future");
		let preserveCalled = false;
		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			Object.assign(Object.create(HandwritingPlugin.prototype) as object, vaultBits, {
				store: {
					preserve: async () => {
						preserveCalled = true;
						inlineInk.applyAdd(PATH, [stroke("finished-in-the-gap")]);
						return TRASH;
					},
				},
			}) as unknown as HandwritingPlugin,
			targetForPath
		);

		expect(preserveCalled, "the guard returns before any preservation").toBe(false);
		expect(inlineInk.strokes(PATH)).toHaveLength(2);
		expect(undoOnce()).toBe(false);
	});

	it("RULED: all four locks are consulted, through one typed gate rather than one predicate", async () => {
		await note("future");

		const store = inlineInk as unknown as Record<string, unknown>;
		expect(typeof store.isDamagedLocked).toBe("function");
		expect(typeof store.isDuplicateLocked).toBe("function");
		expect(store.isFutureLocked, "still no predicate for this one").toBeUndefined();
		expect(store.isLegacyLocked, "nor this one").toBeUndefined();

		expect(inlineInk.isDamagedLocked(PATH), "still not the damaged lock").toBe(false);
		const answer = inlineInk.deleteAllReadiness(PATH);
		expect(answer.kind).toBe("blocked");
		expect((answer as { lock: string }).lock).toBe("future");
	});

	it("LEGACY: refused like the others, and the saved ink still never loads", async () => {
		const { writes, said } = await note("legacy");
		expect(inlineInk.strokes(PATH)).toHaveLength(0);

		inlineInk.applyAdd(PATH, [stroke("session-only")]);
		expect(said).toEqual([
			"Handwriting: this note has a canvas page from an older layout. Ink drawn on it in the editor is not saved.",
		]);
		expect(writes).toEqual([]);

		await runDeleteAll();

		expect(inlineInk.strokes(PATH).map((x) => x.id)).toEqual(["session-only"]);
		expect(writes).toEqual([]);
		expect(told()).not.toContain("removed");
		expect(told()).not.toContain("a copy is kept");
	});

	it("DUPLICATE: refused, so the loaded ink is no longer wiped from memory", async () => {
		const { writes, said } = await note("plain");
		expect(inlineInk.strokes(PATH).map((x) => x.id)).toEqual(["s1", "s2"]);

		const file = { path: PATH, extension: "md" };
		const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as HandwritingPlugin, {
			pageIdWatchReady: false, pageIds: new PageIdIndex(), settings: { pageOwners: {} },
			app: { vault: { getFileByPath: (path: string) => path === PATH ? file : null } },
		});
		const host = inlineInk.host!;
		host.copySaveHold = (path, id, waiting) => copySaveHold(plugin, path, id, waiting);
		inlineInk.applyAdd(PATH, [stroke("session-only")]);
		expect(writes).toEqual([]);
		const rec = inlineInk.byPath.get(PATH)!;
		const before = structuredClone(rec.strokes), history = rec.historyIdentity, gen = rec.mutationGeneration;
		expect(rec.strokes.map(s => s.id)).toEqual(["s1", "s2", "session-only"]);
		inlineInk.markDuplicateLocked(PATH, "copy.md");
		delete host.copySaveHold;
		expect(inlineInk.isDuplicateLocked(PATH)).toBe(true);
		expect(said).toHaveLength(1);
		inlineInk.applyAdd(PATH, [stroke("refused")]);
		expect(rec.strokes).toEqual(before);
		expect(writes).toEqual([]);

		await runDeleteAll();

		expect(inlineInk.strokes(PATH)).toHaveLength(3);
		expect(rec.strokes).toEqual(before);
		expect(rec.historyIdentity).toBe(history);
		expect(rec.mutationGeneration).toBe(gen);
		expect(writes).toEqual([]);
		expect(said).toHaveLength(1);
		expect(told()).not.toContain("removed");
	});

	it("the duplicate lock is the quietest of the four: persist never names it, only snapshot does", () => {
		const src = codeOnly(persistSrc);
		const region = (start: string): string => {
			const at = src.indexOf(start);
			expect(at, start + " not found").toBeGreaterThanOrEqual(0);
			const ends = ["\n\tfunction ", "\n\tasync function "]
				.map((end) => src.indexOf(end, at + start.length))
				.filter((i) => i > 0);
			return src.slice(at, ends.length > 0 ? Math.min(...ends) : src.length);
		};
		const persist = region("function persist(");
		const snapshot = region("function snapshot(");

		expect(persist).toContain("legacyLocked");
		expect(persist).toContain("futureLocked");
		expect(persist).not.toContain("duplicateLocked");
		expect(snapshot).toContain("duplicateLocked");
	});

	it("RELOAD: nothing was written and nothing was lost, so a reload changes nothing", async () => {
		const { writes, reload } = await note("future");
		inlineInk.applyAdd(PATH, [stroke("session-only")]);
		expect(inlineInk.strokes(PATH).map((x) => x.id)).toEqual(["s1", "s2", "session-only"]);

		await runDeleteAll();
		expect(inlineInk.strokes(PATH).map((x) => x.id)).toEqual(["s1", "s2", "session-only"]);
		expect(writes).toEqual([]);

		await reload();

		expect(inlineInk.strokes(PATH).map((x) => x.id)).toEqual(["s1", "s2"]);
		expect(inlineInk.strokes(PATH).map((x) => x.id)).not.toContain("session-only");
	});
});
