import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { resetForks } from "./ForkResolution";
import { computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";

const F = ".handwriting";
const T = F + "/trash";
const P = "11111111-2222-3333-4444-555555555555";
const LIVE = F + "/" + P + ".json";
const CARRIER = LIVE + ".flush";
const X: Record<string, number> = { base: 20, here: 50, newest: 360 };
const ink = (id: string) => {
	const x = X[id]!;
	const points = [
		{ x, y: 15, pressure: 0.5, t: 0 },
		{ x: x + 8, y: 23, pressure: 0.75, t: 16 },
	];
	return { id, points, bbox: computeBBox(points, 2), tool: "pen" as const, color: "#123456", width: 2, createdAt: 101 };
};
const note = (names: string[]): PageData => ({ ...emptyPage(P), surface: "inline" as const, strokes: names.map(ink) });
const ids = (xs: readonly { id: string }[] = []) => xs.map((x) => x.id);

class Disk extends FakeAdapter {
	onRead: ((path: string) => void) | null = null;
	constructor() {
		super();
		this.dirs.add(F);
		this.dirs.add(T);
		this.refuseRenameOntoFile = true;
	}
	override async read(path: string): Promise<string> {
		const raw = await super.read(path);
		this.onRead?.(path);
		return raw;
	}
}
const store = (d: Disk) => new PageStore({ vault: { adapter: d } } as never, F, () => Date.now());

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.setSystemTime(1797818400000);
	resetForks();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	resetForks();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

for (const what of ["the app is ended before its save writes", "its save lands", "no newer carrier"] as const)
	it("a landed save reads its carrier back while the flush writes a newer one: " + what, async () => {
		const d = new Disk();
		const pages = store(d);
		d.externalWrite(LIVE, serializePage(note(["base"])));
		await pages.load(P);
		pages.schedule(P, note(["base", "here"]));
		pages.flushDispatch();
		const first = d.files.get(CARRIER);
		expect(first, "premise: this session's carrier is on the disk").toBeDefined();
		let hits = 0;
		let newer: string | undefined;
		d.onRead = (path) => {
			if (what === "no newer carrier" || hits || path !== CARRIER) return;
			hits++;
			pages.schedule(P, note(["base", "here", "newest"]));
			pages.flushDispatch();
			newer = d.files.get(CARRIER);
			if (what === "the app is ended before its save writes") d.failWriteTimes = 1000;
		};
		for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1);
		d.onRead = null;
		d.failWriteTimes = 0;

		if (what === "no newer carrier") {
			expect(ids(parsePage(d.files.get(LIVE)!, P).data.strokes), "premise: the save landed").toEqual(["base", "here"]);
			expect([...d.files.keys()], "this session's carrier goes, as before").toEqual([LIVE]);
			return;
		}
		expect(hits, "premise: the flush ran while the save read its carrier").toBe(1);
		expect(newer, "premise: the flush wrote a newer carrier").not.toBe(first);
		if (what === "its save lands") {
			expect(ids(parsePage(d.files.get(LIVE)!, P).data.strokes), "the new stroke's save landed").toEqual(["base", "here", "newest"]);
			expect([...d.files.keys()], "the newer carrier goes once the save holding its stroke lands").toEqual([LIVE]);
			return;
		}
		expect(ids(parsePage(d.files.get(LIVE)!, P).data.strokes), "premise: the first save landed, the second never wrote").toEqual(["base", "here"]);
		expect(d.files.get(CARRIER), "the newer carrier, the new stroke's only copy, is on the disk byte for byte").toBe(newer);
		const cold = await store(d).load(P);
		expect(ids(cold?.data.strokes), "a cold start opens the new stroke").toEqual(["base", "here", "newest"]);
	});
