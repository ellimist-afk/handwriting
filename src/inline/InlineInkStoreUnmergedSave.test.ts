/** A save on a note that never merged its ink file on disk keeps that file's strokes: the real store over FakeAdapter. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";

const N = "Note.md";
const X = "page-x";
const FILE = `.handwriting/${X}.json`;
const OLD = ["f0", "f1", "f2"];

function stroke(id: string, x = 10): InkStroke {
	return {
		id,
		color: "#000",
		width: 2,
		tool: "pen",
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: x - 2, y: 8, width: 16, height: 16 },
		createdAt: 1,
	};
}

const ids = (list: readonly { id: string }[]): string[] => list.map((s) => s.id);

/** The ink file: an inline page of three strokes and a paper choice. */
function fileBytes(): string {
	const page = emptyPage(X);
	page.surface = "inline";
	page.strokes = OLD.map((id, i) => stroke(id, 5 + i * 20));
	page.notePaper = "grid";
	return serializePage(page);
}

/** The note's record, read for preconditions only. */
function baseOf(): PageData | null | undefined {
	return (inlineInk as unknown as { byPath: Map<string, { basePage: PageData | null }> }).byPath.get(N)?.basePage;
}

let unlisten = (): void => undefined;

/** One note on page X; `idAtOpen` false is a note whose id line the open does not see. */
function rig(idAtOpen: boolean) {
	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } });
	let shown: string | null = idAtOpen ? X : null;
	const notices: string[] = [];
	const host: InlineInkHost = {
		readPageId: () => shown,
		claimId: async () => {
			shown = X;
			return { pageId: X };
		},
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		sidecarLanded: (page) => store.hasLanded(page),
		notify: (m) => void notices.push(m),
	};
	inlineInk.attachHost(host);
	let throws = 0;
	let thrown = 0;
	unlisten = inlineInk.onNoteChoicesChanged(() => {
		if (throws === 0) return;
		throws--;
		thrown++;
		throw new Error("planted listener throw");
	});
	/** The live file's stroke ids, or null with no live file. */
	const live = (): string[] | null => {
		const t = fake.files.get(FILE);
		return t === undefined ? null : ids(parsePage(t, X).data.strokes);
	};
	/** The live file's paper choice. */
	const paper = (): string | undefined => {
		const t = fake.files.get(FILE);
		return t === undefined ? undefined : parsePage(t, X).data.notePaper;
	};
	/** Every stroke id in page X's files on disk: the live file and every copy beside it. */
	const anywhere = (): string[] => {
		const all = new Set<string>();
		for (const [path, text] of fake.files) {
			if (!path.startsWith(`.handwriting/${X}.`) || !path.endsWith(".json")) continue;
			const read = parsePage(text, X);
			if (!read.damaged) for (const id of ids(read.data.strokes)) all.add(id);
		}
		return [...all];
	};
	const drain = async (): Promise<void> => {
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);
		await store.flush();
		for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(2000);
	};
	/** The next choice listener call throws. */
	const throwOnce = (): void => {
		throws = 1;
	};
	return { fake, notices, live, paper, anywhere, drain, throwOnce, thrown: () => thrown };
}

beforeEach(() => {
	vi.useFakeTimers();
	// The store calls window's timers: the fake ones.
	vi.stubGlobal("window", { setTimeout, clearTimeout });
});

afterEach(async () => {
	await vi.advanceTimersByTimeAsync(4000);
	vi.useRealTimers();
	unlisten();
	inlineInk.handleDelete(N);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("a save on a note that never merged the ink file on disk keeps that file's strokes", () => {
	it("the note opens with no ink file and the file lands before the first stroke is saved: the file's strokes are kept in a copy the fork list puts to the user, and the page and the live file hold the stroke drawn here", async () => {
		const { describeFork, forkHostFor, listForks, refreshForks, resetForks } = await import("../persistence/ForkResolution");
		const r = rig(true);
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.isLoaded(N), "precondition: the open is over").toBe(true);
		expect(baseOf(), "precondition: the open found no ink file").toBeNull();

		r.fake.externalWrite(FILE, fileBytes());
		inlineInk.commit(N, stroke("s1", 90));
		await r.drain();

		expect(r.anywhere(), "the file's strokes left the disk").toEqual(expect.arrayContaining(OLD));
		expect({ file: r.live(), page: ids(inlineInk.strokes(N)) }).toEqual({ file: ["s1"], page: ["s1"] });

		// The fork list reads the ink folder, so the fake gets the listing a vault adapter has.
		const folder = ".handwriting";
		const listing = Object.assign(r.fake, {
			list: async (path: string) => ({
				files: [...r.fake.files.keys()].filter((p) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes("/")),
				folders: [] as string[],
			}),
		});
		const host = forkHostFor({ adapter: listing, store: new PageStore({ vault: { adapter: listing } }) });
		resetForks();
		try {
			await refreshForks(host, folder);
			const rec = listForks().find((f) => f.pageId === X);
			expect(rec, "the file's strokes sit in a copy nothing lists").toBeDefined();
			const account = await describeFork(host, rec!);
			expect(account.theirs.readable, "the listed copy cannot be read").toBe(true);
			expect(ids(parsePage(r.fake.files.get(rec!.incomingPath)!, X).data.strokes), "the listed copy is not the file's ink").toEqual(OLD);
			expect(account.needsDecision, "the fork is listed but not put to the user").toBe(true);
		} finally {
			resetForks();
		}
	});

	it("control: the ink file there at the open, one stroke saved: the file holds all four", async () => {
		const r = rig(true);
		r.fake.externalWrite(FILE, fileBytes());
		await inlineInk.ensureLoaded(N);

		inlineInk.commit(N, stroke("s1", 90));
		await r.drain();

		expect({ file: r.live(), page: ids(inlineInk.strokes(N)) }).toEqual({ file: [...OLD, "s1"], page: [...OLD, "s1"] });
	});

	it("the page id is first seen at the first save and a choice listener throws in that read: the file's strokes stay on disk", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = rig(false);
		r.fake.externalWrite(FILE, fileBytes());
		await inlineInk.ensureLoaded(N);
		expect(baseOf(), "precondition: the open did not read the file").toBeNull();

		r.throwOnce();
		inlineInk.commit(N, stroke("s1", 90));
		await r.drain();

		expect(r.thrown(), "precondition: the listener threw once").toBe(1);
		expect(ids(baseOf()?.strokes ?? []), "precondition: the read set the file's page as the base").toEqual(OLD);
		expect(errors.mock.calls.some((c) => c[0] === "[handwriting] inline claim failed"), "precondition: the claim caught the throw").toBe(true);
		expect(r.paper(), "the live file lost the file's paper choice").toBe("grid");
		expect.soft(r.live(), "the live file lost the strokes it held").toEqual(expect.arrayContaining(OLD));
		expect.soft(r.anywhere(), "the file's strokes left the disk").toEqual(expect.arrayContaining(OLD));
	});

	it("control: the page id first seen at the first save, no throw: the file holds all four", async () => {
		const r = rig(false);
		r.fake.externalWrite(FILE, fileBytes());
		await inlineInk.ensureLoaded(N);

		inlineInk.commit(N, stroke("s1", 90));
		await r.drain();

		expect({ file: r.live(), page: ids(inlineInk.strokes(N)) }).toEqual({ file: [...OLD, "s1"], page: [...OLD, "s1"] });
	});

	it("a damaged file repaired and read again on reopen, a choice listener throwing in that read: the file's strokes stay on disk", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = rig(true);
		r.fake.externalWrite(FILE, "{ not an ink file");
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.isDamagedLocked(N), "precondition: the open found the file damaged").toBe(true);
		inlineInk.commit(N, stroke("s1", 90));
		await r.drain();
		expect(r.fake.files.get(FILE), "precondition: the lock kept the stroke from the file").toBe("{ not an ink file");

		r.fake.externalWrite(FILE, fileBytes());
		r.throwOnce();
		await expect(inlineInk.ensureLoaded(N), "precondition: the reopen's read threw").rejects.toThrow("planted listener throw");
		expect(r.thrown(), "precondition: the listener threw once").toBe(1);
		inlineInk.commit(N, stroke("s2", 110));
		await r.drain();

		expect(r.paper(), "the live file lost the file's paper choice").toBe("grid");
		expect.soft(r.live(), "the live file lost the strokes it held").toEqual(expect.arrayContaining(OLD));
		expect.soft(r.anywhere(), "the file's strokes left the disk").toEqual(expect.arrayContaining(OLD));
	});

	it("control: a damaged file repaired and read again on reopen, no throw: the file holds the old strokes and both new ones", async () => {
		const r = rig(true);
		r.fake.externalWrite(FILE, "{ not an ink file");
		await inlineInk.ensureLoaded(N);
		inlineInk.commit(N, stroke("s1", 90));
		await r.drain();

		r.fake.externalWrite(FILE, fileBytes());
		await inlineInk.ensureLoaded(N);
		inlineInk.commit(N, stroke("s2", 110));
		await r.drain();

		expect({ file: r.live(), page: ids(inlineInk.strokes(N)) }).toEqual({ file: [...OLD, "s1", "s2"], page: [...OLD, "s1", "s2"] });
	});
});
