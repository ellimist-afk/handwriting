// Replace onto a closed PDF whose last save did not finish: the ink in that save is the page's ink, and Replace refuses.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetForks } from "../persistence/ForkResolution";
import { PageStore } from "../persistence/PageStore";
import { PDF_COORD_SPACE } from "../pdf/PdfInkStore";
import { installFakeWindow } from "../../test/routerHarness";
import { pageText, pdfBytes, pdfIdOf, rowFor, runFind, type FoundRow } from "../../test/recover/findHarness";
import { ReplaceDisk, added, pageIn, requireReplace, rig, strokesIn, type Rig } from "../../test/recover/replaceHarness";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOW = 9000;
const P = "Papers/Report.pdf";
const REPORT = pdfBytes("report");
const PDF_HAS_INK = "This PDF already has ink. Handwriting can't overwrite your ink.";

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	resetForks();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	undoWindow();
});

function disk(files: Record<string, string>): ReplaceDisk {
	const d = new ReplaceDisk();
	d.dirs.add(F);
	d.dirs.add(T);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

/** A PDF ink page that claims the PDF at P. */
const pdfPage = (id: string, names: string[]): string => pageText(id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [P] });

async function listRow(r: Rig, path: string): Promise<FoundRow> {
	return rowFor(await runFind(r.disk, FOLDERS, r.look), path);
}

/** The stroke ids a fresh store loads for the id, as a restart would. */
async function strokesAfterRestart(d: ReplaceDisk, id: string): Promise<string[]> {
	const fresh = new PageStore({ vault: { adapter: d } }, F, () => NOW + 1000);
	const loaded = await fresh.load(id);
	return (loaded?.data.strokes ?? []).map((s) => s.id);
}

/** Each way a save can be left unfinished with no live file beside it: the file the load finishes it into, and its bytes. */
const UNFINISHED: Record<string, (live: string, page: string) => [string, string]> = {
	"a save cut off before its rename": (live, page) => [`${live}.tmp`, page],
	"a background flush's carrier": (live, page) => [`${live}.flush`, `{"flushBase":null,"page":${page}}`],
};

describe("Replace onto a closed PDF whose last save did not finish", () => {
	for (const [what, left] of Object.entries(UNFINISHED)) {
		it(`${what}: refused with the PDF has-ink line; no copy is made and the finished save stays the live page`, async () => {
			const mod = await requireReplace();
			const id = await pdfIdOf(REPORT);
			const live = `${F}/${id}.json`;
			const src = `${T}/${id}-5000.json`;
			const [path, bytes] = left(live, pdfPage(id, ["unsaved"]));
			const d = disk({ [src]: pdfPage(id, ["r1"]), [path]: bytes });
			const r = rig(d, F, () => NOW, { pdfs: { [P]: REPORT } });
			expect(r.host.openPdf(), "precondition: the PDF is closed").toBeNull();
			const row = await listRow(r, src);
			expect(row, "precondition: the PDF's own trash copy, its PDF at the path it claims, which the list can put back").toMatchObject({ pageId: id, canPutBack: true, pdf: true });
			expect(d.files.has(live), "precondition: no live ink file yet").toBe(false);
			const before = [...d.files.keys()];
			expect(await mod.replaceRow(row, r.host)).toEqual({ replaced: false, reason: PDF_HAS_INK });
			expect(added(d, before), "no copy made: the only new file is the finished save").toEqual([live]);
			expect(strokesIn(d, live), "the live page is the finished save").toEqual(["unsaved"]);
			expect(pageIn(d, live).pdfPaths, "it still claims its PDF").toEqual([P]);
			expect(d.files.get(src), "the row's file is as it was").toBe(pdfPage(id, ["r1"]));
			expect(await strokesAfterRestart(d, id), "after a restart").toEqual(["unsaved"]);
		});
	}
});
