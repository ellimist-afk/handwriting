import { describe, expect, it } from "vitest";

import { InkStroke } from "../ink/Stroke";
import { InkOp, eraseRemovalIndices, invertInkOp } from "./InkHistory";
import { InlineInkStore } from "./InlineInkStore";

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#000",
		width: 2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 5, y: 5, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 5, height: 5 },
		createdAt: 0,
	};
}

describe("invertInkOp keeps the page identity", () => {
	const ops: InkOp[] = [
		{ type: "add", path: "a.md", pageId: "p1", strokes: [stroke("s")], indices: [0] },
		{ type: "remove", path: "a.md", pageId: "p1", strokes: [stroke("s")], indices: [0] },
		{ type: "move", path: "a.md", pageId: "p1", strokeIds: ["s"], dx: 3, dy: 4 },
		{
			type: "replace",
			path: "a.md",
			pageId: "p1",
			removed: [stroke("s")],
			removedAt: [0],
			inserted: [stroke("s1"), stroke("s2")],
			insertedAt: [0, 1],
		},
	];

	for (const op of ops) {
		it(`survives inverting a ${op.type}`, () => {
			expect(invertInkOp(op).pageId).toBe("p1");
		});

		it(`survives inverting a ${op.type} twice (undo then redo)`, () => {
			expect(invertInkOp(invertInkOp(op)).pageId).toBe("p1");
		});
	}

	it("stays undefined when it was never set, rather than inventing one", () => {
		const bare: InkOp = { type: "add", path: "a.md", strokes: [stroke("s")] };
		expect(invertInkOp(bare).pageId).toBeUndefined();
	});
});

describe("InlineInkStore.pathForPageId", () => {
	it("follows a note through a rename", async () => {
		const store = new InlineInkStore();
		store.attachHost({
			readPageId: (path) => (path === "old.md" ? "p1" : null),
			claimId: async (_p, id) => ({ pageId: id }),
			loadSidecar: async () => null,
			scheduleSidecar: () => {},
			notify: () => {},
		});
		await store.ensureLoaded("old.md");
		expect(store.pathForPageId("p1")).toBe("old.md");

		store.handleRename("old.md", "new.md");
		expect(store.pathForPageId("p1")).toBe("new.md");
		expect(store.pageIdOf("new.md")).toBe("p1");
	});

	it("returns null for a note that is not open, so an op is skipped not guessed", () => {
		const store = new InlineInkStore();
		expect(store.pathForPageId("nobody")).toBeNull();
	});
});

describe("eraseRemovalIndices", () => {
	const [a, b, c, d] = [stroke("a"), stroke("b"), stroke("c"), stroke("d")];
	const before = [a, b, c, d];

	it("reports positions in the pre-gesture list, not the shrinking one", () => {
		const erased = [
			{ stroke: b, index: 1 },
			{ stroke: d, index: 2 },
		];
		expect(eraseRemovalIndices(before, erased)).toEqual([1, 3]);
	});

	it("is unchanged for a single-stroke erase, which always worked", () => {
		expect(eraseRemovalIndices(before, [{ stroke: c, index: 2 }])).toEqual([2]);
	});

	it("compounds the way the bug did, across a long drag", () => {
		const erased = [
			{ stroke: b, index: 1 },
			{ stroke: c, index: 1 },
			{ stroke: d, index: 1 },
		];
		expect(eraseRemovalIndices(before, erased)).toEqual([1, 2, 3]);
	});

	it("keeps the reported index for a stroke the gesture never saw", () => {
		const piece = stroke("piece");
		expect(eraseRemovalIndices(before, [{ stroke: piece, index: 7 }])).toEqual([7]);
	});

	it("preserves the order the strokes were erased in", () => {
		const erased = [
			{ stroke: d, index: 3 },
			{ stroke: a, index: 0 },
		];
		expect(eraseRemovalIndices(before, erased)).toEqual([3, 0]);
	});
});
