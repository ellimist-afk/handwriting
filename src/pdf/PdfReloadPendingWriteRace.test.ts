import { describe, expect, it } from "vitest";
import { PdfInkStore, type PdfInkHost } from "./PdfInkStore";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const ID = "pdf-1";

function stroke(id: string, page = 1, x = 10): InkStroke {
	const points = [
		{ x, y: 10, pressure: 0.5, t: 0 },
		{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
	];
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2,
		points,
		bbox: computeBBox(points, 4),
		createdAt: 0,
		page,
	};
}

function harness(diskStrokes: InkStroke[]) {
	const disk = { strokes: [...diskStrokes] };
	let pending: PageData | null = null;
	let scheduleCalls = 0;

	const host: PdfInkHost = {
		load: (id) =>
			Promise.resolve<ParseResult>({
				data: { ...emptyPage(id), surface: "pdf", strokes: [...disk.strokes] },
				recovered: false,
			}),
		schedule: (_id, data) => {
			scheduleCalls++;
			pending = data;
		},
		notice: () => {},
	};

	const store = new PdfInkStore();
	store.attachHost(host);
	return {
		store,
		disk,
		flush(): void {
			if (pending) disk.strokes = [...pending.strokes];
			pending = null;
		},
		pendingIds: (): string[] => (pending ? pending.strokes.map((s) => s.id) : []),
		scheduleCalls: (): number => scheduleCalls,
	};
}

describe("a poll-driven reload that lands while a write is still queued", () => {
	it("CALIBRATION: a commit only QUEUES a write; disk is untouched until the debounce fires", async () => {
		const h = harness([stroke("a")]);
		await h.store.ensureLoaded(ID);
		h.store.commit(ID, stroke("b"));

		expect(h.scheduleCalls(), "commit did not schedule a write at all").toBeGreaterThan(0);
		expect(h.pendingIds(), "the queued payload should carry the new stroke").toEqual(["a", "b"]);
		expect(h.disk.strokes.map((s) => s.id), "disk must NOT have it yet").toEqual(["a"]);
	});

	it("DROPS the unflushed stroke from the session on a SUCCESSFUL reload", async () => {
		const h = harness([stroke("a")]);
		await h.store.ensureLoaded(ID);
		h.store.commit(ID, stroke("b"));

		const changed = await h.store.reloadExternal(ID);

		expect(changed, "the reload reported no change, so this case did not run").toBe(true);
		expect(h.store.strokes(ID).map((s) => s.id)).toEqual(["a"]);
	});

	it("but the QUEUED payload still carries it, so a clean flush RECOVERS it", async () => {
		const h = harness([stroke("a")]);
		await h.store.ensureLoaded(ID);
		h.store.commit(ID, stroke("b"));
		await h.store.reloadExternal(ID);

		expect(h.pendingIds()).toEqual(["a", "b"]);
		h.flush();
		expect(h.disk.strokes.map((s) => s.id), "a clean flush should preserve it").toEqual(["a", "b"]);
	});

	it("THE LOSS: one more persist after the reload REPLACES the queue and b is gone from memory AND disk", async () => {
		const h = harness([stroke("a")]);
		await h.store.ensureLoaded(ID);
		h.store.commit(ID, stroke("b"));
		await h.store.reloadExternal(ID);

		h.store.save(ID);

		expect(h.pendingIds(), "the queue no longer carries b").toEqual(["a"]);
		h.flush();
		expect(h.disk.strokes.map((s) => s.id)).toEqual(["a"]);
		expect(h.store.strokes(ID).map((s) => s.id)).toEqual(["a"]);
	});

	it("CONTROL: with no pending write, a reload loses nothing", async () => {
		const h = harness([stroke("a")]);
		await h.store.ensureLoaded(ID);
		h.store.commit(ID, stroke("b"));
		h.flush();

		await h.store.reloadExternal(ID);
		expect(h.store.strokes(ID).map((s) => s.id)).toEqual(["a", "b"]);
		expect(h.disk.strokes.map((s) => s.id)).toEqual(["a", "b"]);
	});
});
