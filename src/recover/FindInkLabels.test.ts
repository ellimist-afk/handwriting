// Rows the read-only find could get wrong: which note, which id, which date, and files that only look like no one's.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore } from "../persistence/PageStore";
import { slidesSidecarId } from "../slides/SlidesSections";
import { PDF_COORD_SPACE } from "../pdf/PdfInkStore";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, listed, lookups, pageOf, pageText, rowFor, runFind } from "../../test/recover/findHarness";

const F = ".handwriting";
const FOLDERS = [F, "handwriting"];
const PDF_ID = "pdf-0123456789abcdef0123456789abcdef";
const STAMP = 1764158400000;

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

function disk(files: Record<string, string> = {}): ListingAdapter {
	const d = new ListingAdapter();
	d.dirs.add(F);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

describe("rows the find must not mislabel", () => {
	it("before the census it lists nothing and says it is not ready", async () => {
		const d = disk({ [`${F}/X.json`]: pageText("X", ["a"]), [`${F}/trash/Y-5000.json`]: pageText("Y", ["b"]) });
		d.dirs.add(`${F}/trash`);
		const result = await runFind(d, FOLDERS, { ...lookups(), censusReady: false });
		expect(result.ready).toBe(false);
		expect(result.rows).toEqual([]);
	});

	it("a live page whose note the cache has not read is listed as no note found, the same as one with no note", async () => {
		const d = disk({ [`${F}/U.json`]: pageText("U", ["u1"]), [`${F}/Z.json`]: pageText("Z", ["z1"]), [`${F}/A.json`]: pageText("A", ["a1"]) });
		const result = await runFind(d, FOLDERS, lookups({ A: ["A.md"] }));
		expect(rowFor(result, `${F}/U.json`)).toMatchObject({ where: "none-found", kind: "live", pageId: "U", notes: [] });
		expect(rowFor(result, `${F}/Z.json`)).toMatchObject({ where: "none-found", kind: "live", pageId: "Z", notes: [] });
		expect(listed(result)).toEqual([`${F}/U.json`, `${F}/Z.json`]);
	});

	it("presentation ink: the live slides page is not a row; its trash copy is listed under its note, marked as slides", async () => {
		const live = slidesSidecarId("N1");
		const gone = slidesSidecarId("N2");
		const slides = { surface: "slides" as const, coordSpace: "slide-logical" as const, deck: { width: 960, height: 700 }, slides: [{ index: 0, hash: "1a2b3c4d" }] };
		const d = disk({ [`${F}/${live}.json`]: pageText(live, ["s1"], slides), [`${F}/${gone}.json`]: pageText(gone, ["s1", "s2"], slides) });
		const store = new PageStore({ vault: { adapter: d } }, F, () => 5000);
		await store.load(gone);
		await store.remove(gone);
		const result = await runFind(d, FOLDERS, lookups({ N1: ["Deck1.md"], N2: ["Deck2.md"] }));
		expect(result.rows.filter((r) => r.path === `${F}/${live}.json`), "the live slides page").toEqual([]);
		expect(rowFor(result, `${F}/trash/${gone}-5000.json`)).toMatchObject({ where: "trash", pageId: gone, notes: ["Deck2.md"], presentation: true, strokes: 2 });
		expect(listed(result)).toEqual([`${F}/trash/${gone}-5000.json`]);
	});

	it("a trash file with a text box and a picture and no strokes says it holds them", async () => {
		const extra = { textBoxes: [{ id: "t1", x: 1, y: 1, width: 100, z: 1 }], images: [{ id: "i1", x: 1, y: 50, width: 40, height: 40, z: 2 }] };
		const d = disk({ [`${F}/X.json`]: pageText("X", [], extra) });
		const store = new PageStore({ vault: { adapter: d } }, F, () => 5000);
		await store.load("X");
		await store.remove("X");
		const row = rowFor(await runFind(d, FOLDERS, lookups()), `${F}/trash/X-5000.json`);
		expect(row).toMatchObject({ strokes: 0, textBoxes: 1, images: 1 });
	});

	it("two trash generations synced in reverse order: each row's date is its name's stamp", async () => {
		const d = disk({ [`${F}/X.json`]: pageText("X", ["first"]) });
		let now = 1000;
		const store = new PageStore({ vault: { adapter: d } }, F, () => now);
		await store.load("X");
		await store.remove("X");
		d.externalWrite(`${F}/X.json`, pageText("X", ["second"]));
		now = 2000;
		const again = new PageStore({ vault: { adapter: d } }, F, () => now);
		await again.load("X");
		await again.remove("X");
		d.setMtime(`${F}/trash/X-1000.json`, 9000);
		d.setMtime(`${F}/trash/X-2000.json`, 8000);
		const result = await runFind(d, FOLDERS, lookups());
		expect(rowFor(result, `${F}/trash/X-1000.json`).date).toBe(1000);
		expect(rowFor(result, `${F}/trash/X-2000.json`).date).toBe(2000);
	});

	it("an id two notes carry: the row names both, with no button", async () => {
		const d = disk({ [`${F}/trash/X-5000.json`]: pageText("X", ["a"]), [`${F}/trash/Y-5000.json`]: pageText("Y", ["b"]) });
		d.dirs.add(`${F}/trash`);
		const result = await runFind(d, FOLDERS, lookups({ X: ["One.md", "Two.md"], Y: ["Y.md"] }));
		const row = rowFor(result, `${F}/trash/X-5000.json`);
		expect([...row.notes].sort()).toEqual(["One.md", "Two.md"]);
		expect(row.canPutBack).toBe(false);
		expect(rowFor(result, `${F}/trash/Y-5000.json`).canPutBack, "one note: the control").toBe(true);
	});

	it("the id inside a file names it; a damaged file's name is read from the right", async () => {
		const inside: [string, string, string][] = [
			[`${F}/trash/A-5000.json`, "B", "a name that says another id"],
			[`${F}/trash/${PDF_ID}-2-${STAMP}.json`, `${PDF_ID}-2`, "a second instance's trash name"],
		];
		const damaged: [string, string][] = [
			[`${F}/trash/n-${STAMP}-2-wipe.json`, "n"],
			[`${F}/trash/n-2-${STAMP}-3-tmp.json`, "n-2"],
			[`${F}/trash/${PDF_ID}-2-${STAMP}-2-flush.json`, `${PDF_ID}-2`],
			[`${F}/trash/${PDF_ID}-${STAMP}.json`, PDF_ID],
		];
		const d = disk({ ...Object.fromEntries(inside.map(([p, id]) => [p, pageText(id, ["a"])])), ...Object.fromEntries(damaged.map(([p]) => [p, "{ damaged"])) });
		d.dirs.add(`${F}/trash`);
		const result = await runFind(d, FOLDERS, lookups());
		for (const [p, id, what] of inside) expect(rowFor(result, p), what).toMatchObject({ pageId: id, readable: true });
		for (const [p, id] of damaged) expect(rowFor(result, p), p).toMatchObject({ pageId: id, readable: false, strokes: null, date: STAMP });
	});

	it("files held by a wait are left out; a live page with no wait and no note is the control", async () => {
		const waiting = ["deleted-in-grace", "old-id-in-move-wait", PDF_ID, `${PDF_ID}-2`];
		const d = disk({
			[`${F}/deleted-in-grace.json`]: pageText("deleted-in-grace", ["a"]),
			[`${F}/old-id-in-move-wait.json`]: pageText("old-id-in-move-wait", ["a"]),
			[`${F}/${PDF_ID}.json`]: pageText(PDF_ID, ["a"], { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: ["Deleted.pdf"] }),
			[`${F}/${PDF_ID}-2.json`]: pageText(`${PDF_ID}-2`, ["a"], { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: ["Left.pdf"] }),
			[`${F}/Z.json`]: pageText("Z", ["z"]),
		});
		const result = await runFind(d, FOLDERS, lookups({}, {}, Object.fromEntries(waiting.map((id) => [id, "wait" as const]))));
		expect(listed(result)).toEqual([`${F}/Z.json`]);
	});

	it("pin, known: a trash generation the load restored but could not move back is still listed as in the trash", async () => {
		const d = disk({ [`${F}/trash/X-5000.json`]: pageText("X", ["a", "b"]) });
		d.dirs.add(`${F}/trash`);
		const store = new PageStore({ vault: { adapter: d } }, F, () => 6000);
		d.failRenameTimes = 99;
		const loaded = await store.load("X");
		expect(loaded?.data.strokes.map((s) => s.id), "precondition: the note opens on the trash generation").toEqual(["a", "b"]);
		expect(d.files.has(`${F}/trash/X-5000.json`), "precondition: the generation is still in the trash").toBe(true);
		d.failRenameTimes = 0;
		await store.saveNow("X", pageOf("X", ["a", "b"]));
		expect(d.files.has(`${F}/X.json`), "precondition: the note's page is live again").toBe(true);
		const result = await runFind(d, FOLDERS, lookups({ X: ["A.md"] }));
		expect(rowFor(result, `${F}/trash/X-5000.json`)).toMatchObject({ where: "trash", pageId: "X", notes: ["A.md"] });
	});
});
