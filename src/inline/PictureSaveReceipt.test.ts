import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ListingAdapter, stroke } from "../../test/recover/findHarness";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { PageStore } from "../persistence/PageStore";
import { InlineInkStore } from "./InlineInkStore";
import { lastVerifiedText } from "./InlineInkStoreCommit";

const F = ".handwriting", NOTE = "note.md", NOTE_ID = "p1", LIVE = F + "/p1.json";
const IMG = { id: "pic", x: 10.25, y: 27.52, width: 20, height: 15, z: 0 };

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
function noteStroke(id: string, x = 10) {
	const s = stroke(id, x);
	delete s.page;
	return s;
}

function notePage(ids: string[]): PageData {
	return { ...emptyPage(NOTE_ID), surface: "inline", strokes: ids.map(id => noteStroke(id)) };
}

it("the same requests and landing answers can hide different saved strokes", async () => {
	async function run(early: boolean) {
		const d = new ListingAdapter();
		d.dirs.add(F);
		const initial = { ...notePage(["base"]), images: [IMG] };
		d.externalWrite(LIVE, serializePage(initial));
		const store = new PageStore({ vault: { adapter: d } });
		const ink = new InlineInkStore();
		const requests: PageData[] = [];
		const sent: string[] = [];
		ink.attachHost({
			readPageId: () => NOTE_ID,
			claimId: async () => { throw new Error("Unexpected claim"); },
			loadSidecar: id => store.load(id),
			scheduleSidecar: (id, page) => { requests.push(page); sent.push(serializePage(page)); store.schedule(id, page); },
			scheduleSidecarNow: (id, page) => store.saveNow(id, page),
			watchInlineSave: (page, lifetime) => store.watchInlineSave(page, lifetime),
			sidecarLanded: page => store.hasLanded(page),
			hasQueuedWrite: id => store.hasQueuedWrite(id),
			notify: () => {},
		});
		await ink.ensureLoaded(NOTE);
		const loading = ink.record(NOTE).loadInFlight;
		await loading;
		expect(ink.record(NOTE).loadInFlight).toBeNull();
		expect(ink.images(NOTE)).toHaveLength(1);
		const rawWrite = d.write.bind(d);
		let ready!: () => void, resume!: () => void;
		const paused = new Promise<void>(resolve => { ready = resolve; });
		const proceed = new Promise<void>(resolve => { resume = resolve; });
		let observed = "", scratch = "";
		const expectedScratch = store.saveTmpFor(LIVE);
		vi.spyOn(d, "write").mockImplementationOnce(async (path, bytes) => {
			scratch = path;
			observed = bytes;
			ready();
			await proceed;
			return rawWrite(path, bytes);
		});
		ink.commit(NOTE, noteStroke("p", 60));
		expect(requests).toHaveLength(1);
		const flush = store.flushPage(NOTE_ID);
		if (early) ink.commit(NOTE, noteStroke("q", 80));
		await Promise.race([paused, flush.then(() => { throw new Error("Missing scratch write " + JSON.stringify(vi.mocked(console.error).mock.calls)); })]);
		if (!early) ink.commit(NOTE, noteStroke("q", 80));
		expect(scratch).toBe(expectedScratch);
		expect(requests).toHaveLength(2);
		expect(requests[0]!.strokes).toBe(ink.record(NOTE).strokes);
		resume();
		await flush;
		expect(d.files.get(LIVE)).toBe(observed);
		expect(lastVerifiedText(ink.record(NOTE), ink.host!)).toBe(observed);
		const memberIds = (p: PageData) => p.strokes.map(s => s.id);
		const ids = (s: string) => memberIds(parsePage(s, NOTE_ID).data);
		const view = { sent, current: requests.map(p => serializePage(p)), confirmed: requests.map(p => store.hasLanded(p)),
			queued: store.hasQueuedWrite(NOTE_ID), read: serializePage((await store.load(NOTE_ID))!.data) };
		expect(view.confirmed).toEqual([true, false]);
		expect(view.queued).toBe(true);
		expect(await store.flushPage(NOTE_ID)).toBe(true);
		expect(store.hasLanded(requests[1]!)).toBe(true);
		expect(lastVerifiedText(ink.record(NOTE), ink.host!)).toBe(d.files.get(LIVE));
		await ink.adoptSidecar(ink.record(NOTE), NOTE_ID);
		expect(lastVerifiedText(ink.record(NOTE), ink.host!)).toBeUndefined();
		const cold = new PageStore({ vault: { adapter: d } });
		const final = memberIds((await cold.load(NOTE_ID))!.data);
		expect(final).toEqual(["base", "p", "q"]);
		return {view, observed: ids(observed)};
	}
	const before = await run(true);
	const after = await run(false);
	expect(before.view).toEqual(after.view);
	expect(before.observed).toEqual(["base", "p", "q"]);
	expect(after.observed).toEqual(["base", "p"]);
});

it("a failed readback keeps the prior save until that same request succeeds", async () => {
	const d = new ListingAdapter();
	d.dirs.add(F);
	const store = new PageStore({ vault: { adapter: d } });
	const lifetime = new AbortController();
	const page = notePage(["first"]);
	const read = store.watchInlineSave(page, lifetime.signal);
	await store.saveNow(NOTE_ID, page);
	const before = d.files.get(LIVE);
	expect(read()).toEqual(before);
	const second = notePage(["next"]);
	store.watchInlineSave(second, lifetime.signal);
	const raw = d.read.bind(d);
	let damaged = false;
	const spy = vi.spyOn(d, "read").mockImplementation(async path => {
		const text = await raw(path);
		if (path === LIVE && text === serializePage(second)) {
			damaged = true;
			return text + " ";
		}
		return text;
	});
	await store.saveNow(NOTE_ID, second);
	expect(damaged).toBe(true);
	expect(store.hasLanded(second)).toBe(false);
	expect(read()).toBe(before);
	spy.mockRestore();
	expect(await store.flushPage(NOTE_ID)).toBe(true);
	expect(store.hasLanded(second)).toBe(true);
	expect(read()).toBe(serializePage(second));
});

it("a coalesced request cannot replace the last verified page", async () => {
	const d = new ListingAdapter();
	d.dirs.add(F);
	const store = new PageStore({ vault: { adapter: d } });
	const lifetime = new AbortController();
	const first = notePage(["first"]);
	const read = store.watchInlineSave(first, lifetime.signal);
	await store.saveNow(NOTE_ID, first);
	const before = d.files.get(LIVE);
	const pending = Array.from({ length: 66 }, (_, n) => notePage(["request-" + n]));
	for (const p of pending) {
		store.watchInlineSave(p, lifetime.signal);
		store.schedule(NOTE_ID, p);
		expect(read()).toBe(before);
	}
	expect(await store.flushPage(NOTE_ID)).toBe(true);
	expect(pending.slice(0, -1).some(p => store.hasLanded(p))).toBe(false);
	expect(read()).toBe(serializePage(pending.at(-1)!));
	const after = new PageStore({ vault: { adapter: d } });
	expect((await after.load(NOTE_ID))!.data.strokes.map(s => s.id)).toEqual(["request-65"]);
});

it("a different store, a different id and a retired note cannot claim a write", async () => {
	const d = new ListingAdapter();
	d.dirs.add(F);
	const store = new PageStore({ vault: { adapter: d } });
	const other = new PageStore({ vault: { adapter: d } });
	const lifetime = new AbortController();
	const page = notePage(["first"]);
	const read = store.watchInlineSave(page, lifetime.signal);
	await other.saveNow(NOTE_ID, page);
	expect(read()).toBeUndefined();
	page.pageId = "changed";
	await store.saveNow("changed", page);
	expect(read()).toBeUndefined();
	const next = notePage(["later"]);
	store.watchInlineSave(next, lifetime.signal);
	const writing = store.saveNow(NOTE_ID, next);
	lifetime.abort();
	await writing;
	expect(store.hasLanded(next)).toBe(true);
	expect(read()).toBeUndefined();
});
