import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newPageWriter, PageStore } from "./PageStore";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, pageOf, pageText, paths } from "../../test/recover/findHarness";

const F = ".handwriting";
const LIVE = `${F}/X.json`;
const SAVE_TMP = `${F}/X+save-local.json.tmp`;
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

const storeOn = (d: ListingAdapter) => new PageStore({ vault: { adapter: d } }, F, () => CLOCK);

async function settle(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

function trash(d: ListingAdapter): string[] {
	return paths(d)
		.filter((p) => p.startsWith(`${F}/trash/`))
		.map((p) => `${p} ${strokeIds(d.files.get(p))}`);
}

async function twoPanesFailThenDelete(d: ListingAdapter, failed: string[]): Promise<void> {
	const store = storeOn(d);
	const inside = store as unknown as { pending: Map<string, unknown>; inFlight: Map<string, unknown[]> };
	const paneA = newPageWriter("paneA");
	const paneB = newPageWriter("paneB");
	store.schedule("X", pageOf("X", ["s1"]), paneA);
	await settle();
	expect(strokeIds(d.files.get(LIVE)), "precondition: pane A's first save is live").toBe(JSON.stringify(["s1"]));
	let release: () => void = () => {};
	d.writeGate = new Promise<void>((r) => (release = r));
	const attempts = d.writeAttempts;
	store.schedule("X", pageOf("X", ["s1", "sA"]), paneA);
	await vi.advanceTimersByTimeAsync(800);
	expect(d.writeAttempts, "precondition: pane A's save of sA reached the disk and is held").toBe(attempts + 1);
	store.schedule("X", pageOf("X", ["s1", "sB"]), paneB);
	await vi.advanceTimersByTimeAsync(800);
	expect(inside.pending.has("X"), "precondition: pane B's batch has left pending").toBe(false);
	expect(inside.inFlight.get("X")?.length, "precondition: pane B's batch waits in the page chain behind A's save").toBe(2);
	expect(d.writeAttempts, "precondition: only pane A's held save has reached the disk").toBe(attempts + 1);
	d.failWriteTimes = 1;
	const removal = store.remove("X");
	d.writeGate = null;
	release();
	await removal;
	await settle();
	expect(d.failWriteTimes, "precondition: the held save failed").toBe(0);
	expect(failed, "precondition: the failure was pane A's held save of sA").toEqual([`${SAVE_TMP} ["s1","sA"]`]);
}

async function twoPanesDeleted(cell: string): Promise<ListingAdapter> {
	const { d, failed } = disk();
	await twoPanesFailThenDelete(d, failed);
	console.log(`CELL ${cell}: trash ${trash(d).join(" | ")}; live ${strokeIds(d.files.get(LIVE))}; failed ${failed.join(" | ")}`);
	expect(d.files.has(LIVE), "precondition: the page's ink left its live name").toBe(false);
	expect(d.files.get(OLDER_COPY), "precondition: the older plain copy is in the trash").toBe(pageText("X", ["old1", "old2"]));
	return d;
}

it("two panes on one page, the waiting batch the other pane's: after the delete the trash copies together hold both panes' strokes", async () => {
	const d = await twoPanesDeleted("two panes, trash");
	const held = paths(d)
		.filter((p) => p.startsWith(`${F}/trash/X-`) && p !== OLDER_COPY)
		.flatMap((p) => (JSON.parse(d.files.get(p) ?? "{}") as { strokes?: { id: string }[] }).strokes?.map((s) => s.id) ?? []);
	console.log(`CELL two panes, trash: copies hold ${JSON.stringify([...new Set(held)].sort())}`);
	expect([...new Set(held)].sort(), "the trash copies hold pane A's and pane B's strokes").toEqual(["s1", "sA", "sB"]);
});

it.fails("known limit: two panes on one page, the waiting batch the other pane's: after the restore both panes' strokes show", async () => {
	const d = await twoPanesDeleted("two panes, restore");
	const back = await storeOn(d).load("X");
	const opened = back?.data?.strokes?.map((s) => s.id) ?? null;
	console.log(`CELL two panes, restore: restore opens ${JSON.stringify(opened)}`);
	expect(opened, "the restore shows pane A's and pane B's strokes").toEqual(expect.arrayContaining(["sA", "sB"]));
});
