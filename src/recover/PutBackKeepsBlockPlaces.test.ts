import { undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { transformSync } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import { placeSet } from "../blocks/BlockPlaceSave";
import { A, BODY, ID, blockPage, endSessions, listOf, notePage, page, startOfLine, start, stroke, strokesOf, vaultWith, withId, type NoteWith, type Session, type Shown, type Vault } from "../blocks/copiedBlocksRig.test.util";
import { inkExternallyReloaded, inlineInk } from "../inline/InkOverlay";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { forkHostFor, type ForkHost } from "../persistence/ForkResolution";
import { findInkOffPage, type FoundRow } from "./FindInk";
import { findInkLookups } from "./FindInkModal";
import { replaceRow } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";

const shown = vi.hoisted((): { file: unknown; notices: string[] } => ({ file: null, notices: [] }));
vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	class Notice {
		constructor(message: string) {
			shown.notices.push(message);
		}
	}
	return {
		...(await original<object>()),
		Notice,
		editorInfoField: StateField.define({ create: () => ({ file: shown.file }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
vi.mock("../blocks/BlockRemoveAsk", () => ({ askBlockRemove: async () => true }));
const pane = shown as Shown;
afterEach(() => {
	endSessions();
	shown.notices.length = 0;
});

const GONE = "0d680000-0000-4000-8000-00000000000d";
const TWO: NoteWith = { over: ["Second", "Third"], loose: [] };
const AT_THEIR_LINES = [{ block: "own.block1", line: "Second paragraph." }, { block: "own.block2", line: "Third paragraph." }];

function begin(v: Vault): Session {
	const s = start(v, pane);
	Object.assign(s.p.pdfStore as object, { generation: () => null, inkReady: () => true, damagedLockLosesNothing: () => true, restoreRevision: () => false, hasInk: () => false });
	Object.assign(s.p as object, { pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(), installId: () => "this-device" });
	s.disk.dirs.add(".handwriting/trash");
	s.disk.refuseRenameOntoFile = true;
	return s;
}

const rowsOf = async (s: Session): Promise<FoundRow[]> => (await findInkOffPage(s.disk as never, s.p.store.inkFolders(), findInkLookups(s.p))).rows;

async function putBack(s: Session, path: string): Promise<{ replaced: boolean; pageId?: string; kept?: string | null }> {
	s.p.activeInkSurface = () => ({ kind: "inline", overlay: { filePath: () => A } });
	const row = (await rowsOf(s)).find((r) => r.path === path);
	expect(row?.canPutBack, `premise: ${path} is a row with Restore`).toBe(true);
	const host = replaceHostFor(s.p, findInkLookups(s.p));
	const done = replaceRow(row!, { ...host, confirm: async () => true });
	await s.settle();
	return done;
}

const rawList = (v: Vault): unknown => (JSON.parse(v.files.get(page(ID))!) as { blockPlaces?: unknown }).blockPlaces;
const lineAt = (n: number): number => startOfLine(withId(BODY), n);

type Pane = ReturnType<Session["openPane"]>;
interface Seen { drawn: { block: string; line: string }[]; reading: string[]; list: { block: string; line: string }[]; ink: (string[] | null)[]; note: string[] | null }
const look = async (s: Session, v: Vault, open: Pane): Promise<Seen> => ({
	drawn: open.blocks(),
	reading: await s.reading(A),
	list: listOf(v, A),
	ink: [strokesOf(v, `${ID}.block1`), strokesOf(v, `${ID}.block2`)],
	note: strokesOf(v, ID),
});

async function lookThrice(s: Session, v: Vault, open: Pane): Promise<{ now: Seen; again: Seen; next: Seen }> {
	const now = await look(s, v, open);
	open.close();
	await s.settle();
	const second = s.openPane(A);
	await s.settle();
	const again = await look(s, v, second);
	second.close();
	await s.settle();
	s.end();
	const later = begin(v), third = later.openPane(A);
	await later.settle();
	const next = await look(later, v, third);
	return { now, again, next };
}
const thrice = (seen: Seen) => ({ now: seen, again: seen, next: seen });
const whole = (note: string[]): Seen => ({ drawn: AT_THEIR_LINES, reading: ["own.block1", "own.block2"], list: AT_THEIR_LINES, ink: [["ink1"], ["ink2"]], note });

async function opened(v: Vault): Promise<{ s: Session; open: Pane }> {
	const s = begin(v), open = s.openPane(A);
	await s.settle();
	return { s, open };
}

describe("ink put into a note with blocks and no ink of its own", () => {
	it("a page without a note: the blocks stay at their lines", async () => {
		const v = await vaultWith(pane, TWO);
		v.files.set(page(GONE), notePage(GONE, null, ["found"]));
		const { s, open } = await opened(v);
		expect(await look(s, v, open), "premise: both blocks at their lines, no loose ink").toEqual(whole([]));
		expect(await putBack(s, page(GONE))).toMatchObject({ replaced: true, pageId: ID });
		expect(await lookThrice(s, v, open)).toEqual(thrice(whole(["found"])));
	});

	it("a page without a note, after a place changed in this session", async () => {
		const v = await vaultWith(pane, TWO);
		v.files.set(page(GONE), notePage(GONE, null, ["found"]));
		const { s, open } = await opened(v);
		open.type("First", "A line typed first.\n\n");
		await s.settle();
		expect(await putBack(s, page(GONE))).toMatchObject({ replaced: true, pageId: ID });
		expect(await lookThrice(s, v, open)).toEqual(thrice(whole(["found"])));
	});

	it("the paragraph the blocks stood over is gone from the text", async () => {
		const v = await vaultWith(pane, { ...TWO, body: "First paragraph.\n\n\n\nLast paragraph.\n", over: [2, 2] });
		v.files.set(page(GONE), notePage(GONE, null, ["found"]));
		const { s, open } = await opened(v);
		const before = await look(s, v, open);
		expect(before.drawn, "premise: both blocks stand over the line left empty").toEqual([{ block: "own.block1", line: "" }, { block: "own.block2", line: "" }]);
		expect(await putBack(s, page(GONE))).toMatchObject({ replaced: true, pageId: ID });
		expect(await lookThrice(s, v, open)).toEqual(thrice({ ...before, note: ["found"] }));
	});

	it("the page put back names blocks of its own note", async () => {
		const v = await vaultWith(pane, TWO), theirs = `${GONE}.block1`;
		const from = startOfLine(withId(BODY), 6);
		v.files.set(page(GONE), notePage(GONE, [{ pageId: theirs, from }], ["found"]));
		v.files.set(page(theirs), blockPage(theirs, ["their-ink"]));
		const { s, open } = await opened(v);
		expect(await putBack(s, page(GONE))).toMatchObject({ replaced: true, pageId: ID });
		expect(await lookThrice(s, v, open)).toEqual(thrice(whole(["found"])));
		expect(strokesOf(v, theirs), "the other note's block keeps its ink").toEqual(["their-ink"]);
	});

	it("the note open in two panes: both show each block at its line", async () => {
		const v = await vaultWith(pane, TWO);
		v.files.set(page(GONE), notePage(GONE, null, ["found"]));
		const { s, open } = await opened(v), other = s.openPane(A);
		await s.settle();
		expect(await putBack(s, page(GONE))).toMatchObject({ replaced: true, pageId: ID });
		expect([open.blocks(), other.blocks()]).toEqual([AT_THEIR_LINES, AT_THEIR_LINES]);
		other.close();
		expect(await lookThrice(s, v, open)).toEqual(thrice(whole(["found"])));
	});

	it("the list names a block whose page is gone, and holds an entry this build cannot read: both stay in it, nothing else moves", async () => {
		const v = await vaultWith(pane, { ...TWO, more: [{ pageId: `${ID}.block7`, from: lineAt(6) }, { kind: "later" }] });
		v.files.set(page(GONE), notePage(GONE, null, ["found"]));
		const { s, open } = await opened(v);
		const before = await look(s, v, open), list = rawList(v);
		expect(list, "premise: four entries").toHaveLength(4);
		expect(await putBack(s, page(GONE))).toMatchObject({ replaced: true, pageId: ID });
		expect(await lookThrice(s, v, open)).toEqual(thrice({ ...before, note: ["found"] }));
		expect(rawList(v)).toEqual(list);
	});

	for (const places of [null, [{ pageId: `${GONE}.block1`, from: 60 }]]) {
		it(`a note with no block gets the page as it is, ${places ? "the list in it too" : "and no list"}`, async () => {
			const v = await vaultWith(pane, { over: [], loose: [] });
			const found = notePage(GONE, places, ["found"]);
			v.files.set(page(GONE), found);
			const { s } = await opened(v);
			expect(await putBack(s, page(GONE))).toMatchObject({ replaced: true, pageId: ID });
			expect(v.files.get(page(ID))).toBe(serializePage({ ...parsePage(found, GONE).data, pageId: ID }));
		});
	}

	it("a page without a note, its own block in the ink trash: its list goes in as it is", async () => {
		const v = await vaultWith(pane, { over: [], loose: [] }), theirs = `${GONE}.block1`, places = [{ pageId: theirs, from: 60 }];
		v.files.set(page(GONE), notePage(GONE, places, ["found"]));
		v.files.set(`.handwriting/trash/${theirs}-4000.json`, blockPage(theirs, ["their-ink"]));
		const { s } = await opened(v);
		expect(await putBack(s, page(GONE))).toMatchObject({ replaced: true, pageId: ID });
		expect({ list: rawList(v), note: strokesOf(v, ID) }).toEqual({ list: places, note: ["found"] });
	});

	for (const line of [true, false]) {
		it(`blocks with an embed line in the text, the first one's line ${line ? "there" : "gone"}`, async () => {
			const v = await vaultWith(pane, { ...TWO, over: ["Second", "Third"] });
			const body = `First paragraph.\n\n${line ? "![[Original.block1.svg]]\n\n" : ""}![[Original.block2.svg]]\n\nLast paragraph.\n`;
			v.texts.set(A, withId(body));
			v.files.set(page(ID), notePage(ID, null, []));
			for (const n of [1, 2]) v.files.set(page(`${ID}.block${n}`), blockPage(`${ID}.block${n}`, [`ink${n}`], { unknownTop: {} }));
			v.files.set(page(GONE), notePage(GONE, null, ["found"]));
			const { s, open } = await opened(v);
			const before = await look(s, v, open);
			expect(await putBack(s, page(GONE))).toMatchObject({ replaced: true, pageId: ID });
			expect(await lookThrice(s, v, open)).toEqual(thrice({ ...before, note: ["found"] }));
		});
	}
});

describe("the note's own kept copy", () => {
	const COPY = `.handwriting/trash/${ID}-5000-wipe.json`;
	for (const [of, places] of [
		["before its blocks were made", null],
		["when one block stood elsewhere", [{ pageId: `${ID}.block1`, from: lineAt(6) }]],
		["when a block since gone stood there too", [{ pageId: `${ID}.block7`, from: lineAt(0) }, { pageId: `${ID}.block2`, from: lineAt(6) }]],
	] as const) for (const open of [true, false]) {
		it(`of a time ${of}, put back with the note ${open ? "open" : "closed"}`, async () => {
			const v = await vaultWith(pane, TWO);
			v.files.set(COPY, notePage(ID, places && [...places], ["old"]));
			const s = begin(v), first = open ? s.openPane(A) : null;
			await s.settle();
			expect(await putBack(s, COPY)).toMatchObject({ replaced: true, pageId: ID });
			const at = first ?? s.openPane(A);
			await s.settle();
			expect(await lookThrice(s, v, at)).toEqual(thrice(whole(["old"])));
		});
	}

	it("with the note's list in a form a later version writes: the list stays as it is, the note closed", async () => {
		const v = await vaultWith(pane, TWO), later = { form: 2, blocks: [{ page: `${ID}.block1`, over: "Second" }] };
		const live = parsePage(v.files.get(page(ID))!, ID).data;
		v.files.set(page(ID), serializePage({ ...live, unknownTop: { ...live.unknownTop, blockPlaces: later } }));
		v.files.set(COPY, notePage(ID, null, ["old"]));
		const s = begin(v);
		await s.settle();
		expect(await putBack(s, COPY)).toMatchObject({ replaced: true, pageId: ID });
		expect({ list: rawList(v), note: strokesOf(v, ID) }).toEqual({ list: later, note: ["old"] });
	});

	for (const gone of [[1, 2], [2]]) for (const when of ["in the same session", "in the next session, the note open", "in the next session, the note closed"]) {
		it(`of a time before block ${gone.join(" and ")} ${gone.length > 1 ? "were" : "was"} removed, put back ${when}: no removed block draws again`, async () => {
			const v = await vaultWith(pane, TWO);
			v.files.set(COPY, notePage(ID, [{ pageId: `${ID}.block1`, from: lineAt(2) }, { pageId: `${ID}.block2`, from: lineAt(4) }], ["old"]));
			const { s, open } = await opened(v);
			for (const n of gone) {
				const removed = s.p.blockPlaced!.remove(A, `${ID}.block${n}`, undefined, false);
				await s.settle();
				expect(await removed, `premise: block ${n} is removed`).toBe(true);
			}
			const left = AT_THEIR_LINES.filter((_, i) => !gone.includes(i + 1));
			const before = await look(s, v, open);
			expect({ drawn: before.drawn, list: before.list }, "premise: only the others are left").toEqual({ drawn: left, list: left });
			let now = s, at: Pane | null = open;
			if (when !== "in the same session") {
				open.close();
				await s.settle();
				s.end();
				now = begin(v);
				at = when.endsWith("open") ? now.openPane(A) : null;
				await now.settle();
			}
			expect(await putBack(now, COPY)).toMatchObject({ replaced: true, pageId: ID });
			at ??= now.openPane(A);
			await now.settle();
			expect(await lookThrice(now, v, at)).toEqual(thrice({ ...before, note: ["old"] }));
		});
	}

	for (const lists of [true, false]) {
		it(`with no list left in the note's file: ${lists ? "only the place of the block in the ink trash stays out" : "an ink trash that cannot be listed changes nothing"}`, async () => {
			const v = await vaultWith(pane, TWO), copied = [1, 2, 7].map((n) => ({ pageId: `${ID}.block${n}`, from: lineAt(n === 7 ? 6 : 2 * n) }));
			v.files.set(page(ID), notePage(ID, null, []));
			v.files.set(COPY, notePage(ID, copied, ["old"]));
			v.files.set(`.handwriting/trash/${ID}.block1-4000.json`, blockPage(`${ID}.block1`, ["older"]));
			v.files.set(`.handwriting/trash/${ID}.block2-4000.json`, v.files.get(page(`${ID}.block2`))!);
			v.files.delete(page(`${ID}.block2`));
			const s = begin(v);
			await s.settle();
			const row = (await rowsOf(s)).find((r) => r.path === COPY)!;
			if (!lists) s.step = (op, path) => {
				if (op === "list" && path === ".handwriting/trash") throw new Error("EBUSY");
			};
			const work = replaceRow(row, { ...replaceHostFor(s.p, findInkLookups(s.p)), confirm: async () => true });
			await s.settle();
			expect(await work).toMatchObject({ replaced: true, pageId: ID });
			expect({ list: rawList(v), note: strokesOf(v, ID) }).toEqual({ list: lists ? [copied[0], copied[2]] : copied, note: ["old"] });
		});
	}

	it("with every block of its list in the ink trash: no list is written, not an empty one", async () => {
		const v = await vaultWith(pane, TWO);
		v.files.set(page(ID), notePage(ID, null, []));
		v.files.set(COPY, notePage(ID, [1, 2].map((n) => ({ pageId: `${ID}.block${n}`, from: lineAt(2 * n) })), ["old"]));
		for (const n of [1, 2]) {
			v.files.set(`.handwriting/trash/${ID}.block${n}-4000.json`, v.files.get(page(`${ID}.block${n}`))!);
			v.files.delete(page(`${ID}.block${n}`));
		}
		const s = begin(v);
		await s.settle();
		expect(await putBack(s, COPY)).toMatchObject({ replaced: true, pageId: ID });
		expect({ list: rawList(v), note: strokesOf(v, ID) }).toEqual({ list: undefined, note: ["old"] });
	});

	it("with an empty list in the note's file, as another program can leave it: the copy's own list goes in", async () => {
		const v = await vaultWith(pane, TWO), copied = [1, 2].map((n) => ({ pageId: `${ID}.block${n}`, from: lineAt(2 * n) }));
		v.files.set(page(ID), notePage(ID, [], []));
		expect(rawList(v), "premise: the note's file holds an empty list").toEqual([]);
		v.files.set(COPY, notePage(ID, copied, ["old"]));
		const s = begin(v);
		await s.settle();
		expect(await putBack(s, COPY)).toMatchObject({ replaced: true, pageId: ID });
		expect({ list: rawList(v), note: strokesOf(v, ID) }).toEqual({ list: copied, note: ["old"] });
	});
});

describe("the places change while the ink is put back", () => {
	const COPY = `.handwriting/trash/${ID}-5000-wipe.json`;
	const newer = [{ pageId: `${ID}.block1`, from: lineAt(6) }, { pageId: `${ID}.block2`, from: lineAt(4) }];
	const NEWER = [{ block: "own.block1", line: "Last paragraph." }, { block: "own.block2", line: "Third paragraph." }];

	const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
	const said = (list: { block: string; line: string }[]): string => list.map((e) => `${e.block.slice(-1)} ${e.line.split(" ")[0]}`).join(", ") || "none";
	interface Run { step: string; ok: boolean; kept: boolean; is: string }

	async function atEachStep(open: boolean, change: (s: Session, v: Vault) => void): Promise<Run[]> {
		const out: Run[] = [];
		for (let step = 1; ; step++) {
			const v = await vaultWith(pane, TWO);
			v.files.set(COPY, notePage(ID, [{ pageId: `${ID}.block1`, from: lineAt(0) }], ["old"]));
			const s = begin(v);
			if (open) s.openPane(A);
			await s.settle();
			const row = (await rowsOf(s)).find((r) => r.path === COPY)!;
			let at = 0, name = "";
			s.step = (op, path) => {
				if (++at !== step) return;
				name = `${step} ${op} ${path.replace(ID, "own")}`;
				change(s, v);
			};
			const work = replaceRow(row, { ...replaceHostFor(s.p, findInkLookups(s.p)), confirm: async () => true }).then((done) => ({ done, came: at >= step }));
			await s.settle();
			const { done, came } = await work;
			s.step = null;
			if (!came) return out;
			for (let idle = 0, turns = 0; idle < 2 && turns < 60; turns++) {
				await s.settle(2000);
				idle = s.p.store.busy ? 0 : idle + 1;
			}
			s.end();
			const later = begin(v), next = later.openPane(A);
			await later.settle();
			const list = listOf(v, A), drawn = next.blocks(), note = strokesOf(v, ID)!;
			const kept = [...v.files.keys()].some((f) => f.startsWith(`.handwriting/${ID}.conflict-`) && same((JSON.parse(v.files.get(f)!) as { blockPlaces?: unknown }).blockPlaces, newer));
			const ink = done.replaced ? ["old"] : [], over = /[.]put-back|^\d+ rename [.]handwriting\/trash/.test(name);
			const ok = same(list, NEWER) && same(drawn, [NEWER[1], NEWER[0]]) && (same(note, ink) || (over && same(note, [])));
			out.push({ step: name, ok, kept, is: `${done.replaced ? "put back" : "refused"}, ink ${note.join(" ") || "none"}, list ${said(list)}, drawn ${said(drawn)}` });
			endSessions();
		}
	}
	const wrong = (runs: Run[], fine: (r: Run) => boolean): string[] => runs.filter((r) => !fine(r)).map((r) => `${r.step}: ${r.is}`);

	for (const open of [true, false]) {
		it(`a block moved in the open note, ${open ? "open all the time" : "opened at that moment"}: the newer place stands, whatever step it comes at`, async () => {
			const runs = await atEachStep(open, (s) => {
				if (!open) s.openPane(A);
				s.p.blockPlaced!.set(A, { pageId: `${ID}.block1`, from: lineAt(6) }, []);
			});
			expect(runs.length, "premise: Restore takes steps on files").toBeGreaterThan(20);
			expect(wrong(runs, (r) => r.ok)).toEqual([]);
		});

		it(`another device's file comes, the note ${open ? "open" : "closed"}: its list stands, or its file is kept beside`, async () => {
			const runs = await atEachStep(open, (s, v) => {
				v.files.set(page(ID), notePage(ID, newer, []));
				v.mtimes.set(page(ID), ++s.disk.clock);
			});
			expect(runs.length, "premise: Restore takes steps on files").toBeGreaterThan(20);
			expect(wrong(runs, (r) => r.ok || r.kept)).toEqual([]);
		});
	}

	it("another device's file comes between the look for an open note and the write, the note closed: its list is on the note", async () => {
		const v = await vaultWith(pane, TWO);
		v.files.set(COPY, notePage(ID, [{ pageId: `${ID}.block1`, from: lineAt(0) }], ["old"]));
		const s = begin(v);
		await s.settle();
		const row = (await rowsOf(s)).find((r) => r.path === COPY)!, host = replaceHostFor(s.p, findInkLookups(s.p)), taken: boolean[] = [];
		const work = replaceRow(row, {
			...host,
			confirm: async () => true,
			restoreOpen: async (id, data, ask) => {
				taken.push(await host.restoreOpen!(id, data, ask));
				v.files.set(page(ID), notePage(ID, newer, []));
				v.mtimes.set(page(ID), ++s.disk.clock);
				return taken[0]!;
			},
		});
		await s.settle();
		expect(await work).toMatchObject({ replaced: true, pageId: ID });
		expect(taken, "premise: asked once, and no open note took the page").toEqual([false]);
		expect({ list: listOf(v, A), note: strokesOf(v, ID) }).toEqual({ list: NEWER, note: ["old"] });
	});
});

describe("the way back for a person", () => {
	it("undo, and the copy kept of the page as it was", async () => {
		const v = await vaultWith(pane, TWO);
		v.files.set(page(GONE), notePage(GONE, null, ["found"]));
		const { s, open } = await opened(v);
		const done = (await putBack(s, page(GONE))) as { kept: string | null };
		open.close();
		await s.settle();
		s.openPane(A);
		await s.settle();
		const cm = (s.p.app.workspace.getLeavesOfType("markdown") as { view: { editor: { cm: EditorView } } }[])[0]!.view.editor.cm;
		const undone = undo({ state: cm.state, dispatch: (tr) => cm.dispatch(tr) });
		await s.settle();
		const kept = done.kept === null ? null : parsePage(v.files.get(done.kept)!, ID).data;
		const rows = (await rowsOf(s)).map((r) => r.path);
		expect({
			undone,
			keptHoldsTheList: kept === null ? null : ((kept.unknownTop.blockPlaces as unknown[] | undefined)?.length ?? 0),
			keptIsARow: done.kept !== null && rows.includes(done.kept),
			rows: rows.length,
			list: listOf(v, A).length,
		}).toEqual({ undone: false, keptHoldsTheList: 2, keptIsARow: false, rows: rows.length, list: 2 });
	});
});

function versionsHost(self: unknown): ForkHost {
	const from = "const host: ForkHost = forkHostFor({";
	const to = "runDetached(\n\t\t\t\t\t(async () => {\n\t\t\t\t\t\tfor (const folder of this.store.inkFolders()) await refreshForks(host, folder);";
	const source = commandsSource.replace(/\r\n/g, "\n"), at = source.indexOf(from), end = source.indexOf(to, at);
	expect(end, "premise: the host's sources end where the folder scan starts").toBeGreaterThan(at);
	const js = transformSync(`${source.slice(at, end)}\nreturn host;`, { loader: "ts" }).code;
	return new Function("self", "forkHostFor", "inlineInk", "inkExternallyReloaded", "slidesDeckHolds", js.replace(/\bthis\b/g, "self"))(self, forkHostFor, inlineInk, inkExternallyReloaded, () => false) as ForkHost;
}

describe("a version chosen in the window of two kept versions", () => {
	const chosen = (places: unknown[] | null): PageData => ({ ...emptyPage(ID), surface: "inline", strokes: [stroke("chosen", 200)], unknownTop: places ? { blockPlaces: places } : {} });
	const choose = async (s: Session, version: PageData): Promise<void> => {
		const done = versionsHost(s.p).restore!(ID, version);
		await s.settle();
		await done;
	};

	for (const isOpen of [true, false]) {
		it(`that names no block, with the note ${isOpen ? "open" : "closed"}: the note's blocks stay at their lines`, async () => {
			const v = await vaultWith(pane, { over: ["Second", "Third"] });
			const s = begin(v), first = isOpen ? s.openPane(A) : null;
			await s.settle();
			await choose(s, chosen(null));
			const at = first ?? s.openPane(A);
			await s.settle();
			expect(await lookThrice(s, v, at)).toEqual(thrice(whole(["chosen"])));
		});
	}

	it("that names no block, after a place changed in this session", async () => {
		const v = await vaultWith(pane, TWO);
		const { s, open } = await opened(v);
		open.type("First", "A line typed first.\n\n");
		await s.settle();
		await choose(s, chosen(null));
		expect(await lookThrice(s, v, open)).toEqual(thrice(whole(["chosen"])));
	});

	for (const isOpen of [true, false]) {
		it(`with a list from before block 2 was made, with the note ${isOpen ? "open" : "closed"}: block 2 stands at the note's end, whole`, async () => {
			const v = await vaultWith(pane, TWO);
			const s = begin(v), first = isOpen ? s.openPane(A) : null;
			await s.settle();
			await choose(s, chosen([{ pageId: `${ID}.block1`, from: lineAt(6) }]));
			first?.close();
			const at = s.openPane(A);
			await s.settle();
			const list = [{ block: "own.block1", line: "Last paragraph." }];
			expect(await lookThrice(s, v, at)).toEqual(thrice({ ...whole(["chosen"]), drawn: [...list, { block: "own.block2", line: "end" }], list }));
		});
	}

	for (const moved of [false, true]) {
		it(`that has places of its own${moved ? ", after a place changed in this session: the session's stay" : ": they are the note's now"}`, async () => {
			const v = await vaultWith(pane, { over: ["Second", "Third"] });
			const { s, open } = await opened(v);
			if (moved) {
				open.type("Last", "One more line.\n\n");
				open.type("First", "A line typed first.\n\n");
				await s.settle();
			}
			const text = v.texts.get(A)!, at = (line: string): number => text.indexOf(`\n${line}`) + 1;
			await choose(s, chosen([{ pageId: `${ID}.block1`, from: at("Last") }, { pageId: `${ID}.block2`, from: at("Second") }]));
			const theirs = [{ block: "own.block1", line: "Last paragraph." }, { block: "own.block2", line: "Second paragraph." }];
			const byLine = [theirs[1]!, theirs[0]!];
			const seen = await lookThrice(s, v, open), wanted = moved ? whole(["chosen"]) : { ...whole(["chosen"]), drawn: byLine, reading: ["own.block2", "own.block1"], list: theirs };
			expect(seen).toEqual({ ...thrice(wanted), now: { ...wanted, drawn: AT_THEIR_LINES } });
		});
	}
});
