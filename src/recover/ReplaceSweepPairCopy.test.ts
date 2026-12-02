// Replace and Recover from a sync pair's copy: the page written carries neither of the pair's own fields, and other unknown fields stay.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parsePage } from "../model/PageData";
import { resetForks } from "../persistence/ForkResolution";
import { ADOPTED_BY_KEY, EXACT_OUTGOING_KEY, PageStore, recoverExactPage } from "../persistence/PageStore";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, pageOf, pageText, paths, rowFor, runFind, stroke } from "../../test/recover/findHarness";
import { ReplaceDisk, requireReplace, rig } from "../../test/recover/replaceHarness";
import { recoverRig, requireRecover } from "../../test/recover/recoverHarness";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOW = 9000;
const LIVE = `${F}/X.json`;
const NOTE_A = "---\nhandwriting-page-id: X\n---\nwords\n";
const OUTGOING = /^\.handwriting\/X\.conflict-external-[0-9a-f]{16}-outgoing\.json$/;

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

/** A note whose page is empty now, beside the outgoing copy of a sync pair this install wrote of its ink a, b. */
async function pairCopy(d: ListingAdapter): Promise<string> {
	d.dirs.add(F);
	d.dirs.add(T);
	d.externalWrite("A.md", NOTE_A);
	d.externalWrite(LIVE, pageText("X", ["a"], { surface: "inline" }));
	const maker = new PageStore({ vault: { adapter: d } }, F, () => NOW);
	maker.useDeviceId("this-install");
	const prep = await maker.prepareExternalAdoption("X", pageOf("X", ["a", "b"], { surface: "inline" }));
	expect(prep.kind, "precondition: the pair was written").toBe("prepared");
	const leg = paths(d).find((p) => OUTGOING.test(p)) ?? "";
	const text = d.files.get(leg) ?? "";
	expect(text.includes(EXACT_OUTGOING_KEY) && text.includes(ADOPTED_BY_KEY), "precondition: the copy carries the pair's two fields").toBe(true);
	d.externalWrite(LIVE, pageText("X", [], { surface: "inline" }));
	return leg;
}

/** The ink file's pair fields, then the strokes the conflicts window gives for a copy of the page after one later save. */
async function afterLaterSave(d: ListingAdapter, id: string): Promise<{ fields: string[]; decided: string[] }> {
	const path = `${F}/${id}.json`;
	const top = Object.keys(JSON.parse(d.files.get(path) ?? "{}") as Record<string, unknown>);
	const fresh = new PageStore({ vault: { adapter: d } }, F, () => NOW + 1000);
	const loaded = await fresh.load(id);
	expect(loaded, `precondition: ${id} loads`).not.toBeNull();
	const data = loaded!.data;
	await fresh.saveNow(id, { ...data, strokes: [...data.strokes, stroke("later", 90)] });
	const copy = d.files.get(path) ?? "";
	return {
		fields: top.filter((k) => k === EXACT_OUTGOING_KEY || k === ADOPTED_BY_KEY),
		decided: recoverExactPage(parsePage(copy, id).data).strokes.map((s) => s.id),
	};
}

describe("Replace and Recover from a sync pair's copy", () => {
	it("Replace from the outgoing copy onto its own empty page: the live file has neither pair field, and a copy of the page after a later save gives that save's strokes", async () => {
		const mod = await requireReplace();
		const d = new ReplaceDisk();
		const leg = await pairCopy(d);
		const r = rig(d, F, () => NOW, { notes: { X: ["A.md"] } });
		const row = rowFor(await runFind(d, FOLDERS, r.look), leg);
		expect(row, "precondition: the pair's copy is a row the list can put back").toMatchObject({ kind: "adoption", pageId: "X", canPutBack: true });
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: "X" });
		expect(await afterLaterSave(d, "X")).toEqual({ fields: [], decided: ["a", "b", "later"] });
	});

	it("Recover from the outgoing copy: the new ink file has neither pair field, and a copy of its page after a later save gives that save's strokes", async () => {
		const mod = await requireRecover();
		const d = new ListingAdapter();
		const leg = await pairCopy(d);
		const r = recoverRig(d, F, () => NOW, { notes: { X: ["A.md"] }, ids: ["page-r1"] });
		const row = rowFor(await runFind(d, FOLDERS, r.host.lookups), leg);
		expect(row, "precondition: the pair's copy is a note row").toMatchObject({ kind: "adoption", pageId: "X", canPutBack: true, pdf: false });
		expect(await mod.recoverRow(row, r.host)).toMatchObject({ recovered: true, pageId: "page-r1" });
		expect(await afterLaterSave(d, "page-r1")).toEqual({ fields: [], decided: ["a", "b", "later"] });
	});

	it("a copy with another unknown top-level field: Replace and Recover keep that field in the ink file they write", async () => {
		const field = { "future:field": { kept: 1 } };
		const src = `${T}/X-5000.json`;
		const bytes = pageText("X", ["r1"], { unknownTop: field });
		expect(bytes.includes("future:field"), "precondition: the copy carries the field").toBe(true);

		const replace = await requireReplace();
		const d1 = new ReplaceDisk();
		d1.dirs.add(F);
		d1.dirs.add(T);
		d1.externalWrite(src, bytes);
		const r1 = rig(d1, F, () => NOW, { notes: { X: ["A.md"] } });
		expect(await replace.replaceRow(rowFor(await runFind(d1, FOLDERS, r1.look), src), r1.host)).toMatchObject({ replaced: true });
		expect(JSON.parse(d1.files.get(LIVE) ?? "{}"), "Replace keeps it").toMatchObject(field);

		const recover = await requireRecover();
		const d2 = new ListingAdapter();
		d2.dirs.add(F);
		d2.dirs.add(T);
		d2.externalWrite("A.md", NOTE_A);
		d2.externalWrite(src, bytes);
		const r2 = recoverRig(d2, F, () => NOW, { notes: { X: ["A.md"] }, ids: ["page-r1"] });
		expect(await recover.recoverRow(rowFor(await runFind(d2, FOLDERS, r2.host.lookups), src), r2.host)).toMatchObject({ recovered: true });
		expect(JSON.parse(d2.files.get(`${F}/page-r1.json`) ?? "{}"), "Recover keeps it").toMatchObject(field);
	});
});
