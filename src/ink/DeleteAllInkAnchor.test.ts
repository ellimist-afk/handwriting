// Delete all ink when only line anchors changed in memory, a file holding other ink, and a read that throws.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, EditorState, Text, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "../inline/InkHistory";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { LineAnchors, type LineLayout } from "../inline/LineAnchor";
import { computeBBox, type InkStroke } from "./Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";

const notices = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		Notice: class {
			constructor(message: string) {
				notices.list.push(message);
			}
			hide(): void {
				/* no-op */
			}
		},
		Modal: class {
			open(): void {
				/* not painted */
			}
			close(): void {
				/* no-op */
			}
		},
	};
});

import HandwritingPlugin, { DELETE_ALL_REFUSED, DELETE_ALL_TEMPORARY } from "../main";

type Deleter = {
	deleteAllInk(target: unknown): Promise<void>;
	deleteAllInkOrSaySo(path: string): void;
};
const command = HandwritingPlugin.prototype as unknown as Deleter;

const ROW = 40;
const DOC = Text.of(Array.from({ length: 12 }, (_, i) => `line ${i + 1} words`));

function layoutOf(d: Text): LineLayout {
	return { lines: d.lines, lineText: (n) => d.line(n).text, lineTop: (n) => (n - 1) * ROW, pxPerWorld: 1 };
}

/** A measured surface on `d`; `relayout` puts it on the text after an edit. */
function surfaceOn(d: Text): { a: LineAnchors; relayout(t: Text): void } {
	let layout = layoutOf(d);
	const a = new LineAnchors(() => layout);
	a.setSignature({ width: 892, fontPx: 26, charWidth: 14 });
	a.drawn(1, d.lines);
	a.drawn(1, d.lines, true, true);
	teardown.push(() => a.detached());
	return { a, relayout: (t) => (layout = layoutOf(t)) };
}

function strokeAt(id: string, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: 10 + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

/** One stroke on line 6, anchored there by a surface, as this build writes it. */
function anchoredStroke(id: string): InkStroke {
	const s = strokeAt(id, ROW * 5 + 3);
	const { a } = surfaceOn(DOC);
	a.anchorNew("anchor-source.md", s);
	a.detached();
	return s;
}

/** A surface showing the note's ink, after the editor's quiet pass over it: no save is asked. */
function shown(path: string, live: readonly InkStroke[]): { a: LineAnchors; relayout: (t: Text) => void } {
	const s = surfaceOn(DOC);
	s.a.tracks(path, live);
	s.a.drawn(1, DOC.lines);
	s.a.drawn(1, DOC.lines, true, true);
	s.a.anchorMeasured(path, live);
	return s;
}

/** The page's JSON with each line anchor cut to the keys an older build writes (no lines-above hash). */
function olderBuild(text: string): string {
	const o = JSON.parse(text) as { strokes: { lineAnchor?: Record<string, unknown> }[] };
	for (const s of o.strokes) {
		const a = s.lineAnchor;
		if (a) s.lineAnchor = { line: a.line, top: a.top, y: a.y, key: a.key, width: a.width, fontPx: a.fontPx };
	}
	return JSON.stringify(o);
}

function pageText(pageId: string, strokes: InkStroke[]): string {
	const page = emptyPage(pageId);
	page.surface = "inline";
	page.strokes = strokes;
	return serializePage(page);
}

/** Strokes as an ordinary save would write them and a read would bring them back. */
function asSaved(pageId: string, strokes: readonly InkStroke[]): string {
	const copy = JSON.parse(JSON.stringify(strokes)) as InkStroke[];
	return JSON.stringify(parsePage(pageText(pageId, copy), pageId).data.strokes);
}

const ids = (strokes: readonly InkStroke[]): string[] => strokes.map((s) => s.id);
const told = (): string => notices.list.join(" ").toLowerCase();

let serial = 0;
const paths = new Set<string>();
const teardown: Array<() => void> = [];

beforeEach(() => {
	vi.stubGlobal("window", { setTimeout, clearTimeout, setInterval, clearInterval });
	notices.list.length = 0;
	vi.spyOn(InkOverlayPlugin.prototype, "mount").mockImplementation(() => {});
});

afterEach(() => {
	for (const undoIt of teardown.splice(0)) undoIt();
	for (const path of paths) inlineInk.handleDelete(path);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

interface Rig {
	path: string;
	pageId: string;
	live: string;
	adapter: FakeAdapter;
	store: PageStore;
	state: () => EditorState;
	dispatch: (input: Transaction | TransactionSpec) => void;
	deleteAll: () => Promise<void>;
	trash: () => Array<[string, string]>;
}

/** A note loaded from `text` through a real store, shown in a real overlay, with the command bound to a plugin on it. */
async function rig(make: (pageId: string) => string): Promise<Rig> {
	const n = ++serial;
	const path = `anchor-delete-${n}.md`;
	const pageId = `anchor-delete-id-${n}`;
	const live = `.handwriting/${pageId}.json`;
	paths.add(path);
	const adapter = new FakeAdapter();
	const store = new PageStore({ vault: { adapter } });
	adapter.externalWrite(live, make(pageId));
	inlineInk.attachHost({
		readPageId: () => pageId,
		claimId: async (_p: string, id: string) => ({ pageId: id }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, data: PageData) => store.schedule(id, data),
		notify: (message: string) => notices.list.push(message),
	});
	await inlineInk.ensureLoaded(path);

	let state = EditorState.create({ doc: DOC.toString(), extensions: [history(), inkHistorySupport()] });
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

	const file = { path, extension: "md" };
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		unloaded: false,
		store,
		app: {
			vault: {
				adapter: { read: (p: string) => adapter.read(p) },
				getFileByPath: (p: string) => (p === path ? file : null),
				getAbstractFileByPath: (p: string) => (p === path ? file : null),
			},
			metadataCache: { getFileCache: () => ({}) },
		},
	});
	return {
		path,
		pageId,
		live,
		adapter,
		store,
		state: () => state,
		dispatch: (input) => view.dispatch(input),
		deleteAll: () => command.deleteAllInk.call(plugin, { file, path }),
		trash: () => [...adapter.files.entries()].filter(([p]) => p.includes("/trash/")),
	};
}

/** The copy the success notice names. */
function namedCopy(): string {
	const m = /a copy is kept in (.+)\.$/.exec(notices.list[notices.list.length - 1] ?? "");
	if (!m) throw new Error(`no copy named in: ${notices.list.join(" | ")}`);
	return m[1]!;
}

/** Index in the adapter's log of the first entry that writes the note's own ink file (not a trash copy). */
function firstLiveWrite(r: Rig): number {
	return r.adapter.log.findIndex((e) => e.includes(r.live) && !e.includes("/trash/"));
}

describe("delete all ink when only line anchors changed in memory", () => {
	it("an anchor changed with no save: the first press deletes, the named copy holds the screen's anchors, undo restores", async () => {
		const r = await rig((id) => olderBuild(pageText(id, [anchoredStroke("s")])));
		const live = inlineInk.strokes(r.path);
		shown(r.path, live);
		expect(live[0]!.lineAnchor?.above, "the quiet pass gave the anchor its hash in memory").toBeDefined();
		const onFile = parsePage(r.adapter.files.get(r.live)!, r.pageId).data.strokes[0]!;
		expect(onFile.lineAnchor, "the file holds the anchor").toBeDefined();
		expect(onFile.lineAnchor!.above, "but not the hash: nothing saved it").toBeUndefined();
		const onScreen = JSON.stringify(live);
		const expected = asSaved(r.pageId, live);
		notices.list.length = 0;

		await r.deleteAll();
		await r.store.flush();

		expect(ids(inlineInk.strokes(r.path)), "deleted on the first press").toEqual([]);
		expect(told()).toContain("removed 1 stroke");
		expect(notices.list.filter((m) => m === DELETE_ALL_TEMPORARY || m === DELETE_ALL_REFUSED)).toEqual([]);
		const kept = namedCopy();
		const copy = parsePage(r.adapter.files.get(kept)!, r.pageId).data.strokes;
		expect(JSON.stringify(copy), "the named copy reads back equal to the screen, anchors too").toBe(expected);
		const firstCopy = r.adapter.log.findIndex((e) => e.includes("/trash/"));
		expect(firstCopy, "a copy was made").toBeGreaterThanOrEqual(0);
		expect(firstLiveWrite(r), "no save of the note's ink before the first copy and its check").toBeGreaterThan(firstCopy);

		expect(undo({ state: r.state(), dispatch: r.dispatch })).toBe(true);
		expect(JSON.stringify(inlineInk.strokes(r.path)), "undo brings back the ink as it was shown").toBe(onScreen);
	});

	it("an edit above the ink, not yet folded into its anchor at the press: the first press deletes, and the copy holds the folded anchor", async () => {
		const r = await rig((id) => pageText(id, [anchoredStroke("s")]));
		const live = inlineInk.strokes(r.path);
		const { a, relayout } = shown(r.path, live);
		const onFile = parsePage(r.adapter.files.get(r.live)!, r.pageId).data.strokes;
		expect(onFile[0]!.lineAnchor?.above, "the file holds the anchor with its hash").toBeDefined();
		expect(asSaved(r.pageId, live), "before the edit the screen and the file agree").toBe(JSON.stringify(onFile));
		notices.list.length = 0;

		const changes = ChangeSet.of({ from: 0, insert: "a typed line\n" }, DOC.length);
		const after = changes.apply(DOC);
		relayout(after);
		a.docChanged(r.path, live, DOC, changes, after);
		expect(a.changePaths.lazy, "the edit went on the shift log").toBe(1);
		expect(a.pendingShifts, "and waits there at the press").toBe(1);
		expect(live[0]!.lineAnchor!.line, "the anchor has not followed its words yet").toBe(6);

		await r.deleteAll();
		await r.store.flush();

		expect(ids(inlineInk.strokes(r.path)), "deleted on the first press").toEqual([]);
		expect(told()).toContain("removed 1 stroke");
		const copy = parsePage(r.adapter.files.get(namedCopy())!, r.pageId).data.strokes;
		expect(copy[0]!.lineAnchor!.line, "the copy holds the anchor on the line its words moved to").toBe(7);

		expect(undo({ state: r.state(), dispatch: r.dispatch })).toBe(true);
		const back = inlineInk.strokes(r.path);
		expect(back[0]!.lineAnchor!.line, "undo brings back the anchor the copy holds").toBe(7);
		expect(asSaved(r.pageId, back)).toBe(JSON.stringify(copy));
	});
});

describe("a file holding other ink than the screen still refuses", () => {
	const other: Array<{ name: string; edit: (strokes: InkStroke[]) => void }> = [
		{ name: "a point moved", edit: (s) => void (s[0]!.points[1]!.x += 5) },
		{ name: "one more stroke", edit: (s) => void s.push({ ...strokeAt("extra", ROW * 2 + 3) }) },
		{ name: "another id", edit: (s) => void (s[0]!.id = "renamed") },
		{ name: "another colour", edit: (s) => void (s[0]!.color = "#ff0000") },
	];
	for (const { name, edit } of other) {
		it(`with its anchors changed in memory too, ${name}: refuses as before, ink stays, and no ink file is written`, async () => {
			const r = await rig((id) => olderBuild(pageText(id, [anchoredStroke("s")])));
			const live = inlineInk.strokes(r.path);
			shown(r.path, live);
			expect(live[0]!.lineAnchor?.above, "the screen's anchor changed with no save").toBeDefined();
			const fileStrokes = parsePage(r.adapter.files.get(r.live)!, r.pageId).data.strokes;
			edit(fileStrokes);
			const theirs = olderBuild(pageText(r.pageId, fileStrokes));
			r.adapter.externalWrite(r.live, theirs);
			const logBefore = r.adapter.log.length;
			notices.list.length = 0;

			await r.deleteAll();
			await r.store.flush();

			expect(notices.list).toEqual([DELETE_ALL_TEMPORARY]);
			expect(ids(inlineInk.strokes(r.path)), "the ink stays").toEqual(["s"]);
			expect(r.adapter.files.get(r.live), "the note's ink file is as the other writer left it").toBe(theirs);
			expect(r.adapter.log.slice(logBefore).filter((e) => e.includes(r.live) && !e.includes("/trash/")), "no ink file write").toEqual([]);
			expect(r.trash(), "one copy, as before").toHaveLength(1);
		});
	}
});

describe("a second copy that does not hold the screen", () => {
	it("anchors changed in memory and the ordinary save does not land: refuses with the try-again line, and the ink stays", async () => {
		const r = await rig((id) => olderBuild(pageText(id, [anchoredStroke("s")])));
		const live = inlineInk.strokes(r.path);
		shown(r.path, live);
		expect(live[0]!.lineAnchor?.above, "the screen's anchor changed with no save").toBeDefined();
		const before = r.adapter.files.get(r.live);
		// The save is dropped, so a second copy holds the file's old anchors, not the screen's.
		vi.spyOn(r.store, "schedule").mockImplementation(() => {});
		notices.list.length = 0;

		await r.deleteAll();
		await r.store.flush();

		expect(notices.list).toEqual([DELETE_ALL_TEMPORARY]);
		expect(ids(inlineInk.strokes(r.path)), "the ink stays").toEqual(["s"]);
		expect(r.adapter.files.get(r.live), "the note's ink file is as it was").toBe(before);
		const copies = r.trash();
		expect(copies.length, "the copies stay").toBeGreaterThan(0);
		for (const [p, text] of copies) expect(ids(parsePage(text, r.pageId).data.strokes), `${p} holds the ink`).toEqual(["s"]);
	});
});

describe("a read that throws before the dialog", () => {
	it("says the general refusal on each press, and copies and writes nothing", async () => {
		const path = `anchor-delete-throws-${++serial}.md`;
		const pageId = `anchor-delete-throws-id-${serial}`;
		paths.add(path);
		let reads = 0;
		let preserves = 0;
		let writes = 0;
		inlineInk.attachHost({
			readPageId: () => pageId,
			claimId: async (_p: string, id: string) => ({ pageId: id }),
			loadSidecar: async () => {
				reads++;
				throw new Error("EIO injected read");
			},
			scheduleSidecar: () => void writes++,
			notify: (message: string) => notices.list.push(message),
		});
		const file = { path, extension: "md" };
		const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
			unloaded: false,
			store: {
				preserve: async () => {
					preserves++;
					return ".handwriting/trash/should-not-exist.json";
				},
			},
			app: {
				vault: {
					adapter: { read: async () => "" },
					getFileByPath: (p: string) => (p === path ? file : null),
					getAbstractFileByPath: (p: string) => (p === path ? file : null),
				},
				metadataCache: { getFileCache: () => ({}) },
			},
		});
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const loads = vi.spyOn(inlineInk, "ensureLoaded");
		// The press's own failure report runs on this same rejection, before the await returns.
		const pressRead = (n: number): Promise<unknown> => expect(loads.mock.results[n]?.value, "the press's read threw").rejects.toThrow("EIO injected read");

		command.deleteAllInkOrSaySo.call(plugin, path);
		expect(loads, "the press started one read").toHaveBeenCalledTimes(1);
		await pressRead(0);
		expect(reads, "the press read the file, and the read threw").toBe(1);
		expect(notices.list, "first press").toEqual([DELETE_ALL_REFUSED]);

		command.deleteAllInkOrSaySo.call(plugin, path);
		expect(loads, "the second press started another read").toHaveBeenCalledTimes(2);
		await pressRead(1);
		expect(reads, "the second press read it again").toBe(2);
		expect(notices.list, "second press").toEqual([DELETE_ALL_REFUSED, DELETE_ALL_REFUSED]);

		expect(preserves, "no copy").toBe(0);
		expect(writes, "no write").toBe(0);
		expect(errors).toHaveBeenCalled();
	});
});
