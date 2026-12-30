import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, undoDepth } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk, deleteAllInkOn } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import { PARSER_INVENTED_STROKE_FIELDS, type InlineInkHost } from "./InlineInkStore";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { codeOnly } from "../CodeOnly";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { undo } from "@codemirror/commands";

const notices = vi.hoisted(() => ({ list: [] as string[] }));
const modals = vi.hoisted(() => ({ list: [] as Array<{ onConfirm?: () => void }> }));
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
		Modal: class {
			constructor(_app: unknown) {
				modals.list.push(this as { onConfirm?: () => void });
			}
			open(): void {
			}
			close(): void {
			}
		},
	};
});

function clickConfirm(): void {
	const last = modals.list[modals.list.length - 1];
	if (!last?.onConfirm) throw new Error("no confirmation dialog was opened");
	last.onConfirm();
}

import HandwritingPlugin, {
	DELETE_ALL_NO_INK,
	DELETE_ALL_REFUSALS,
	DELETE_ALL_REFUSED,
	DELETE_ALL_TEMPORARY,
	deleteAllRefusalText,
} from "../main";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

const vaultFiles = new Map<string, { path: string; extension: string }>();

function fileFor(path: string): { path: string; extension: string } {
	const existing = vaultFiles.get(path);
	if (existing) return existing;
	const made = { path, extension: path.split(".").pop() ?? "md" };
	vaultFiles.set(path, made);
	return made;
}

function targetFor(path: string): unknown {
	return { file: fileFor(path), path };
}

function withVault<T extends object>(stub: T): T {
	const app = (stub as { app?: { vault?: object } }).app;
	return Object.assign(Object.create(HandwritingPlugin.prototype) as object, stub, {
		unloaded: false,
		app: {
			...(app ?? {}),
			vault: {
				...((app?.vault as object) ?? {}),
				getFileByPath: (p: string) => vaultFiles.get(p) ?? null,
				getAbstractFileByPath: (p: string) => vaultFiles.get(p) ?? null,
			},
			metadataCache: { getFileCache: () => ({}) },
		},
	}) as T;
}

let serial = 0;
const paths = new Set<string>();
const teardown: Array<() => void> = [];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	notices.list.length = 0;
	modals.list.length = 0;
	vi.spyOn(InkOverlayPlugin.prototype, "mount").mockImplementation(() => {});
});

afterEach(() => {
	for (const undo of teardown.splice(0)) undo();
	for (const path of paths) inlineInk.handleDelete(path);
	paths.clear();
	vaultFiles.clear();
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

const ids = (strokes: readonly InkStroke[]): string[] => strokes.map((s) => s.id);

function attachHost(): Map<string, PageData> {
	const metadata = new Map<string, string>();
	const sidecars = new Map<string, PageData>();
	const host: InlineInkHost = {
		readPageId: (p) => metadata.get(p) ?? null,
		claimId: async (_p, pageId) => ({ pageId }),
		loadSidecar: async (id) =>
			sidecars.has(id) ? { data: sidecars.get(id)!, recovered: false } : null,
		scheduleSidecar: () => {},
		notify() {},
	};
	inlineInk.attachHost(host);
	(sidecars as unknown as { meta: Map<string, string> }).meta = metadata;
	return sidecars;
}

async function note(
	sidecars: Map<string, PageData>,
	initial: InkStroke[]
): Promise<{
	path: string;
	overlay: InkOverlayPlugin;
	state: () => EditorState;
	strokes: () => readonly InkStroke[];
}> {
	const n = ++serial;
	const path = `delete-all-${n}.md`;
	const pageId = `delete-all-id-${n}`;
	paths.add(path);
	fileFor(path);
	const meta = (sidecars as unknown as { meta: Map<string, string> }).meta;
	meta.set(path, pageId);
	const page = emptyPage(pageId);
	page.surface = "inline";
	page.strokes = initial;
	sidecars.set(pageId, page);
	await inlineInk.ensureLoaded(path);

	let state = EditorState.create({
		doc: "note body",
		extensions: [history(), inkHistorySupport()],
	});
	const view = {
		get state() {
			return state;
		},
		dispatch(input: Transaction | TransactionSpec) {
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			for (const effect of tr.effects) {
				if (effect.is(inkEffect) && !tr.annotation(inkApplied)) {
					(overlay as unknown as { applyInkOp(op: unknown): void }).applyInkOp(effect.value);
				}
			}
		},
	};
	const overlay = new InkOverlayPlugin(view as never);
	Object.assign(overlay, {
		filePath: () => path,
		selection: { clear() {}, prune() {} },
		scheduleRepaint() {},
		repaintPath() {},
		redrawSelectionUI() {},
		unmount() {},
	});
	teardown.push(() => (overlay as unknown as { destroy(): void }).destroy());
	return { path, overlay, state: () => state, strokes: () => inlineInk.strokes(path) };
}

type Clearable = { clearAllInk(path: string): number | null };

const told = (): string => notices.list.join(" ").toLowerCase();

describe("clearAllInk's path guard", () => {
	it("refuses a note it is not showing: returns null, removes nothing, adds no history step", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		const b = await note(sidecars, [stroke("b-1"), stroke("b-2")]);
		const depthBefore = undoDepth(a.state());

		const answer = (a.overlay as unknown as Clearable).clearAllInk(b.path);

		expect(answer).toBeNull();
		expect(ids(b.strokes())).toEqual(["b-1", "b-2"]);
		expect(ids(a.strokes())).toEqual(["a-1"]);
		expect(undoDepth(a.state())).toBe(depthBefore);
	});

	it("acts on the note it IS showing: removes exactly that ink and returns the count", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1"), stroke("a-2")]);
		const b = await note(sidecars, [stroke("b-1")]);

		const answer = (a.overlay as unknown as Clearable).clearAllInk(a.path);

		expect(answer).toBe(2);
		expect(ids(a.strokes())).toEqual([]);
		expect(ids(b.strokes())).toEqual(["b-1"]);
	});

	it("distinguishes 0 from null: its own note with no ink is 0, and adds no history step", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, []);
		const depthBefore = undoDepth(a.state());

		expect((a.overlay as unknown as Clearable).clearAllInk(a.path)).toBe(0);
		expect(undoDepth(a.state())).toBe(depthBefore);
	});
});

describe("deleteAllInkOn's routing across mounted overlays", () => {
	it("wipes the note asked for, in ITS editor, leaving the other overlay untouched", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		const b = await note(sidecars, [stroke("b-1"), stroke("b-2")]);
		const depthA = undoDepth(a.state());
		const depthB = undoDepth(b.state());

		const removed = deleteAllInkOn(b.path);

		expect(removed).toBe(2);
		expect(ids(b.strokes())).toEqual([]);
		expect(ids(a.strokes())).toEqual(["a-1"]);
		expect(undoDepth(b.state())).toBeGreaterThan(depthB);
		expect(undoDepth(a.state())).toBe(depthA);
	});

	it("returns null when no mounted overlay shows the note, and removes nothing anywhere", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		const orphanPath = "delete-all-orphan.md";
		paths.add(orphanPath);
		const meta = (sidecars as unknown as { meta: Map<string, string> }).meta;
		meta.set(orphanPath, "delete-all-orphan-id");
		const page = emptyPage("delete-all-orphan-id");
		page.surface = "inline";
		page.strokes = [stroke("orphan-1")];
		sidecars.set("delete-all-orphan-id", page);
		await inlineInk.ensureLoaded(orphanPath);

		expect(deleteAllInkOn(orphanPath)).toBeNull();
		expect(ids(inlineInk.strokes(orphanPath))).toEqual(["orphan-1"]);
		expect(ids(a.strokes())).toEqual(["a-1"]);
	});
});

describe("the backup and the removal are one decision", () => {
	const TRASH = ".handwriting/trash/kept.json";

	function pluginWith(
		preserve: () => Promise<string | null>,
		write?: () => string
	): HandwritingPlugin {
		const files = new Map<string, string>();
		return withVault({
			store: {
				preserve: async () => {
					const at = await preserve();
					if (at !== null && write) files.set(at, write());
					return at;
				},
			},
			app: {
				vault: {
					adapter: {
						read: async (at: string) => {
							const text = files.get(at);
							if (text === undefined) throw new Error(`no such file: ${at}`);
							return text;
						},
					},
				},
			},
		}) as unknown as HandwritingPlugin;
	}

	function copyOf(path: string): () => string {
		return () => {
			const page = emptyPage(inlineInk.pageIdOf(path) ?? "unknown");
			page.surface = "inline";
			page.strokes = [...inlineInk.strokes(path)];
			return serializePage(page);
		};
	}
	type Deleter = { deleteAllInk(target: unknown): Promise<void> };

	it("a backup that THROWS stops the wipe: the ink is still there and the notice says so", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1"), stroke("a-2")]);
		vi.spyOn(console, "error").mockImplementation(() => {});

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => {
				throw new Error("disk error");
			}),
			targetFor(a.path)
		);

		expect(ids(a.strokes())).toEqual(["a-1", "a-2"]);
		expect(told()).toContain("nothing was deleted");
	});

	it("a backup that SUCCEEDS lets the wipe run, and names the copy", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => TRASH, copyOf(a.path)),
			targetFor(a.path)
		);

		expect(ids(a.strokes())).toEqual([]);
		expect(told()).toContain(TRASH);
	});

	it("a backup that returns NO path stops the wipe: a non-empty note needs a real copy", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => null),
			targetFor(a.path)
		);

		expect(ids(a.strokes()), "nothing was preserved, so nothing may be cleared").toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});

	it("a backup holding DIFFERENT ink stops the wipe, and the copy is kept", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		vi.spyOn(console, "error").mockImplementation(() => {});

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => TRASH, () => {
				const page = emptyPage(inlineInk.pageIdOf(a.path) ?? "unknown");
				page.surface = "inline";
				page.strokes = [stroke("somebody-elses-ink")];
				return serializePage(page);
			}),
			targetFor(a.path)
		);

		expect(ids(a.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});

	it("ink that changes during the await stops the wipe, even under the SAME id", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => {
				inlineInk.moveStrokes(a.path, ["a-1"], 25, 25);
				return TRASH;
			}, copyOf(a.path)),
			targetFor(a.path)
		);

		expect(ids(a.strokes()), "the note still holds its ink").toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});

	it("a SUB-CODEC edit during the await stops it too: the current check is unrounded", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => {
				inlineInk.moveStrokes(a.path, ["a-1"], 0.0004, 0);
				return TRASH;
			}, copyOf(a.path)),
			targetFor(a.path)
		);

		expect(ids(a.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});

	it("ABA: ink removed and re-added identical during the await is REFUSED on generation alone", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		const depth = undoDepth(a.state());

		const before = inlineInk.captureDeleteAll(a.path);
		const files = new Map<string, string>();

		const plugin = withVault({
			store: {
				preserve: async () => {
					const removed = inlineInk.applyRemove(a.path, ["a-1"]);
					inlineInk.applyAdd(
						a.path,
						removed.map((r) => r.stroke),
						removed.map((r) => r.index)
					);
					files.set(TRASH, copyOf(a.path)());
					return TRASH;
				},
			},
			app: {
				vault: {
					adapter: {
						read: async (at: string) => {
							const text = files.get(at);
							if (text === undefined) throw new Error(`no such file: ${at}`);
							return text;
						},
					},
				},
			},
		}) as unknown as HandwritingPlugin;

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(plugin, targetFor(a.path));

		const after = inlineInk.captureDeleteAll(a.path);

		expect(after!.generation, "the counter saw the remove and the re-add").not.toBe(
			before!.generation
		);
		expect(
			JSON.stringify(after!.targets),
			"and the ink itself is unchanged, which is the whole difficulty"
		).toBe(JSON.stringify(before!.targets));

		expect(ids(a.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");

		expect(files.get(TRASH), "the copy preserve made is still there").toBeDefined();

		expect(undoDepth(a.state())).toBe(depth);
	});

	function copyWithoutCreatedAt(path: string): () => string {
		return () => {
			const raw = JSON.parse(copyOf(path)()) as { strokes: Array<Record<string, unknown>> };
			for (const s of raw.strokes) delete s.createdAt;
			return JSON.stringify(raw);
		};
	}

	it("a copy of a file that never stored `createdAt` is still this note's ink, and the wipe runs", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => TRASH, copyWithoutCreatedAt(a.path)),
			targetFor(a.path)
		);

		expect(ids(a.strokes()), "the copy is good, so the ink goes").toEqual([]);
		expect(told()).toContain("removed");
	});

	it("a returned path that is BLANK is not a location, and stops the wipe", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => "   ", copyOf(a.path)),
			targetFor(a.path)
		);

		expect(ids(a.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});

	it("an artifact that declares NO page id is refused, not fixed up by the parser", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		vi.spyOn(console, "error").mockImplementation(() => {});

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => TRASH, () => {
				const raw = JSON.parse(copyOf(a.path)()) as Record<string, unknown>;
				delete raw.pageId;
				return JSON.stringify(raw);
			}),
			targetFor(a.path)
		);

		expect(ids(a.strokes()), "bytes that never named this page are not its backup").toEqual([
			"a-1",
		]);
		expect(told()).not.toContain("removed");
	});

	it("an artifact declaring a DIFFERENT page id is refused", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		vi.spyOn(console, "error").mockImplementation(() => {});

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => TRASH, () => {
				const raw = JSON.parse(copyOf(a.path)()) as Record<string, unknown>;
				raw.pageId = "some-other-note";
				return JSON.stringify(raw);
			}),
			targetFor(a.path)
		);

		expect(ids(a.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});

	it.each([
		["null", null],
		["a string", "1700000000000"],
		["NaN-ish", "not a time"],
	])("a `createdAt` that is PRESENT but unreadable (%s) is invented too, so the wipe runs", async (
		_name,
		bad
	) => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => TRASH, () => {
				const raw = JSON.parse(copyOf(a.path)()) as {
					strokes: Array<Record<string, unknown>>;
				};
				for (const s of raw.strokes) s.createdAt = bad;
				return JSON.stringify(raw);
			}),
			targetFor(a.path)
		);

		expect(ids(a.strokes()), "an unreadable timestamp is not this note's ink changing").toEqual(
			[]
		);
		expect(told()).toContain("removed");
	});

	it("PAIRED: a `createdAt` the file DOES carry is still compared, and a wrong one refuses", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		vi.spyOn(console, "error").mockImplementation(() => {});

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => TRASH, () => {
				const raw = JSON.parse(copyOf(a.path)()) as {
					strokes: Array<Record<string, unknown>>;
				};
				for (const s of raw.strokes) s.createdAt = 999_999;
				return JSON.stringify(raw);
			}),
			targetFor(a.path)
		);

		expect(ids(a.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});

	it("PAIRED: omitting `createdAt` does not excuse the rest - a moved point still refuses", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		vi.spyOn(console, "error").mockImplementation(() => {});

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => TRASH, () => {
				const raw = JSON.parse(copyOf(a.path)()) as {
					strokes: Array<Record<string, unknown>>;
				};
				for (const s of raw.strokes) {
					delete s.createdAt;
					s.color = "#ff0000";
				}
				return JSON.stringify(raw);
			}),
			targetFor(a.path)
		);

		expect(ids(a.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});

	it("GUARD: the fields two parses of one file disagree about are exactly the declared set", () => {
		const page = emptyPage("invented-probe");
		page.surface = "inline";
		page.strokes = [stroke("probe-1")];
		const raw = JSON.parse(serializePage(page)) as {
			strokes: Array<Record<string, unknown>>;
		};
		const REQUIRED = new Set(["id", "pts", "ptsd", "points"]);
		for (const s of raw.strokes) for (const f of Object.keys(s)) if (!REQUIRED.has(f)) delete s[f];
		const text = JSON.stringify(raw);

		const clock = vi.spyOn(Date, "now");
		clock.mockReturnValue(1_000_000);
		const first = parsePage(text, "invented-probe").data.strokes[0]! as unknown as Record<
			string,
			unknown
		>;
		clock.mockReturnValue(2_000_000);
		const second = parsePage(text, "invented-probe").data.strokes[0]! as unknown as Record<
			string,
			unknown
		>;

		const differ = Object.keys(first).filter(
			(k) => JSON.stringify(first[k]) !== JSON.stringify(second[k])
		);
		expect(differ.sort()).toEqual(Object.keys(PARSER_INVENTED_STROKE_FIELDS).sort());
	});

	it("GUARD: the declared predicates agree with what the parser actually invents", () => {
		for (const [field, wouldInvent] of Object.entries(PARSER_INVENTED_STROKE_FIELDS)) {
			expect(wouldInvent(undefined), `${field}: absent is invented`).toBe(true);
			expect(wouldInvent(null), `${field}: null is invented`).toBe(true);
			expect(wouldInvent("1700000000000"), `${field}: a string is invented`).toBe(true);
			expect(wouldInvent(Number.NaN), `${field}: NaN is invented`).toBe(true);
			expect(wouldInvent(1_700_000_000_000), `${field}: a real value is NOT`).toBe(false);
			expect(wouldInvent(0), `${field}: zero is a real value`).toBe(false);
		}
	});

	it("A NOTE NEVER INKED, through the command: Alan's second sentence and nothing else", async () => {
		const path = `never-inked-${++serial}.md`;
		paths.add(path);
		const sidecars = attachHost();
		const target = targetFor(path);

		expect(vaultFiles.get(path), "the file exists in the vault").toBeDefined();
		expect(inlineInk.hasHost(), "a real inline host is configured").toBe(true);
		expect(
			(sidecars as unknown as { meta: Map<string, string> }).meta.get(path),
			"metadata is available and carries no ink id"
		).toBeUndefined();
		expect(inlineInk.inkPresence(path), "so presence is a qualified none").toBe("none");

		let preserveCalled = false;
		const stub = withVault({
			store: {
				preserve: async () => {
					preserveCalled = true;
					return null;
				},
			},
		}) as unknown as Record<string, unknown>;

		(
			stub as unknown as { deleteAllInkOrSaySo(p: string): void }
		).deleteAllInkOrSaySo.call(stub, path);

		expect(notices.list).toEqual([DELETE_ALL_NO_INK]);
		expect(preserveCalled, "no preservation").toBe(false);
		expect(ids(inlineInk.strokes(path)), "no clear").toEqual([]);

		notices.list.length = 0;
		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(stub, target);
		expect(preserveCalled, "still no preservation").toBe(false);
	});

	it("A REFUSAL ACTUALLY SPEAKS: the sentence reaches the user, once, before anything is written", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => null),
			targetFor(a.path)
		);

		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
		expect(ids(a.strokes())).toEqual(["a-1"]);
	});

	it("a refusal AFTER the copy was written says the TEMPORARY sentence, and still no copy", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		vi.spyOn(console, "error").mockImplementation(() => {});

		await (HandwritingPlugin.prototype as unknown as Deleter).deleteAllInk.call(
			pluginWith(async () => TRASH, () => {
				const page = emptyPage(inlineInk.pageIdOf(a.path) ?? "unknown");
				page.surface = "inline";
				page.strokes = [stroke("somebody-elses-ink")];
				return serializePage(page);
			}),
			targetFor(a.path)
		);

		expect(notices.list).toEqual([DELETE_ALL_TEMPORARY]);
		expect(notices.list.join(" ").toLowerCase()).not.toContain("copy");
		expect(ids(a.strokes())).toEqual(["a-1"]);
	});

	it("every refusal reason carries the approved sentence FOR THAT REASON, and no variant", () => {
		const expected: Record<string, string> = {
			"locked-future": DELETE_ALL_REFUSED,
			"locked-duplicate": DELETE_ALL_REFUSED,
			"locked-legacy": DELETE_ALL_REFUSED,
			"locked-transient":
				"Handwriting: this note's ink file could not be read yet. New ink on it is not saved until it loads.",
			"unknown-readiness": DELETE_ALL_NO_INK,
			"unknown-holds-ink": DELETE_ALL_REFUSED,
			"no-capture": DELETE_ALL_REFUSED,
			"backup-missing": DELETE_ALL_REFUSED,
			"target-lost": DELETE_ALL_REFUSED,
			"unsettled-record": DELETE_ALL_TEMPORARY,
			"readiness-lost": DELETE_ALL_TEMPORARY,
			"changed-during-backup": DELETE_ALL_TEMPORARY,
			"backup-unverified": DELETE_ALL_TEMPORARY,
		};

		expect(DELETE_ALL_REFUSALS.slice().sort()).toEqual(Object.keys(expected).sort());
		for (const reason of DELETE_ALL_REFUSALS) {
			expect(deleteAllRefusalText(reason), `wording for ${reason}`).toBe(expected[reason]);
		}

		const carrying = (text: string): string[] =>
			DELETE_ALL_REFUSALS.filter((r) => deleteAllRefusalText(r) === text).sort();

		expect(carrying(DELETE_ALL_NO_INK), "never-inked: one reason only").toEqual([
			"unknown-readiness",
		]);
		expect(carrying(DELETE_ALL_TEMPORARY), "temporary: the four he was shown").toEqual([
			"backup-unverified",
			"changed-during-backup",
			"readiness-lost",
			"unsettled-record",
		]);
		expect(carrying(DELETE_ALL_REFUSED), "the rest keep the general sentence").toEqual([
			"backup-missing",
			"locked-duplicate",
			"locked-future",
			"locked-legacy",
			"no-capture",
			"target-lost",
			"unknown-holds-ink",
		]);

		for (const reason of DELETE_ALL_REFUSALS) {
			expect(deleteAllRefusalText(reason)!.toLowerCase(), `${reason} claims no copy`).not.toContain(
				"copy"
			);
		}
	});

	it("no unpunctuated form of Alan's three sentences exists in shipped code", () => {
		const shipped = Object.entries(ALL_TS).filter(
			([path]) => !path.includes(".test.") && !path.endsWith("CodeOnly.ts")
		);
		expect(shipped.length, "the glob found the source tree").toBeGreaterThan(20);

		const RULED: Array<{ name: string; approved: string; bare: string }> = [
			{
				name: "DELETE_ALL_REFUSED",
				approved: "Handwriting: your ink cannot be deleted.",
				bare: "Handwriting: your ink cannot be deleted\"",
			},
			{
				name: "DELETE_ALL_NO_INK",
				approved: "Handwriting: no ink on this note.",
				bare: "Handwriting: no ink on this note\"",
			},
			{
				name: "DELETE_ALL_TEMPORARY",
				approved: "Handwriting: your ink cannot be deleted right now. try again in a moment.",
				bare: "Handwriting: your ink cannot be deleted right now. try again in a moment\"",
			},
		];
		const live: Record<string, string> = {
			DELETE_ALL_REFUSED,
			DELETE_ALL_NO_INK,
			DELETE_ALL_TEMPORARY,
		};

		for (const { name, approved, bare } of RULED) {
			expect(live[name], `${name} is the approved sentence`).toBe(approved);

			const offenders = shipped
				.filter(([, src]) => codeOnly(src).includes(bare))
				.map(([path]) => path);
			expect(offenders, `the trailing period was stripped from ${name}`).toEqual([]);
		}

		expect(DELETE_ALL_TEMPORARY).toContain("right now. try again");
	});
});

describe("the returned artifact, against a real store", () => {
	class GateAdapter extends FakeAdapter {
		pauseTrash = false;
		rewriteTrash: ((bytes: string) => string) | null = null;
		private release: (() => void) | null = null;
		private arrived: (() => void) | null = null;
		whenHeld(): Promise<void> {
			return new Promise((r) => (this.arrived = r));
		}
		letGo(): void {
			this.release?.();
			this.release = null;
		}
		override async write(path: string, bytes: string): Promise<void> {
			if (path.includes("/trash/")) {
				if (this.pauseTrash) {
					this.pauseTrash = false;
					const gate = new Promise<void>((r) => (this.release = r));
					this.arrived?.();
					await gate;
				}
				if (this.rewriteTrash) bytes = this.rewriteTrash(bytes);
			}
			await super.write(path, bytes);
		}
	}

	interface RealRig {
		path: string;
		pageId: string;
		adapter: GateAdapter;
		store: PageStore;
		plugin: HandwritingPlugin;
		reads: string[];
		state: () => EditorState;
		dispatch: (input: Transaction | TransactionSpec) => void;
		strokes: () => readonly InkStroke[];
		deleteAll: () => Promise<void>;
		liveSidecar: () => string | undefined;
		trashFiles: () => Array<[string, string]>;
	}

	async function realNote(
		initial: InkStroke[],
		unknownByObject: Record<string, Record<string, unknown>>
	): Promise<RealRig> {
		const n = ++serial;
		const path = `real-delete-${n}.md`;
		const pageId = `real-delete-id-${n}`;
		paths.add(path);

		const adapter = new GateAdapter();
		const store = new PageStore({ vault: { adapter } } as never);
		const page = emptyPage(pageId);
		page.surface = "inline";
		page.strokes = initial;
		page.unknownByObject = unknownByObject;
		await adapter.externalWrite(`.handwriting/${pageId}.json`, serializePage(page));

		inlineInk.attachHost({
			readPageId: () => pageId,
			claimId: async (_p: string, id: string) => ({ pageId: id }),
			loadSidecar: (id: string) => store.load(id),
			scheduleSidecar: (id: string, data: PageData) => store.schedule(id, data),
			notify: (message: string) => notices.list.push(message),
		} as unknown as InlineInkHost);
		await inlineInk.ensureLoaded(path);

		let state = EditorState.create({
			doc: "note body",
			extensions: [history(), inkHistorySupport()],
		});
		const view = {
			get state() {
				return state;
			},
			dispatch(input: Transaction | TransactionSpec) {
				const tr = input instanceof Transaction ? input : state.update(input);
				state = tr.state;
				for (const effect of tr.effects) {
					if (effect.is(inkEffect) && !tr.annotation(inkApplied)) {
						(overlay as unknown as { applyInkOp(op: unknown): void }).applyInkOp(effect.value);
					}
				}
			},
		};
		const overlay = new InkOverlayPlugin(view as never);
		Object.assign(overlay, {
			filePath: () => path,
			selection: { clear() {}, prune() {} },
			scheduleRepaint() {},
			repaintPath() {},
			redrawSelectionUI() {},
			unmount() {},
		});
		teardown.push(() => (overlay as unknown as { destroy(): void }).destroy());

		const reads: string[] = [];
		const plugin = withVault({
			store,
			app: {
				vault: {
					adapter: {
						read: async (p: string) => {
							reads.push(p);
							return adapter.read(p);
						},
					},
				},
			},
		}) as unknown as HandwritingPlugin;

		return {
			path,
			pageId,
			adapter,
			store,
			plugin,
			reads,
			state: () => state,
			dispatch: (input) => view.dispatch(input),
			strokes: () => inlineInk.strokes(path),
			deleteAll: () =>
				(HandwritingPlugin.prototype as unknown as Deleter3).deleteAllInk.call(plugin, targetFor(path)),
			liveSidecar: () => adapter.files.get(`.handwriting/${pageId}.json`),
			trashFiles: () => [...adapter.files.entries()].filter(([p]) => p.includes("/trash/")),
		};
	}

	function fineStroke(id: string): InkStroke {
		const s = stroke(id);
		s.width = 2.00047;
		s.points = [
			{ x: 0.00041, y: 0, pressure: 0.5, t: 0 },
			{ x: 10.00042, y: 10, pressure: 0.5, t: 8 },
		];
		return s;
	}

	it("THE POSITIVE, full precision and end to end: one clear, a real copy, and a real undo", async () => {
		const r = await realNote([fineStroke("keep-1")], { "keep-1": { "vendor:note": { a: 1 } } });

		const queued = fineStroke("keep-2");
		inlineInk.commit(r.path, queued);
		r.dispatch({ effects: inkEffect.of({ type: "add", path: r.path, strokes: [queued] }) });
		expect(r.strokes()).toHaveLength(2);
		const depthBefore = undoDepth(r.state());

		await r.deleteAll();
		await r.store.flush();

		expect(ids(r.strokes())).toEqual([]);
		expect(told()).toContain("removed 2 strokes");
		expect(notices.list.filter((m) => m.includes("removed")).length).toBe(1);

		const trash = r.trashFiles();
		expect(trash).toHaveLength(1);
		expect(r.reads, "the command read back exactly the returned path").toEqual([trash[0]![0]]);

		const kept = parsePage(trash[0]![1], r.pageId);
		expect(kept.damaged, "a clean parse leaves `damaged` unset").toBeFalsy();
		expect(kept.data.strokes.map((s) => s.id)).toEqual(["keep-1", "keep-2"]);
		expect(kept.data.unknownByObject["keep-1"]).toEqual({ "vendor:note": { a: 1 } });

		const live = parsePage(r.liveSidecar() ?? "", r.pageId);
		expect(live.data.strokes).toEqual([]);

		expect(undoDepth(r.state())).toBeGreaterThan(depthBefore);
		expect(undo({ state: r.state(), dispatch: r.dispatch })).toBe(true);
		expect(ids(r.strokes()).sort()).toEqual(["keep-1", "keep-2"]);
	});

	it("a sub-codec change to LIVE ink refuses, even though the backup bytes are correct", async () => {
		const r = await realNote([fineStroke("a-1")], {});
		const before = serializePage({
			...(parsePage(r.liveSidecar() ?? "", r.pageId).data as PageData),
		});

		r.adapter.pauseTrash = true;
		const held = r.adapter.whenHeld();
		const running = r.deleteAll();
		await held;

		const live = inlineInk.strokes(r.path)[0]!;
		const bboxBefore = JSON.stringify(live.bbox);
		live.points[0]!.x += 0.00004;
		expect(JSON.stringify(live.bbox), "the bbox is unchanged").toBe(bboxBefore);

		const nowPage = emptyPage(r.pageId);
		nowPage.surface = "inline";
		nowPage.strokes = [...inlineInk.strokes(r.path)];
		expect(serializePage(nowPage)).toBe(before);

		r.adapter.letGo();
		await running;
		await r.store.flush();

		expect(ids(r.strokes()), "the ink stays").toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
		expect(r.trashFiles()).toHaveLength(1);
		expect(r.trashFiles()[0]![1]).toBe(before);
	});

	const badArtifacts: Array<{ name: string; spoil: (bytes: string, pageId: string) => string }> = [
		{
			name: "per-stroke unknown content differs, on an identical known payload",
			spoil: (bytes, pageId) => {
				const page = parsePage(bytes, pageId).data;
				page.unknownByObject = { "a-1": { "vendor:keep": { v: 999 } } };
				return serializePage(page);
			},
		},
		{
			name: "the strokes are REORDERED",
			spoil: (bytes, pageId) => {
				const page = parsePage(bytes, pageId).data;
				page.strokes = [...page.strokes].reverse();
				return serializePage(page);
			},
		},
		{
			name: "the surface says pdf",
			spoil: (bytes) => {
				const raw = JSON.parse(bytes) as Record<string, unknown>;
				raw.surface = "pdf";
				return JSON.stringify(raw);
			},
		},
		{
			name: "the surface is missing entirely",
			spoil: (bytes) => {
				const raw = JSON.parse(bytes) as Record<string, unknown>;
				delete raw.surface;
				return JSON.stringify(raw);
			},
		},
		{
			name: "the bytes are malformed and parse as damaged",
			spoil: (bytes) => bytes.slice(0, Math.max(1, Math.floor(bytes.length / 2))),
		},
		{
			name: "the schema is from a NEWER Handwriting",
			spoil: (bytes) => {
				const raw = JSON.parse(bytes) as Record<string, unknown>;
				raw.schemaVersion = 999;
				return JSON.stringify(raw);
			},
		},
	];

	for (const bad of badArtifacts) {
		it(`refuses, and keeps the ink, when ${bad.name}`, async () => {
			const r = await realNote([stroke("a-1"), stroke("a-2")], {
				"a-1": { "vendor:keep": { v: 1 } },
			});
			vi.spyOn(console, "error").mockImplementation(() => {});

			r.adapter.rewriteTrash = (bytes) => bad.spoil(bytes, r.pageId);
			await r.deleteAll();
			await r.store.flush();

			expect(ids(r.strokes()), "the original is not destroyed for a bad copy").toEqual([
				"a-1",
				"a-2",
			]);
			expect(told()).not.toContain("removed");
			const live = parsePage(r.liveSidecar() ?? "", r.pageId);
			expect(live.data.strokes.map((s) => s.id)).toEqual(["a-1", "a-2"]);
		});
	}

	it("a VISIBLE same-id move during the await is refused by the final check, not by the copy", async () => {
		const r = await realNote([stroke("a-1")], {});

		const beforeX = parsePage(r.liveSidecar() ?? "", r.pageId).data.strokes[0]!.bbox.x;

		r.adapter.pauseTrash = true;
		const held = r.adapter.whenHeld();
		const running = r.deleteAll();
		await held;

		inlineInk.moveStrokes(r.path, ["a-1"], 25, 25);

		r.adapter.letGo();
		await running;
		await r.store.flush();

		expect(ids(r.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");

		const trash = r.trashFiles();
		expect(trash).toHaveLength(1);
		const kept = parsePage(trash[0]![1], r.pageId).data;
		expect(kept.strokes[0]!.bbox.x, "the copy is the ink as it was").toBe(beforeX);
		expect(
			inlineInk.strokes(r.path)[0]!.bbox.x,
			"and the live ink really did move, so the copy is genuinely stale"
		).toBe(beforeX + 25);
	});

	it("a DECOY beside the returned path is not mistaken for the copy", async () => {
		const r = await realNote([stroke("a-1")], {});
		vi.spyOn(console, "error").mockImplementation(() => {});

		await r.adapter.externalWrite(
			".handwriting/trash/decoy-perfect.json",
			r.liveSidecar() ?? ""
		);
		r.adapter.rewriteTrash = (bytes) => {
			const page = parsePage(bytes, r.pageId).data;
			page.strokes = [];
			return serializePage(page);
		};

		await r.deleteAll();

		expect(ids(r.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
		expect(r.reads.every((p) => !p.includes("decoy"))).toBe(true);
	});

	it("a read that FAILS is a refusal, not a pass", async () => {
		const r = await realNote([stroke("a-1")], {});
		vi.spyOn(console, "error").mockImplementation(() => {});

		const write = r.adapter.write.bind(r.adapter);
		(r.adapter as unknown as { write: typeof write }).write = async (p, b) => {
			await write(p, b);
			if (p.includes("/trash/")) r.adapter.files.delete(p);
		};

		await r.deleteAll();

		expect(ids(r.strokes()), "a copy that cannot be read is not a copy").toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});

	it("a LOCK acquired during preservation stops the wipe, and the copy is kept", async () => {
		const r = await realNote([stroke("a-1")], {});

		r.adapter.pauseTrash = true;
		const held = r.adapter.whenHeld();
		const running = r.deleteAll();
		await held;

		const rec = (
			inlineInk as unknown as { byPath: Map<string, { futureLocked: boolean }> }
		).byPath.get(r.path)!;
		rec.futureLocked = true;

		r.adapter.letGo();
		await running;

		expect(ids(r.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
		expect(r.trashFiles(), "the completed copy is retained").toHaveLength(1);
	});

	it("a REPLACEMENT record with the same path, page and content is refused", async () => {
		const r = await realNote([stroke("a-1")], {});

		r.adapter.pauseTrash = true;
		const held = r.adapter.whenHeld();
		const running = r.deleteAll();
		await held;

		inlineInk.handleDelete(r.path);
		await inlineInk.ensureLoaded(r.path);

		r.adapter.letGo();
		await running;

		expect(ids(r.strokes())).toEqual(["a-1"]);
		expect(told()).not.toContain("removed");
	});
});

type Deleter3 = { deleteAllInk(target: unknown): Promise<void> };

describe("delete-all validates the note's identity, not just its path", () => {
	type Now = { deleteAllInkNow(target: unknown): void };
	type Confirmed = { confirmedDeleteAllInk(target: unknown): void };

	const plugin = (extra: object = {}): HandwritingPlugin =>
		withVault(extra) as unknown as HandwritingPlugin;

	function pluginWithoutMetadata(): HandwritingPlugin {
		const p = withVault({}) as unknown as { app: { metadataCache: object } };
		p.app.metadataCache = { getFileCache: () => null };
		return p as unknown as HandwritingPlugin;
	}

	it("a real, untouched, existing note with no ink says Alan's no-ink sentence", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, []);

		(HandwritingPlugin.prototype as unknown as Now).deleteAllInkNow.call(
			plugin(),
			targetFor(a.path)
		);

		expect(inlineInk.inkPresence(a.path), "a loaded, empty note").toBe("none");
		expect(notices.list).toEqual([DELETE_ALL_NO_INK]);
	});

	it("the same file with NO available metadata cannot claim none", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, []);

		(HandwritingPlugin.prototype as unknown as Now).deleteAllInkNow.call(
			pluginWithoutMetadata(),
			targetFor(a.path)
		);

		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
	});

	it("THE TRAP: a stale renamed path reports presence `none` and must NOT get the no-ink sentence", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		const target = targetFor(a.path);

		inlineInk.handleDelete(a.path);
		(sidecars as unknown as { meta: Map<string, string> }).meta.delete(a.path);
		const file = fileFor(a.path);
		vaultFiles.delete(a.path);
		file.path = "renamed.md";
		vaultFiles.set("renamed.md", file);

		expect(inlineInk.inkPresence(a.path), "indistinguishable from an empty note").toBe("none");

		(HandwritingPlugin.prototype as unknown as Now).deleteAllInkNow.call(plugin(), target);

		expect(notices.list, "the note is gone, not empty").toEqual([DELETE_ALL_REFUSED]);
	});

	it("a DELETED note refuses rather than claiming it has no ink", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, []);
		const target = targetFor(a.path);

		vaultFiles.delete(a.path);

		(HandwritingPlugin.prototype as unknown as Now).deleteAllInkNow.call(plugin(), target);

		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
	});

	it("a REPLACED note refuses: the path resolves, but to somebody else's note", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, []);
		const target = targetFor(a.path);

		vaultFiles.delete(a.path);
		const impostor = fileFor(a.path);
		expect(impostor, "a genuinely different object at the same path").not.toBe(
			(target as { file: unknown }).file
		);

		(HandwritingPlugin.prototype as unknown as Now).deleteAllInkNow.call(plugin(), target);

		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
	});

	function unreadHost(id: string, sidecar: PageData | "damaged" | null): Map<string, PageData> {
		const metadata = new Map<string, string>();
		const sidecars = new Map<string, PageData>();
		inlineInk.attachHost({
			readPageId: (p: string) => metadata.get(p) ?? null,
			claimId: async (_p: string, pageId: string) => ({ pageId }),
			loadSidecar: async () =>
				sidecar === null
					? null
					: sidecar === "damaged"
						? ({ data: emptyPage(id), recovered: false, damaged: true } as never)
						: { data: sidecar, recovered: false },
			scheduleSidecar: () => {},
			notify() {},
		} as unknown as InlineInkHost);
		(sidecars as unknown as { meta: Map<string, string> }).meta = metadata;
		return sidecars;
	}

	it("GROUP 2: the command loads once, finds real ink, and opens confirmation", async () => {
		const path = `unread-ink-${++serial}.md`;
		const id = `unread-ink-id-${serial}`;
		paths.add(path);
		const page = emptyPage(id);
		page.surface = "inline";
		page.strokes = [stroke("saved-1")];
		fileFor(path);
		const sidecars = unreadHost(id, page);
		(sidecars as unknown as { meta: Map<string, string> }).meta.set(path, id);

		expect(inlineInk.inkPresence(path), "unread, so unknown").toBe("unknown");

		const stub = plugin() as unknown as { deleteAllInkOrSaySo(p: string): void };
		stub.deleteAllInkOrSaySo.call(stub, path);
		await new Promise((r) => setTimeout(r, 0));

		expect(notices.list, "no sentence at all - it asked instead").toEqual([]);
		expect(modals.list.length, "confirmation opened").toBe(1);
	});

	it("GROUP 2: an UNRESOLVED load refuses, never becomes no-ink, and does not loop", async () => {
		const path = `unread-damaged-${++serial}.md`;
		const id = `unread-damaged-id-${serial}`;
		paths.add(path);
		fileFor(path);
		const sidecars = unreadHost(id, "damaged");
		(sidecars as unknown as { meta: Map<string, string> }).meta.set(path, id);

		expect(inlineInk.inkPresence(path)).toBe("unknown");

		const stub = plugin() as unknown as { deleteAllInkOrSaySo(p: string): void };
		stub.deleteAllInkOrSaySo.call(stub, path);
		await new Promise((r) => setTimeout(r, 0));

		expect(inlineInk.inkPresence(path), "still unresolved after the one attempt").toBe("unknown");
		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
		expect(modals.list.length, "nothing was confirmed").toBe(0);
	});

	it("GROUP 2: the confirmed arm refuses that same state without mutating", async () => {
		const path = `unread-confirmed-${++serial}.md`;
		const id = `unread-confirmed-id-${serial}`;
		paths.add(path);
		fileFor(path);
		const page = emptyPage(id);
		page.surface = "inline";
		page.strokes = [stroke("saved-1")];
		const sidecars = unreadHost(id, page);
		(sidecars as unknown as { meta: Map<string, string> }).meta.set(path, id);

		const host = (inlineInk as unknown as { host: InlineInkHost }).host;
		const load = vi.spyOn(host, "loadSidecar");
		const write = vi.spyOn(host, "scheduleSidecar");
		let state = EditorState.create({
			doc: "note body",
			extensions: [history(), inkHistorySupport()],
		});
		const view = {
			get state() {
				return state;
			},
			dispatch(input: Transaction | TransactionSpec) {
				const tr = input instanceof Transaction ? input : state.update(input);
				state = tr.state;
				for (const effect of tr.effects) {
					if (effect.is(inkEffect) && !tr.annotation(inkApplied)) {
						(overlay as unknown as { applyInkOp(op: unknown): void }).applyInkOp(effect.value);
					}
				}
			},
		};
		const overlay = new InkOverlayPlugin(view as never);
		Object.assign(overlay, {
			filePath: () => path,
			selection: { clear() {}, prune() {} },
			scheduleRepaint() {},
			repaintPath() {},
			redrawSelectionUI() {},
			unmount() {},
		});
		teardown.push(() => (overlay as unknown as { destroy(): void }).destroy());
		const clear = vi.spyOn(overlay as unknown as Clearable, "clearAllInk");
		const historyBefore = undoDepth(
			(overlay as unknown as { view: { state: EditorState } }).view.state
		);
		const sidecarBefore = serializePage(page);
		const sessionBefore = ids(inlineInk.strokes(path));

		let preserveCalled = false;
		const stub = withVault({
			store: {
				preserve: async () => {
					preserveCalled = true;
					return null;
				},
			},
		}) as unknown as HandwritingPlugin;
		const target = (
			stub as unknown as { captureDeleteAllTarget(p: string): unknown }
		).captureDeleteAllTarget(path);

		expect(target, "production captured the vault file and path").not.toBeNull();
		expect(inlineInk.pageIdOf(path), "the sidecar has not been adopted").toBeNull();
		expect(inlineInk.inkPresence(path), "metadata id, unread sidecar").toBe("unknown");
		expect(inlineInk.deleteAllReadiness(path).kind, "confirmed entry readiness").toBe(
			"unknown"
		);

		await (HandwritingPlugin.prototype as unknown as Deleter3).deleteAllInk.call(
			stub,
			target
		);

		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
		expect(load, "the confirmed arm does not turn unknown into a load").not.toHaveBeenCalled();
		expect(preserveCalled, "no preservation").toBe(false);
		expect(clear, "no clear").not.toHaveBeenCalled();
		expect(write, "no storage write").not.toHaveBeenCalled();
		expect(
			undoDepth((overlay as unknown as { view: { state: EditorState } }).view.state),
			"no history entry"
		).toBe(historyBefore);
		expect(ids(inlineInk.strokes(path)), "no session-ink mutation").toEqual(sessionBefore);
		expect(serializePage(page), "no saved-ink mutation").toBe(sidecarBefore);
	});

	it("presence `unknown` is not `none`: an unread record is the absence of evidence", async () => {
		const sidecars = attachHost();
		const path = `unread-${++serial}.md`;
		paths.add(path);
		const meta = (sidecars as unknown as { meta: Map<string, string> }).meta;
		meta.set(path, "unread-page-id");

		expect(inlineInk.inkPresence(path)).toBe("unknown");
		(HandwritingPlugin.prototype as unknown as Now).deleteAllInkNow.call(
			plugin(),
			targetFor(path)
		);

		expect(notices.list, "never told a note is empty on an unread cache").toEqual([
			DELETE_ALL_REFUSED,
		]);
	});

	it("NO HOST cannot claim none either: nothing looked is not nothing to find", async () => {
		const path = `hostless-${++serial}.md`;
		paths.add(path);
		(inlineInk as unknown as { host: unknown }).host = null;
		expect(inlineInk.inkPresence(path)).toBe("none");

		(HandwritingPlugin.prototype as unknown as Now).deleteAllInkNow.call(
			plugin(),
			targetFor(path)
		);

		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
	});

	it("losing the target DURING the backup keeps the backup and performs no destructive finish", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		const target = targetFor(a.path);
		const depth = undoDepth(a.state());
		const files = new Map<string, string>();
		const trashAt = ".handwriting/trash/mid-backup.json";

		await (HandwritingPlugin.prototype as unknown as Deleter3).deleteAllInk.call(
			withVault({
				store: {
					preserve: async () => {
						const page = emptyPage(inlineInk.pageIdOf(a.path) ?? "unknown");
						page.surface = "inline";
						page.strokes = [...inlineInk.strokes(a.path)];
						files.set(trashAt, serializePage(page));
						const file = fileFor(a.path);
						vaultFiles.delete(a.path);
						file.path = "moved-mid-backup.md";
						vaultFiles.set("moved-mid-backup.md", file);
						return trashAt;
					},
				},
				app: {
					vault: {
						adapter: {
							read: async (p: string) => {
								const text = files.get(p);
								if (text === undefined) throw new Error(`no such file: ${p}`);
								return text;
							},
						},
					},
				},
			}) as unknown as HandwritingPlugin,
			target
		);

		expect(ids(a.strokes()), "no destructive finish").toEqual(["a-1"]);
		expect(undoDepth(a.state()), "and no history entry").toBe(depth);
		expect(told()).not.toContain("removed");
		expect(files.get(trashAt), "the completed backup is retained, not removed").toBeDefined();

		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
		expect(notices.list, "never the temporary sentence").not.toContain(DELETE_ALL_TEMPORARY);
	});

	async function openConfirmationOn(path: string): Promise<{ wiped: () => boolean }> {
		let wipeStarted = false;
		const stub = plugin() as unknown as Record<string, unknown>;
		stub.deleteAllInk = async () => {
			wipeStarted = true;
		};
		(stub as unknown as { deleteAllInkOrSaySo(p: string): void }).deleteAllInkOrSaySo.call(
			stub,
			path
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(modals.list.length, "the command opened a confirmation").toBe(1);
		return { wiped: () => wipeStarted };
	}

	it("GROUP 3: a RENAME through the production route, then the real button: refused", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		const opened = await openConfirmationOn(a.path);

		const renamed = "renamed-mid-confirm.md";
		paths.add(renamed);
		const meta = (sidecars as unknown as { meta: Map<string, string> }).meta;
		const id = meta.get(a.path)!;
		meta.delete(a.path);
		meta.set(renamed, id);
		inlineInk.handleRename(a.path, renamed);
		const file = fileFor(a.path);
		vaultFiles.delete(a.path);
		file.path = renamed;
		vaultFiles.set(renamed, file);

		clickConfirm();

		expect(opened.wiped(), "authorised against one note, never performed").toBe(false);
		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
		expect(ids(inlineInk.strokes(renamed)), "the ink moved with the note").toEqual(["a-1"]);
	});

	it("GROUP 3: DELETE AND RECREATE a different file at the same path, then the real button", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		const opened = await openConfirmationOn(a.path);

		const original = vaultFiles.get(a.path);
		vaultFiles.delete(a.path);
		const recreated = fileFor(a.path);
		expect(recreated, "a genuinely different object").not.toBe(original);

		clickConfirm();

		expect(opened.wiped(), "the replacement's ink is never touched").toBe(false);
		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
		expect(ids(inlineInk.strokes(a.path))).toEqual(["a-1"]);
	});

	it("a rename DURING the confirmation refuses at the button, and dispatches no wipe", async () => {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		const target = targetFor(a.path);
		let wipeStarted = false;

		const file = fileFor(a.path);
		vaultFiles.delete(a.path);
		file.path = "renamed-while-open.md";
		vaultFiles.set("renamed-while-open.md", file);

		const stub = plugin() as unknown as Record<string, unknown>;
		stub.deleteAllInk = async () => {
			wipeStarted = true;
		};

		(HandwritingPlugin.prototype as unknown as Confirmed).confirmedDeleteAllInk.call(
			stub as unknown as HandwritingPlugin,
			target
		);

		expect(wipeStarted, "authorised against one note, never performed on another").toBe(false);
		expect(ids(a.strokes()), "and the ink is untouched").toEqual(["a-1"]);
		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);
	});
});

describe("deleteAllReadiness classifies locks and unsettled records", () => {
	type Rec = {
		pageId: string | null;
		load: string;
		reloading: boolean;
		loadInFlight: Promise<boolean> | null;
		futureLocked: boolean;
		strokes: InkStroke[];
	};
	const recordFor = (path: string): Rec =>
		(inlineInk as unknown as { byPath: Map<string, Rec> }).byPath.get(path)!;

	async function loadedNote(): Promise<{ path: string; rec: Rec }> {
		const sidecars = attachHost();
		const a = await note(sidecars, [stroke("a-1")]);
		return { path: a.path, rec: recordFor(a.path) };
	}

	it("a KNOWN LOCK is named even when the page id has not landed yet", async () => {
		const { path, rec } = await loadedNote();

		rec.futureLocked = true;
		rec.pageId = null;

		const answer = inlineInk.deleteAllReadiness(path);
		expect(answer.kind).toBe("blocked");
		expect((answer as { lock: string }).lock).toBe("future");
	});

	it("DAMAGED sits BENEATH the other locks: a note carrying both is blocked, not session-only", async () => {
		const { path, rec } = await loadedNote();
		const both = rec as unknown as { damagedLocked: boolean; futureLocked: boolean };

		both.damagedLocked = true;
		both.futureLocked = true;

		const answer = inlineInk.deleteAllReadiness(path);
		expect(answer.kind, "not the session-only branch").toBe("blocked");
		expect((answer as { lock: string }).lock).toBe("future");

		both.futureLocked = false;
		expect(inlineInk.deleteAllReadiness(path).kind).toBe("damaged");
	});

	it("a record still LOADING is unsettled, not ready", async () => {
		const { path, rec } = await loadedNote();

		rec.load = "loading";
		expect(inlineInk.deleteAllReadiness(path).kind).toBe("unsettled");

		rec.load = "yes";
		rec.reloading = true;
		expect(inlineInk.deleteAllReadiness(path).kind).toBe("unsettled");

		rec.reloading = false;
		expect(inlineInk.deleteAllReadiness(path).kind, "settled again").toBe("ready");
	});

	it("THE FAIL-OPEN: an unsettled note with EMPTY memory refuses instead of clearing", async () => {
		const { path, rec } = await loadedNote();
		let preserveCalled = false;

		rec.strokes.length = 0;
		rec.load = "loading";

		await (HandwritingPlugin.prototype as unknown as Deleter3).deleteAllInk.call(
			withVault({
				store: {
					preserve: async () => {
						preserveCalled = true;
						return null;
					},
				},
			}) as unknown as HandwritingPlugin,
			targetFor(path)
		);

		expect(preserveCalled, "it does not even start").toBe(false);
		expect(told()).not.toContain("removed");

		expect(notices.list).toEqual([DELETE_ALL_TEMPORARY]);
	});
});


describe("what `unknown` readiness actually is", () => {
	function unclaimedHost(): { writes: string[]; release: () => void } {
		const writes: string[] = [];
		let release: () => void = () => {};
		const held = new Promise<{ pageId: string }>((r) => {
			release = () => r({ pageId: "late-id" });
		});
		const host: InlineInkHost = {
			readPageId: () => null,
			claimId: () => held,
			loadSidecar: async () => null,
			scheduleSidecar: (id) => void writes.push(id),
			notify() {},
		};
		inlineInk.attachHost(host);
		return { writes, release };
	}

	function unclaimedOverlay(path: string): InkOverlayPlugin {
		let state = EditorState.create({
			doc: "note body",
			extensions: [history(), inkHistorySupport()],
		});
		const view = {
			get state() {
				return state;
			},
			dispatch(input: Transaction | TransactionSpec) {
				const tr = input instanceof Transaction ? input : state.update(input);
				state = tr.state;
				for (const effect of tr.effects) {
					if (effect.is(inkEffect) && !tr.annotation(inkApplied)) {
						(overlay as unknown as { applyInkOp(op: unknown): void }).applyInkOp(effect.value);
					}
				}
			},
		};
		const overlay = new InkOverlayPlugin(view as never);
		Object.assign(overlay, {
			filePath: () => path,
			selection: { clear() {}, prune() {} },
			scheduleRepaint() {},
			repaintPath() {},
			redrawSelectionUI() {},
			unmount() {},
		});
		teardown.push(() => (overlay as unknown as { destroy(): void }).destroy());
		return overlay;
	}

	type Ready = { deleteAllReadiness(path: string): { kind: string } };

	it("(1) a note drawn on before its claim lands holds REAL INK and reports unknown", () => {
		const path = `unclaimed-${++serial}.md`;
		paths.add(path);
		unclaimedHost();
		unclaimedOverlay(path);

		inlineInk.commit(path, stroke("drawn-now"));

		expect(ids(inlineInk.strokes(path))).toEqual(["drawn-now"]);
		expect(inlineInk.pageIdOf(path)).toBeNull();
		expect((inlineInk as unknown as Ready).deleteAllReadiness(path).kind).toBe("unknown");
	});

	it("(2) and NOTHING it holds can reach disk: no page id, so no sidecar is ever scheduled", async () => {
		const path = `unclaimed-${++serial}.md`;
		paths.add(path);
		const { writes, release } = unclaimedHost();
		unclaimedOverlay(path);

		inlineInk.commit(path, stroke("drawn-now"));

		expect(writes, "no write can be composed for a note with no id").toEqual([]);

		release();
		for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
		expect(inlineInk.pageIdOf(path), "the claim landed").toBe("late-id");
		inlineInk.commit(path, stroke("drawn-after-the-claim"));
		expect(writes.length, "the same recorder does see a write once an id exists").toBeGreaterThan(0);
	});

	it("(3) RULED: so the delete REFUSES, with no clear, no history, and it says so", async () => {
		const path = `unclaimed-${++serial}.md`;
		paths.add(path);
		const { writes } = unclaimedHost();
		const overlay = unclaimedOverlay(path);
		inlineInk.commit(path, stroke("drawn-now"));

		const before = undoDepth(
			(overlay as unknown as { view: { state: EditorState } }).view.state
		);

		let preserveCalled = false;
		await (HandwritingPlugin.prototype as unknown as Deleter2).deleteAllInk.call(
			withVault({
				store: {
					preserve: async () => {
						preserveCalled = true;
						return TRASH2;
					},
				},
			}) as unknown as HandwritingPlugin,
			targetFor(path)
		);

		expect(ids(inlineInk.strokes(path))).toEqual(["drawn-now"]);

		expect(preserveCalled, "an unproven state must not even reach preservation").toBe(false);
		expect(told()).not.toContain("removed");
		expect(told()).not.toContain("undo restores them");
		expect(told()).not.toContain("a copy is kept");
		expect(writes).toEqual([]);

		expect(notices.list).toEqual([DELETE_ALL_REFUSED]);

		expect(
			undoDepth((overlay as unknown as { view: { state: EditorState } }).view.state)
		).toBe(before);
	});
});

type Deleter2 = { deleteAllInk(target: unknown): Promise<void> };
const TRASH2 = ".handwriting/trash/kept.json";
