/**
 * Old ink is never settled again: a note saved before smooth ink, opened and saved, keeps its pen strokes byte for
 * byte. Driven through the real InlineInkStore and PageStore over the fake adapter, as InlinePersistence.test.ts is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parsePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { type InlineInkHost, InlineInkStore } from "./InlineInkStore";

const NOTE = "n.md";
const PID = "pid";
const FINAL = ".handwriting/pid.json";

/** Two decimals, as every saved build writes x and y (PageData.ts packPoints / packPointsV2). */
const r2 = (v: number): number => Math.round(v * 100) / 100;

/** A freehand pen stroke as an older build saved it: a wave with a tremor the fit would take out. */
function freehand(id: string): InkStroke {
	const points = Array.from({ length: 60 }, (_, i) => ({
		x: r2(20 + i * 3), y: r2(100 + 10 * Math.sin(i / 10) + 0.6 * Math.sin(i * 2.7)), pressure: 0.5, t: i * 8,
	}));
	return { id, color: "#112233", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 };
}

function dot(id: string): InkStroke {
	const points = [{ x: 400, y: 400, pressure: 0.5, t: 0 }, { x: 400, y: 400, pressure: 0.5, t: 8 }];
	return { id, color: "#112233", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 2 };
}

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
});
afterEach(() => vi.useRealTimers());

describe("a note saved before smooth ink", () => {
	it("opened and saved: its pen strokes are byte for byte the same on disk", async () => {
		const fake = new FakeAdapter();
		const store = new PageStore({ vault: { adapter: fake } });
		const ink = new InlineInkStore();
		const host: InlineInkHost = {
			readPageId: () => PID,
			claimId: async () => ({ pageId: PID }),
			loadSidecar: async (id) => store.load(id),
			scheduleSidecar: (id, page) => store.schedule(id, page),
			scheduleSidecarNow: (id, page) => store.saveNow(id, page),
			notify: () => {},
		};
		ink.attachHost(host);
		const file = JSON.stringify({ schemaVersion: 1, pageId: PID, surface: "inline", textBoxes: [], images: [], strokes: [freehand("A")] });
		fake.externalWrite(FINAL, file);
		/** Stroke A as the file holds it, read by the same reader the save is read back with. */
		const want = JSON.stringify(parsePage(file, PID).data.strokes[0]);

		await ink.ensureLoaded(NOTE);
		expect(JSON.stringify(ink.strokes(NOTE).find((s) => s.id === "A")), "the open changed the stroke").toBe(want);
		// A later stroke makes the note save.
		ink.commit(NOTE, dot("B"));
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);

		const onDisk = parsePage(fake.files.get(FINAL)!, PID).data.strokes;
		expect(onDisk.map((s) => s.id)).toEqual(["A", "B"]);
		expect(JSON.stringify(onDisk[0])).toBe(want);
	});
});
