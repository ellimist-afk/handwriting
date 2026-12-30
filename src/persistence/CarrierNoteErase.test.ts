import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installFakeWindow } from "../../test/routerHarness";
installFakeWindow();

import { FakeAdapter } from "./FakeAdapter";
import { PageStore, contentStamp } from "./PageStore";
import { InlineInkStore } from "../inline/InlineInkStore";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const PATH = "note.md";
const ID = "p1";
const LIVE = ".handwriting/p1.json";
const CARRIER = `${LIVE}.flush`;

function stroke(id: string, x: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x, y: 0, pressure: 0.5, t: 0 }, { x: x + 10, y: 0, pressure: 0.5, t: 8 }],
		bbox: { x, y: 0, width: 10, height: 0 },
	};
}
const ids = (page: PageData): string[] => page.strokes.map((s) => s.id);
const idsIn = (text: string | undefined): string[] => (text === undefined ? [] : ids(parsePage(text, ID).data));

let fake: FakeAdapter;
let store: PageStore;
let note: InlineInkStore;
let tmpWrites: number;

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	fake = new FakeAdapter();
	const page = emptyPage(ID);
	page.surface = "inline";
	page.strokes = [stroke("a", 0)];
	fake.files.set(LIVE, serializePage(page));
	fake.mtimes.set(LIVE, ++fake.clock);
	store = new PageStore({ vault: { adapter: fake } }, ".handwriting");
	note = new InlineInkStore();
	note.attachHost({
		readPageId: (p: string) => (p === PATH ? ID : null),
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, p: PageData) => store.schedule(id, p),
		scheduleSidecarNow: (id: string, p: PageData) => store.saveNow(id, p),
		prepareExternalAdoption: (id: string, outgoing: unknown) => store.prepareExternalAdoption(id, outgoing as never),
		acceptExternalAdoption: (prepared: never) => store.acceptExternalAdoption(prepared),
		notify: () => {},
	} as never);
	await note.ensureLoaded(PATH);
	expect(note.strokes(PATH).map((s) => s.id), "precondition: the note is loaded").toEqual(["a"]);
	tmpWrites = 0;
	const write = fake.write.bind(fake);
	fake.write = (path: string, data: string) => {
		if (!path.endsWith(".tmp")) return write(path, data);
		return ++tmpWrites === 1 ? write(path, data) : new Promise<void>(() => {});
	};
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const settle = async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(50));

async function reopened(): Promise<string[]> {
	const frozen = new FakeAdapter();
	for (const [k, v] of fake.files) frozen.files.set(k, v);
	for (const [k, v] of fake.mtimes) frozen.mtimes.set(k, v);
	frozen.clock = fake.clock;
	const loaded = await new PageStore({ vault: { adapter: frozen } }, ".handwriting").load(ID);
	return ids(loaded!.data);
}

it("a stroke erased while the note's save makes its text, the app hidden, that save lands, the app ends: the stroke stays erased", async () => {
	note.commit(PATH, stroke("b", 20));
	let clock = 0;
	vi.spyOn(performance, "now").mockImplementation(() => (clock += 5));
	const pause = store.penPause;
	vi.spyOn(store, "penPause").mockImplementationOnce(function (this: PageStore, yieldToPen, pageId) {
		this.pensDown.add(1);
		return pause.call(this, yieldToPen, pageId);
	});
	await vi.advanceTimersByTimeAsync(750);
	expect([...store.savesInFlight.get(ID)!].map((f) => f.stamp), "precondition: the save's bytes are not made").toEqual([null]);
	expect(store.parked.size, "precondition: the save waits between two strokes").toBe(1);
	expect(note.takeLive(PATH, ["b"])).toHaveLength(1);
	note.save(PATH);
	store.flushDispatch();
	await settle();
	const carrier = JSON.parse(fake.files.get(CARRIER)!) as { flushInFlight: Array<string | null>; page: unknown };
	expect(idsIn(JSON.stringify(carrier.page)), "precondition: the copy written at the hide holds the erase").toEqual(["a"]);
	store.pensDown.clear();
	store.releaseHeld();
	await settle();
	expect(idsIn(fake.files.get(LIVE)), "precondition: the save landed with the stroke its list held").toEqual(["a", "b"]);
	expect(tmpWrites, "precondition: the save after it never lands").toBe(2);
	expect(carrier.flushInFlight, "the copy names other bytes than the save wrote").toEqual([contentStamp(fake.files.get(LIVE)!), null]);
	expect(await reopened()).toEqual(["a"]);
});

it("a stroke drawn while the note's save waits before its text is in the file that save writes", async () => {
	const exists = fake.exists.bind(fake);
	let letGo!: () => void;
	const held = new Promise<void>((r) => (letGo = r));
	fake.exists = async (path: string) => {
		if (path === ".handwriting") await held;
		return exists(path);
	};
	note.commit(PATH, stroke("b", 20));
	await vi.advanceTimersByTimeAsync(750);
	expect([...store.savesInFlight.get(ID)!].map((f) => f.stamp), "precondition: the save is running, its text not begun").toEqual([null]);
	note.commit(PATH, stroke("c", 40));
	letGo();
	await settle();
	expect(tmpWrites, "precondition: one save ran").toBe(1);
	expect(idsIn(fake.files.get(LIVE))).toEqual(["a", "b", "c"]);
	expect(await reopened()).toEqual(["a", "b", "c"]);
});
