// Recover ink after Restore: a copy that holds nothing is no row, and Restore's own copy is not named as a Delete all copy.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetForks } from "../persistence/ForkResolution";
import { listed, lookups, pageText, runFind } from "../../test/recover/findHarness";
import { ReplaceDisk, requireReplace, rig, strokesIn } from "../../test/recover/replaceHarness";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOTE = "Water cycle.md";

// The README take of 2026-12-02 (driver.log line 67): one note's page id, its live file and its three trash files.
const ID = "6330f0c9-0b27-4f1c-8d01-23b6eebddd3c";
const LIVE = `${F}/${ID}.json`;
const FIRST = `${T}/${ID}-1796252214485-wipe.json.put-back`;
const SECOND = `${T}/${ID}-1796252229587-wipe.json`;
const THIRD = `${T}/${ID}-1796252241861-wipe.json`;
/** The second file's bytes as the take left them: Restore's copy of the page it wrote over, an empty page. */
const SECOND_BYTES = `{"schemaVersion":1,"pageId":"${ID}","surface":"inline","fontRefPx":16,"columnRefPx":1171,"textBoxes":[],"images":[],"strokes":[]}`;
const SIXTEEN = Array.from({ length: 16 }, (_, i) => `s${i + 1}`);
const inline = { surface: "inline" as const };
const TB = (id: string) => ({ id, x: 1, y: 1, width: 100, z: 1 });
const PIC = (id: string) => ({ id, x: 1, y: 50, width: 40, height: 40, z: 2 });

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	resetForks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function disk(files: Record<string, string>): ReplaceDisk {
	const d = new ReplaceDisk();
	d.dirs.add(F);
	d.dirs.add(T);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

/** The take's disk at line 67: the live page holds the two strokes drawn after the second Delete all. */
function takeDisk(live = pageText(ID, ["g1", "g2"], inline)): ReplaceDisk {
	return disk({
		[LIVE]: live,
		[FIRST]: pageText(ID, SIXTEEN, inline),
		[SECOND]: SECOND_BYTES,
		[THIRD]: pageText(ID, SIXTEEN, inline),
	});
}

const noteLook = () => lookups({ [ID]: [NOTE] });

describe("the take's files: one row, not two", () => {
	it("precondition: the second file is the take's 160 bytes, an empty page", () => {
		expect(new TextEncoder().encode(SECOND_BYTES).length).toBe(160);
	});

	it("the three trash files of line 67 and the live page give one row: the second Delete all's copy", async () => {
		expect(listed(await runFind(takeDisk(), FOLDERS, noteLook()))).toEqual([THIRD]);
	});

	it("the second file alone, as Restore left it with the ink back on the page, gives no row", async () => {
		const d = disk({ [LIVE]: pageText(ID, SIXTEEN, inline), [FIRST]: pageText(ID, SIXTEEN, inline), [SECOND]: SECOND_BYTES });
		expect(listed(await runFind(d, FOLDERS, noteLook()))).toEqual([]);
	});

	it("the second file alone on the disk gives no row", async () => {
		expect(listed(await runFind(disk({ [SECOND]: SECOND_BYTES }), FOLDERS, noteLook()))).toEqual([]);
	});
});

describe("a copy that holds nothing is no row", () => {
	const empty = pageText("Q", []);
	const copies: [string, string][] = [
		["a Delete all copy", `${T}/Q-4000-wipe.json`],
		["a plain trash copy", `${T}/Q-4000.json`],
		["an unfinished save's trash copy", `${T}/Q-4000-tmp.json`],
		["a kept conflict copy", `${F}/Q.conflict-1700.json`],
		["an unfinished save beside the page", `${F}/Q.json.tmp`],
	];
	it.each(copies)("%s with no stroke, text box or picture", async (_what, path) => {
		const d = disk({ [`${F}/Q.json`]: pageText("Q", ["q1"]), [path]: empty });
		expect(listed(await runFind(d, FOLDERS, lookups({ Q: ["Q.md"] })))).toEqual([]);
	});

	const held: [string, string][] = [
		["a text box and nothing else", pageText("Q", [], { textBoxes: [TB("t1")] })],
		["a picture and nothing else", pageText("Q", [], { images: [PIC("i1")] })],
		["one stroke", pageText("Q", ["q2"])],
	];
	it.each(held)("a copy that holds %s is a row", async (_what, text) => {
		const d = disk({ [`${F}/Q.json`]: pageText("Q", ["q1"]), [`${T}/Q-4000-wipe.json`]: text });
		expect(listed(await runFind(d, FOLDERS, lookups({ Q: ["Q.md"] })))).toEqual([`${T}/Q-4000-wipe.json`]);
	});

	const unreadable: [string, string][] = [
		["is not JSON", "{not a page"],
		["is a newer build's page", JSON.stringify({ schemaVersion: 99, pageId: "Q", strokes: [], textBoxes: [], images: [] })],
	];
	it.each(unreadable)("a copy that cannot be read still is a row: it %s", async (_what, text) => {
		const d = disk({ [`${F}/Q.json`]: pageText("Q", ["q1"]), [`${T}/Q-4000-wipe.json`]: text });
		const result = await runFind(d, FOLDERS, lookups({ Q: ["Q.md"] }));
		expect(listed(result)).toEqual([`${T}/Q-4000-wipe.json`]);
		expect(result.rows[0]?.readable).toBe(false);
	});

	it("a page's own live file is not a copy: an empty live page with no note found stays a row", async () => {
		const d = disk({ [`${F}/U.json`]: pageText("U", []) });
		expect(listed(await runFind(d, FOLDERS, lookups()))).toEqual([`${F}/U.json`]);
	});
});

describe("Restore's own copy", () => {
	it("the take replayed: Delete all, Restore, the list again, Delete all, two strokes: one row at each look", async () => {
		const mod = await requireReplace();
		const d = disk({ [LIVE]: pageText(ID, SIXTEEN, inline) });
		const r = rig(d, F, () => Date.now(), { notes: { [ID]: [NOTE] } });
		const firstCopy = await r.store.preserve(ID);
		d.externalWrite(LIVE, pageText(ID, [], inline));
		expect(listed(await runFind(d, FOLDERS, r.look)), "after the first Delete all").toEqual([firstCopy]);
		const [row] = (await runFind(d, FOLDERS, r.look)).rows;
		const back = await mod.replaceRow(row!, r.host);
		expect(back, "Restore put the ink back").toMatchObject({ replaced: true, pageId: ID });
		expect(strokesIn(d, LIVE)).toEqual(SIXTEEN);
		const kept = back.replaced ? back.kept : null;
		expect(kept, "Restore kept the page it wrote over").not.toBeNull();
		expect(kept, "Restore's copy is not named as a Delete all copy").not.toMatch(/-wipe\.json$/);
		expect(listed(await runFind(d, FOLDERS, r.look)), "after Restore: no row").toEqual([]);
		const secondCopy = await r.store.preserve(ID);
		d.externalWrite(LIVE, pageText(ID, ["g1", "g2"], inline));
		expect(listed(await runFind(d, FOLDERS, r.look)), "after the second Delete all and two strokes").toEqual([secondCopy]);
	});

	it("Restore on the take's files renames or removes no file already on disk but the row it put back", async () => {
		const mod = await requireReplace();
		const d = takeDisk(pageText(ID, [], inline));
		const before = new Map(d.files);
		const r = rig(d, F, () => Date.now(), { notes: { [ID]: [NOTE] }, answer: true });
		const [row] = (await runFind(d, FOLDERS, r.look)).rows;
		expect(row?.path, "precondition: the one row is the second Delete all's copy").toBe(THIRD);
		const back = await mod.replaceRow(row!, r.host);
		expect(back).toMatchObject({ replaced: true, pageId: ID });
		const kept = back.replaced ? back.kept : null;
		expect(kept, "Restore's copy is not named as a Delete all copy").not.toMatch(/-wipe\.json$/);
		for (const [path, bytes] of before) {
			if (path === THIRD || path === LIVE) continue;
			expect(d.files.get(path), `${path} as it was`).toBe(bytes);
		}
		expect(d.files.has(`${THIRD}.put-back`), "the row put back is marked, as built").toBe(true);
		expect(listed(await runFind(d, FOLDERS, r.look)), "no row after Restore").toEqual([]);
	});
});
