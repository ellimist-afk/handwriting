import { beforeEach, describe, expect, it } from "vitest";
import { InlineInkStore, InlineInkHost } from "./InlineInkStore";
import { PageData, ParseResult, emptyPage } from "../model/PageData";
import { InkStroke } from "../ink/Stroke";

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	} as InkStroke;
}

function pageWith(id: string, ...strokeIds: string[]): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokeIds.map(stroke);
	return p;
}

function ok(data: PageData): ParseResult {
	return { data, recovered: false, damaged: false } as ParseResult;
}

class FakeHost implements InlineInkHost {
	sidecars = new Map<string, ParseResult>();
	scheduled: string[] = [];
	readPageId(path: string): string | null {
		return path === "note.md" ? "p1" : null;
	}
	async claimId(_path: string, proposedId: string): Promise<{ pageId: string }> {
		return { pageId: proposedId };
	}
	async loadSidecar(pageId: string): Promise<ParseResult | null> {
		return this.sidecars.get(pageId) ?? null;
	}
	scheduledPages: PageData[] = [];
	scheduleSidecar(pageId: string, page: PageData): void {
		this.scheduled.push(pageId);
		this.scheduledPages.push(page);
	}
	notify(): void {}
}

describe("InlineInkStore.reloadExternal", () => {
	let store: InlineInkStore;
	let host: FakeHost;

	beforeEach(() => {
		store = new InlineInkStore();
		host = new FakeHost();
		store.attachHost(host);
	});

	it("adopts remote strokes into a loaded, clean record", async () => {
		host.sidecars.set("p1", ok(pageWith("p1", "local-a")));
		await store.ensureLoaded("note.md");
		expect(store.strokes("note.md").map((s) => s.id)).toEqual(["local-a"]);

		host.sidecars.set("p1", ok(pageWith("p1", "local-a", "remote-b")));
		expect(await store.reloadExternal("note.md")).toBe(true);
		expect(store.strokes("note.md").map((s) => s.id)).toEqual(["local-a", "remote-b"]);
	});

	it("erasing everything remotely still reports a reload (the stale-pixels case)", async () => {
		host.sidecars.set("p1", ok(pageWith("p1", "a", "b")));
		await store.ensureLoaded("note.md");
		expect(store.strokes("note.md").length).toBe(2);

		host.sidecars.set("p1", ok(pageWith("p1")));
		expect(await store.reloadExternal("note.md")).toBe(true);
		expect(store.strokes("note.md").length).toBe(0);
	});

	it("identical content reports no reload (ios stat-misfire flicker)", async () => {
		host.sidecars.set("p1", ok(pageWith("p1", "a", "b")));
		await store.ensureLoaded("note.md");
		expect(await store.reloadExternal("note.md")).toBe(false);
		expect(store.strokes("note.md").length).toBe(2);
	});

	it("exposes the recorded page id for the poll", async () => {
		host.sidecars.set("p1", ok(pageWith("p1", "a")));
		await store.ensureLoaded("note.md");
		expect(store.pageIdOf("note.md")).toBe("p1");
		expect(store.pageIdOf("other.md")).toBe(null);
	});

	it("refuses a duplicate-locked record: the lock must not silently reset", async () => {
		host.sidecars.set("p1", ok(pageWith("p1", "a")));
		await store.ensureLoaded("note.md");
		store.markDuplicateLocked("note.md", "copy of note.md");

		host.sidecars.set("p1", ok(pageWith("p1", "a", "b")));
		expect(await store.reloadExternal("note.md")).toBe(false);
		expect(store.strokes("note.md").map((s) => s.id)).toEqual(["a"]);
	});

	it("refuses a record that was never loaded", async () => {
		expect(await store.reloadExternal("note.md")).toBe(false);
	});

	it("refuses without a host (session-memory mode)", async () => {
		const bare = new InlineInkStore();
		expect(await bare.reloadExternal("note.md")).toBe(false);
	});

	it("a sidecar caught mid-sync leaves the ink on screen", async () => {
		host.sidecars.set("p1", ok(pageWith("p1", "a", "b")));
		await store.ensureLoaded("note.md");

		const midWrite = ok(pageWith("p1"));
		midWrite.damaged = true;
		host.sidecars.set("p1", midWrite);
		expect(await store.reloadExternal("note.md")).toBe(false);
		expect(store.strokes("note.md").map((s) => s.id)).toEqual(["a", "b"]);
	});

	it("a sidecar that has gone leaves the only remaining copy alone", async () => {
		host.sidecars.set("p1", ok(pageWith("p1", "a")));
		await store.ensureLoaded("note.md");

		host.sidecars.delete("p1");
		expect(await store.reloadExternal("note.md")).toBe(false);
		expect(store.strokes("note.md").map((s) => s.id)).toEqual(["a"]);
		expect(store.pageIdOf("note.md")).toBe("p1");
		store.save("note.md");
		expect(host.scheduled).toContain("p1");
	});

	it("a future-locked reload keeps the session ink too", async () => {
		host.sidecars.set("p1", ok(pageWith("p1", "a")));
		await store.ensureLoaded("note.md");

		const future = ok(pageWith("p1"));
		future.futureVersion = 99;
		host.sidecars.set("p1", future);
		expect(await store.reloadExternal("note.md")).toBe(false);
		expect(store.strokes("note.md").map((s) => s.id)).toEqual(["a"]);
	});

	it("renders what it can from a newer-schema sidecar, still locked", async () => {
		const bare = new InlineInkStore();
		const h = new FakeHost();
		bare.attachHost(h);
		const future = ok(pageWith("p1", "from-the-future"));
		future.futureVersion = 99;
		h.sidecars.set("p1", future);

		await bare.ensureLoaded("note.md");
		expect(bare.strokes("note.md").map((s) => s.id)).toEqual(["from-the-future"]);
		bare.save("note.md");
		expect(h.scheduled).toEqual([]);
	});

	it("a damaged remote sidecar locks the record instead of rendering junk", async () => {
		host.sidecars.set("p1", ok(pageWith("p1", "a")));
		await store.ensureLoaded("note.md");

		const bad = ok(pageWith("p1"));
		bad.damaged = true;
		host.sidecars.set("p1", bad);
		await store.reloadExternal("note.md");
		expect(await store.reloadExternal("note.md")).toBe(false);
	});

	it("a sidecar that has gone leaves the note's images and unknown fields alone too", async () => {
		const page = pageWith("p1", "a");
		page.images = [{ id: "img-1", x: 10, y: 20, width: 100, height: 80, z: 0 }];
		page.unknownTop = { futureField: "keep-me" };
		host.sidecars.set("p1", ok(page));
		await store.ensureLoaded("note.md");

		host.sidecars.delete("p1");
		expect(await store.reloadExternal("note.md")).toBe(false);
		expect(store.strokes("note.md").map((s) => s.id)).toEqual(["a"]);

		store.save("note.md");
		const written = host.scheduledPages.at(-1);
		expect(written?.images.map((im) => im.id)).toEqual(["img-1"]);
		expect(written?.unknownTop).toEqual({ futureField: "keep-me" });
	});
});
