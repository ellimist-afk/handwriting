import { describe, expect, it } from "vitest";
import { PageStore } from "./persistence/PageStore";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { emptyPage, serializePage } from "./model/PageData";
import type { InkStroke } from "./ink/Stroke";

const PAGE_ID = "recovered-shapes";
const HOME = ".handwriting";

class ListingAdapter extends FakeAdapter {
	async list(dir: string): Promise<{ files: string[]; folders: string[] }> {
		const prefix = dir.endsWith("/") ? dir : dir + "/";
		const files = [...this.files.keys()].filter((p) => p.startsWith(prefix));
		if (files.length === 0 && !this.dirs.has(dir)) throw new Error("no such folder: " + dir);
		return { files, folders: [] };
	}
}

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2,
		createdAt: 1,
		points: [
			{ x: 10, y: 20, pressure: 0.5, t: 0 },
			{ x: 30, y: 40, pressure: 0.5, t: 8 },
		],
		bbox: { x: 10, y: 20, width: 20, height: 20 },
	};
}

function sidecarText(): string {
	const page = emptyPage(PAGE_ID);
	page.surface = "inline";
	page.strokes.push(stroke("s0"));
	return serializePage(page);
}

describe("a page recovered from the trash is indistinguishable from an interrupted save", () => {
	function withTrashOnly() {
		const adapter = new ListingAdapter();
		adapter.externalWrite(`${HOME}/trash/${PAGE_ID}-1.json`, sidecarText());
		return { adapter, store: new PageStore({ vault: { adapter } }) };
	}

	it("the harness holds: the ink comes back from the trash as a real page", async () => {
		const { store } = withTrashOnly();
		const result = await store.load(PAGE_ID);
		expect(result).not.toBeNull();
		expect(result!.data.strokes.map((s) => s.id)).toEqual(["s0"]);
		expect(result!.damaged).toBeFalsy();
	});

	it("takes the interrupted-save branch: recovered, no damagedKeptAs, nothing to tell it apart", async () => {
		const { store } = withTrashOnly();
		const result = await store.load(PAGE_ID);

		expect(result!.recovered).toBe(true);
		expect(result!.damagedKeptAs).toBeUndefined();
		expect(!!result!.recovered && !result!.damagedKeptAs).toBe(true);

		expect(result!.problem).toContain("trash");
	});

	it("control: an ordinary load is not announced as a recovery at all", async () => {
		const adapter = new ListingAdapter();
		adapter.externalWrite(`${HOME}/${PAGE_ID}.json`, sidecarText());
		const store = new PageStore({ vault: { adapter } });
		const result = await store.load(PAGE_ID);

		expect(result!.data.strokes.map((s) => s.id)).toEqual(["s0"]);
		expect(result!.recovered).toBe(false);
		expect(!!result!.recovered && !result!.damagedKeptAs).toBe(false);
	});

	it("the docstring describes only the shape this is not", async () => {
		const { store } = withTrashOnly();
		const result = await store.load(PAGE_ID);
		expect(result!.recovered).toBe(true);
		expect(result!.data.strokes.length).toBeGreaterThan(0);
	});
});
