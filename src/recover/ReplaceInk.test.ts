import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { parseMarkdownPage } from "../model/MarkdownPage";
import type { PageData } from "../model/PageData";
import { PageIdIndex } from "../model/PageIdIndex";
import { resetForks } from "../persistence/ForkResolution";
import { PageStore } from "../persistence/PageStore";
import { baseName, migrateInkFolder } from "../persistence/InkFolder";
import { slidesSidecarId } from "../slides/SlidesSections";
import { PDF_COORD_SPACE } from "../pdf/PdfInkStore";
import { installFakeWindow } from "../../test/routerHarness";
import { deletedAskText, listed, lookups, pageOf, pageText, pdfBytes, pdfIdOf, rowFor, runFind, stroke, type FoundRow } from "../../test/recover/findHarness";
import { ReplaceDisk, added, idIn, pageIn, replaceWritesNothing, requireReplace, rig, strokesIn, type ReplaceHost, type Rig, type RigOptions } from "../../test/recover/replaceHarness";
import { replaceHostFor } from "./ReplaceInkHost";
import { findInkLookups } from "./FindInkModal";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOW = 9000;
const OPEN_M = { path: "M.md", pageId: "M" };
const askTo = (row: FoundRow, name: string): string => deletedAskText(row.date, name);
const NOTE_HAS_INK = "This note already has ink. Handwriting can't overwrite your ink.";
const PDF_HAS_INK = "This PDF already has ink. Handwriting can't overwrite your ink.";
const CHANGED = "Ink has changed since you opened the list. Close and re-open the list to update.";
const LOADING = "Obsidian is still loading your notes. Try again in a moment.";
const MOVING = "This ink is still being moved. Try again in a moment.";
const SLIDES = { surface: "slides" as const, coordSpace: "slide-logical" as const, deck: { width: 960, height: 700 }, slides: [{ index: 0, hash: "1a2b3c4d" }] };

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	inlineInk.byPath.clear();
	inlineInk.firstWrites.clear();
	inlineInk.pendingPersists.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetForks();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	undoWindow();
});

function disk(files: Record<string, string> = {}): ReplaceDisk {
	const d = new ReplaceDisk();
	d.dirs.add(F);
	d.dirs.add(T);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

const rigOn = (d: ReplaceDisk, opts: RigOptions = {}): Rig => rig(d, F, () => NOW, opts);
const pdfPage = (id: string, names: string[], claims: string[]) => pageText(id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: claims });
const pdfPane = (id: string, names: string[], at: string) => pageOf(id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [at] });
const REPORT = pdfBytes("report");
const OLD_P = "Papers/Report.pdf";
const NEW_P = "Moved/Report.pdf";

async function movedIds(): Promise<{ family: string; rowId: string; src: string }> {
	const family = await pdfIdOf(REPORT);
	const rowId = `${family}-2`;
	return { family, rowId, src: `${T}/${rowId}-5000.json` };
}

async function listRow(r: Rig, path: string): Promise<FoundRow> {
	return rowFor(await runFind(r.disk, FOLDERS, r.look), path);
}

function drop(d: ReplaceDisk, path: string): void {
	d.files.delete(path);
	d.mtimes.delete(path);
}

async function strokesAfterRestart(d: ReplaceDisk, id: string): Promise<string[]> {
	const fresh = new PageStore({ vault: { adapter: d } }, F, () => NOW + 1000);
	const loaded = await fresh.load(id);
	return (loaded?.data.strokes ?? []).map((s) => s.id);
}

describe("Replace: the row's own file", () => {
	it("a live-named row with no note is copied onto the open note; its file is never moved, renamed or rewritten", async () => {
		const mod = await requireReplace();
		const d = disk({ [`${F}/U.json`]: pageText("U", ["u1", "u2"]) });
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M });
		const row = await listRow(r, `${F}/U.json`);
		expect(row, "precondition: the list calls it a live page with no note found").toMatchObject({ where: "none-found", kind: "live", notes: [] });
		const bytes = d.files.get(`${F}/U.json`);
		const mtime = d.mtimes.get(`${F}/U.json`);
		const result = await mod.replaceRow(row, r.host);
		expect(result).toMatchObject({ replaced: true, pageId: "M" });
		expect(d.files.get(`${F}/U.json`), "the live-named file's bytes").toBe(bytes);
		expect(d.mtimes.get(`${F}/U.json`), "the live-named file's time").toBe(mtime);
		expect(d.log.filter((l) => l.includes("/U.json")), "no call touched it").toEqual([]);
		expect(strokesIn(d, `${F}/M.json`)).toEqual(["u1", "u2"]);
	});

	it("a trash copy going back to its own note: the page is written, then the copy is renamed in place with the mark, keeping its stamp", async () => {
		const mod = await requireReplace();
		const src = `${T}/X-5000.json`;
		const d = disk({ [`${F}/X.json`]: pageText("X", []), [src]: pageText("X", ["a", "b"]) });
		const r = rigOn(d, { notes: { X: ["A.md"] } });
		const row = await listRow(r, src);
		const bytes = d.files.get(src);
		const before = [...d.files.keys()];
		const result = await mod.replaceRow(row, r.host);
		expect(result).toMatchObject({ replaced: true, pageId: "X" });
		expect(strokesIn(d, `${F}/X.json`)).toEqual(["a", "b"]);
		expect(d.files.has(src), "the source left its name").toBe(false);
		const kept = result.replaced ? result.kept : null;
		expect(kept && strokesIn(d, kept), "the page it replaced is kept").toEqual([]);
		const marked = added(d, before).filter((p) => p !== kept);
		expect(marked, "one marked file").toHaveLength(1);
		expect(marked[0]?.startsWith(`${T}/X-5000`), `in place, with its stamp: ${marked[0]}`).toBe(true);
		expect(d.files.get(marked[0] ?? ""), "the marked file is the source's bytes").toBe(bytes);
		const wroteAt = d.log.map((l, i) => (l.endsWith(`${F}/X.json`) ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
		const renamedAt = d.log.findIndex((l) => l.startsWith(`rename ${src} -> `));
		expect(renamedAt, "the source is renamed after the page lands").toBeGreaterThan(wroteAt);
		drop(d, `${F}/X.json`);
		expect(await strokesAfterRestart(d, "X"), "the trash restore reads the marked name as no generation").toEqual([]);
	});

	it("a source whose marked name is taken by an earlier put-back takes the first free number; the earlier marked files stay as they were", async () => {
		const mod = await requireReplace();
		const src = `${T}/X-5000.json`;
		const first = `${src}.put-back`;
		const second = `${src}.put-back-2`;
		const d = disk({ [`${F}/X.json`]: pageText("X", []), [src]: pageText("X", ["a", "b"]), [first]: pageText("X", ["e1"]), [second]: pageText("X", ["e2"]) });
		const r = rigOn(d, { notes: { X: ["A.md"] } });
		const earlier = [d.files.get(first), d.files.get(second)];
		const bytes = d.files.get(src);
		expect(await mod.replaceRow(await listRow(r, src), r.host)).toMatchObject({ replaced: true, pageId: "X" });
		expect(strokesIn(d, `${F}/X.json`)).toEqual(["a", "b"]);
		expect(d.files.has(src), "the source left its name").toBe(false);
		expect(d.files.get(`${src}.put-back-3`), "the source, under the first free mark").toBe(bytes);
		expect([d.files.get(first), d.files.get(second)], "the earlier marked files, as they were").toEqual(earlier);
	});

	it("a -external trash copy put back is marked so the load's external fallback skips it too", async () => {
		const mod = await requireReplace();
		const src = `${T}/X-5000-external.json`;
		const d = disk({ [src]: pageText("X", ["e1"]) });
		const r = rigOn(d, { notes: { X: ["A.md"] } });
		const row = await listRow(r, src);
		expect(row, "precondition").toMatchObject({ kind: "trash-external", pageId: "X" });
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: "X" });
		expect(strokesIn(d, `${F}/X.json`)).toEqual(["e1"]);
		expect(d.files.has(src)).toBe(false);
		drop(d, `${F}/X.json`);
		expect(await strokesAfterRestart(d, "X"), "the external fallback reads the marked name as no generation").toEqual([]);
	});

	it("a kept copy beside the page is renamed with the mark in its own folder", async () => {
		const mod = await requireReplace();
		const src = `${F}/X.conflict-1700.json`;
		const d = disk({ [`${F}/X.json`]: pageText("X", []), [src]: pageText("X", ["k1", "k2"]) });
		const r = rigOn(d, { notes: { X: ["A.md"] } });
		const row = await listRow(r, src);
		const bytes = d.files.get(src);
		const before = [...d.files.keys()];
		const result = await mod.replaceRow(row, r.host);
		expect(result).toMatchObject({ replaced: true, pageId: "X" });
		expect(strokesIn(d, `${F}/X.json`)).toEqual(["k1", "k2"]);
		const kept = result.replaced ? result.kept : null;
		const marked = added(d, before).filter((p) => p !== kept);
		expect(marked, "one marked file").toHaveLength(1);
		expect(marked[0]?.startsWith(`${F}/X.conflict-1700`), `in place, with its stamp: ${marked[0]}`).toBe(true);
		expect(d.files.get(marked[0] ?? "")).toBe(bytes);
	});

	it("a page that does not read back as written leaves the source unmarked, and Replace says it did not replace", async () => {
		const mod = await requireReplace();
		const src = `${T}/X-5000.json`;
		const d = disk({ [`${F}/X.json`]: pageText("X", []), [src]: pageText("X", ["a", "b"]) });
		const r = rigOn(d, { notes: { X: ["A.md"] } });
		const row = await listRow(r, src);
		const bytes = d.files.get(src);
		const before = [...d.files.keys()];
		d.afterLand = (p) => {
			if (p === `${F}/X.json` && d.files.get(p)?.includes('"a"')) d.externalWrite(p, pageText("X", ["sync"]));
		};
		const result = await mod.replaceRow(row, r.host);
		expect(result.replaced).toBe(false);
		expect(d.files.get(`${F}/X.json`), "the page was written first: the sync's text landed on it").toContain('"sync"');
		expect(d.files.get(src), "the source is where it was, as it was").toBe(bytes);
		expect(added(d, before).filter((p) => p.startsWith(`${T}/X-5000`)), "no marked file").toEqual([]);
	});

	it("a row put on another note leaves its source as it is, and its own id's newest ink still comes back first", async () => {
		const mod = await requireReplace();
		const d = disk({ [`${T}/N-1000.json`]: pageText("N", ["old"]), [`${T}/N-2000.json`]: pageText("N", ["new1", "new2"]) });
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M });
		const row = await listRow(r, `${T}/N-2000.json`);
		const both = [`${T}/N-1000.json`, `${T}/N-2000.json`].map((p) => [p, d.files.get(p), d.mtimes.get(p)]);
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: "M" });
		expect(strokesIn(d, `${F}/M.json`)).toEqual(["new1", "new2"]);
		expect(both.map(([p]) => [p, d.files.get(p as string), d.mtimes.get(p as string)]), "both sources as they were").toEqual(both);
		expect(await strokesAfterRestart(d, "N"), "N made again opens on its newest, not the older").toEqual(["new1", "new2"]);
	});

	it("a row going back to its own note while that note is open goes through the open note", async () => {
		const mod = await requireReplace();
		const d = disk({ [`${F}/X.json`]: pageText("X", []), [`${T}/X-5000.json`]: pageText("X", ["a", "b"]) });
		const r = rigOn(d, { notes: { X: ["A.md"] }, open: { path: "A.md", pageId: "X" } });
		expect(await mod.replaceRow(await listRow(r, `${T}/X-5000.json`), r.host)).toMatchObject({ replaced: true, pageId: "X" });
		expect(r.calls.filter((c) => c.startsWith("open X ")), "written through the open note").toHaveLength(1);
		expect(strokesIn(d, `${F}/X.json`)).toEqual(["a", "b"]);
	});

	it("a PDF row going back to its own ink file while its PDF is open goes through the PDF's pane, and the pane's next save keeps it", async () => {
		const mod = await requireReplace();
		const id = await pdfIdOf(REPORT);
		const P = "Papers/Report.pdf";
		const d = disk({ [`${F}/${id}.json`]: pdfPage(id, [], [P]), [`${T}/${id}-5000.json`]: pdfPage(id, ["p1", "p2"], [P]) });
		const r = rigOn(d, { pdfs: { [P]: REPORT }, openPdf: { path: P, pageId: id }, paneHolds: pdfPane(id, [], P) });
		expect(await mod.replaceRow(await listRow(r, `${T}/${id}-5000.json`), r.host)).toMatchObject({ replaced: true, pageId: id });
		expect(r.calls.filter((c) => c.startsWith(`pane ${id} `)), "written through the PDF's pane").toHaveLength(1);
		expect(strokesIn(d, `${F}/${id}.json`)).toEqual(["p1", "p2"]);
		await r.paneSave();
		expect(strokesIn(d, `${F}/${id}.json`), "the pane's next save keeps it").toEqual(["p1", "p2"]);
	});
});

describe("Replace on a row with no note", () => {
	it("goes onto the open note under that note's id, through the open note, and is there after a restart", async () => {
		const mod = await requireReplace();
		const d = disk({ [`${T}/Z-5000.json`]: pageText("Z", ["z1", "z2"]) });
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M });
		const row = await listRow(r, `${T}/Z-5000.json`);
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: "M" });
		expect(r.calls.filter((c) => c.startsWith("open ")), "written through the open note").toHaveLength(1);
		expect(idIn(d, `${F}/M.json`), "the page declares the note's id").toBe("M");
		expect(r.asked, "an empty note asks nothing").toEqual([]);
		expect(await strokesAfterRestart(d, "M")).toEqual(["z1", "z2"]);
	});

	it("an open note holding ink, a text box, a picture, an unreadable page or a queued save is refused with the note has-ink line; nothing is asked, copied or changed", async () => {
		const mod = await requireReplace();
		const cases: [string, string, Record<string, "busy" | "wait">?][] = [
			["ink", pageText("M", ["m1"])],
			["a text box", pageText("M", [], { textBoxes: [{ id: "t1", x: 1, y: 1, width: 100, z: 1 }] })],
			["a picture", pageText("M", [], { images: [{ id: "i1", x: 1, y: 50, width: 40, height: 40, z: 2 }] })],
			["an unreadable page", "{ not a page"],
			["a queued save", pageText("M", []), { M: "busy" }],
		];
		for (const [what, bytes, pending] of cases) {
			const d = disk({ [`${F}/M.json`]: bytes, [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
			const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M, pending });
			const row = await listRow(r, `${T}/Z-5000.json`);
			expect(await replaceWritesNothing(mod, row, r), what).toEqual({ replaced: false, reason: NOTE_HAS_INK });
			expect(r.asked, what).toEqual([]);
			expect(d.files.get(`${F}/M.json`), `${what}: target bytes unchanged`).toBe(bytes);
		}
	});

	it("with no note open it is refused and writes nothing", async () => {
		const mod = await requireReplace();
		const d = disk({ [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const r = rigOn(d, { open: null });
		await replaceWritesNothing(mod, await listRow(r, `${T}/Z-5000.json`), r);
	});
});

describe("Replace keeps surfaces apart", () => {
	it("slides ink with no note, and PDF ink whose PDF is not found, do not go onto the open note's page", async () => {
		const mod = await requireReplace();
		const sid = slidesSidecarId("S");
		const goneId = await pdfIdOf(pdfBytes("gone"));
		const d = disk({ [`${T}/${sid}-5000.json`]: pageText(sid, ["s1"], SLIDES), [`${T}/${goneId}-5000.json`]: pdfPage(goneId, ["p1"], ["Gone.pdf"]) });
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M });
		const slides = await listRow(r, `${T}/${sid}-5000.json`);
		expect(slides, "precondition").toMatchObject({ presentation: true, notes: [] });
		await replaceWritesNothing(mod, slides, r);
		const pdf = await listRow(r, `${T}/${goneId}-5000.json`);
		expect(pdf, "precondition").toMatchObject({ pdf: true, notes: [] });
		await replaceWritesNothing(mod, pdf, r);
	});

	it("a slides page an open presentation holds is refused; with no deck open the row goes back to its own slides page", async () => {
		const mod = await requireReplace();
		const sid = slidesSidecarId("S");
		const decks = new Set([sid]);
		const d = disk({ [`${T}/${sid}-5000.json`]: pageText(sid, ["s1", "s2"], SLIDES) });
		const r = rigOn(d, { notes: { S: ["Deck.md"] }, decks });
		const row = await listRow(r, `${T}/${sid}-5000.json`);
		await replaceWritesNothing(mod, row, r);
		decks.clear();
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: sid });
		expect(strokesIn(d, `${F}/${sid}.json`)).toEqual(["s1", "s2"]);
	});

	it("a row with no note is not put on a note whose pane shows its presentation, and slides ink with no note is refused with its words; with the page shown the row goes on it", async () => {
		const mod = await requireReplace();
		const sid = slidesSidecarId("S");
		const files = { [`${T}/Z-5000.json`]: pageText("Z", ["z1"]), [`${T}/${sid}-5000.json`]: pageText(sid, ["s1"], SLIDES) };
		const shown = rigOn(disk(files), { notes: { M: ["M.md"] }, open: { ...OPEN_M, presentation: true } });
		await replaceWritesNothing(mod, await listRow(shown, `${T}/Z-5000.json`), shown);
		const slides = rigOn(disk(files), { notes: { M: ["M.md"] }, open: OPEN_M });
		expect(await replaceWritesNothing(mod, await listRow(slides, `${T}/${sid}-5000.json`), slides)).toEqual({ replaced: false, reason: mod.REPLACE_WORDS.slidesNoNote });
		const d = disk(files);
		const page = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M });
		expect(await mod.replaceRow(await listRow(page, `${T}/Z-5000.json`), page.host), "control: the note's page shown").toMatchObject({ replaced: true, pageId: "M" });
		expect(strokesIn(d, `${F}/M.json`)).toEqual(["z1"]);
	});
});

describe("Replace on PDF ink whose PDF is not at any path it claims", () => {
	it("the family's PDF open and blank: the ink goes on it under the pane's id, through the pane, with no question, and is there after a restart", async () => {
		const mod = await requireReplace();
		const { family, rowId, src } = await movedIds();
		const d = disk({ [src]: pdfPage(rowId, ["p1", "p2"], [OLD_P]) });
		const r = rigOn(d, { pdfs: { [NEW_P]: REPORT }, openPdf: { path: NEW_P, pageId: family }, paneHolds: pdfPane(family, [], NEW_P) });
		const row = await listRow(r, src);
		expect(row, "precondition: PDF ink with no PDF at its claimed path").toMatchObject({ pdf: true, pageId: rowId, notes: [], pdfPaths: [OLD_P], olderPdfVersion: false, canPutBack: true });
		const bytes = d.files.get(src);
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: family });
		expect(r.asked, "a blank PDF asks nothing").toEqual([]);
		expect(r.calls.filter((c) => c.startsWith(`pane ${family} `)), "written through the PDF's pane").toHaveLength(1);
		expect(idIn(d, `${F}/${family}.json`), "the page declares the pane's id").toBe(family);
		expect(strokesIn(d, `${F}/${family}.json`)).toEqual(["p1", "p2"]);
		expect(pageIn(d, `${F}/${family}.json`).pdfPaths, "it claims the open PDF").toContain(NEW_P);
		expect(d.files.has(`${F}/${rowId}.json`), "nothing under the row's own id").toBe(false);
		expect(d.files.get(src), "a source put on another id is left as it is").toBe(bytes);
		await r.paneSave();
		expect(strokesIn(d, `${F}/${family}.json`), "the pane's next save keeps it").toEqual(["p1", "p2"]);
		expect(await strokesAfterRestart(d, family)).toEqual(["p1", "p2"]);
	});

	it("the family's PDF open with ink, a text box, a picture, an unreadable page or a queued save is refused with the PDF has-ink line; nothing is asked, copied or changed", async () => {
		const mod = await requireReplace();
		const { family, rowId, src } = await movedIds();
		const cases: [string, string, PageData, Record<string, "busy" | "wait">?][] = [
			["ink", pdfPage(family, ["q1", "q2", "q3"], [NEW_P]), pdfPane(family, ["q1", "q2", "q3"], NEW_P)],
			["a text box", pageText(family, [], { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [NEW_P], textBoxes: [{ id: "t1", x: 1, y: 1, width: 100, z: 1 }] }), pdfPane(family, [], NEW_P)],
			["a picture", pageText(family, [], { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [NEW_P], images: [{ id: "i1", x: 1, y: 50, width: 40, height: 40, z: 2 }] }), pdfPane(family, [], NEW_P)],
			["an unreadable page", "{ not a page", pdfPane(family, [], NEW_P)],
			["a queued save", pdfPage(family, [], [NEW_P]), pdfPane(family, [], NEW_P), { [family]: "busy" }],
		];
		for (const [what, bytes, paneHolds, pending] of cases) {
			const d = disk({ [src]: pdfPage(rowId, ["p1", "p2"], [OLD_P]), [`${F}/${family}.json`]: bytes });
			const r = rigOn(d, { pdfs: { [NEW_P]: REPORT }, openPdf: { path: NEW_P, pageId: family }, paneHolds, pending });
			const row = await listRow(r, src);
			expect(await replaceWritesNothing(mod, row, r), what).toEqual({ replaced: false, reason: PDF_HAS_INK });
			expect(r.asked, what).toEqual([]);
			expect(r.calls.filter((c) => c.startsWith("pane ")), `${what}: the pane is not handed the ink`).toEqual([]);
			expect(d.files.get(`${F}/${family}.json`), `${what}: target bytes unchanged`).toBe(bytes);
		}
	});

	it("a PDF of another family open is refused with the not-where-it-was words; nothing is asked or written", async () => {
		const mod = await requireReplace();
		const { rowId, src } = await movedIds();
		const otherBytes = pdfBytes("another report");
		const other = await pdfIdOf(otherBytes);
		const d = disk({ [src]: pdfPage(rowId, ["p1"], [OLD_P]) });
		const r = rigOn(d, { pdfs: { [NEW_P]: REPORT, "Other.pdf": otherBytes }, openPdf: { path: "Other.pdf", pageId: other }, paneHolds: pdfPane(other, [], "Other.pdf") });
		const row = await listRow(r, src);
		expect(await replaceWritesNothing(mod, row, r)).toEqual({ replaced: false, reason: mod.REPLACE_WORDS.pdfGone });
		expect(r.asked).toEqual([]);
		expect(r.calls.filter((c) => c.startsWith("pane ")), "the pane is not handed the ink").toEqual([]);
	});

	it("no PDF open is refused with the not-where-it-was words, also when the family's PDF is in the vault at another path", async () => {
		const mod = await requireReplace();
		const { rowId, src } = await movedIds();
		const d = disk({ [src]: pdfPage(rowId, ["p1"], [OLD_P]) });
		const r = rigOn(d, { pdfs: { [NEW_P]: REPORT }, openPdf: null });
		expect(await replaceWritesNothing(mod, await listRow(r, src), r)).toEqual({ replaced: false, reason: mod.REPLACE_WORDS.pdfGone });
		expect(r.asked).toEqual([]);
	});

	it("the family's PDF open with its pane still opening or on an early blank is refused, not with the not-where-it-was words; once settled the ink goes on it", async () => {
		const mod = await requireReplace();
		const { family, rowId, src } = await movedIds();
		const unsettledPdfs = new Set([NEW_P]);
		const d = disk({ [src]: pdfPage(rowId, ["p1", "p2"], [OLD_P]) });
		const r = rigOn(d, { pdfs: { [NEW_P]: REPORT }, openPdf: { path: NEW_P, pageId: family }, paneHolds: pdfPane(family, [], NEW_P), unsettledPdfs });
		const row = await listRow(r, src);
		const refused = await replaceWritesNothing(mod, row, r);
		expect(refused.replaced ? null : refused.reason, "the PDF is open, so that line's step would not be true").not.toBe(mod.REPLACE_WORDS.pdfGone);
		expect(r.calls.filter((c) => c.startsWith("pane ")), "the pane is not handed the ink").toEqual([]);
		unsettledPdfs.clear();
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: family });
		expect(strokesIn(d, `${F}/${family}.json`)).toEqual(["p1", "p2"]);
	});

	it("live-named PDF ink whose PDF moved or was deleted goes on the open PDF of its family; its own file is never moved, renamed or rewritten", async () => {
		const mod = await requireReplace();
		const family = await pdfIdOf(REPORT);
		const rowId = `${family}-2`;
		const src = `${F}/${rowId}.json`;
		const d = disk({ [src]: pdfPage(rowId, ["p1", "p2"], [OLD_P]), [`${F}/${family}.json`]: pdfPage(family, [], [NEW_P]) });
		const r = rigOn(d, { pdfs: { [NEW_P]: REPORT }, openPdf: { path: NEW_P, pageId: family }, paneHolds: pdfPane(family, [], NEW_P) });
		const row = await listRow(r, src);
		expect(row, "precondition: the live-named row the list says moved or deleted").toMatchObject({ where: "none-found", kind: "live", pdf: true, pdfGone: true, pageId: rowId, pdfPaths: [OLD_P], canPutBack: true });
		const bytes = d.files.get(src);
		const mtime = d.mtimes.get(src);
		const result = await mod.replaceRow(row, r.host);
		expect(result).toMatchObject({ replaced: true, pageId: family });
		expect(r.asked).toEqual([]);
		expect(r.calls.filter((c) => c.startsWith(`pane ${family} `)), "written through the PDF's pane").toHaveLength(1);
		expect(strokesIn(d, `${F}/${family}.json`)).toEqual(["p1", "p2"]);
		expect(d.files.get(src), "the live-named file's bytes").toBe(bytes);
		expect(d.mtimes.get(src), "the live-named file's time").toBe(mtime);
		expect(d.log.filter((l) => l.includes(src)), "no call touched it").toEqual([]);
		await r.paneSave();
		expect(d.files.get(src), "the pane's next save leaves it too").toBe(bytes);
	});
});

describe("Replace refuses and writes nothing", () => {
	it("a source or target held by a wait, or a wait that starts while the question is open, is refused with the moving words", async () => {
		const mod = await requireReplace();
		const files = { [`${F}/M.json`]: pageText("M", []), [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) };
		for (const id of ["Z", "M"]) {
			const pending: Record<string, "busy" | "wait"> = {};
			const r = rigOn(disk(files), { notes: { M: ["M.md"] }, open: OPEN_M, pending });
			const row = await listRow(r, `${T}/Z-5000.json`);
			pending[id] = "wait";
			expect(await replaceWritesNothing(mod, row, r), `a wait on ${id}`).toEqual({ replaced: false, reason: MOVING });
		}
		const pending: Record<string, "busy" | "wait"> = {};
		const answer = async () => {
			pending.M = "wait";
			return true;
		};
		const r = rigOn(disk({ [`${F}/M.json`]: pageText("M", []), [`${T}/Z-5000-wipe.json`]: pageText("Z", ["z1"]) }), { notes: { M: ["M.md"] }, open: OPEN_M, pending, answer });
		const row = await listRow(r, `${T}/Z-5000-wipe.json`);
		expect(await replaceWritesNothing(mod, row, r), "a wait begun at the question").toEqual({ replaced: false, reason: MOVING });
	});

	it("a wait on the target that starts while the copy is made is refused with the moving words: nothing is handed over, the page is as it was, and the copy stays", async () => {
		const mod = await requireReplace();
		const cases: [string, string, Record<string, string>, string, RigOptions][] = [
			["its own note", "X", { [`${T}/X-5000.json`]: pageText("X", ["a", "b"]) }, `${T}/X-5000.json`, { notes: { X: ["A.md"] } }],
			["the open note", "M", { [`${T}/Z-5000.json`]: pageText("Z", ["a", "b"]) }, `${T}/Z-5000.json`, { notes: { M: ["M.md"] }, open: OPEN_M }],
		];
		for (const [name, id, files, src, opts] of cases) {
			const page = `${F}/${id}.json`;
			const pending: Record<string, "busy" | "wait"> = {};
			const d = disk({ [page]: pageText(id, []), ...files });
			const r = rigOn(d, { ...opts, pending });
			const row = await listRow(r, src);
			const pageBytes = d.files.get(page);
			const srcBytes = d.files.get(src);
			const before = [...d.files.keys()];
			d.afterLand = (p) => {
				if (p !== page) pending[id] = "wait";
			};
			expect(await mod.replaceRow(row, r.host), name).toEqual({ replaced: false, reason: MOVING });
			expect(r.calls.filter((c) => c.startsWith("open ")), `${name}: nothing is handed over`).toEqual([]);
			expect(d.files.get(page), `${name}: the page's bytes, as they were`).toBe(pageBytes);
			expect(d.files.get(src), `${name}: the source, as it was`).toBe(srcBytes);
			const copies = added(d, before);
			expect(copies, `${name}: one copy, kept`).toHaveLength(1);
			expect(strokesIn(d, copies[0] ?? ""), `${name}: the copy holds the page`).toEqual([]);
		}
	});

	it("before the census is ready it is refused with the loading words", async () => {
		const mod = await requireReplace();
		const r = rigOn(disk({ [`${F}/X.json`]: pageText("X", ["c"]), [`${T}/X-5000.json`]: pageText("X", ["a"]) }), { notes: { X: ["A.md"] } });
		const row = await listRow(r, `${T}/X-5000.json`);
		r.look.censusReady = false;
		expect(await replaceWritesNothing(mod, row, r)).toEqual({ replaced: false, reason: LOADING });
	});

	it("a file that changed or went after the list read it is refused with his words, also when it changes while the question is open", async () => {
		const mod = await requireReplace();
		const files = { [`${F}/X.json`]: pageText("X", ["c"]), [`${T}/X-5000.json`]: pageText("X", ["a", "b"]), [`${F}/U.json`]: pageText("U", ["u1"]) };
		const changes: [string, string, (d: ReplaceDisk) => void][] = [
			["a trash copy rewritten with the same counts", `${T}/X-5000.json`, (d) => d.externalWrite(`${T}/X-5000.json`, pageText("X", ["a2", "b2"]))],
			["a trash copy gone", `${T}/X-5000.json`, (d) => drop(d, `${T}/X-5000.json`)],
			["a live-named file rewritten", `${F}/U.json`, (d) => d.externalWrite(`${F}/U.json`, pageText("U", ["u2"]))],
		];
		for (const [what, path, change] of changes) {
			const d = disk(files);
			const r = rigOn(d, { notes: { X: ["A.md"], M: ["M.md"] }, open: OPEN_M });
			const row = await listRow(r, path);
			change(d);
			expect(await replaceWritesNothing(mod, row, r), what).toEqual({ replaced: false, reason: CHANGED });
		}
		const d = disk({ [`${F}/M.json`]: pageText("M", []), [`${T}/Z-5000-wipe.json`]: pageText("Z", ["z1"]) });
		const answer = async () => {
			d.externalWrite(`${T}/Z-5000-wipe.json`, pageText("Z", ["z9"]));
			return true;
		};
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M, answer });
		const row = await listRow(r, `${T}/Z-5000-wipe.json`);
		const logAt = d.log.length;
		const page = d.files.get(`${F}/M.json`);
		expect(await r.host.adapter.read(`${T}/Z-5000-wipe.json`), "precondition: the row's file as listed").toContain('"z1"');
		expect(await mod.replaceRow(row, r.host), "changed while asked").toEqual({ replaced: false, reason: CHANGED });
		expect(d.log.slice(logAt), "nothing written").toEqual([]);
		expect(d.files.get(`${F}/M.json`)).toBe(page);
	});

	it("an id two notes carry is refused: listed so, carried by a second note by the click, or under a duplicate lock", async () => {
		const mod = await requireReplace();
		const files = { [`${F}/X.json`]: pageText("X", ["c"]), [`${T}/X-5000.json`]: pageText("X", ["a"]) };
		const two = rigOn(disk(files), { notes: { X: ["One.md", "Two.md"] } });
		await replaceWritesNothing(mod, await listRow(two, `${T}/X-5000.json`), two);
		const notes: Record<string, string[]> = { X: ["One.md"] };
		const late = rigOn(disk(files), { notes });
		const row = await listRow(late, `${T}/X-5000.json`);
		notes.X = ["One.md", "Two.md"];
		await replaceWritesNothing(mod, row, late);
		const locked = rigOn(disk(files), { notes: { X: ["One.md"] }, duplicateLocked: new Set(["X"]) });
		await replaceWritesNothing(mod, await listRow(locked, `${T}/X-5000.json`), locked);
	});

	it("rows with no button are refused if reached: damaged, tmp and flush files, and an unreadable trash copy", async () => {
		const mod = await requireReplace();
		const noButton = [`${F}/X.damaged-1700.json`, `${F}/X.json.tmp`, `${F}/X.json.flush`, `${T}/X-5000.json`];
		const d = disk({
			[`${F}/X.json`]: pageText("X", ["c"]),
			[`${F}/X.damaged-1700.json`]: "{ damaged",
			[`${F}/X.json.tmp`]: pageText("X", ["t"]),
			[`${F}/X.json.flush`]: pageText("X", ["f"]),
			[`${T}/X-5000.json`]: "{ damaged",
		});
		const r = rigOn(d, { notes: { X: ["A.md"] } });
		for (const path of noButton) await replaceWritesNothing(mod, await listRow(r, path), r);
	});

	it("ink of an older PDF version is refused, as listed and when the PDF changes after the list", async () => {
		const mod = await requireReplace();
		const v1 = pdfBytes("report v1");
		const v2 = pdfBytes("report v2");
		const id = await pdfIdOf(v1);
		const P = "Papers/Report.pdf";
		const pdfs: Record<string, Uint8Array> = { [P]: v2 };
		const older = rigOn(disk({ [`${F}/${id}.json`]: pdfPage(id, ["a"], [P]) }), { pdfs });
		const row = await listRow(older, `${F}/${id}.json`);
		expect(row, "precondition").toMatchObject({ olderPdfVersion: true });
		await replaceWritesNothing(mod, row, older);
		const now: Record<string, Uint8Array> = { [P]: v1 };
		const late = rigOn(disk({ [`${T}/${id}-5000.json`]: pdfPage(id, ["a"], [P]) }), { pdfs: now });
		const same = await listRow(late, `${T}/${id}-5000.json`);
		expect(same, "precondition").toMatchObject({ pdf: true, olderPdfVersion: false });
		now[P] = v2;
		await replaceWritesNothing(mod, same, late);
	});

	it("a PDF row is refused while a pane on its PDF is opening or on an early blank; once settled it goes back to its ink file", async () => {
		const mod = await requireReplace();
		const v1 = pdfBytes("report v1");
		const id = await pdfIdOf(v1);
		const P = "Papers/Report.pdf";
		const unsettledPdfs = new Set([P]);
		const d = disk({ [`${T}/${id}-5000.json`]: pdfPage(id, ["p1", "p2"], [P]) });
		const r = rigOn(d, { pdfs: { [P]: v1 }, unsettledPdfs });
		const row = await listRow(r, `${T}/${id}-5000.json`);
		await replaceWritesNothing(mod, row, r);
		unsettledPdfs.clear();
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: id });
		expect(strokesIn(d, `${F}/${id}.json`)).toEqual(["p1", "p2"]);
		expect(pageIn(d, `${F}/${id}.json`).pdfPaths, "it claims its PDF").toContain(P);
	});
});

describe("Replace ends live gestures first", () => {
	it("an erase drag held at the click ends before the copy: the kept copy holds what was on screen, and a save that lands as it ends again stops the Replace", async () => {
		const mod = await requireReplace();
		const d = disk({ [`${F}/M.json`]: pageText("M", []), [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		let store: PageStore | null = null;
		const onEndGestures = async (id: string) => {
			if (id === "M") await store?.saveNow("M", pageOf("M", [], { noteCanvas: true }));
		};
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M, onEndGestures });
		store = r.store;
		const row = await listRow(r, `${T}/Z-5000.json`);
		const logAt = d.log.length;
		const result = await mod.replaceRow(row, r.host);
		expect(result).toEqual({ replaced: false, reason: mod.REPLACE_WORDS.noteHasInk });
		const ends = r.calls.filter((c) => c.startsWith("end M "));
		expect(ends[0], "ended on the note before any write").toBe(`end M @${logAt}`);
		expect(ends.length, `ended again once the copy is made, and no more: ${ends.join(", ")}`).toBe(2);
		expect(Number(ends[1]?.split("@")[1]) > logAt, "the second end comes after the copy").toBe(true);
		const kept = [...d.files.keys()].filter((p) => p.endsWith("-restore.json"));
		expect(kept, "one spare copy").toHaveLength(1);
		expect((JSON.parse(d.files.get(kept[0] ?? "") ?? "{}") as { noteCanvas?: boolean }).noteCanvas, "the copy holds what was on screen").toBe(true);
		expect(strokesIn(d, `${F}/M.json`)).toEqual([]);
		expect((JSON.parse(d.files.get(`${F}/M.json`) ?? "{}") as { noteCanvas?: boolean }).noteCanvas, "the note holds what was on screen").toBe(true);
		expect(strokesIn(d, `${T}/Z-5000.json`), "the ink to put back is still there").toEqual(["z1"]);
	});

	it("on the PDF route an erase drag held at the click ends on the family's id before the pane is handed the ink: the kept copy holds what was on screen", async () => {
		const mod = await requireReplace();
		const { family, rowId, src } = await movedIds();
		const d = disk({ [src]: pdfPage(rowId, ["p1", "p2"], [OLD_P]), [`${F}/${family}.json`]: pdfPage(family, [], [OLD_P]) });
		let store: PageStore | null = null;
		const onEndGestures = async (id: string) => {
			if (id === family) await store?.saveNow(family, pdfPane(family, [], NEW_P));
		};
		const r = rigOn(d, { pdfs: { [NEW_P]: REPORT }, openPdf: { path: NEW_P, pageId: family }, paneHolds: pdfPane(family, [], OLD_P), onEndGestures });
		store = r.store;
		const row = await listRow(r, src);
		const logAt = d.log.length;
		const result = await mod.replaceRow(row, r.host);
		expect(result).toMatchObject({ replaced: true, pageId: family });
		const ends = r.calls.filter((c) => c.startsWith("end "));
		expect(ends[0], "ended on the family's id before any write").toBe(`end ${family} @${logAt}`);
		expect(ends, `ended again on the family's id once the copy is made, and no more: ${ends.join(", ")}`).toHaveLength(2);
		expect(ends[1]?.startsWith(`end ${family} @`) && Number(ends[1].split("@")[1]) > logAt, "the second end comes after the copy").toBe(true);
		const lastEnd = r.calls.map((c) => c.startsWith("end ")).lastIndexOf(true);
		const paneAt = r.calls.findIndex((c) => c.startsWith(`pane ${family} `));
		expect(lastEnd >= 0 && paneAt > lastEnd, `both ends before the pane is handed the ink: ${r.calls.join(", ")}`).toBe(true);
		const kept = result.replaced ? result.kept : null;
		expect(kept && pageIn(d, kept).pdfPaths, "the copy holds what was on screen").toEqual([NEW_P]);
		expect(strokesIn(d, `${F}/${family}.json`)).toEqual(["p1", "p2"]);
	});
});

describe("which rows ask before Replace", () => {
	it("a -wipe row asks his line only when ink in its copy is gone from its page; Replace's own copy of the empty page is no -wipe copy and no row; a plain trash row asks nothing", async () => {
		const mod = await requireReplace();
		const d = disk({ [`${F}/X.json`]: pageText("X", ["x1"]), [`${F}/Y.json`]: pageText("Y", []), [`${T}/Y-5000.json`]: pageText("Y", ["y1", "y2"]) });
		let yes = false;
		const r = rigOn(d, { notes: { X: ["A.md"], Y: ["B.md"] }, answer: async () => yes });
		const madeByCopy = await r.store.preserve("X");
		expect(madeByCopy, "precondition: the copy Delete all and the conflicts window make").toMatch(/-wipe\.json$/);
		d.externalWrite(`${F}/X.json`, pageText("X", []));
		const wipe = await listRow(r, madeByCopy ?? "");
		await replaceWritesNothing(mod, wipe, r);
		expect(r.asked).toEqual([askTo(wipe, "A")]);
		yes = true;
		const back = await mod.replaceRow(wipe, r.host);
		expect(back).toMatchObject({ replaced: true, pageId: "X" });
		expect(strokesIn(d, `${F}/X.json`)).toEqual(["x1"]);
		const madeByReplace = back.replaced ? back.kept : null;
		expect(madeByReplace, "Replace kept the page it replaced, not named as a Delete all copy").toMatch(/-restore\.json$/);
		d.externalWrite(`${F}/X.json`, pageText("X", []));
		yes = false;
		expect(listed(await runFind(d, FOLDERS, r.look)), "the empty page Replace kept is no row").not.toContain(madeByReplace);
		expect(await mod.replaceRow(await listRow(r, `${T}/Y-5000.json`), r.host), "the plain row, with every answer no").toMatchObject({ replaced: true, pageId: "Y" });
		expect(r.asked, "the plain row asked nothing").toEqual([askTo(wipe, "A"), askTo(wipe, "A")]);
		expect(strokesIn(d, `${F}/Y.json`)).toEqual(["y1", "y2"]);
	});

	it("after Replace the marked source is no row, nor is the empty page it replaced", async () => {
		const mod = await requireReplace();
		const trash = `${T}/X-5000.json`;
		const kept = `${F}/X.conflict-1700.json`;
		const d = disk({ [`${F}/X.json`]: pageText("X", []), [trash]: pageText("X", ["a"]), [kept]: pageText("X", ["k"]) });
		const r = rigOn(d, { notes: { X: ["A.md"] } });
		const first = await mod.replaceRow(await listRow(r, trash), r.host);
		d.externalWrite(`${F}/X.json`, pageText("X", []));
		const second = await mod.replaceRow(await listRow(r, kept), r.host);
		const copies = [first, second].map((res) => (res.replaced ? res.kept : null));
		expect(copies.every((p) => p !== null), "both replaced and kept a copy").toBe(true);
		expect(listed(await runFind(d, FOLDERS, r.look)), "no row: the two pages it replaced held nothing").toEqual([]);
	});
});

describe("Replace and an ink folder change", () => {
	it("a folder change after Replace takes the marked trash copy with the trash and leaves the marked kept copy in the old folder as it was; neither is a row or loads", async () => {
		const mod = await requireReplace();
		const to = "handwriting";
		const trash = `${T}/X-5000.json`;
		const keptSrc = `${F}/X.conflict-1700.json`;
		const d = disk({ [`${F}/X.json`]: pageText("X", []), [trash]: pageText("X", ["a"]), [keptSrc]: pageText("X", ["k1", "k2"]) });
		const r = rigOn(d, { notes: { X: ["A.md"] } });
		const bytes = { trash: d.files.get(trash), kept: d.files.get(keptSrc) };
		const before = [...d.files.keys()];
		const first = await mod.replaceRow(await listRow(r, trash), r.host);
		d.externalWrite(`${F}/X.json`, pageText("X", []));
		const second = await mod.replaceRow(await listRow(r, keptSrc), r.host);
		const copies = [first, second].map((res) => (res.replaced ? res.kept : null));
		expect(copies.every((p) => p !== null), "both replaced and kept a copy").toBe(true);
		const marked = added(d, before).filter((p) => !copies.includes(p));
		expect(marked, "two marked files").toHaveLength(2);
		const markedTrash = marked.find((p) => p.startsWith(trash)) ?? "";
		const markedKept = marked.find((p) => p.startsWith(keptSrc)) ?? "";
		for (const [src, m] of [[trash, markedTrash], [keptSrc, markedKept]] as const) {
			expect(m.length > src.length && !/\.(json|tmp|flush)$/.test(m), `${src} keeps its whole name, the mark after .json: ${m}`).toBe(true);
		}
		await migrateInkFolder(d, F, to);
		expect(d.files.get(`${to}/trash/${baseName(markedTrash)}`), "the marked trash copy went with the trash, the source's bytes").toBe(bytes.trash);
		expect([...d.files.keys()].filter((p) => p.startsWith(`${F}/`)), "the old folder holds only the marked kept copy: the named limit").toEqual([markedKept]);
		expect(d.files.get(markedKept), "left as it was").toBe(bytes.kept);
		expect(strokesIn(d, `${to}/X.json`), "the page as put back moved").toEqual(["k1", "k2"]);
		const moved = copies.map((p) => `${to}/${(p ?? "").slice(F.length + 1)}`);
		for (const p of moved) expect(d.files.has(p), `the page it replaced moved with the trash: ${p}`).toBe(true);
		expect(listed(await runFind(d, FOLDERS, r.look)), "no row: the two pages it replaced held nothing").toEqual([]);
		drop(d, `${to}/X.json`);
		const fresh = new PageStore({ vault: { adapter: d } }, to, () => NOW + 1000);
		expect(((await fresh.load("X"))?.data.strokes ?? []).map((s) => s.id), "neither marked file loads as the page, from either folder").toEqual([]);
	});
});

const NOTE_NOT_FOUND = "No note is open currently.";
const PRESENTATION_OPEN = "A presentation is open. Close the presentation and try again.";
const PDF_OPENING = "The PDF is still opening. Try again in a few seconds.";
const NOT_FINISHED = "Restore did not finish. Close and re-open the list to try again.";

describe("a Replace that writes nothing says why, unless the answer was no", () => {
	it("a row with no note, with no note open or an open pane whose page is a PDF's or slides', says the note was not found", async () => {
		const mod = await requireReplace();
		const files = { [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) };
		const panes: [string, { path: string; pageId: string } | null][] = [
			["no note open", null],
			["a PDF's page", { path: "M.md", pageId: await pdfIdOf(pdfBytes("open")) }],
			["a slides page", { path: "M.md", pageId: slidesSidecarId("M") }],
		];
		for (const [what, open] of panes) {
			const r = rigOn(disk(files), { open });
			expect(await replaceWritesNothing(mod, await listRow(r, `${T}/Z-5000.json`), r), what).toEqual({ replaced: false, reason: NOTE_NOT_FOUND });
			expect(r.asked, what).toEqual([]);
		}
	});

	it("a row with no note onto a note whose pane shows its presentation, and a slides page an open presentation holds, say to close the presentation", async () => {
		const mod = await requireReplace();
		const sid = slidesSidecarId("S");
		const shown = rigOn(disk({ [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) }), { notes: { M: ["M.md"] }, open: { ...OPEN_M, presentation: true } });
		expect(await replaceWritesNothing(mod, await listRow(shown, `${T}/Z-5000.json`), shown), "the note's presentation shown").toEqual({ replaced: false, reason: PRESENTATION_OPEN });
		const held = rigOn(disk({ [`${T}/${sid}-5000.json`]: pageText(sid, ["s1"], SLIDES) }), { notes: { S: ["Deck.md"] }, decks: new Set([sid]) });
		expect(await replaceWritesNothing(mod, await listRow(held, `${T}/${sid}-5000.json`), held), "the slides page held").toEqual({ replaced: false, reason: PRESENTATION_OPEN });
	});

	it("a PDF whose pane is still opening says so, going back to its own ink file and going onto the open PDF of its family", async () => {
		const mod = await requireReplace();
		const v1 = pdfBytes("report v1");
		const id = await pdfIdOf(v1);
		const P = "Papers/Report.pdf";
		const own = rigOn(disk({ [`${T}/${id}-5000.json`]: pdfPage(id, ["p1"], [P]) }), { pdfs: { [P]: v1 }, unsettledPdfs: new Set([P]) });
		expect(await replaceWritesNothing(mod, await listRow(own, `${T}/${id}-5000.json`), own), "its own ink file").toEqual({ replaced: false, reason: PDF_OPENING });
		const { family, rowId, src } = await movedIds();
		const onto = rigOn(disk({ [src]: pdfPage(rowId, ["p1"], [OLD_P]) }), {
			pdfs: { [NEW_P]: REPORT },
			openPdf: { path: NEW_P, pageId: family },
			paneHolds: pdfPane(family, [], NEW_P),
			unsettledPdfs: new Set([NEW_P]),
		});
		expect(await replaceWritesNothing(mod, await listRow(onto, src), onto), "the open PDF of its family").toEqual({ replaced: false, reason: PDF_OPENING });
	});

	it("a write that does not go through says Restore did not finish and writes nothing; the next press replaces", async () => {
		const mod = await requireReplace();
		const d = disk({ [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M });
		const row = await listRow(r, `${T}/Z-5000.json`);
		vi.spyOn(r.store, "load").mockRejectedValueOnce(new Error("the page could not be read"));
		expect(await replaceWritesNothing(mod, row, r)).toEqual({ replaced: false, reason: NOT_FINISHED });
		expect(await mod.replaceRow(row, r.host), "control: the next press").toMatchObject({ replaced: true, pageId: "M" });
		expect(strokesIn(d, `${F}/M.json`)).toEqual(["z1"]);
	});
});

describe("a removed row onto another page asks his question when empty", () => {
	it("a -wipe row with no note onto an empty open note asks his line; no writes nothing and yes replaces", async () => {
		const mod = await requireReplace();
		const wipe = `${T}/Z-5000-wipe.json`;
		const d = disk({ [wipe]: pageText("Z", ["z1"]) });
		let yes = false;
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M, answer: async () => yes });
		const row = await listRow(r, wipe);
		expect(row, "precondition: a removed row with no note").toMatchObject({ kind: "trash-wipe", pageId: "Z", notes: [], canPutBack: true });
		expect(await replaceWritesNothing(mod, row, r), "no").toEqual({ replaced: false, reason: null });
		expect(r.asked).toEqual([askTo(row, "M")]);
		yes = true;
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: "M" });
		expect(r.asked).toEqual([askTo(row, "M"), askTo(row, "M")]);
		expect(strokesIn(d, `${F}/M.json`)).toEqual(["z1"]);
	});

	it("a -wipe PDF row whose PDF moved onto a blank open PDF of its family asks his line; no writes nothing and yes replaces", async () => {
		const mod = await requireReplace();
		const { family, rowId } = await movedIds();
		const wipe = `${T}/${rowId}-5000-wipe.json`;
		const d = disk({ [wipe]: pdfPage(rowId, ["p1", "p2"], [OLD_P]) });
		let yes = false;
		const r = rigOn(d, {
			pdfs: { [NEW_P]: REPORT },
			openPdf: { path: NEW_P, pageId: family },
			paneHolds: pdfPane(family, [], NEW_P),
			answer: async () => yes,
		});
		const row = await listRow(r, wipe);
		expect(row, "precondition: a removed PDF row with no PDF at its claimed path").toMatchObject({ kind: "trash-wipe", pdf: true, pageId: rowId, pdfPaths: [OLD_P], canPutBack: true });
		expect(await replaceWritesNothing(mod, row, r), "no").toEqual({ replaced: false, reason: null });
		expect(r.asked).toEqual([askTo(row, "Report.pdf")]);
		yes = true;
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: family });
		expect(r.asked).toEqual([askTo(row, "Report.pdf"), askTo(row, "Report.pdf")]);
		expect(strokesIn(d, `${F}/${family}.json`)).toEqual(["p1", "p2"]);
	});
});

describe("what changes while the question is open", () => {
	it("an open note that gains ink while his line is up is refused with the has-ink line after the yes; the note's ink is not replaced", async () => {
		const mod = await requireReplace();
		const wipe = `${T}/Z-5000-wipe.json`;
		const d = disk({ [wipe]: pageText("Z", ["z1", "z2"]) });
		const r = rigOn(d, {
			notes: { M: ["M.md"] },
			open: OPEN_M,
			answer: async () => {
				d.externalWrite(`${F}/M.json`, pageText("M", ["m1", "m2", "m3"]));
				return true;
			},
		});
		const row = await listRow(r, wipe);
		const logAt = d.log.length;
		expect(await mod.replaceRow(row, r.host)).toEqual({ replaced: false, reason: NOTE_HAS_INK });
		expect(r.asked, "his line, then nothing more").toEqual([askTo(row, "M")]);
		expect(d.log.slice(logAt), "nothing written, renamed or deleted").toEqual([]);
		expect(strokesIn(d, `${F}/M.json`), "the note's ink as the sync wrote it").toEqual(["m1", "m2", "m3"]);
	});

	it("an open pane that moves to another note while the question is up is refused with the changed line; nothing is written", async () => {
		const mod = await requireReplace();
		const pane = { path: "M.md", pageId: "M" };
		const d = disk({ [`${T}/Z-5000-wipe.json`]: pageText("Z", ["z1"]) });
		const r = rigOn(d, {
			notes: { M: ["M.md"], N: ["N.md"] },
			open: pane,
			answer: async () => {
				pane.path = "N.md";
				pane.pageId = "N";
				return true;
			},
		});
		const row = await listRow(r, `${T}/Z-5000-wipe.json`);
		expect(await replaceWritesNothing(mod, row, r)).toEqual({ replaced: false, reason: CHANGED });
		expect(r.asked).toEqual([askTo(row, "M")]);
		expect(d.files.has(`${F}/N.json`), "nothing on the note the pane moved to").toBe(false);
	});

	it("a live-named row whose id gains a note before Replace goes onto its own page, and its live file stays at its name", async () => {
		const mod = await requireReplace();
		const notes: Record<string, string[]> = {};
		const d = disk({ [`${F}/Z.json`]: pageText("Z", [], { noteCanvas: true }) });
		const r = rigOn(d, { notes });
		const row = await listRow(r, `${F}/Z.json`);
		expect(row, "precondition: a live-named row with no note").toMatchObject({ kind: "live", pageId: "Z", notes: [], canPutBack: true });
		notes.Z = ["Z.md"];
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: "Z" });
		expect((JSON.parse(d.files.get(`${F}/Z.json`) ?? "{}") as { noteCanvas?: boolean }).noteCanvas, "the live file, at its name").toBe(true);
		expect([...d.files.keys()].filter((p) => p.includes(".put-back")), "no file marked").toEqual([]);
	});

	it("a trash copy of the open note's own id stays where it was when a row goes onto the note", async () => {
		const mod = await requireReplace();
		const own = `${T}/M-4000.json`;
		const d = disk({ [own]: pageText("M", ["m1"]), [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M });
		const bytes = d.files.get(own);
		expect(await mod.replaceRow(await listRow(r, `${T}/Z-5000.json`), r.host)).toMatchObject({ replaced: true, pageId: "M" });
		expect(strokesIn(d, `${F}/M.json`)).toEqual(["z1"]);
		expect(d.files.get(own), "the note's own trash copy, as it was").toBe(bytes);
	});
});

const PDF_BUSY = "Ink is still being drawn. Try again in a few seconds.";

describe("Replace onto a PDF while a pane on its ink is mid-gesture", () => {
	it("a gesture held on the target's pane at the click is refused with the line and writes nothing, back to its own ink file and onto the open PDF of its family; once it ends the next press replaces", async () => {
		const mod = await requireReplace();
		const id = await pdfIdOf(REPORT);
		const P = "Papers/Report.pdf";
		const ownSrc = `${T}/${id}-5000.json`;
		const held = new Set([id]);
		const own = rigOn(disk({ [`${F}/${id}.json`]: pdfPage(id, [], [P]), [ownSrc]: pdfPage(id, ["p1"], [P]) }), {
			pdfs: { [P]: REPORT },
			openPdf: { path: P, pageId: id },
			paneHolds: pdfPane(id, [], P),
			busyPdfIds: held,
		});
		const ownRow = await listRow(own, ownSrc);
		expect(await replaceWritesNothing(mod, ownRow, own), "its own ink file").toEqual({ replaced: false, reason: PDF_BUSY });
		expect(own.calls.filter((c) => c.startsWith("pane ")), "the pane is not handed the ink").toEqual([]);
		held.clear();
		expect(await mod.replaceRow(ownRow, own.host), "control: the gesture ended").toMatchObject({ replaced: true, pageId: id });
		expect(strokesIn(own.disk, `${F}/${id}.json`)).toEqual(["p1"]);
		const { family, rowId, src } = await movedIds();
		const onto = rigOn(disk({ [src]: pdfPage(rowId, ["p1"], [OLD_P]), [`${F}/${family}.json`]: pdfPage(family, ["q1"], [NEW_P]) }), {
			pdfs: { [NEW_P]: REPORT },
			openPdf: { path: NEW_P, pageId: family },
			paneHolds: pdfPane(family, ["q1"], NEW_P),
			busyPdfIds: new Set([family]),
		});
		expect(await replaceWritesNothing(mod, await listRow(onto, src), onto), "the open PDF of its family").toEqual({ replaced: false, reason: PDF_BUSY });
		expect(onto.asked, "refused before the has-ink check").toEqual([]);
	});

	it("a gesture that starts on the target's pane while the question is up is refused with the line after the yes; nothing is written", async () => {
		const mod = await requireReplace();
		const { family, rowId } = await movedIds();
		const wipe = `${T}/${rowId}-5000-wipe.json`;
		const held = new Set<string>();
		const d = disk({ [wipe]: pdfPage(rowId, ["p1", "p2"], [OLD_P]), [`${F}/${family}.json`]: pdfPage(family, [], [NEW_P]) });
		const r = rigOn(d, {
			pdfs: { [NEW_P]: REPORT },
			openPdf: { path: NEW_P, pageId: family },
			paneHolds: pdfPane(family, [], NEW_P),
			busyPdfIds: held,
			answer: async () => {
				held.add(family);
				return true;
			},
		});
		const row = await listRow(r, wipe);
		expect(await replaceWritesNothing(mod, row, r)).toEqual({ replaced: false, reason: PDF_BUSY });
		expect(r.asked, "the removed-ink question, then nothing more").toEqual([askTo(row, "Report.pdf")]);
		expect(r.calls.filter((c) => c.startsWith("pane ")), "the pane is not handed the ink").toEqual([]);
	});

	it("a gesture that starts on the target's pane while the copy is made is refused with the line: the pane is not handed the ink, the PDF's ink is as it was, and the copy stays", async () => {
		const mod = await requireReplace();
		const { family, rowId, src } = await movedIds();
		const held = new Set<string>();
		const d = disk({ [src]: pdfPage(rowId, ["p1", "p2"], [OLD_P]), [`${F}/${family}.json`]: pdfPage(family, [], [NEW_P]) });
		const r = rigOn(d, { pdfs: { [NEW_P]: REPORT }, openPdf: { path: NEW_P, pageId: family }, paneHolds: pdfPane(family, [], NEW_P), busyPdfIds: held });
		const row = await listRow(r, src);
		const before = [...d.files.keys()];
		d.afterLand = () => held.add(family);
		expect(await mod.replaceRow(row, r.host)).toEqual({ replaced: false, reason: PDF_BUSY });
		expect(r.calls.filter((c) => c.startsWith("pane ")), "the pane is not handed the ink").toEqual([]);
		expect(strokesIn(d, `${F}/${family}.json`), "the PDF's ink, as it was").toEqual([]);
		const copies = added(d, before);
		expect(copies, "one copy, kept").toHaveLength(1);
		expect(strokesIn(d, copies[0] ?? ""), "the copy holds the PDF's page").toEqual([]);
	});
});

interface FreshRigOpts {
	notes?: Record<string, string[]>;
	activeNote?: string | null;
	unreadableFrontmatter?: Set<string>;
	answer?: boolean | ((question: string) => Promise<boolean>);
	overrideClaim?: (path: string, proposedId: string) => Promise<{ pageId: string; futureVersion?: number }>;
	realLookups?: boolean;
}

function freshNoteRig(d: ReplaceDisk, opts: FreshRigOpts = {}) {
	const store = new PageStore({ vault: { adapter: d } }, F, () => NOW);
	const unreadable = opts.unreadableFrontmatter ?? new Set<string>();
	const notes = opts.notes ?? {};
	let activePath: string | null = opts.activeNote === undefined ? "Fresh.md" : opts.activeNote;
	const asked: string[] = [];
	let claimCalls = 0;

	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: {
			vault: {
				adapter: d,
				getFileByPath: (path: string) => (d.files.has(path) ? ({ path } as TFile) : null),
				getMarkdownFiles: () => [...d.files.keys()].filter((p) => p.endsWith(".md")).map((path) => ({ path }) as TFile),
				process: async (file: TFile, fn: (data: string) => string) => {
					const cur = d.files.get(file.path) ?? "";
					const next = fn(cur);
					if (next !== cur) await d.write(file.path, next);
					return next;
				},
			},
			metadataCache: {
				getFileCache: (file: TFile) => {
					if (unreadable.has(file.path)) return {};
					const text = d.files.get(file.path);
					if (text === undefined) return null;
					const parsed = parseMarkdownPage(text);
					if (parsed.frontmatter.length === 0) return {};
					return { frontmatter: parsed.pageId ? { "handwriting-page-id": parsed.pageId } : {} };
				},
				getCache: (path: string) => plugin.app.metadataCache.getFileCache({ path } as TFile),
			},
			loadLocalStorage: () => null,
		},
		store,
		pageIds: new PageIdIndex(),
		pageIdWatchReady: opts.realLookups === true,
		settingsReadFailed: true,
		settings: { partDoneFollows: {} },
		declaimTimers: new Map<string, number>(),
		pendingRecycle: new Map(),
		pdfStore: {
			restoreRevision: () => false,
			generation: () => null,
			inkReady: () => true,
			damagedLockLosesNothing: () => true,
			isEarlyBlank: () => false,
			waitingDeletions: () => new Set<string>(),
		},
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfFiles: new Map(),
		activeInkSurface: () =>
			activePath === null ? null : { kind: "inline" as const, overlay: { filePath: () => activePath } },
		notePathFor: (pageId: string) => (notes[pageId] ?? [])[0] ?? plugin.pageIds.owner(pageId) ?? null,
	});

	inlineInk.attachHost({
		readPageId: (path) => plugin.notePageId(path),
		claimId: async (path, proposedId) => {
			claimCalls++;
			if (opts.overrideClaim) return opts.overrideClaim(path, proposedId);
			return plugin.claimNotePageId(path, proposedId);
		},
		loadSidecar: (id) => store.load(id),
		scheduleSidecar: (id, page) => store.schedule(id, page),
		scheduleSidecarNow: (id, page) => store.saveNow(id, page),
		notify: () => {},
	});

	const look = opts.realLookups ? { ...findInkLookups(plugin), headReads: [] as string[] } : lookups(notes, {}, {});
	const origNotesFor = look.notesFor;
	if (!opts.realLookups) {
		look.notesFor = (id: string) => {
			const out = new Set(origNotesFor(id));
			const owner = plugin.pageIds.owner(id);
			if (owner !== undefined) out.add(owner);
			return [...out];
		};
	}
	const host: ReplaceHost = replaceHostFor(plugin, look);
	host.confirm = async (q: string) => {
		asked.push(q);
		const a = opts.answer ?? true;
		return typeof a === "function" ? a(q) : a;
	};

	return {
		disk: d,
		store,
		plugin,
		host,
		look,
		asked,
		claimCalls: () => claimCalls,
		setActive: (path: string | null) => {
			activePath = path;
		},
		writesNothing: async (mod: Awaited<ReturnType<typeof requireReplace>>, row: FoundRow) => {
			const r = { disk: d, store, host, asked, calls: [], look, paneSave: async () => {} } as Rig;
			return replaceWritesNothing(mod, row, r);
		},
	};
}

describe("Replace refuses when the target holds something", () => {
	it("a trash copy whose own note holds ink, a text box, a picture, an unreadable page or a queued save is refused with the note has-ink line; nothing is asked, copied or changed", async () => {
		const mod = await requireReplace();
		const src = `${T}/X-5000.json`;
		const cases: [string, string, Record<string, "busy" | "wait">?][] = [
			["ink", pageText("X", ["c"])],
			["a text box", pageText("X", [], { textBoxes: [{ id: "t1", x: 1, y: 1, width: 100, z: 1 }] })],
			["a picture", pageText("X", [], { images: [{ id: "i1", x: 1, y: 50, width: 40, height: 40, z: 2 }] })],
			["an unreadable page", "{ not a page"],
			["a queued save", pageText("X", []), { X: "busy" }],
		];
		for (const [what, bytes, pending] of cases) {
			const d = disk({ [`${F}/X.json`]: bytes, [src]: pageText("X", ["a", "b"]) });
			const r = rigOn(d, { notes: { X: ["A.md"] }, pending });
			const row = await listRow(r, src);
			expect(await replaceWritesNothing(mod, row, r), what).toEqual({ replaced: false, reason: NOTE_HAS_INK });
			expect(r.asked, what).toEqual([]);
			expect(d.files.get(`${F}/X.json`), `${what}: target bytes unchanged`).toBe(bytes);
		}
	});

	it("a PDF row whose own ink file holds ink, a text box, a picture, an unreadable page or a queued save is refused with the PDF has-ink line; nothing is asked, copied or changed", async () => {
		const mod = await requireReplace();
		const id = await pdfIdOf(REPORT);
		const P = "Papers/Report.pdf";
		const src = `${T}/${id}-5000.json`;
		const cases: [string, string, Record<string, "busy" | "wait">?][] = [
			["ink", pdfPage(id, ["c"], [P])],
			["a text box", pageText(id, [], { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [P], textBoxes: [{ id: "t1", x: 1, y: 1, width: 100, z: 1 }] })],
			["a picture", pageText(id, [], { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [P], images: [{ id: "i1", x: 1, y: 50, width: 40, height: 40, z: 2 }] })],
			["an unreadable page", "{ not a page"],
			["a queued save", pdfPage(id, [], [P]), { [id]: "busy" }],
		];
		for (const [what, bytes, pending] of cases) {
			const d = disk({ [`${F}/${id}.json`]: bytes, [src]: pdfPage(id, ["p1", "p2"], [P]) });
			const r = rigOn(d, { pdfs: { [P]: REPORT }, pending });
			const row = await listRow(r, src);
			expect(await replaceWritesNothing(mod, row, r), what).toEqual({ replaced: false, reason: PDF_HAS_INK });
			expect(r.asked, what).toEqual([]);
			expect(d.files.get(`${F}/${id}.json`), `${what}: target bytes unchanged`).toBe(bytes);
		}
	});

	it("a slides row whose slides page holds ink, a text box, a picture, an unreadable page or a queued save is refused with the note has-ink line; nothing is asked, copied or changed", async () => {
		const mod = await requireReplace();
		const sid = slidesSidecarId("S");
		const src = `${T}/${sid}-5000.json`;
		const cases: [string, string, Record<string, "busy" | "wait">?][] = [
			["ink", pageText(sid, ["s0"], SLIDES)],
			["a text box", pageText(sid, [], { ...SLIDES, textBoxes: [{ id: "t1", x: 1, y: 1, width: 100, z: 1 }] })],
			["a picture", pageText(sid, [], { ...SLIDES, images: [{ id: "i1", x: 1, y: 50, width: 40, height: 40, z: 2 }] })],
			["an unreadable page", "{ not a page"],
			["a queued save", pageText(sid, [], SLIDES), { [sid]: "busy" }],
		];
		for (const [what, bytes, pending] of cases) {
			const d = disk({ [`${F}/${sid}.json`]: bytes, [src]: pageText(sid, ["s1", "s2"], SLIDES) });
			const r = rigOn(d, { notes: { S: ["Deck.md"] }, pending });
			const row = await listRow(r, src);
			expect(await replaceWritesNothing(mod, row, r), what).toEqual({ replaced: false, reason: NOTE_HAS_INK });
			expect(r.asked, what).toEqual([]);
			expect(d.files.get(`${F}/${sid}.json`), `${what}: target bytes unchanged`).toBe(bytes);
		}
	});

	it("an open note in front with strokes in memory and none in its file is refused with the note has-ink line; nothing is asked, copied or changed", async () => {
		vi.stubGlobal("document", {});
		const mod = await requireReplace();
		const d1 = disk({
			"M.md": "---\nhandwriting-page-id: M\n---\n# M\n",
			[`${T}/Z-5000.json`]: pageText("Z", ["z1"]),
		});
		const f1 = freshNoteRig(d1, { notes: { M: ["M.md"] }, activeNote: "M.md" });
		await inlineInk.ensureLoaded("M.md");
		inlineInk.record("M.md").strokes.push(stroke("mem1"));
		const row1 = rowFor(await runFind(d1, FOLDERS, f1.look), `${T}/Z-5000.json`);
		expect(await f1.writesNothing(mod, row1), "claimed note with strokes in memory").toEqual({ replaced: false, reason: NOTE_HAS_INK });
		expect(f1.asked).toEqual([]);

		inlineInk.byPath.clear();
		const d2 = disk({
			"Fresh.md": "# Fresh\n",
			[`${T}/Z-5000.json`]: pageText("Z", ["z1"]),
		});
		const f2 = freshNoteRig(d2, { activeNote: "Fresh.md" });
		await inlineInk.ensureLoaded("Fresh.md");
		inlineInk.record("Fresh.md").strokes.push(stroke("mem2"));
		const row2 = rowFor(await runFind(d2, FOLDERS, f2.look), `${T}/Z-5000.json`);
		expect(await f2.writesNothing(mod, row2), "fresh note with strokes in memory").toEqual({ replaced: false, reason: NOTE_HAS_INK });
		expect(f2.asked).toEqual([]);
		expect(f2.claimCalls()).toBe(0);
	});

	it("a target page of a newer format with no strokes is refused with the has-ink line; nothing is asked, copied or changed", async () => {
		const mod = await requireReplace();
		const futurePage = (id: string) => JSON.stringify({ schemaVersion: 999, pageId: id, textBoxes: [], images: [], strokes: [] });
		const sid = slidesSidecarId("S");
		const { family, rowId, src: pdfSrc } = await movedIds();

		const dOpen = disk({ [`${F}/M.json`]: futurePage("M"), [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const rOpen = rigOn(dOpen, { notes: { M: ["M.md"] }, open: OPEN_M });
		expect(await replaceWritesNothing(mod, await listRow(rOpen, `${T}/Z-5000.json`), rOpen), "open note").toEqual({ replaced: false, reason: NOTE_HAS_INK });
		expect(rOpen.asked).toEqual([]);

		const dOwn = disk({ [`${F}/X.json`]: futurePage("X"), [`${T}/X-5000.json`]: pageText("X", ["x1"]) });
		const rOwn = rigOn(dOwn, { notes: { X: ["A.md"] } });
		expect(await replaceWritesNothing(mod, await listRow(rOwn, `${T}/X-5000.json`), rOwn), "own note").toEqual({ replaced: false, reason: NOTE_HAS_INK });
		expect(rOwn.asked).toEqual([]);

		const dSlides = disk({ [`${F}/${sid}.json`]: futurePage(sid), [`${T}/${sid}-5000.json`]: pageText(sid, ["s1"], SLIDES) });
		const rSlides = rigOn(dSlides, { notes: { S: ["Deck.md"] } });
		expect(await replaceWritesNothing(mod, await listRow(rSlides, `${T}/${sid}-5000.json`), rSlides), "slides page").toEqual({ replaced: false, reason: NOTE_HAS_INK });
		expect(rSlides.asked).toEqual([]);

		const dPdf = disk({ [pdfSrc]: pdfPage(rowId, ["p1"], [OLD_P]), [`${F}/${family}.json`]: futurePage(family) });
		const rPdf = rigOn(dPdf, { pdfs: { [NEW_P]: REPORT }, openPdf: { path: NEW_P, pageId: family }, paneHolds: pdfPane(family, [], NEW_P) });
		expect(await replaceWritesNothing(mod, await listRow(rPdf, pdfSrc), rPdf), "PDF page").toEqual({ replaced: false, reason: PDF_HAS_INK });
		expect(rPdf.asked).toEqual([]);
	});

	it("a target held by a wait says the moving words rather than the has-ink line; once the wait ends, a page with ink says the has-ink line", async () => {
		const mod = await requireReplace();
		const pending: Record<string, "busy" | "wait"> = { M: "wait" };
		const d = disk({ [`${F}/M.json`]: pageText("M", ["m1"]), [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: OPEN_M, pending });
		const row = await listRow(r, `${T}/Z-5000.json`);
		expect(await replaceWritesNothing(mod, row, r), "wait beats has-ink").toEqual({ replaced: false, reason: MOVING });
		expect(r.asked).toEqual([]);
		delete pending.M;
		expect(await replaceWritesNothing(mod, row, r), "after wait ends").toEqual({ replaced: false, reason: NOTE_HAS_INK });
	});

	it("a removed-ink row onto its own empty note asks the put-back question and writes on yes; once filled, another row is refused", async () => {
		const mod = await requireReplace();
		const wipe = `${T}/X-5000-wipe.json`;
		const older = `${T}/X-4000-wipe.json`;
		const d = disk({ [wipe]: pageText("X", ["x1", "x2"]), [older]: pageText("X", ["x0"]) });
		let yes = false;
		const r = rigOn(d, { notes: { X: ["A.md"] }, answer: async () => yes });
		const row = await listRow(r, wipe);
		expect(await replaceWritesNothing(mod, row, r), "no").toEqual({ replaced: false, reason: null });
		expect(r.asked).toEqual([askTo(row, "A")]);
		yes = true;
		expect(await mod.replaceRow(row, r.host), "yes puts it back").toMatchObject({ replaced: true, pageId: "X" });
		expect(r.asked).toEqual([askTo(row, "A"), askTo(row, "A")]);
		expect(strokesIn(d, `${F}/X.json`)).toEqual(["x1", "x2"]);
		const second = await listRow(r, older);
		expect(await replaceWritesNothing(mod, second, r), "filled page is refused without asking").toEqual({ replaced: false, reason: NOTE_HAS_INK });
		expect(r.asked).toEqual([askTo(row, "A"), askTo(row, "A")]);
	});
});

describe("Replace onto a fresh note with no page id", () => {
	it("a fresh note in front takes an id through the first-stroke claim once, asks nothing, and the ink reads back after a restart under that id", async () => {
		const mod = await requireReplace();
		const d = disk({
			"Fresh.md": "# Fresh\n",
			[`${T}/Z-5000.json`]: pageText("Z", ["z1", "z2"]),
		});
		const f = freshNoteRig(d);
		await inlineInk.ensureLoaded("Fresh.md");
		const row = rowFor(await runFind(d, FOLDERS, f.look), `${T}/Z-5000.json`);
		const result = await mod.replaceRow(row, f.host);
		expect(result).toMatchObject({ replaced: true, kept: null });
		if (!result.replaced) return;
		expect(f.asked).toEqual([]);
		expect(f.claimCalls()).toBe(1);
		const noteText = d.files.get("Fresh.md") ?? "";
		const parsed = parseMarkdownPage(noteText);
		expect(parsed.pageId).toBe(result.pageId);
		expect(noteText.match(/handwriting-page-id:/g)).toHaveLength(1);
		expect(inlineInk.strokes("Fresh.md").map((s) => s.id)).toEqual(["z1", "z2"]);
		expect(await strokesAfterRestart(d, result.pageId)).toEqual(["z1", "z2"]);
	});

	it("cell: a fresh note pressed inside the grace its id-less read started, through the plugin's own lookups: filled at the first press, and that note's timer is gone", async () => {
		const mod = await requireReplace();
		const d = disk({
			"Fresh.md": "# Fresh\n",
			[`${T}/Z-5000.json`]: pageText("Z", ["z1", "z2"]),
		});
		const f = freshNoteRig(d, { realLookups: true });
		await inlineInk.ensureLoaded("Fresh.md");
		f.plugin.declaimLater("Fresh.md");
		expect(f.plugin.declaimTimers.has("Fresh.md"), "precondition: the note's path holds the timer").toBe(true);
		const row = rowFor(await runFind(d, FOLDERS, f.look), `${T}/Z-5000.json`);
		const result = await mod.replaceRow(row, f.host);
		expect(result, "filled at the first press").toMatchObject({ replaced: true, kept: null });
		if (!result.replaced) return;
		expect(f.asked).toEqual([]);
		expect(f.claimCalls()).toBe(1);
		expect(f.plugin.pageIds.idsOf("Fresh.md"), "the note owns the claimed id").toEqual([result.pageId]);
		expect(f.plugin.declaimTimers.has("Fresh.md"), "the note's timer is gone").toBe(false);
		expect(parseMarkdownPage(d.files.get("Fresh.md") ?? "").pageId).toBe(result.pageId);
		expect(inlineInk.strokes("Fresh.md").map((s) => s.id)).toEqual(["z1", "z2"]);
		expect(await strokesAfterRestart(d, result.pageId)).toEqual(["z1", "z2"]);
	});

	it("control: the same fresh note, pressed inside the grace, whose claimed id another wait holds: refused with the moving words, no ink file", async () => {
		const mod = await requireReplace();
		const d = disk({
			"Fresh.md": "# Fresh\n",
			[`${T}/Z-5000.json`]: pageText("Z", ["z1"]),
		});
		const f = freshNoteRig(d, { realLookups: true });
		await inlineInk.ensureLoaded("Fresh.md");
		f.plugin.declaimLater("Fresh.md");
		d.externalWrite("Fresh.md", "---\nhandwriting-page-id: E\n---\n# Fresh\n");
		f.plugin.pendingRecycle.set("E", 0 as never);
		const row = rowFor(await runFind(d, FOLDERS, f.look), `${T}/Z-5000.json`);
		const before = [...d.files.keys()];
		const result = await mod.replaceRow(row, f.host);
		expect(result).toEqual({ replaced: false, reason: MOVING });
		expect(f.claimCalls()).toBe(1);
		expect(d.files.has(`${F}/E.json`), "no ink file under E").toBe(false);
		expect(added(d, before)).toEqual([]);
		expect(inlineInk.strokes("Fresh.md")).toEqual([]);
	});

	it("a fresh note whose claim discovers an id holding ink is refused with the note has-ink line and writes nothing", async () => {
		const mod = await requireReplace();
		const d = disk({
			"Fresh.md": "# Fresh\n",
			[`${F}/E.json`]: pageText("E", ["e1", "e2"]),
			[`${T}/Z-5000.json`]: pageText("Z", ["z1"]),
		});
		const f = freshNoteRig(d);
		await inlineInk.ensureLoaded("Fresh.md");
		d.externalWrite("Fresh.md", "---\nhandwriting-page-id: E\n---\n# Fresh\n");
		const row = rowFor(await runFind(d, FOLDERS, f.look), `${T}/Z-5000.json`);
		const before = [...d.files.keys()];
		const result = await mod.replaceRow(row, f.host);
		expect(result).toEqual({ replaced: false, reason: NOTE_HAS_INK });
		expect(f.claimCalls()).toBe(1);
		expect(f.asked).toEqual([]);
		expect(strokesIn(d, `${F}/E.json`)).toEqual(["e1", "e2"]);
		expect(added(d, before)).toEqual([]);
	});

	it("a fresh note whose claim is refused on frontmatter, throws, or finds a newer format says Restore did not finish and writes no ink file", async () => {
		const mod = await requireReplace();

		const badFm = "---\n: [unclosed\n---\n# Fresh\n";
		const d1 = disk({ "Fresh.md": badFm, [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const f1 = freshNoteRig(d1, { unreadableFrontmatter: new Set(["Fresh.md"]) });
		await inlineInk.ensureLoaded("Fresh.md");
		const row1 = rowFor(await runFind(d1, FOLDERS, f1.look), `${T}/Z-5000.json`);
		expect(await f1.writesNothing(mod, row1), "unreadable frontmatter").toEqual({ replaced: false, reason: NOT_FINISHED });
		expect(d1.files.get("Fresh.md")).toBe(badFm);
		expect(await f1.writesNothing(mod, row1), "claimRefused held").toEqual({ replaced: false, reason: NOT_FINISHED });
		expect(f1.claimCalls()).toBe(1);

		inlineInk.byPath.clear();
		const d2 = disk({ "Fresh.md": "# Fresh\n", [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const f2 = freshNoteRig(d2, {
			overrideClaim: async () => {
				throw new Error("io failure");
			},
		});
		await inlineInk.ensureLoaded("Fresh.md");
		const row2 = rowFor(await runFind(d2, FOLDERS, f2.look), `${T}/Z-5000.json`);
		expect(await f2.writesNothing(mod, row2), "claim threw").toEqual({ replaced: false, reason: NOT_FINISHED });

		inlineInk.byPath.clear();
		const futureNote = "---\nhandwriting-version: 999\n---\n# Fresh\n";
		const d3 = disk({ "Fresh.md": futureNote, [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const f3 = freshNoteRig(d3);
		await inlineInk.ensureLoaded("Fresh.md");
		const row3 = rowFor(await runFind(d3, FOLDERS, f3.look), `${T}/Z-5000.json`);
		expect(await f3.writesNothing(mod, row3), "newer note format").toEqual({ replaced: false, reason: NOT_FINISHED });
		expect(d3.files.get("Fresh.md")).toBe(futureNote);
	});

	it("a fresh note still loading or with a claim in flight says Restore did not finish without calling the claim", async () => {
		const mod = await requireReplace();

		const d1 = disk({ "Loading.md": "# Loading\n", [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const f1 = freshNoteRig(d1, { activeNote: "Loading.md" });
		inlineInk.record("Loading.md").load = "loading";
		const row1 = rowFor(await runFind(d1, FOLDERS, f1.look), `${T}/Z-5000.json`);
		expect(await f1.writesNothing(mod, row1), "still loading").toEqual({ replaced: false, reason: NOT_FINISHED });
		expect(f1.claimCalls()).toBe(0);

		inlineInk.byPath.clear();
		let releaseClaim: (v: { pageId: string }) => void = () => {};
		const pendingClaim = new Promise<{ pageId: string }>((resolve) => {
			releaseClaim = resolve;
		});
		const d2 = disk({ "Claiming.md": "# Claiming\n", [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const f2 = freshNoteRig(d2, {
			activeNote: "Claiming.md",
			overrideClaim: () => pendingClaim,
		});
		await inlineInk.ensureLoaded("Claiming.md");
		const inFlight = inlineInk.setNoteChoice("Claiming.md", "canvas", true);
		for (let i = 0; i < 5 && f2.claimCalls() === 0; i++) await Promise.resolve();
		expect(f2.claimCalls()).toBe(1);
		const row2 = rowFor(await runFind(d2, FOLDERS, f2.look), `${T}/Z-5000.json`);
		expect(await f2.writesNothing(mod, row2), "claim in flight").toEqual({ replaced: false, reason: NOT_FINISHED });
		expect(f2.claimCalls()).toBe(1);
		releaseClaim({ pageId: "C1" });
		await inFlight;
	});

	it("a removed-ink row onto a fresh note answered no writes nothing and does not call the claim", async () => {
		const mod = await requireReplace();
		const wipe = `${T}/Z-5000-wipe.json`;
		const d = disk({ "Fresh.md": "# Fresh\n", [wipe]: pageText("Z", ["z1"]) });
		const f = freshNoteRig(d, { answer: false });
		await inlineInk.ensureLoaded("Fresh.md");
		const row = rowFor(await runFind(d, FOLDERS, f.look), wipe);
		expect(await f.writesNothing(mod, row)).toEqual({ replaced: false, reason: null });
		expect(f.asked).toEqual([askTo(row, "Fresh")]);
		expect(f.claimCalls()).toBe(0);
		expect(d.files.get("Fresh.md")).toBe("# Fresh\n");
	});

	it("with no note in front it returns noteNotFound and writes nothing; opening a fresh note in front replaces", async () => {
		const mod = await requireReplace();
		const d = disk({ "Fresh.md": "# Fresh\n", [`${T}/Z-5000.json`]: pageText("Z", ["z1"]) });
		const f = freshNoteRig(d, { activeNote: null });
		await inlineInk.ensureLoaded("Fresh.md");
		const row = rowFor(await runFind(d, FOLDERS, f.look), `${T}/Z-5000.json`);
		expect(await f.writesNothing(mod, row)).toEqual({ replaced: false, reason: NOTE_NOT_FOUND });
		expect(f.claimCalls()).toBe(0);
		f.setActive("Fresh.md");
		const result = await mod.replaceRow(row, f.host);
		expect(result).toMatchObject({ replaced: true, kept: null });
		if (result.replaced) expect(strokesIn(d, `${F}/${result.pageId}.json`)).toEqual(["z1"]);
	});
});

describe("PDF recovery closed put-back", () => {
	const links = [{ id: "g", page: 1, strokeIds: ["p1"], target: { path: "Keep.md" } }];
	const withField = (text: string, field: unknown) => JSON.stringify({ ...JSON.parse(text), pdfLinks: field });
	async function setup(field: unknown, strokes = ["p1"], sourceLinks: unknown = links) {
		const id = await pdfIdOf(REPORT), src = T + "/" + id + "-5000.json", live = F + "/" + id + ".json";
		const source = withField(pdfPage(id, strokes, [OLD_P]), sourceLinks);
		const blank = withField(pdfPage(id, [], [OLD_P]), field);
		const d = disk({ [src]: source, [live]: blank });
		const r = rigOn(d, { pdfs: { [OLD_P]: REPORT } });
		const row = await listRow(r, src);
		expect(row.canPutBack).toBe(true);
		return { r, d, id, row, src, live, source, blank };
	}

	const later = { path: "Later.md" };
	const both = [{ id: "g", page: 1, strokeIds: ["p1", "p2"], target: { path: "Keep.md" } }];
	const kept: [string, string[], unknown, unknown[], unknown[]][] = [
		["the same link", ["p1"], links, links, links],
		["the same id on another note", ["p1"], links, [{ ...links[0], target: later }], [{ ...links[0], target: later }]],
		["another id on the same stroke", ["p1"], links, [{ id: "h", page: 1, strokeIds: ["p1"], target: later }],
			[{ id: "h", page: 1, strokeIds: ["p1"], target: later }]],
		["another id on one of two strokes", ["p1", "p2"], both, [{ id: "h", page: 1, strokeIds: ["p1"], target: later }],
			[{ id: "h", page: 1, strokeIds: ["p1"], target: later }, { ...both[0], strokeIds: ["p2"] }]],
		["a link on no stroke of the page, with a field of its own", ["p1"], links, [{ id: "x", page: 2, strokeIds: ["q9"], target: later, extra: { n: 1 } }],
			[{ id: "x", page: 2, strokeIds: ["q9"], target: later, extra: { n: 1 } }, ...links]],
	];
	it.each(kept.flatMap(([name, strokes, sourceLinks, liveLinks, wanted]) => [false, true].map((late) =>
		[name, late ? "after" : "before", strokes, sourceLinks, liveLinks, wanted] as const)))("accept links with no stroke: %s, there %s load", async (_name, when, strokes, sourceLinks, liveLinks, wanted) => {
		const mod = await requireReplace();
		const { r, d, id, row, src, live, source, blank } = await setup(when === "before" ? liveLinks : undefined, strokes, sourceLinks);
		const linked = withField(blank, liveLinks);
		if (when === "after") {
			const original = r.store.load.bind(r.store);
			vi.spyOn(r.store, "load").mockImplementationOnce(async (...args) => {
				const page = await original(...args);
				d.externalWrite(live, linked);
				return page;
			});
		}
		const out = await mod.replaceRow(row, r.host);
		expect(out.replaced, "a target with no stroke takes the page").toBe(true);
		if (!out.replaced || !out.kept) throw Error("missing backup");
		expect(d.files.get(out.kept), "the target as it was is copied first, its links in it").toBe(linked);
		expect(d.files.get(src + ".put-back")).toBe(source);
		expect(JSON.parse(d.files.get(live)!).strokes.map((s: { id: string }) => s.id)).toEqual(strokes);
		expect(JSON.parse(d.files.get(live)!).pdfLinks, "the target's links are kept whole and win").toEqual(wanted);
		const read = await new PageStore({ vault: { adapter: d } }, F, () => NOW + 1000).load(id, { restore: false });
		expect(read?.data.pdfLinks, "and read back as links").toEqual(wanted);
		expect(read?.data.pdfPaths).toEqual([OLD_P]);
	});

	it.each([["no link", undefined], ["a link", [{ id: "h", page: 1, strokeIds: ["t1"], target: later }]]] as const)("refuse a target with a stroke and %s", async (_name, field) => {
		const mod = await requireReplace();
		const { r, d, id, row, src, live, source } = await setup(undefined);
		const inked = withField(pdfPage(id, ["t1"], [OLD_P]), field);
		d.externalWrite(live, inked);
		const copy = vi.spyOn(r.store, "preserve");
		const save = vi.spyOn(r.store, "saveNow");
		expect(await mod.replaceRow(row, r.host)).toEqual({ replaced: false, reason: PDF_HAS_INK });
		expect(copy).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(d.files.get(live)).toBe(inked);
		expect(d.files.get(src)).toBe(source);
	});

	it("refuse a links field that cannot be decoded, there after the copy", async () => {
		const mod = await requireReplace();
		const { r, d, row, src, live, source, blank } = await setup(links);
		const opaque = withField(blank, { future: ["data"] });
		const preserve = r.store.preserve.bind(r.store);
		vi.spyOn(r.store, "preserve").mockImplementationOnce(async (...args) => {
			const keptAt = await preserve(...args);
			d.externalWrite(live, opaque);
			return keptAt;
		});
		const save = vi.spyOn(r.store, "saveNow");
		expect(await mod.replaceRow(row, r.host)).toEqual({ replaced: false, reason: PDF_HAS_INK });
		expect(save).not.toHaveBeenCalled();
		expect(d.files.get(live)).toBe(opaque);
		expect(d.files.get(src)).toBe(source);
	});

	const held: [string, unknown][] = [["null", null], ["opaque", { future: ["data"] }]];
	it.each(held.flatMap(([name, field]) => [false, true].map((late) =>
		[name, late ? "after" : "before", field] as const)))("refuse %s %s load", async (_name, when, field) => {
		const mod = await requireReplace();
		const { r, d, row, src, live, source, blank } = await setup(when === "before" ? field : undefined);
		const occupied = withField(blank, field);
		const original = r.store.load.bind(r.store);
		const load = vi.spyOn(r.store, "load");
		if (when === "after") load.mockImplementationOnce(async (...args) => {
			const page = await original(...args);
			d.externalWrite(live, occupied);
			return page;
		});
		const copy = vi.spyOn(r.store, "preserve");
		const save = vi.spyOn(r.store, "saveNow");
		expect(await mod.replaceRow(row, r.host), "protect a links field that cannot be decoded").toEqual({ replaced: false, reason: PDF_HAS_INK });
		expect(load).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
		expect(copy).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(d.files.get(live)).toBe(occupied);
		expect(d.files.get(src)).toBe(source);
	});

	it.each(["empty", "absent"])("accept %s", async (kind) => {
		const mod = await requireReplace();
		const { r, d, id, row, src, live, source, blank } = await setup(kind === "empty" ? [] : undefined);
		const out = await mod.replaceRow(row, r.host);
		expect(out.replaced).toBe(true);
		if (!out.replaced || !out.kept) throw Error("missing backup");
		expect(d.files.get(out.kept)).toBe(blank);
		expect(d.files.get(src + ".put-back")).toBe(source);
		expect(JSON.parse(d.files.get(live)!).pdfLinks).toEqual(links);
		const again = new PageStore({ vault: { adapter: d } }, F, () => NOW + 1000);
		const read = await again.load(id, { restore: false });
		expect(read?.data.pdfLinks).toEqual(links);
		expect(read?.data.pdfPaths).toEqual([OLD_P]);
		expect(read?.data.strokes.map((s) => s.id)).toEqual(["p1"]);
	});
});
