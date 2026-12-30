import { describe, expect, it } from "vitest";
import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { PageData, emptyPage, serializePage } from "../model/PageData";

(globalThis as { window?: unknown }).window = globalThis;

const TMP = ".handwriting/X+save-local.json.tmp";

function pageOf(id: string, ...labels: string[]): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = labels.map((l) => ({
		id: l,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
	})) as PageData["strokes"];
	return p;
}

class PartialTmpWrite extends FakeAdapter {
	failNextTmp = true;
	override async write(path: string, data: string): Promise<void> {
		if (this.failNextTmp && path.endsWith(".tmp")) {
			this.failNextTmp = false;
			this.externalWrite(path, data.slice(0, Math.floor(data.length / 2)));
			throw new Error("ENOSPC: no space left on device");
		}
		return super.write(path, data);
	}
}

describe("a partial .tmp left by this store's own failed write", () => {
	it("is overwritten by the retry: no conflict copy, no announcement", async () => {
		const fake = new PartialTmpWrite();
		fake.dirs.add(".handwriting");
		fake.externalWrite(".handwriting/X.json", serializePage(pageOf("X", "base")));
		const store = new PageStore({ vault: { adapter: fake } });
		await store.load("X");
		const conflicts: string[] = [];
		store.onConflict = (_id, keptAs) => conflicts.push(keptAs);

		await store.saveNow("X", pageOf("X", "base", "mine"));
		expect(fake.files.has(TMP), "precondition: the failed write left a partial .tmp").toBe(true);
		await store.flush();

		const kept = [...fake.files.keys()].filter((p) => p.includes(".conflict-"));
		expect(kept, "the store's own partial .tmp was kept as a conflict copy").toEqual([]);
		expect(conflicts, "the store's own partial .tmp was announced").toEqual([]);
		expect(fake.files.get(".handwriting/X.json")).toContain('"mine"');
	});
});

describe("a .tmp name this store gave up when the note was deleted", () => {
	it("is no longer its own: a foreign .tmp at that name is kept by the next save", async () => {
		const fake = new PartialTmpWrite();
		fake.dirs.add(".handwriting");
		fake.externalWrite(".handwriting/X.json", serializePage(pageOf("X", "base")));
		const store = new PageStore({ vault: { adapter: fake } });
		await store.load("X");
		const conflicts: string[] = [];
		store.onConflict = (_id, keptAs) => conflicts.push(keptAs);

		await store.saveNow("X", pageOf("X", "base", "mine"));
		expect(fake.files.has(TMP), "precondition: the failed write left a partial .tmp").toBe(true);

		await store.remove("X");
		expect(fake.files.has(TMP), "precondition: the .tmp was recycled").toBe(false);

		fake.externalWrite(TMP, serializePage(pageOf("X", "foreign")));

		await store.saveNow("X", pageOf("X", "again"));

		const holdsForeign = [...fake.files.values()].some((text) => text.includes('"id":"foreign"'));
		expect(holdsForeign, "the foreign .tmp was overwritten by this store's save").toBe(true);
		const kept = [...fake.files.keys()].filter((p) => p.includes(".conflict-"));
		expect(kept.some((p) => fake.files.get(p)!.includes('"id":"foreign"')), "kept as a conflict copy").toBe(true);
		expect(fake.files.get(".handwriting/X.json")).toContain('"again"');
	});
});
