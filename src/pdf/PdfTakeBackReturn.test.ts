// PDF take-back, called on its own: what it leaves on disk and what it returns when a trimmed copy comes back.
import { expect, it } from "vitest";
import { parsePage } from "../model/PageData";
import { PDF_COORD_SPACE } from "./PdfInkStore";
import { ListingAdapter, pageText, pdfBytes, pdfIdOf } from "../../test/recover/findHarness";
import { takeBack, type TakeBackSession } from "./PdfTakeBack";

const F = ".handwriting";
const T = `${F}/trash`;
const PDF = "Docs/Lecture.pdf";
const OLD = "Docs/Old name.pdf";
const OTHER = "Docs/Lecture copy.pdf";
const STAMP = 1_795_608_000_000;
const places = { folders: [F], trashDirIn: (f: string) => `${f}/trash`, pathIn: (f: string, i: string) => `${f}/${i}.json` };

function pdfPage(id: string, names: string[], paths: string[]): string {
	return pageText(id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: paths });
}

// A session where nothing holds the id and `held` claims are held by another live ink.
function session(held: string[], extra: Partial<TakeBackSession> = {}): TakeBackSession {
	return {
		held: () => false,
		leftThisSession: () => false,
		reserve: () => () => {},
		ready: () => true,
		heldElsewhere: (_id, paths) => paths.filter((p) => held.includes(p) && p !== PDF),
		...extra,
	};
}

const claimsOf = (text: string | undefined, id: string): string[] | null => (text === undefined ? null : (parsePage(text, id).data.pdfPaths ?? []));
const strokesOf = (text: string | undefined, id: string): string[] => (text === undefined ? [] : parsePage(text, id).data.strokes.map((s) => s.id));

it("PDF-TWO-CLAIMS new name, the one claim held elsewhere: X in trash/ claims only the old path, which another ink holds; the file opens at its new name: X comes back live claiming the opened path, its strokes whole", async () => {
	const X = await pdfIdOf(pdfBytes("new-name"));
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.dirs.add(T);
	const xTrash = `${T}/${X}-${STAMP}.json`;
	const xText = pdfPage(X, ["s1", "s2"], [OLD]);
	d.files.set(xTrash, xText);
	const back = await takeBack(d, places, session([OLD], { newNameFor: (id, paths) => id === X && paths.includes(OLD), copies: async () => () => false }), X, PDF);
	expect(back, "X is taken back to its live name").toMatchObject({ taken: X, to: `${F}/${X}.json` });
	const live = d.files.get(`${F}/${X}.json`);
	expect(claimsOf(live, X), "the live file claims the opened path, the held old path dropped").toEqual([PDF]);
	expect(strokesOf(live, X), "the live file holds X's strokes").toEqual(strokesOf(xText, X));
});

it("PDF-TWO-CLAIMS set aside fails once: X in trash/ claims this path and another a live ink holds; the set-aside rename fails: X is taken back live on this path alone, the plain copy stays whole and claims both, the return names it", async () => {
	const X = await pdfIdOf(pdfBytes("aside-fails"));
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.dirs.add(T);
	const xTrash = `${T}/${X}-${STAMP}.json`;
	const xText = pdfPage(X, ["s1", "s2"], [PDF, OTHER]);
	d.files.set(xTrash, xText);
	d.failRenameTimes = 1;
	d.failRenameWhen = (_from, to) => to.endsWith("-superseded.json");
	const back = await takeBack(d, places, session([OTHER]), X, PDF);
	expect(d.failRenameTimes, "precondition: the set-aside rename was tried and failed").toBe(0);
	expect(back, "X is taken back, and the return names the copy it could not set aside").toEqual({ taken: X, to: `${F}/${X}.json`, left: xTrash });
	const live = d.files.get(`${F}/${X}.json`);
	expect(claimsOf(live, X), "the live file claims this path alone").toEqual([PDF]);
	expect(strokesOf(live, X), "the live file holds X's strokes").toEqual(strokesOf(xText, X));
	expect(d.files.get(xTrash), "the plain copy stays in trash/ with its bytes, claiming both paths").toBe(xText);
	expect([...d.files.keys()].filter((k) => k.startsWith(`${T}/`) && k !== xTrash), "nothing else of X in trash/").toEqual([]);
});
