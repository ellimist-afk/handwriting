import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { inlineInk } from "./InkOverlay";
import { AGES, Book, CASES, cutOne, inkOf, LINE, middleOf, newNote, pane, REACH, runCase, startDevices, stopDevices, TAKES, x0, x1, yAt } from "./cutTwiceRig.test.util";

beforeEach(() => {
	vi.useFakeTimers();
	startDevices();
});
afterEach(stopDevices);

describe.each(CASES)("$name", (c) => {
	for (const age of AGES) for (const takes of TAKES) {
		if (age === "after the second cut" && !c.last) continue;
		it(`copied in the file list, the other device's file ${age}, its eraser took ${takes}`, async () => {
			const done = await runCase(c, "copied in the file list", age, takes);
			if (!done) return;
			const { d, book } = done;
			expect(book.check(d.strokes()).lost, "gone from the screen").toEqual([]);
			expect(book.check(d.saved()).lost, "gone from the file").toEqual([]);
		});
	}
});

const tilted = (s: InkStroke): InkStroke => ({ ...s, points: s.points.map((p) => ({ ...p, tiltX: p.tiltX ?? 0, tiltY: p.tiltY ?? 0 })) });
describe("the copy is opened and cut while the note's save still waits", () => {
	for (const kind of ["flat", "pen", "slope", "two"] as const) for (const slow of [0, 3_000, 40_000, -1]) for (const seen of ["at once", "after the copy was opened", "after the copy was cut"] as const) for (const wait of [100, 2_000]) {
		it(`${kind}, the disk ${slow < 0 ? "refuses the copy's id" : `takes ${slow} ms for the copy's id`}, the plugin sees the copy ${seen}, the cut comes after ${wait} ms`, async () => {
			const main = tilted(inkOf(kind, "line", LINE)), book = new Book();
			book.add(main);
			const n = await newNote([main]);
			const cut = (x: number): void => {
				const s = n.strokes().find((t) => x0(t) < x && x1(t) > x)!;
				book.ring(x, REACH);
				n.erase(x, yAt(s, x));
			};
			cut(300);
			await n.land();
			cut(100);
			await vi.advanceTimersByTimeAsync(100);
			expect(n.store.hasQueuedWrite(n.id), "premise: the second cut's save waits").toBe(true);
			const vault = n.r.plugin.app.vault, process = vault.process;
			vault.process = async (f: { path: string }, fn: (data: string) => string) => {
				if (f.path === n.copy) {
					if (slow > 0) await new Promise((done) => setTimeout(done, slow));
					if (slow < 0) throw new Error("EBUSY: the note is held by another program");
				}
				return process(f, fn);
			};
			n.r.texts.set(n.copy, n.r.texts.get(n.path)!);
			const look = (): void => n.r.plugin.checkPageIdentity(n.copy);
			if (seen === "at once") look();
			await inlineInk.ensureLoaded(n.copy, true);
			if (seen === "after the copy was opened") look();
			const other = pane(n.copy);
			await vi.advanceTimersByTimeAsync(wait);
			const m = middleOf(other.strokes());
			const cutThere = m && !inlineInk.isDuplicateLocked(n.copy) ? cutOne({ path: n.copy }, m.id, 201, yAt(m, 201), 7).map((s) => s.id) : [];
			if (seen === "after the copy was cut") look();
			let met = 0;
			for (let i = 0; i < 600; i++) {
				await vi.advanceTimersByTimeAsync(100);
				const page = n.store.latestUnlanded(n.id)?.strokes ?? n.saved();
				if (page.some((s) => cutThere.includes(s.id))) met++;
			}
			await inlineInk.ensureLoaded(n.path, true);
			await inlineInk.ensureLoaded(n.copy, true);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(met, "a piece the copy cut stood on the first note's page").toBe(0);
			expect(book.check(n.strokes()), "the first note").toEqual({ lost: [], twice: [] });
			expect(book.check(n.saved()), "the first note's file").toEqual({ lost: [], twice: [] });
		});
	}
});
