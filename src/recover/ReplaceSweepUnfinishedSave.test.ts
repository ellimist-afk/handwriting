// Replace onto a closed note whose last save did not finish: the ink in that save is the page's ink, and Replace refuses.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetForks } from "../persistence/ForkResolution";
import { PageStore } from "../persistence/PageStore";
import { installFakeWindow } from "../../test/routerHarness";
import { pageText, rowFor, runFind, type FoundRow } from "../../test/recover/findHarness";
import { ReplaceDisk, added, requireReplace, rig, strokesIn, type Rig } from "../../test/recover/replaceHarness";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOW = 9000;
const LIVE = `${F}/X.json`;
const SRC = `${T}/X-5000.json`;
const NOTE_HAS_INK = "This note already has ink. Handwriting can't overwrite your ink.";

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

async function listRow(r: Rig, path: string): Promise<FoundRow> {
	return rowFor(await runFind(r.disk, FOLDERS, r.look), path);
}

/** The stroke ids a fresh store loads for the id, as a restart would. */
async function strokesAfterRestart(d: ReplaceDisk, id: string): Promise<string[]> {
	const fresh = new PageStore({ vault: { adapter: d } }, F, () => NOW + 1000);
	const loaded = await fresh.load(id);
	return (loaded?.data.strokes ?? []).map((s) => s.id);
}

/** Each way a save can be left unfinished with no live file beside it: the file the load finishes it into. */
const UNFINISHED: Record<string, [string, string]> = {
	"a save cut off before its rename": [`${F}/X.json.tmp`, pageText("X", ["unsaved"])],
	"a background flush's carrier": [`${F}/X.json.flush`, `{"flushBase":null,"page":${pageText("X", ["unsaved"])}}`],
};

describe("Replace onto a closed note whose last save did not finish", () => {
	for (const [what, [left, bytes]] of Object.entries(UNFINISHED)) {
		it(`${what}: refused with the note has-ink line; no copy is made and the finished save stays the live page`, async () => {
			const mod = await requireReplace();
			const d = disk({ [SRC]: pageText("X", ["r1"]), [left]: bytes });
			const r = rigOn(d);
			const row = await listRow(r, SRC);
			expect(row, "precondition: the note's own trash copy, which the list can put back").toMatchObject({ pageId: "X", canPutBack: true, pdf: false });
			expect(d.files.has(LIVE), "precondition: no live file yet").toBe(false);
			const before = [...d.files.keys()];
			expect(await mod.replaceRow(row, r.host)).toEqual({ replaced: false, reason: NOTE_HAS_INK });
			expect(added(d, before), "no copy made: the only new file is the finished save").toEqual([LIVE]);
			expect(strokesIn(d, LIVE), "the live page is the finished save").toEqual(["unsaved"]);
			expect(d.files.get(SRC), "the row's file is as it was").toBe(pageText("X", ["r1"]));
			expect(await strokesAfterRestart(d, "X"), "after a restart").toEqual(["unsaved"]);
		});
	}
});

function rigOn(d: ReplaceDisk): Rig {
	return rig(d, F, () => NOW, { notes: { X: ["A.md"] } });
}
