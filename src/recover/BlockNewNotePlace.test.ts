import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { installFakeWindow } from "../../test/routerHarness";
import { drawnLeft, expectAtTextEdge } from "../../test/recover/blockPlace";
import { ListingAdapter, runFind } from "../../test/recover/findHarness";
import { recoverRig, type RecoverRig } from "../../test/recover/recoverHarness";
import type { FoundRow } from "./FindInk";
import { canRecover, newNoteName, recoverRow } from "./RecoverInk";

const F = ".handwriting";
const T = `${F}/trash`;
const WIDE = readFileSync("test/recover/fixtures/wide-block-ink.json", "utf8");
const WIDE_ID = (JSON.parse(WIDE) as { pageId: string }).pageId;
const OWNER = "11111111-2222-4333-8444-555555555555";
const BLOCK = `${OWNER}.block1`;

function stroke(id: string, xs: number[], more: Partial<InkStroke> = {}): InkStroke {
	const width = more.width ?? 2.2;
	const points = xs.map((x, i) => ({ x, y: 40 + 9 * (i % 3), pressure: 0.4 + 0.1 * (i % 4), t: i * 8 }));
	return { id, tool: "pen", color: "#ba3d18", width, createdAt: 1797724800249, points, bbox: computeBBox(points, width * 2), ...more } as InkStroke;
}

const block = (strokes: InkStroke[], width: number, more: Partial<PageData> = {}): string =>
	serializePage({ ...emptyPage(BLOCK), surface: "block", blockBox: { width, height: 168 }, strokes, ...more });

function vault(files: Record<string, string>, notes: Record<string, string[]>, ids: string[]): RecoverRig {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.dirs.add(T);
	for (const [path, text] of Object.entries(files)) d.externalWrite(path, text);
	return recoverRig(d, F, () => 9000, { notes, ids });
}

async function rowAt(r: RecoverRig, path: string): Promise<FoundRow> {
	const found = await runFind(r.disk, r.store.inkFolders(), r.host.lookups);
	const row = found.rows.find((x) => x.path === path);
	expect(row, `the list has ${path}`).toBeDefined();
	return row!;
}

async function press(r: RecoverRig, path: string): Promise<string> {
	const row = await rowAt(r, path);
	const before = new Map(r.disk.files);
	const name = await newNoteName(row, r.host);
	const made = await recoverRow(row, r.host);
	expect(made, "New note makes and opens the note").toMatchObject({ recovered: true, line: null });
	if (!made.recovered) throw new Error(made.reason);
	expect(name === null ? null : `${name}.md`, "the name shown is the new note's").toBe(row.notes.length === 1 ? made.path : null);
	for (const [p, text] of before) expect(r.disk.files.get(p), `${p} is as it was`).toBe(text);
	return r.disk.files.get(await r.store.resolvePath(made.pageId))!;
}

async function recoverBlock(source: string, id = BLOCK): Promise<string> {
	const path = `${T}/${id}-1797724800210.json`;
	return press(vault({ "Deck.md": "Body\n", [path]: source }, { [id.slice(0, id.indexOf(".block"))]: ["Deck.md"] }, ["page-new"]), path);
}

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
	undoWindow();
});

describe("a handwriting block's ink opened by New note starts at the text's left edge", () => {
	it("a block as wide as the pane, written from its middle", async () => {
		expect(drawnLeft(WIDE), "precondition: the ink stands far from the block's left edge").toBeGreaterThan(300);
		const by = expectAtTextEdge(WIDE, await recoverBlock(WIDE, WIDE_ID));
		expect(by, "moved left by the room that was before it").toBeLessThan(-300);
	});

	it("a narrow block", async () => {
		const source = block([stroke("a", [14.37, 40.2, 71.9]), stroke("b", [90.05, 120.61, 151.3])], 240);
		expect(expectAtTextEdge(source, await recoverBlock(source))).toBeLessThan(0);
	});

	it("ink that starts left of the block's left edge comes right, onto the text's edge", async () => {
		const source = block([stroke("a", [-31.26, 4.5, 60.11]), stroke("b", [80, 110, 140.44])], 700);
		expect(expectAtTextEdge(source, await recoverBlock(source))).toBeGreaterThan(29);
	});

	it("a highlighter: half its width is counted, so none of it stands left of the text", async () => {
		const source = block([stroke("pen", [212, 240, 260]), stroke("marker", [205.5, 260, 330.25], { tool: "highlighter", width: 18, color: "#ffd54a" })], 700);
		const made = await recoverBlock(source);
		expectAtTextEdge(source, made);
		const xs = (JSON.parse(made) as { strokes: { id: string; pts: number[] }[] }).strokes.find((s) => s.id === "marker")!.pts;
		expect(xs[0], "its middle line stands in from the edge").toBeGreaterThan(3);
	});

	it("one dot", async () => {
		const source = block([stroke("dot", [388.8], { width: 3 })], 700);
		expectAtTextEdge(source, await recoverBlock(source));
	});

	it("ink from before pens kept their pressure setting, and a mouse line", async () => {
		const source = block([stroke("old", [150.33, 170, 190]), stroke("mouse", [149.9, 200, 240], { device: "mouse" })], 700);
		expectAtTextEdge(source, await recoverBlock(source));
	});

	it("the same block opened twice: two notes, each with the name shown before the press, the same ink at the same place", async () => {
		const path = `${T}/${WIDE_ID}-1797724800210.json`;
		const r = vault({ "Deck.md": "Body\n", [path]: WIDE }, { [WIDE_ID.slice(0, WIDE_ID.indexOf(".block"))]: ["Deck.md"] }, ["page-one", "page-two"]);
		const first = await press(r, path);
		const second = await press(r, path);
		expectAtTextEdge(WIDE, first);
		expect(second.replace("page-two", "page-one"), "the second is the first").toBe(first);
		expect(r.opened).toEqual(["Deck.recover.md", "Deck.recover-2.md"]);
	});

	it("a block's page that holds more than strokes opens where it did: nothing in it is parted", async () => {
		const source = block([stroke("a", [300, 340, 380])], 700, { textBoxes: [{ id: "box", x: 310, y: 90, width: 120, z: 1 }] });
		const made = await recoverBlock(source);
		const held = (text: string): unknown => { const o = JSON.parse(text) as PageData; return [o.strokes, o.textBoxes]; };
		expect(held(made)).toEqual(held(source));
	});
});

describe("ink that is not a block's stays where it was", () => {
	const strokes = [stroke("a", [438.12, 470, 500.9]), stroke("b", [520, 560, 610.07])];
	const inkOf = (text: string): string => JSON.stringify((JSON.parse(text) as { strokes: unknown }).strokes);

	it("a note's ink opens at the place it had in its note", async () => {
		const path = `${T}/${OWNER}-1797724800210.json`;
		const source = serializePage({ ...emptyPage(OWNER), surface: "inline", strokes });
		const made = await press(vault({ "Deck.md": "Body\n", [path]: source }, { [OWNER]: ["Deck.md"] }, ["page-new"]), path);
		expect(inkOf(made)).toBe(inkOf(source));
	});

	it("a presentation's ink opens at the place it had on its slide", async () => {
		const path = `${F}/${OWNER}.slides.json`;
		const source = serializePage({ ...emptyPage(`${OWNER}.slides`), surface: "slides", deck: { width: 960, height: 700 }, strokes: strokes.map((s) => ({ ...s, page: 1 })) });
		const r = vault({ [path]: source }, {}, ["page-new"]);
		const row = await rowAt(r, path);
		expect([row.presentation, canRecover(row)], "precondition: a presentation's row with New note").toEqual([true, true]);
		const made = await recoverRow(row, {
			...r.host,
			slides: { notes: () => [], write: async (p, _file, _was, text) => void r.disk.files.set(p, text) },
		});
		expect(made).toMatchObject({ recovered: true });
		expect(inkOf(r.disk.files.get(await r.store.resolvePath("page-new.slides"))!)).toBe(inkOf(source));
		expect(r.disk.files.get(path)).toBe(source);
	});

	it("a PDF's ink has no New note: the press makes nothing", async () => {
		const id = `pdf-${"a".repeat(64)}`;
		const path = `${T}/${id}-1797724800210.json`;
		const source = serializePage({ ...emptyPage(id), surface: "pdf", pdfPaths: ["Paper.pdf"], strokes: strokes.map((s) => ({ ...s, page: 1 })) });
		const r = vault({ [path]: source }, {}, ["page-new"]);
		const row = await rowAt(r, path);
		expect([row.pdf, canRecover(row)]).toEqual([true, false]);
		expect(await recoverRow(row, r.host)).toMatchObject({ recovered: false });
		expect([...r.disk.files]).toEqual([[path, source]]);
	});
});
