import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { PageStore } from "../persistence/PageStore";
import { installFakeWindow } from "../../test/routerHarness";
import { expectAtTextEdge } from "../../test/recover/blockPlace";
import { ListingAdapter, runFind } from "../../test/recover/findHarness";
import { idLineIn, recoverRig, type RecoverRig } from "../../test/recover/recoverHarness";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import type { HandwritingPlugin } from "../main";
import { FIND_INK_RULE_WORDS, FIND_INK_WORDS, lookRow, rowLine, rowName, rowReason, type FindInkResult, type FoundRow, type RowLook } from "./FindInk";
import { findInkLookups, FindInkModal } from "./FindInkModal";
import { canRecover, newNoteName, RECOVER_WORDS, recoverRow, type RecoverResult } from "./RecoverInk";

const F = ".handwriting";
const T = `${F}/trash`;
const NOW = 9000;
const OWNER = "11111111-2222-4333-8444-555555555555";
const BLOCK = `${OWNER}.block1`;
const NEW_ID = "page-new";
const DECK = `---\nhandwriting-page-id: ${OWNER}\n---\nBody\n\n![[Deck.block1.svg]]\n`;
const DECK_NO_LINE = `---\nhandwriting-page-id: ${OWNER}\n---\nBody\n`;

function line(id: string, x: number): InkStroke {
	const width = 2.2;
	const points = [{ x, y: 24, pressure: 0.35, t: 0 }, { x: x + 30, y: 35, pressure: 0.85, t: 4 }, { x: x + 63, y: 21, pressure: 0.55, t: 8 }];
	return { id, color: "#ba3d18", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1797724800249 } as InkStroke;
}

function blockPage(strokes: InkStroke[], height = 168): string {
	const page: PageData = { ...emptyPage(BLOCK), surface: "block", blockBox: { width: 800, height }, strokes };
	return serializePage(page);
}

const LIVE = blockPage([line("live-1", 362)]);
const LOST = blockPage([line("lost-1", 75), line("lost-2", 160)], 120);

const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((child) => [child, ...all(child)]);
const said = (el: FakeEl): string => el.textContent + el.children.map(said).join("");
const filesOf = (d: ListingAdapter): Map<string, string> => new Map([...d.files].map(([p, t]) => [p, `${d.mtimes.get(p)} ${t}`]));
const storedInk = (text: string): string => {
	const o = JSON.parse(text) as { strokes?: unknown; textBoxes?: unknown; images?: unknown };
	return JSON.stringify([o.strokes ?? [], o.textBoxes ?? [], o.images ?? []]);
};

function dayName(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

interface Vault {
	files: Record<string, string>;
	notes: Record<string, string[]>;
	embedded?: boolean | "throws";
}

function rigFor(v: Vault): RecoverRig {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.dirs.add(T);
	for (const [p, text] of Object.entries(v.files)) d.externalWrite(p, text);
	const r = recoverRig(d, F, () => NOW, { notes: v.notes, ids: [NEW_ID] });
	const embedded = v.embedded;
	if (embedded !== undefined) {
		Object.assign(r.host.lookups, {
			blockEmbedded: async (id: string) => {
				if (embedded === "throws") throw new Error("the embeds could not be read");
				expect(id, "the lookup is asked of the block page only").toBe(BLOCK);
				return embedded;
			},
		});
	}
	return r;
}

async function drawAndPress(r: RecoverRig, row: FoundRow) {
	const result: FindInkResult = { ready: true, rows: [row], unchecked: false };
	const look: RowLook = await lookRow(row, { lookups: r.host.lookups, holdsInk: async () => false, newNoteName: (x) => newNoteName(x, r.host) });
	let pressed: Promise<RecoverResult> | null = null;
	const restored: FoundRow[] = [];
	const replace = async (x: FoundRow): Promise<boolean> => {
		restored.push(x);
		return false;
	};
	const recover = (x: FoundRow): Promise<boolean> => {
		pressed = recoverRow(x, r.host);
		return pressed.then((made) => made.recovered);
	};
	const host = { isDesktopApp: true, isMacOS: false, getFullPath: (p: string) => p, reveal() {}, show() {}, async copy() {} };
	const modal = new FindInkModal({} as never, result, host, async () => true, replace, recover, new Map([[row, look]]));
	const contentEl = new FakeEl("div", new FakeDoc());
	let closed = 0;
	Object.assign(modal, { contentEl, setTitle: () => modal, close: () => void closed++ });
	modal.onOpen();
	const nodes = all(contentEl);
	const words: Record<string, string> = { [FIND_INK_WORDS.restore]: "restore", [RECOVER_WORDS.newNote]: "newNote", [FIND_INK_WORDS.showFile]: "showFile" };
	const buttons = nodes.filter((e) => e.tagName === "button");
	const labels = buttons.map((b) => words[b.textContent] ?? `unknown: ${b.textContent}`);
	const does = nodes.filter((e) => e.classes.has("handwriting-recover-ink-does")).map(said);
	const lineText = nodes.find((e) => e.classes.has("handwriting-recover-ink-line"))?.textContent;
	const newNote = buttons.find((b) => b.textContent === RECOVER_WORDS.newNote);
	newNote?.fire("click");
	const made: RecoverResult | null = pressed === null ? null : await pressed;
	for (let i = 0; i < 5; i++) await Promise.resolve();
	return { labels, does, lineText, made, restored, closed };
}

async function newNoteOpensTheRow(v: Vault, path: string, noteName: (row: FoundRow) => string) {
	const r = rigFor(v);
	const found = await runFind(r.disk, r.store.inkFolders(), r.host.lookups);
	const rows = found.rows.filter((row) => row.path === path);
	expect(rows.map((row) => row.path), `the row is listed once; rows: ${found.rows.map((row) => row.path).join(", ")}`).toEqual([path]);
	const row = rows[0]!;
	expect(found.rows.filter((x) => x.pageId === BLOCK && x.strokes !== null && storedInk(r.disk.files.get(x.path)!) === storedInk(r.disk.files.get(path)!)),
		"no second row holds the same ink").toHaveLength(1);
	expect(row, "precondition: a readable block row").toMatchObject({ pageId: BLOCK, readable: true, pdf: false, presentation: false, canPutBack: false });
	expect(rowReason(row), "the row keeps its reason").toBe(FIND_INK_RULE_WORDS.fromBlock);
	const source = r.disk.files.get(path)!;
	const before = filesOf(r.disk);
	const shown = await drawAndPress(r, row);
	expect(shown.lineText, "the row's line is as before").toBe(rowLine(row));
	expect(shown.labels, "New note is shown, Restore is not").toEqual(["newNote", "showFile"]);
	const name = noteName(row);
	expect(shown.does, "New note's line is the list's own words").toEqual([
		row.notes.length === 1 ? FIND_INK_RULE_WORDS.newNoteDoes.replace("{name}", name) : FIND_INK_RULE_WORDS.newNoteDoesUnnamed,
	]);
	expect(shown.made, "pressing New note made a note").toEqual({ recovered: true, path: `${name}.md`, pageId: NEW_ID, line: null });
	expect(shown.closed, "the list closes").toBe(1);
	expect(shown.restored, "Restore never ran").toEqual([]);
	const note = r.disk.files.get(`${name}.md`) ?? "";
	expect(idLineIn(note), "the new note holds the new id, never the block's").toBe(NEW_ID);
	const inkPath = await r.store.resolvePath(NEW_ID);
	const ink = r.disk.files.get(inkPath);
	expect(ink, "the new note's ink file is written").toBeDefined();
	expectAtTextEdge(source, ink!);
	const cold = await new PageStore({ vault: { adapter: r.disk } }, F, () => NOW + 1000).load(NEW_ID);
	expect(cold?.damaged, "a cold open reads the new note's page whole").toBeFalsy();
	expect(cold!.data.strokes, "a cold open shows the strokes as written").toEqual(parsePage(ink!, NEW_ID).data.strokes);
	expect(cold!.data.surface === "block" || cold!.data.blockBox !== undefined, "the new note's page is a note's, not a block's").toBe(false);
	expect(r.disk.files.get(path), "the row's file is byte-same").toBe(source);
	for (const [p, was] of before) expect(filesOf(r.disk).get(p), `${p} is as it was`).toBe(was);
	expect([...r.disk.files.keys()].filter((p) => !before.has(p)).sort(), "only the new note and its ink are new").toEqual([`${name}.md`, inkPath].sort());
	expect(r.opened, "the new note is opened").toEqual([`${name}.md`]);
}

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	undoWindow();
});

const deck = (row: FoundRow): string => {
	expect(rowName(row), "precondition: the row names the block's note").toBe("Deck");
	return "Deck.recover";
};

const DESYNC: [kind: string, path: string][] = [
	["a decided copy (.conflict-resolved-)", `${F}/${BLOCK}.conflict-resolved-1006.json`],
	["a -restore trash copy", `${T}/${BLOCK}-1797724800201-restore.json`],
	["a kept conflict copy", `${F}/${BLOCK}.conflict-1006.json`],
	["a sync tool's copy", `${F}/${BLOCK}.sync-conflict-20240102-030405-ABCDEFG.json`],
	["a cut-off save's .flush-conflict- copy", `${F}/${BLOCK}.flush-conflict-1006.json`],
];

describe("road 1: the losing side of a de-sync pick on a block has New note", () => {
	it.each(DESYNC)("%s: listed once, New note shown, the new note holds its strokes at the text's edge, the file stays", async (_kind, path) => {
		await newNoteOpensTheRow({ files: { "Deck.md": DECK, [`${F}/${BLOCK}.json`]: LIVE, [path]: LOST }, notes: { [OWNER]: ["Deck.md"] }, embedded: true }, path, deck);
	});

	it("a binned block's trash copy has the same New note (the block place road)", async () => {
		const path = `${T}/${BLOCK}-1797724800210.json`;
		await newNoteOpensTheRow({ files: { "Deck.md": DECK, [`${F}/${BLOCK}.json`]: LIVE, [path]: LOST }, notes: { [OWNER]: ["Deck.md"] }, embedded: true }, path, deck);
	});
});

describe("road 3: the note is deleted; its block page has New note", () => {
	it("a Missing note block row: listed once, New note shown, an Untitled new note holds its strokes at the text's edge, the file stays", async () => {
		const path = `${F}/${BLOCK}.json`;
		await newNoteOpensTheRow({ files: { [path]: LOST }, notes: {} }, path, (row) => {
			expect(rowName(row), "precondition: the row says its note is missing").toBe(FIND_INK_RULE_WORDS.unknownNote);
			return `${RECOVER_WORDS.untitled} ${dayName(row.date)}${RECOVER_WORDS.ending}`;
		});
	});
});

describe("road 4: a live block page that no note embeds is listed, with New note", () => {
	it("the note stands with the block's line gone: listed once, New note shown, the new note holds its strokes at the text's edge, the file stays", async () => {
		const path = `${F}/${BLOCK}.json`;
		await newNoteOpensTheRow({ files: { "Deck.md": DECK_NO_LINE, [path]: LOST }, notes: { [OWNER]: ["Deck.md"] }, embedded: false }, path, deck);
	});

	it("an empty live block page that no note embeds is no row: it holds no ink", async () => {
		const r = rigFor({ files: { "Deck.md": DECK_NO_LINE, [`${F}/${BLOCK}.json`]: blockPage([]) }, notes: { [OWNER]: ["Deck.md"] }, embedded: false });
		const found = await runFind(r.disk, r.store.inkFolders(), r.host.lookups);
		expect(found.rows.map((row) => row.path)).toEqual([]);
	});
});

describe("controls", () => {
	it.each([
		["a note embeds it", true],
		["the lookup cannot tell", "throws"],
		["the list has no lookup", undefined],
	] as const)("a live block page whose note is found is no row when %s", async (_why, embedded) => {
		const r = rigFor({ files: { "Deck.md": DECK, [`${F}/${BLOCK}.json`]: LIVE }, notes: { [OWNER]: ["Deck.md"] }, embedded });
		const found = await runFind(r.disk, r.store.inkFolders(), r.host.lookups);
		expect(found.rows.map((row) => row.path), "a block shown in its note is never listed").toEqual([]);
	});

	it("a note row keeps Restore and New note, and New note opens its ink as before", async () => {
		const path = `${T}/${OWNER}-5000.json`;
		const own = serializePage({ ...emptyPage(OWNER), strokes: [line("note-a", 20), line("note-b", 90)] });
		const r = rigFor({ files: { "Deck.md": DECK, [`${F}/${BLOCK}.json`]: LIVE, [path]: own }, notes: { [OWNER]: ["Deck.md"] }, embedded: true });
		const found = await runFind(r.disk, r.store.inkFolders(), r.host.lookups);
		expect(found.rows.map((row) => row.path)).toEqual([path]);
		const row = found.rows[0]!;
		expect([row.canPutBack, canRecover(row), rowReason(row)]).toEqual([true, true, null]);
		const shown = await drawAndPress(r, row);
		expect(shown.labels).toEqual(["restore", "newNote", "showFile"]);
		expect(shown.made).toEqual({ recovered: true, path: "Deck.recover.md", pageId: NEW_ID, line: null });
		expect(storedInk(r.disk.files.get(await r.store.resolvePath(NEW_ID))!)).toBe(storedInk(own));
		expect(r.disk.files.get(path)).toBe(own);
	});

	it("a block row two notes share, or that cannot be read, keeps Show file alone", async () => {
		const shared = `${F}/${BLOCK}.conflict-1006.json`;
		const broken = `${T}/${BLOCK}-1797724800211.json`;
		const r = rigFor({
			files: { "Deck.md": DECK, "Deck 2.md": DECK, [`${F}/${BLOCK}.json`]: LIVE, [shared]: LOST, [broken]: LOST.slice(0, -1) },
			notes: { [OWNER]: ["Deck.md", "Deck 2.md"] },
			embedded: true,
		});
		const found = await runFind(r.disk, r.store.inkFolders(), r.host.lookups);
		expect(found.rows.map((row) => row.path).sort()).toEqual([shared, broken].sort());
		for (const row of found.rows) {
			expect(canRecover(row), row.path).toBe(false);
			const shown = await drawAndPress(r, row);
			expect(shown.labels, row.path).toEqual(["showFile"]);
			expect(shown.made, row.path).toBeNull();
		}
		expect(rowReason(found.rows.find((row) => row.path === shared)!)).toBe(FIND_INK_RULE_WORDS.twoNotes);
		expect(rowReason(found.rows.find((row) => row.path === broken)!)).toBe(FIND_INK_RULE_WORDS.unreadable);
	});

	it("a note's own page under an id shaped like a block's keeps Show file alone, live or in the trash", async () => {
		const id = "lab.block1";
		const own = serializePage({ ...emptyPage(id), strokes: [line("lab-a", 20)] });
		const trash = `${T}/${id}-5000.json`;
		const live = `${F}/${id}.json`;
		const r = rigFor({ files: { [trash]: own, [live]: own }, notes: { lab: ["lab.md"] } });
		Object.assign(r.host.lookups, { blockEmbedded: async () => false });
		const found = await runFind(r.disk, r.store.inkFolders(), r.host.lookups);
		expect(found.rows.map((row) => row.path), "the live page is no row, as before").toEqual([trash]);
		const row = found.rows[0]!;
		expect([row.canPutBack, canRecover(row), rowReason(row)]).toEqual([false, false, FIND_INK_RULE_WORDS.fromBlock]);
		const shown = await drawAndPress(r, row);
		expect(shown.labels).toEqual(["showFile"]);
	});
});

describe("the list's lookup: whether a note embeds the block's picture", () => {
	const MARKED = (id: string) => `<svg xmlns="http://www.w3.org/2000/svg" data-handwriting-copy="${id}" data-handwriting-stamp="s1"></svg>`;

	interface Fake {
		notes: Record<string, { id?: string; embeds: string[] | null }>;
		svgs: Record<string, string>;
		readThrows?: boolean;
	}

	function pluginWith(v: Fake): HandwritingPlugin {
		const file = (path: string, extension: string): TFile => Object.assign(Object.create(TFile.prototype) as TFile, { path, extension, name: path.slice(path.lastIndexOf("/") + 1) });
		const md = Object.keys(v.notes).map((p) => file(p, "md"));
		const svgAt = (p: string): TFile | null => (p in v.svgs ? file(p, "svg") : null);
		return {
			pageIdWatchReady: true,
			recentPageIdFor: (f: TFile) => v.notes[f.path]?.id,
			notePageId: (p: string) => v.notes[p]?.id ?? null,
			app: {
				loadLocalStorage: () => null,
				vault: {
					getMarkdownFiles: () => md,
					getFileByPath: (p: string) => md.find((f) => f.path === p) ?? svgAt(p),
					getAbstractFileByPath: (p: string) => md.find((f) => f.path === p) ?? svgAt(p),
					adapter: {
						read: async (p: string) => {
							if (v.readThrows) throw new Error("EBUSY");
							if (!(p in v.svgs)) throw new Error(`ENOENT ${p}`);
							return v.svgs[p]!;
						},
					},
				},
				metadataCache: {
					getFileCache: (f: TFile) => {
						const embeds = v.notes[f.path]?.embeds;
						return embeds === null || embeds === undefined ? null : { embeds: embeds.map((link) => ({ link })) };
					},
					getFirstLinkpathDest: (link: string) => svgAt(link) ?? svgAt(Object.keys(v.svgs).find((p) => p.endsWith(`/${link}`)) ?? ""),
					resolvedLinks: {},
				},
				workspace: { getLeavesOfType: () => [] },
			},
			store: { hasQueuedWrite: () => false, tails: new Map(), moving: new Set(), liveMoveRetries: new Map() },
			pendingRecycle: new Map(),
			declaimTimers: new Map(),
			pageIds: { idsOf: () => [], owner: () => undefined },
			settings: { partDoneFollows: {}, boardOwners: {} },
			pdfPathById: new Map<string, string>(),
			pdfStore: { waitingDeletions: () => new Map() },
		} as unknown as HandwritingPlugin;
	}

	async function embedded(v: Fake): Promise<boolean> {
		const look = findInkLookups(pluginWith(v)) as ReturnType<typeof findInkLookups> & { blockEmbedded?: (id: string) => Promise<boolean> };
		expect(typeof look.blockEmbedded, "the plugin's list asks whether a note embeds a block").toBe("function");
		return look.blockEmbedded!(BLOCK);
	}

	it.each([
		["the note embeds its picture", { notes: { "Deck.md": { id: OWNER, embeds: ["Deck.block1.svg"] } }, svgs: { "Deck.block1.svg": MARKED(BLOCK) } }, true],
		["another note embeds a picture marked with it", { notes: { "Deck.md": { id: OWNER, embeds: [] }, "Other.md": { embeds: ["Pics/old.svg"] } }, svgs: { "Pics/old.svg": MARKED(BLOCK) } }, true],
		["the note's line names its picture, whose file is gone", { notes: { "Deck.md": { id: OWNER, embeds: ["Deck.block1.svg"] } }, svgs: {} }, true],
		["a picture cannot be read", { notes: { "Deck.md": { id: OWNER, embeds: [] }, "Other.md": { embeds: ["x.svg"] } }, svgs: { "x.svg": MARKED("other") }, readThrows: true }, true],
		["a note is not read yet", { notes: { "Deck.md": { id: OWNER, embeds: [] }, "New.md": { embeds: null } }, svgs: {} }, true],
		["no note embeds it, its picture still there", { notes: { "Deck.md": { id: OWNER, embeds: [] } }, svgs: { "Deck.block1.svg": MARKED(BLOCK) } }, false],
		["no note embeds it, its picture gone", { notes: { "Deck.md": { id: OWNER, embeds: [] } }, svgs: {} }, false],
		["another note embeds another block's picture", { notes: { "Deck.md": { id: OWNER, embeds: [] }, "Other.md": { embeds: ["Other.block1.svg"] } }, svgs: { "Other.block1.svg": MARKED("99999999-8888-4777-8666-555555555555.block1") } }, false],
	] as [string, Fake, boolean][])("%s", async (_why, v, want) => {
		expect(await embedded(v)).toBe(want);
	});
});
