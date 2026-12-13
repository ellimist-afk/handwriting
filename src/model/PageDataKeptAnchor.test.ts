/** A stroke's kept anchors in the page file: round trip, rounding, order, cap, a bad list kept as found, none when empty. */
import { describe, expect, it } from "vitest";
import { emptyPage, parsePage, readLineAnchor, serializePage } from "./PageData";
import { computeBBox, type InkStroke, type LineAnchor } from "../ink/Stroke";

const live = (): LineAnchor => ({ line: 5, top: 240, y: 252, key: 11, width: 280, fontPx: 26, above: 7 });
const entry = (width: number) => ({ line: 5, top: 160.12345, y: 251.987, key: 11, width, fontPx: 26.00049, above: 9 });

type File = { strokes: { lineAnchor: Record<string, unknown> }[] };

/** One stroke carrying `a` written (its file `kept` set to `fileKept` when given), read back, and written again. */
function trip(a: LineAnchor, fileKept?: unknown) {
	const points = [{ x: 10, y: 260, pressure: 0.5, t: 0 }, { x: 40, y: 270, pressure: 0.5, t: 1 }];
	const s = { id: "k1", tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1, lineAnchor: a } as InkStroke;
	const page = JSON.parse(serializePage({ ...emptyPage("p"), strokes: [s] })) as File;
	if (fileKept !== undefined) page.strokes[0]!.lineAnchor.kept = fileKept;
	const json = JSON.stringify(page);
	const back = parsePage(json, "p").data.strokes[0]!;
	return { file: page.strokes[0]!.lineAnchor, back, again: (JSON.parse(serializePage(parsePage(json, "p").data)) as File).strokes[0]!.lineAnchor };
}

describe("kept anchors in the page file", () => {
	it("round trip: written rounded as the live anchor is, read back in order", () => {
		const { file, back } = trip({ ...live(), kept: [entry(420), entry(600)] });
		expect(file.kept).toEqual([
			{ line: 5, top: 160.123, y: 251.99, key: 11, width: 420, fontPx: 26, above: 9 },
			{ line: 5, top: 160.123, y: 251.99, key: 11, width: 600, fontPx: 26, above: 9 },
		]);
		expect(back.lineAnchor?.kept?.map((e) => e.width)).toEqual([420, 600]);
		expect(back.lineAnchor?.kept?.[0]).toEqual({ line: 5, top: 160.123, y: 251.99, key: 11, width: 420, fontPx: 26, above: 9 });
	});

	it("no kept part when the list is empty or absent", () => {
		expect("kept" in trip({ ...live(), kept: [] }).file).toBe(false);
		expect("kept" in trip(live()).file).toBe(false);
		expect(trip(live()).back.lineAnchor?.kept).toBeUndefined();
	});

	it("a list this build cannot read in full is kept as found and the anchor reads with none", () => {
		const bad = [
			[{ ...entry(420), above: undefined }],
			[entry(420), { ...entry(600), key: -1 }],
			[{ ...entry(420), later: 1 }],
			[entry(420), entry(500), entry(600)],
			"not a list",
		];
		for (const kept of bad) {
			const found = JSON.parse(JSON.stringify(kept)) as unknown;
			const { back, again } = trip(live(), found);
			expect(back.lineAnchor?.kept, JSON.stringify(kept)).toBeUndefined();
			expect(back.lineAnchor?.line).toBe(5);
			expect(again.kept, JSON.stringify(kept)).toEqual(found);
		}
	});

	it("an entry that keeps anchors of its own is refused before it is read: a list nested deep reads without throwing", () => {
		let o: Record<string, unknown> = entry(420);
		for (let i = 0; i < 100_000; i++) o = { ...entry(420), kept: [o] };
		let err: string | null = null;
		let a: LineAnchor | undefined;
		try {
			a = readLineAnchor({ ...live(), kept: [o] });
		} catch (e) {
			err = String(e).slice(0, 120);
		}
		expect({ err, line: a?.line, kept: a?.kept }, "read with no kept list, nothing thrown").toEqual({ err: null, line: 5, kept: undefined });
	});
});
