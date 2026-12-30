import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteCameras, setNoteCameraStore } from "./NoteCamera";

(globalThis as { window?: unknown }).window ??= globalThis;

const KEY = "handwriting:note-cameras";

interface Stored {
	v: number;
	cameras: Record<string, { zoom: number; left: number; top: number; at: number }>;
}

function store(initial: Stored | null = null) {
	const values = new Map<string, unknown>();
	if (initial) values.set(KEY, initial);
	const save = vi.fn((key: string, value: unknown) => void values.set(key, value));
	return { load: (key: string) => values.get(key) ?? null, save, read: () => values.get(KEY) as Stored | undefined };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(1_000_000);
	noteCameras.clear();
});
afterEach(() => {
	noteCameras.clear();
	vi.useRealTimers();
});

describe("a note's camera is kept on the device", () => {
	it("a fresh load gives back the camera a note had before the restart", () => {
		const s = store({ v: 1, cameras: { "Kept.md": { zoom: 0.5, left: 0, top: 600, at: 900_000 } } });
		setNoteCameraStore(s);
		expect(noteCameras.get("Kept.md")).toEqual({ zoom: 0.5, left: 0, top: 600 });
	});

	it("a save writes the whole key once, 500 ms after the last change", () => {
		const s = store();
		setNoteCameraStore(s);
		noteCameras.save("A.md", { zoom: 2, left: 40, top: 10 });
		vi.advanceTimersByTime(499);
		expect(s.save).not.toHaveBeenCalled();
		noteCameras.save("B.md", { zoom: 0.5, left: 0, top: 300 });
		vi.advanceTimersByTime(499);
		expect(s.save, "the second save restarts the 500 ms").not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(s.save).toHaveBeenCalledTimes(1);
		expect(s.save.mock.calls[0]?.[0]).toBe(KEY);
		expect(Object.keys(s.read()!.cameras).sort()).toEqual(["A.md", "B.md"]);
		expect(s.read()!.v).toBe(1);
		expect(s.read()!.cameras["B.md"]).toEqual({ zoom: 0.5, left: 0, top: 300, at: 1_000_499 });
	});

	it("zoom 1 at the origin removes the entry from storage too", () => {
		const s = store({ v: 1, cameras: { "Back.md": { zoom: 0.5, left: 0, top: 600, at: 900_000 } } });
		setNoteCameraStore(s);
		noteCameras.save("Back.md", { zoom: 1, left: 0, top: 0 });
		vi.advanceTimersByTime(500);
		expect(s.save).toHaveBeenCalledTimes(1);
		expect(s.read()!.cameras).not.toHaveProperty("Back.md");
	});

	it("a save equal to the kept camera writes nothing", () => {
		const s = store({ v: 1, cameras: { "Same.md": { zoom: 0.5, left: 0, top: 600, at: 900_000 } } });
		setNoteCameraStore(s);
		noteCameras.save("Same.md", { zoom: 0.5, left: 0, top: 600 });
		noteCameras.save("Absent.md", { zoom: 1, left: 0, top: 0 });
		vi.advanceTimersByTime(1000);
		expect(s.save).not.toHaveBeenCalled();
	});

	it("keeps 300 entries: the 301st save drops the oldest", () => {
		const s = store();
		setNoteCameraStore(s);
		for (let i = 0; i < 301; i++) {
			vi.setSystemTime(1_000_000 + i * 1000);
			noteCameras.save(`N${i}.md`, { zoom: 2, left: 0, top: i });
		}
		vi.advanceTimersByTime(500);
		const kept = Object.keys(s.read()!.cameras);
		expect(kept).toHaveLength(300);
		expect(kept).not.toContain("N0.md");
		expect(kept).toContain("N1.md");
		expect(kept).toContain("N300.md");
		expect(noteCameras.get("N0.md")).toBeNull();
	});

	it("a rename moves the entry in storage and a delete drops it", () => {
		const s = store({
			v: 1,
			cameras: {
				"Old.md": { zoom: 0.5, left: 0, top: 600, at: 900_000 },
				"Gone.md": { zoom: 2, left: 40, top: 0, at: 900_000 },
			},
		});
		setNoteCameraStore(s);
		noteCameras.handleRename("Old.md", "New.md");
		vi.advanceTimersByTime(500);
		expect(s.save, "the rename was not written").toHaveBeenCalledTimes(1);
		expect(Object.keys(s.read()!.cameras).sort()).toEqual(["Gone.md", "New.md"]);
		expect(s.read()!.cameras["New.md"]).toMatchObject({ zoom: 0.5, left: 0, top: 600 });
		noteCameras.handleDelete("Gone.md");
		vi.advanceTimersByTime(500);
		expect(s.save, "the delete was not written").toHaveBeenCalledTimes(2);
		expect(Object.keys(s.read()!.cameras)).toEqual(["New.md"]);
	});

	it("the unload clear empties memory, leaves storage as it was, and a save after it writes nothing", () => {
		const s = store({ v: 1, cameras: { "Kept.md": { zoom: 0.5, left: 0, top: 600, at: 900_000 } } });
		setNoteCameraStore(s);
		expect(noteCameras.get("Kept.md")).not.toBeNull();
		noteCameras.clear();
		expect(noteCameras.get("Kept.md")).toBeNull();
		noteCameras.save("Late.md", { zoom: 2, left: 0, top: 50 });
		vi.advanceTimersByTime(1000);
		expect(s.save).not.toHaveBeenCalled();
		expect(Object.keys(s.read()!.cameras)).toEqual(["Kept.md"]);
	});

	it("flush writes a pending change at once, and the 500 ms timer then writes nothing more", () => {
		const s = store();
		setNoteCameraStore(s);
		noteCameras.save("Quit.md", { zoom: 2, left: 0, top: 80 });
		noteCameras.flush();
		expect(s.save).toHaveBeenCalledTimes(1);
		expect(s.read()!.cameras["Quit.md"]).toMatchObject({ zoom: 2, left: 0, top: 80 });
		vi.advanceTimersByTime(1000);
		expect(s.save).toHaveBeenCalledTimes(1);
	});

	it("drops the paths the vault no longer has when asked, and writes the drop", () => {
		const s = store({
			v: 1,
			cameras: {
				"Here.md": { zoom: 0.5, left: 0, top: 600, at: 900_000 },
				"Gone.md": { zoom: 2, left: 40, top: 0, at: 900_000 },
			},
		});
		setNoteCameraStore(s);
		noteCameras.dropVanished((path) => path === "Here.md");
		expect(noteCameras.get("Gone.md")).toBeNull();
		expect(noteCameras.get("Here.md")).toEqual({ zoom: 0.5, left: 0, top: 600 });
		vi.advanceTimersByTime(500);
		expect(Object.keys(s.read()!.cameras)).toEqual(["Here.md"]);
	});

	it("reads a stored value it cannot use as no cameras, and never throws", () => {
		for (const bad of ["{", 42, { v: 2, cameras: {} }, { v: 1, cameras: { "X.md": { zoom: -1, left: 0, top: 0, at: 1 } } }]) {
			const values = new Map<string, unknown>([[KEY, bad]]);
			setNoteCameraStore({ load: (k) => values.get(k) ?? null, save: () => {} });
			expect(noteCameras.get("X.md")).toBeNull();
			noteCameras.clear();
		}
	});
});

it("a signed gap survives a store restart in the original fields only", () => {
	const s = store();
	setNoteCameraStore(s);
	const gap = { zoom: 2, left: -32, top: -11.25 };
	noteCameras.save("Near.md", gap);
	noteCameras.save("Flush.md", { zoom: 2, left: 0, top: 0 });
	noteCameras.flush();
	expect(s.read()?.cameras["Near.md"]).toEqual({ ...gap, at: Date.now() });
	noteCameras.clear();
	setNoteCameraStore(s);
	expect(noteCameras.get("Near.md")).toEqual(gap);
	expect(noteCameras.get("Flush.md")).toEqual({ zoom: 2, left: 0, top: 0 });
});

it("negative positions outside zoomed gap storage cannot replace a saved camera", () => {
	const s = store();
	setNoteCameraStore(s);
	const prior = { zoom: 1, left: 10, top: 12 };
	noteCameras.save("Kept.md", prior);
	for (const zoom of [.6, 1, 2]) {
		for (const [left, top] of [zoom > 1 ? [-8_000_001, -641] : [-1, -1], [-Infinity, -Infinity], [NaN, NaN]] as const) {
			noteCameras.save("Kept.md", { zoom, left, top: 0 });
			noteCameras.save("Kept.md", { zoom, left: 0, top });
			expect(noteCameras.get("Kept.md")).toEqual(prior);
		}
	}
});

it("a page left at its left edge in a wide pane is remembered there, and one read back from the device too", () => {
	const s = store({ v: 1, cameras: { "Read.md": { zoom: 2, left: -5000, top: 40, at: 1 }, "Far.md": { zoom: 2, left: -8_000_001, top: 40, at: 1 }, "At 100.md": { zoom: 1, left: -5, top: 0, at: 1 } } });
	setNoteCameraStore(s);
	const kept = { zoom: 1.95, left: -704.5, top: 30 };
	noteCameras.save("Wide.md", { zoom: 1.5, left: 10, top: 30 });
	noteCameras.save("Wide.md", kept);
	expect(noteCameras.get("Wide.md")).toEqual(kept);
	expect(noteCameras.get("Read.md")).toEqual({ zoom: 2, left: -5000, top: 40 });
	expect([noteCameras.get("Far.md"), noteCameras.get("At 100.md")]).toEqual([null, null]);
	noteCameras.flush();
	setNoteCameraStore(s);
	expect(noteCameras.get("Wide.md")).toEqual(kept);
});

it("a zoom saved during a spread reopens at most at 800%", () => {
	const a = store({ v: 1, cameras: { "old.md": { zoom: 8.4, left: 0, top: 80, at: 1 } } });
	setNoteCameraStore(a);
	expect(noteCameras.get("old.md")).toEqual({ zoom: 8, left: 0, top: 80 });
	noteCameras.save("new.md", { zoom: 8.4, left: 5, top: 90 });
	noteCameras.flush();
	setNoteCameraStore(a);
	expect(noteCameras.get("new.md")).toEqual({ zoom: 8, left: 5, top: 90 });
});
