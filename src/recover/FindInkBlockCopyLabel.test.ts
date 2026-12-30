import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { ListingAdapter, lookups, pageText, snapshot } from "../../test/recover/findHarness";
import { installFakeWindow } from "../../test/routerHarness";
import { PageStore } from "../persistence/PageStore";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { dayGroups, findInkOffPage, FIND_INK_RULE_WORDS as rules, FIND_INK_WORDS, rowLine, rowName, rowReason, type FindInkResult } from "./FindInk";
import { FindInkModal } from "./FindInkModal";
import { canRecover, RECOVER_WORDS } from "./RecoverInk";

const OWNER = "11111111-2222-4333-8444-555555555555";
const BLOCK = OWNER + ".block1";
const FOLDER = ".handwriting";
const utf8 = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => createHash("sha256").update(utf8(s)).digest("hex");
const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((child) => [child, ...all(child)]);
const blockPage = (height: number, strokes: object[]) =>
	JSON.stringify({ schemaVersion: 1, pageId: BLOCK, surface: "block", blockBox: { width: 800, height }, textBoxes: [], images: [], strokes });

const DECK = "---\nhandwriting-page-id: " + OWNER + "\n---\nBody\n\n![[Deck.block1.svg]]\n";
const LIVE = blockPage(168, [
	{
		id: "ec05019c-8eb4-4735-97ab-e214bbb5dc90",
		tool: "pen",
		color: "#2f6de0",
		width: 2.2,
		createdAt: 1797724800249,
		pressureProfile: "exp7",
		pressureSensitivity: "on",
		gen: 1,
		pts: [362, 58, 0.5, 0, 371, 61, 0.65, 9, 394, 71, 0.82, 18, 418.5, 70, 0.4, 27, 429, 62, 0.4, 27],
	},
]);
const EMPTY = blockPage(120, []);
const COPY = blockPage(120, [{ id: "B-unique", tool: "pen", color: "#ba3d18", width: 2.2, createdAt: 1, pts: [75, 24, 0.35, 0, 105, 35, 0.85, 4, 138, 21, 0.55, 8] }]);
const INPUTS: [text: string, bytes: number, sha256: string][] = [
	[DECK, 93, "47fa65a4a3146f9787546dfc5bedc824669bd08888d0f2c969bf0940434fbd90"],
	[LIVE, 424, "990a1435d885eebceee8f4e3c975abc0727310d8cc00505cc8b399c9b208596a"],
	[EMPTY, 170, "ec51dbe5f83a16a04672d767e5edb8b100167df71232afc54074b8f8aba038bd"],
	[COPY, 293, "cc71ffba4d0e8aca51b00efce109f939dea7523d955404912d1d3443e5a5dab8"],
];

const RESOLVED = FOLDER + "/" + BLOCK + ".conflict-resolved-123.json";
const ORDINARY = FOLDER + "/trash/" + BLOCK + "-1797724800210.json";
const BROKEN = FOLDER + "/trash/" + BLOCK + "-1797724800211.json";
const NOTE = FOLDER + "/trash/" + OWNER + "-1797724800212.json";

function actions(result: FindInkResult, isDesktopApp: boolean) {
	const host = { isDesktopApp, isMacOS: false, getFullPath: (p: string) => p, reveal() {}, show() {}, async copy() {} };
	const never = async (): Promise<boolean> => {
		throw new Error("Unexpected command");
	};
	const modal = new FindInkModal({} as never, result, host, never, never, never);
	const contentEl = new FakeEl("div", new FakeDoc());
	Object.assign(modal, { contentEl, setTitle: () => modal });
	modal.onOpen();
	const buttons = { restore: FIND_INK_WORDS.restore, newNote: RECOVER_WORDS.newNote, showFile: FIND_INK_WORDS.showFile, copyPath: rules.copyPath };
	const boxes = all(contentEl).filter((e) => e.classes.has("handwriting-recover-ink-row"));
	expect(boxes).toHaveLength(result.rows.length);
	return new Map(
		dayGroups(result.rows)
			.flatMap((group) => group.rows)
			.map((r, i) => {
				const nodes = all(boxes[i]!);
				const text = (cls: string) => nodes.find((e) => e.classes.has(cls))?.textContent;
				expect(text("handwriting-recover-ink-name"), r.path).toBe(rowName(r));
				expect(text("handwriting-recover-ink-line"), r.path).toBe(rowLine(r));
				return [r.path, nodes.filter((e) => e.tagName === "button").map((b) => Object.entries(buttons).find(([, v]) => v === b.textContent)?.[0] ?? "unknown")] as const;
			}),
	);
}

async function list() {
	for (const [text, bytes, sha256] of INPUTS) expect([utf8(text).length, sha(text)]).toEqual([bytes, sha256]);
	const disk = new ListingAdapter();
	disk.dirs.add(FOLDER);
	async function backup(id: string, bytes: string, stamp: number, path: string) {
		const store = new PageStore({ vault: { adapter: disk } }, FOLDER, () => stamp);
		disk.externalWrite(FOLDER + "/" + id + ".json", bytes);
		expect(await store.remove(id)).toBe(true);
		expect(disk.files.get(path)).toBe(bytes);
	}
	await backup(BLOCK, COPY, 1797724800210, ORDINARY);
	const truncated = COPY.slice(0, -1);
	expect(() => JSON.parse(truncated)).toThrow(SyntaxError);
	await backup(BLOCK, truncated, 1797724800211, BROKEN);
	await backup(OWNER, pageText(OWNER, ["note-control"]), 1797724800212, NOTE);
	disk.externalWrite("Deck.md", DECK);
	disk.externalWrite(FOLDER + "/trash/" + BLOCK + "-1797724800201-restore.json", EMPTY);
	disk.externalWrite(RESOLVED, COPY);
	disk.externalWrite(FOLDER + "/" + BLOCK + ".json", LIVE);
	const before = snapshot(disk);
	const mark = disk.log.length;
	const folders = new PageStore({ vault: { adapter: disk } }, FOLDER).inkFolders();
	const result = await findInkOffPage(disk, folders, lookups({ [OWNER]: ["Deck.md"] }));
	const desktop = actions(result, true);
	const mobile = actions(result, false);
	const rows = result.rows.map((r) => ({
		path: r.path,
		bytes: utf8(disk.files.get(r.path)!).length,
		readStamp: r.readStamp === sha(disk.files.get(r.path)!),
		pageId: r.pageId,
		notes: r.notes,
		kind: r.kind,
		where: r.where,
		readable: r.readable,
		strokes: r.strokes,
		canPutBack: r.canPutBack,
		canRecover: canRecover(r),
		name: rowName(r),
		reason: rowReason(r),
		line: rowLine(r),
		desktop: desktop.get(r.path),
		mobile: mobile.get(r.path),
	}));
	const row = (path: string) => rows.find((r) => r.path === path);
	return { result, rows, row, writes: disk.log.slice(mark), unchanged: JSON.stringify(snapshot(disk)) === JSON.stringify(before) };
}

const BLOCK_ROW = {
	bytes: 293,
	readStamp: true,
	pageId: BLOCK,
	notes: ["Deck.md"],
	readable: true,
	strokes: 1,
	canPutBack: false,
	canRecover: true,
	name: "Deck",
	reason: "from a handwriting block",
	line: '1 stroke · from a handwriting block in the note "Deck"',
	desktop: ["newNote", "showFile"],
	mobile: ["newNote", "copyPath"],
};

it("a block copy a resolved conflict left says from a handwriting block and offers New note and its file", async ({ onTestFinished }) => {
	onTestFinished(installFakeWindow());
	const { row } = await list();
	expect(row(RESOLVED)).toEqual({ ...BLOCK_ROW, path: RESOLVED, kind: "decided", where: "decided" });
});

it("a block's trash copy says from a handwriting block and offers New note and its file", async ({ onTestFinished }) => {
	onTestFinished(installFakeWindow());
	const { row } = await list();
	expect(row(ORDINARY)).toEqual({ ...BLOCK_ROW, path: ORDINARY, kind: "trash", where: "trash" });
});

it("a block copy that cannot be read still says can't be read", async ({ onTestFinished }) => {
	onTestFinished(installFakeWindow());
	const { row } = await list();
	expect(row(BROKEN)).toEqual({
		...BLOCK_ROW,
		path: BROKEN,
		bytes: 292,
		kind: "trash",
		where: "trash",
		readable: false,
		strokes: null,
		canRecover: false,
		reason: "can't be read",
		line: "can't be read",
		desktop: ["showFile"],
		mobile: ["copyPath"],
	});
});

it("the note's own trash copy keeps Restore and New note and gives no reason", async ({ onTestFinished }) => {
	onTestFinished(installFakeWindow());
	const { row } = await list();
	expect(row(NOTE)).toEqual({
		...BLOCK_ROW,
		path: NOTE,
		bytes: 224,
		pageId: OWNER,
		kind: "trash",
		where: "trash",
		canPutBack: true,
		canRecover: true,
		reason: null,
		line: "1 stroke",
		desktop: ["restore", "newNote", "showFile"],
		mobile: ["restore", "newNote", "copyPath"],
	});
});

it("a block copy that two notes share, or that is a save's scratch file, keeps the reason it had", async ({ onTestFinished }) => {
	onTestFinished(installFakeWindow());
	const { result } = await list();
	const copy = result.rows.find((r) => r.path === RESOLVED)!;
	expect(rowReason({ ...copy, notes: ["Deck.md", "Deck 2.md"] })).toBe("two notes share this ink");
	expect(rowLine({ ...copy, notes: ["Folder/A $& note.md"] })).toBe('1 stroke · from a handwriting block in the note "A $& note"');
	expect(rowLine({ ...copy, notes: [] })).toBe("1 stroke · from a handwriting block");
	expect(rowLine({ ...copy, notes: ["Deck.md", "Deck 2.md"] })).toBe("1 stroke · two notes share this ink");
	expect(rowReason({ ...copy, kind: "tmp" })).toBe("Unfinished save");
	expect(rowReason({ ...copy, kind: "flush" })).toBe("Unfinished save");
});

it("the list is these four rows, and finding and drawing them writes nothing", async ({ onTestFinished }) => {
	onTestFinished(installFakeWindow());
	const { result, rows, writes, unchanged } = await list();
	expect([result.ready, result.unchecked]).toEqual([true, false]);
	expect(rows.map((r) => r.path).sort()).toEqual([RESOLVED, ORDINARY, BROKEN, NOTE].sort());
	expect(writes).toEqual([]);
	expect(unchanged).toBe(true);
});
