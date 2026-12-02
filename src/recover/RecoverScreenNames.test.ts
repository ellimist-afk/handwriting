// New note's names: Lecture notes.recover, then .recover-2, .recover-3; no file that is there is written; the list names the next one, read only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, pageText, rowFor, runFind, snapshot, type FoundRow } from "../../test/recover/findHarness";
import { recoverRig, requireRecover, type RecoverRig } from "../../test/recover/recoverHarness";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOW = 9000;
const SRC = `${T}/X-5000-wipe.json`;
const NOTE = "---\nhandwriting-page-id: X\n---\nmy words\n";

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

function disk(files: Record<string, string>): ListingAdapter {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.dirs.add(T);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

async function listRow(r: RecoverRig, path: string): Promise<FoundRow> {
	return rowFor(await runFind(r.disk, FOLDERS, r.host.lookups), path);
}

/** Every file with its bytes and time. */
const filesOf = (d: ListingAdapter): Map<string, string> => new Map([...d.files].map(([p, t]) => [p, `${d.mtimes.get(p)} ${t}`]));

describe("New note's names", () => {
	it("three presses make Lecture notes.recover, Lecture notes.recover-2 and Lecture notes.recover-3; every file that was there is byte-same and untouched", async () => {
		const mod = await requireRecover();
		const d = disk({ "Class/Lecture notes.md": NOTE, [`${F}/X.json`]: pageText("X", ["new1"]), [SRC]: pageText("X", ["a", "b"]) });
		const r = recoverRig(d, F, () => NOW, { notes: { X: ["Class/Lecture notes.md"] }, folder: "Class", ids: ["page-1", "page-2", "page-3"] });
		const row = await listRow(r, SRC);
		const made: string[] = [];
		for (let i = 0; i < 3; i++) {
			const before = filesOf(d);
			const at = d.log.length;
			const result = await mod.recoverRow(row, r.host);
			expect(result.recovered, `press ${i + 1}`).toBe(true);
			if (result.recovered) made.push(result.path);
			for (const [p, was] of before) expect(filesOf(d).get(p), `press ${i + 1}: ${p} byte-same`).toBe(was);
			expect(d.log.slice(at).filter((l) => l.split(" ").some((w) => before.has(w))), `press ${i + 1}: no call on a file that was there`).toEqual([]);
		}
		expect(made).toEqual(["Class/Lecture notes.recover.md", "Class/Lecture notes.recover-2.md", "Class/Lecture notes.recover-3.md"]);
	});

	it("a note of his already named Lecture notes.recover is left as it is; the press makes Lecture notes.recover-2", async () => {
		const mod = await requireRecover();
		const d = disk({ "Lecture notes.md": NOTE, "Lecture notes.recover.md": "mine\n", [SRC]: pageText("X", ["a"]) });
		const r = recoverRig(d, F, () => NOW, { notes: { X: ["Lecture notes.md"] }, ids: ["page-1"] });
		const row = await listRow(r, SRC);
		expect(await mod.recoverRow(row, r.host)).toMatchObject({ recovered: true, path: "Lecture notes.recover-2.md" });
		expect(d.files.get("Lecture notes.recover.md")).toBe("mine\n");
	});
});

describe("the name the list shows beside New note", () => {
	it("is the name the press would make now, read when the list opens, and the read writes nothing", async () => {
		const mod = await requireRecover();
		const d = disk({ "Lecture notes.md": NOTE, [SRC]: pageText("X", ["a"]) });
		const r = recoverRig(d, F, () => NOW, { notes: { X: ["Lecture notes.md"] }, ids: ["page-1", "page-2"] });
		const row = await listRow(r, SRC);
		const before = snapshot(d);
		const at = d.log.length;
		expect(await mod.newNoteName(row, r.host)).toBe("Lecture notes.recover");
		expect(d.log.slice(at), "the read writes nothing").toEqual([]);
		expect(snapshot(d)).toEqual(before);
		expect(await mod.recoverRow(row, r.host)).toMatchObject({ recovered: true, path: "Lecture notes.recover.md" });
		expect(await mod.newNoteName(row, r.host), "after one press, the next name").toBe("Lecture notes.recover-2");
		expect(await mod.recoverRow(row, r.host)).toMatchObject({ recovered: true, path: "Lecture notes.recover-2.md" });
	});

	it("a row with no old note names none: the list says a new note", async () => {
		const mod = await requireRecover();
		const d = disk({ [`${F}/U.json`]: pageText("U", ["u1"]) });
		const r = recoverRig(d, F, () => NOW, {});
		const row = await listRow(r, `${F}/U.json`);
		expect(row.notes, "precondition: no old note").toEqual([]);
		expect(await mod.newNoteName(row, r.host)).toBeNull();
	});
});
