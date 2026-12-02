/** Measure: the other device's file lands before a reopened presentation's first load, and a closed presentation's waiting save then lands. Reports; asserts only the road. */
import { describe, expect, it, vi } from "vitest";
import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { type InkPoint, type InkStroke, computeBBox } from "../ink/Stroke";
import { emptyPage, type PageData, parsePage, serializePage } from "../model/PageData";
import { pageOfSlide, sectionHashes, slidesSidecarId } from "../slides/SlidesInkSurface";

const DECK_ID = "deck-cold-open-drain";
const DECK_SOURCE = "slide 0\n\n---\n\nslide 1\n\n---\n\nslide 2";
const SID = slidesSidecarId(DECK_ID);
const LIVE = `.handwriting/${SID}.json`;

let createdAt = 1_757_950_000_000;
function stroke(id: string, x0: number, y0: number): InkStroke {
	const points: InkPoint[] = Array.from({ length: 12 }, (_, i) => ({ x: x0 + i * 1.5, y: y0 + i, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#1e2a3b", width: 2.2, points, bbox: computeBBox(points, 4.4), createdAt: createdAt++, page: pageOfSlide(0) };
}

function deckPage(strokes: InkStroke[]): PageData {
	return {
		...emptyPage(SID), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
		slides: sectionHashes(DECK_SOURCE).map((hash, index) => ({ index, hash })),
		strokes,
	};
}

function reach(ok: boolean, what: string): void {
	if (!ok) throw new Error(`ROAD NOT REACHED: ${what}`);
}

function ids(text: string): string {
	return parsePage(text, SID).data.strokes.map((s) => s.id).sort().join(",");
}

describe("S3 measure: a cold open on the other device's file, then a closed presentation's waiting save", () => {
	it("S3: F1 lands before B's first load; B shows it and never draws; A's waiting save lands; after a relaunch, is the other device's stroke on disk", async () => {
		const adapter = new FakeAdapter();
		adapter.dirs.add(".handwriting");
		const store = new PageStore({ vault: { adapter } } as never);
		const notices: string[] = [];
		store.onConflict = (_id, kept) => void notices.push(kept);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		adapter.externalWrite(LIVE, serializePage(deckPage([stroke("x", 100, 100)])));
		const a = await store.load(SID);
		reach(a !== null && a.data.strokes.length === 1, "A read H0");
		// The other device's file lands while A is closed with its stroke waiting; B opens and its first load reads it.
		adapter.externalWrite(LIVE, serializePage(deckPage([stroke("x", 100, 100), stroke("remote", 200, 150)])));
		const b = await store.load(SID);
		reach(b !== null && b.data.strokes.map((s) => s.id).sort().join(",") === "remote,x", "B's first load read F1");
		await store.saveNow(SID, { ...a!.data, strokes: [...a!.data.strokes, stroke("mine", 320, 260)] });
		await store.flush();
		const ink = (): string => [...adapter.files.entries()].filter(([p]) => p.startsWith(".handwriting/")).sort(([x], [y]) => x.localeCompare(y))
			.map(([p, text]) => `${p.slice(".handwriting/".length)} {${ids(text)}}`).join("; ");
		const afterSave = ink();
		// Relaunch: a new store reads the disk. B held "remote" only in memory and never saved.
		const relaunched = await new PageStore({ vault: { adapter } } as never).load(SID);
		reach(relaunched !== null, "the relaunch read the live file");
		const holding = [...adapter.files.entries()].filter(([p, text]) => p.startsWith(".handwriting/") && ids(text).split(",").includes("remote")).map(([p]) => p);
		console.log(`S3 FACTS: after A's save: ink ${afterSave}; relaunch reads [${relaunched!.data.strokes.map((s) => s.id).sort().join(",")}]; ` +
			`files holding remote [${holding.join(", ")}]; notices ${JSON.stringify(notices)}`);
		console.log(`S3 RESULT: the other device's stroke is ${holding.length > 0 ? "ON disk (green)" : "on NO file (red)"}`);
		expect(relaunched).not.toBeNull();
	});
});
