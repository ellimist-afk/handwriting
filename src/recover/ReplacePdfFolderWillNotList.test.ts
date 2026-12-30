import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetForks } from "../persistence/ForkResolution";
import { deviceNamePart, saveTmpFileName } from "../persistence/InkFolder";
import { PDF_COORD_SPACE } from "../pdf/PdfInkStore";
import { installFakeWindow } from "../../test/routerHarness";
import { pageText, pdfBytes, pdfIdOf, rowFor, runFind } from "../../test/recover/findHarness";
import { ReplaceDisk, added, requireReplace, rig } from "../../test/recover/replaceHarness";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOW = 9000;
const P = "Papers/Report.pdf";
const REPORT = pdfBytes("report");
const NOT_FINISHED = "Restore did not finish. Close and re-open the list to try again.";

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

const pdfPage = (id: string, names: string[]): string => pageText(id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [P] });

describe("Replace onto a closed PDF whose ink folder will not list", () => {
	it("listing 6: refused as not finished; no copy is made and the other device's unfinished save is as it was", async () => {
		const mod = await requireReplace();
		const id = await pdfIdOf(REPORT);
		const live = `${F}/${id}.json`;
		const src = `${T}/${id}-5000.json`;
		const unfinished = `${F}/${saveTmpFileName({ pageId: id, device: deviceNamePart("install-B") })}`;
		const d = new ReplaceDisk();
		d.dirs.add(F);
		d.dirs.add(T);
		d.externalWrite(src, pdfPage(id, ["old"]));
		d.externalWrite(unfinished, pdfPage(id, ["unsaved"]));
		const r = rig(d, F, () => NOW, { pdfs: { [P]: REPORT } });
		expect(r.host.openPdf(), "precondition: the PDF is closed").toBeNull();
		const row = rowFor(await runFind(r.disk, FOLDERS, r.look), src);
		expect(row, "precondition: the PDF's own trash copy, which the list can put back").toMatchObject({ pageId: id, canPutBack: true, pdf: true });
		let failing = false;
		const list = d.list.bind(d);
		d.list = async (path: string) => {
			if (failing && path === F) throw Object.assign(new Error(`EBUSY ${path}`), { code: "EBUSY" });
			return list(path);
		};
		const load = r.store.load.bind(r.store);
		vi.spyOn(r.store, "load").mockImplementation((pageId, options) => {
			failing = true;
			return load(pageId, options);
		});
		const before = [...d.files.keys()];
		expect(await mod.replaceRow(row, r.host)).toEqual({ replaced: false, reason: NOT_FINISHED });
		expect(added(d, before), "no copy made").toEqual([]);
		expect(d.files.has(live), "no live file written over the page").toBe(false);
		expect(d.files.get(unfinished), "the other device's unfinished save is as it was").toBe(pdfPage(id, ["unsaved"]));
		expect(d.files.get(src), "the row's file is as it was").toBe(pdfPage(id, ["old"]));
	});
});
