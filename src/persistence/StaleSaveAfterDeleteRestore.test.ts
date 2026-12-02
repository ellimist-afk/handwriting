// A save held then failing as the note is deleted, a later batch that adds a stroke drawn after it, then restored.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageStore } from "./PageStore";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, pageOf, pageText, paths } from "../../test/recover/findHarness";

const F = ".handwriting";
const LIVE = `${F}/X.json`;
const OLDER_COPY = `${F}/trash/X-1000.json`;
const CLOCK = 5000;

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	undoWindow();
});

function strokeIds(text: string | undefined): string {
	if (text === undefined) return "absent";
	try {
		return JSON.stringify((JSON.parse(text) as { strokes?: { id: string }[] }).strokes?.map((s) => s.id) ?? null);
	} catch {
		return "unparseable";
	}
}

// The note's live ink file, and an older plain copy of its id in the trash; each failed write is logged with its strokes.
function disk(): { d: ListingAdapter; failed: string[] } {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.externalWrite(LIVE, pageText("X", ["a", "b"]));
	d.externalWrite(OLDER_COPY, pageText("X", ["old1", "old2"]));
	const failed: string[] = [];
	const write = d.write.bind(d);
	d.write = async (path: string, data: string) => {
		try {
			await write(path, data);
		} catch (err) {
			failed.push(`${path} ${strokeIds(data)}`);
			throw err;
		}
	};
	return { d, failed };
}

// The real store on that disk; faked: the disk (a held then failing write) and the clock.
const storeOn = (d: ListingAdapter) => new PageStore({ vault: { adapter: d } }, F, () => CLOCK);

async function settle(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

function trash(d: ListingAdapter): string[] {
	return paths(d)
		.filter((p) => p.startsWith(`${F}/trash/`))
		.map((p) => `${p} ${strokeIds(d.files.get(p))}`);
}

type Where = "chain" | "pending" | "none";

// Saved ["older"]; a save of ["newer"] held at the disk; `later` drawn after it, left in `pending` or consumed into the
// page chain (or, with "none", no later batch); the note deleted; the held save fails.
async function failThenDelete(d: ListingAdapter, failed: string[], later: string[], where: Where): Promise<void> {
	const store = storeOn(d);
	const inside = store as unknown as { pending: Map<string, unknown>; inFlight: Map<string, unknown[]> };
	store.schedule("X", pageOf("X", ["older"]));
	await settle();
	let release: () => void = () => {};
	d.writeGate = new Promise<void>((r) => (release = r));
	const attempts = d.writeAttempts;
	store.schedule("X", pageOf("X", ["newer"]));
	await vi.advanceTimersByTimeAsync(800);
	expect(d.writeAttempts, "precondition: the save of the newer state reached the disk and is held").toBe(attempts + 1);
	if (where !== "none") store.schedule("X", pageOf("X", later));
	if (where === "chain") await vi.advanceTimersByTimeAsync(800);
	expect(inside.pending.has("X"), `precondition: the later batch is in pending: ${where === "pending"}`).toBe(where === "pending");
	expect(inside.inFlight.get("X")?.length, "precondition: saves consumed and not yet ended").toBe(where === "chain" ? 2 : 1);
	expect(d.writeAttempts, "precondition: only the held save has reached the disk").toBe(attempts + 1);
	d.failWriteTimes = 1;
	const removal = store.remove("X");
	d.writeGate = null;
	release();
	await removal;
	await settle();
	expect(d.failWriteTimes, "precondition: the held save failed").toBe(0);
	expect(failed, "precondition: the failure was the held save of the newer state").toEqual([`${LIVE}.tmp ["newer"]`]);
}

// What a store opening the note after its restore shows: the ids of its strokes, or null for no page.
async function restored(d: ListingAdapter): Promise<string[] | null> {
	const back = await storeOn(d).load("X");
	return back?.data?.strokes?.map((s) => s.id) ?? null;
}

async function cell(name: string, later: string[], where: Where): Promise<string[] | null> {
	const { d, failed } = disk();
	await failThenDelete(d, failed, later, where);
	console.log(`CELL ${name}: trash ${trash(d).join(" | ")}; live ${strokeIds(d.files.get(LIVE))}; failed ${failed.join(" | ")}`);
	expect(d.files.has(LIVE), "precondition: the note's ink left its live name").toBe(false);
	expect(d.files.get(OLDER_COPY), "precondition: the older plain copy is in the trash").toBe(pageText("X", ["old1", "old2"]));
	const opened = await restored(d);
	console.log(`CELL ${name}: restore opens ${JSON.stringify(opened)}`);
	return opened;
}

it("a later batch that adds a stroke, consumed into the page chain before the delete; the held save fails; the restore opens the added stroke", async () => {
	expect(await cell("note stale, chain", ["newer", "added"], "chain"), "the restore opens the later batch").toEqual(["newer", "added"]);
});

it("a later batch that adds a stroke, still in pending at the delete; the held save fails; the restore opens the added stroke", async () => {
	expect(await cell("note stale, pending", ["newer", "added"], "pending"), "the restore opens the later batch").toEqual(["newer", "added"]);
});

it("control: no later batch; the held save fails; the restore opens the failed save, the newest state", async () => {
	expect(await cell("note stale control", [], "none"), "the restore opens the failed save").toEqual(["newer"]);
});
