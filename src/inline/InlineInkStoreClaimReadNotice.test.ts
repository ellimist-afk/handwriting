/** The first save finds the note's page id already there and that id's ink file cannot be read: what the note says. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { UnreadableFrontmatterError } from "./InlineClaim";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";

const N = "Note.md";
const X = "page-x";
const FILE = `.handwriting/${X}.json`;
const OLD = ["f0", "f1", "f2"];

const READ_YET = "Handwriting: this note's ink file could not be read yet. New ink on it is not saved until it loads.";
const PAGE_ID = "Handwriting: could not write the page id into this note, so its ink is not being saved.";
const FRONTMATTER =
	"Handwriting: Obsidian cannot read this note's frontmatter, so its ink is not being saved. Fix the frontmatter to save it.";
const READABLE = "Handwriting: this note's ink file is readable again. The saved ink is restored and saving is back on.";
const DUPLICATE_HEAD = 'Handwriting: this note and "Other.md" carry the same handwriting-page-id';
const DAMAGED = `Handwriting cannot read the saved ink for this note (${FILE}). The file has not been overwritten. New ink on this note will not be saved until that file is repaired, restored from a backup or sync copy, or removed.`;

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

/** The ink file: an inline page of three strokes and a paper choice (its read tells the choice listeners). */
function fileBytes(): string {
	const page = emptyPage(X);
	page.surface = "inline";
	page.strokes = OLD.map((id, i) => stroke(id, 5 + i * 20));
	page.notePaper = "grid";
	return serializePage(page);
}

let unlisten = (): void => undefined;

/** One note on page X whose id line the open does not see; the first save's claim finds X there. */
function rig() {
	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } });
	let shown: string | null = null;
	const notices: string[] = [];
	let readThrows = 0;
	let readsThrown = 0;
	let claimThrow: Error | null = null;
	let listenerThrows = 0;
	let listenerThrown = 0;
	let gate: Promise<void> | null = null;
	const host: InlineInkHost = {
		readPageId: () => shown,
		claimId: async () => {
			if (claimThrow) throw claimThrow;
			shown = X;
			return { pageId: X };
		},
		loadSidecar: async (pageId) => {
			if (gate) {
				const g = gate;
				gate = null;
				await g;
			}
			if (readThrows > 0) {
				readThrows--;
				readsThrown++;
				throw new Error("planted read throw");
			}
			return store.load(pageId);
		},
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		sidecarLanded: (page) => store.hasLanded(page),
		notify: (m) => void notices.push(m),
	};
	inlineInk.attachHost(host);
	unlisten = inlineInk.onNoteChoicesChanged(() => {
		if (listenerThrows === 0) return;
		listenerThrows--;
		listenerThrown++;
		throw new Error("planted listener throw");
	});
	/** The live file's stroke ids, or null with no live file or one that does not parse. */
	const live = (): string[] | null => {
		const t = fake.files.get(FILE);
		if (t === undefined) return null;
		const read = parsePage(t, X);
		return read.damaged ? null : ids(read.data.strokes);
	};
	/** Lets the claim and its read run; far short of the 60 s a held read waits before it speaks on its own. */
	const settle = async (): Promise<void> => {
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(10);
	};
	const drain = async (): Promise<void> => {
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);
		await store.flush();
		for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(2000);
	};
	return {
		fake,
		notices,
		live,
		settle,
		drain,
		readThrowsOnce: (): void => void (readThrows = 1),
		readsThrown: (): number => readsThrown,
		claimThrows: (err: Error): void => void (claimThrow = err),
		listenerThrowsOnce: (): void => void (listenerThrows = 1),
		listenerThrown: (): number => listenerThrown,
		/** The next read waits until the returned call lets it go on. */
		readWaits: (): (() => void) => {
			let open = (): void => undefined;
			gate = new Promise<void>((res) => (open = res));
			return () => open();
		},
	};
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

/** The open, then the first stroke, whose claim finds X and whose read of X's file throws. */
async function firstSaveReadThrows(r: ReturnType<typeof rig>): Promise<void> {
	r.fake.externalWrite(FILE, fileBytes());
	await inlineInk.ensureLoaded(N);
	r.readThrowsOnce();
	inlineInk.commit(N, stroke("s1", 90));
	await r.settle();
	expect(r.readsThrown(), "precondition: the read at the claim threw").toBe(1);
	expect(inlineInk.isDamagedLocked(N), "precondition: the note is held").toBe(true);
	expect(r.fake.files.get(FILE), "the held note wrote over its file").toBe(fileBytes());
}

describe("the first save finds the note's page id and that id's ink file cannot be read", () => {
	it("the read throws: the 'could not be read yet' line shows at once and the page-id line does not", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = rig();
		await firstSaveReadThrows(r);

		expect(r.notices).toEqual([READ_YET]);
	});

	it("a choice listener throws in that read: the 'could not be read yet' line shows at once and the page-id line does not", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = rig();
		r.fake.externalWrite(FILE, fileBytes());
		await inlineInk.ensureLoaded(N);
		r.listenerThrowsOnce();
		inlineInk.commit(N, stroke("s1", 90));
		await r.settle();
		expect(r.listenerThrown(), "precondition: the listener threw in the read").toBe(1);
		expect(inlineInk.isDamagedLocked(N), "precondition: the note is held").toBe(true);

		expect(r.notices).toEqual([READ_YET]);
		expect(r.fake.files.get(FILE), "the held note wrote over its file").toBe(fileBytes());
	});

	it("the read throws, then the next read finds the file damaged: the damage notice shows", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = rig();
		await firstSaveReadThrows(r);

		r.fake.externalWrite(FILE, "{ not an ink file");
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.isDamagedLocked(N), "precondition: the next read found the file damaged").toBe(true);

		expect(r.notices.at(-1)).toBe(DAMAGED);
		expect(r.fake.files.get(FILE), "the damaged file was written over").toBe("{ not an ink file");
	});

	it("the read throws, then the next read succeeds: 'readable again' shows and the file holds its strokes and the one drawn", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = rig();
		await firstSaveReadThrows(r);

		await inlineInk.ensureLoaded(N);
		expect(inlineInk.isDamagedLocked(N), "precondition: the next read healed the note").toBe(false);
		await r.drain();

		expect(r.notices.at(-1)).toBe(READABLE);
		expect({ file: r.live(), page: ids(inlineInk.strokes(N)) }).toEqual({ file: [...OLD, "s1"], page: [...OLD, "s1"] });
	});

	it("the read answers 'not read yet' with no throw: the 'could not be read yet' line shows at once", async () => {
		const r = rig();
		r.fake.externalWrite(FILE, fileBytes());
		await inlineInk.ensureLoaded(N);
		const read = vi.spyOn(r.fake, "read").mockRejectedValueOnce(new Error("planted adapter read failure"));
		inlineInk.commit(N, stroke("s1", 90));
		await r.settle();
		expect(read, "precondition: the claim's read reached the file").toHaveBeenCalled();
		expect(inlineInk.isDamagedLocked(N), "precondition: the note is held").toBe(true);

		expect(r.notices).toEqual([READ_YET]);
		expect(r.fake.files.get(FILE), "the held note wrote over its file").toBe(fileBytes());
	});

	it("control: the page id write throws: the page-id line shows", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = rig();
		await inlineInk.ensureLoaded(N);
		r.claimThrows(new Error("planted claim throw"));
		inlineInk.commit(N, stroke("s1", 90));
		await r.settle();

		expect(r.notices).toEqual([PAGE_ID]);
		expect(r.fake.files.get(FILE), "a file was written with no page id").toBeUndefined();
	});

	it("control: the note's frontmatter cannot be read: the frontmatter line shows", async () => {
		const r = rig();
		await inlineInk.ensureLoaded(N);
		r.claimThrows(new UnreadableFrontmatterError());
		inlineInk.commit(N, stroke("s1", 90));
		await r.settle();

		expect(r.notices).toEqual([FRONTMATTER]);
		expect(r.fake.files.get(FILE), "a file was written with no page id").toBeUndefined();
	});
});

describe("another note takes the same page id while the first save reads the ink file", () => {
	/** ensureLoaded, a rejection kept as a value. */
	const reread = async (): Promise<string> => {
		try {
			await inlineInk.ensureLoaded(N);
			return "ok";
		} catch (err) {
			return `threw ${String(err)}`;
		}
	};

	/** The open, then the first stroke, whose claim finds X; the other note's id is seen while that read waits. */
	async function duplicateWhileClaimReads(r: ReturnType<typeof rig>, failRead: () => void): Promise<void> {
		r.fake.externalWrite(FILE, fileBytes());
		await inlineInk.ensureLoaded(N);
		const go = r.readWaits();
		failRead();
		inlineInk.commit(N, stroke("s1", 90));
		await r.settle();
		inlineInk.markDuplicateLocked(N, "Other.md");
		go();
		await r.settle();
		expect(inlineInk.isDuplicateLocked(N), "precondition: the duplicate lock holds").toBe(true);
	}

	it("the read throws, a later read succeeds: only the duplicate line shows and the file is untouched", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = rig();
		await duplicateWhileClaimReads(r, () => r.readThrowsOnce());
		expect(r.readsThrown(), "precondition: the read at the claim threw").toBe(1);
		const afterClaim = [...r.notices];

		await reread();
		await r.drain();

		expect(afterClaim.length, "one line after the claim").toBe(1);
		expect(afterClaim[0]!.startsWith(DUPLICATE_HEAD), "the duplicate line").toBe(true);
		expect(r.notices, "no 'saving is back on' while the duplicate lock holds").toEqual(afterClaim);
		expect(r.live(), "the file was written while the duplicate lock holds").toEqual(OLD);
	});

	it("the read answers 'not read yet', a later read succeeds: only the duplicate line shows and the file is untouched", async () => {
		const r = rig();
		let failed = 0;
		await duplicateWhileClaimReads(r, () => {
			vi.spyOn(r.fake, "read").mockImplementationOnce(async () => {
				failed++;
				throw new Error("planted adapter read failure");
			});
		});
		expect(failed, "precondition: the claim's read reached the file and failed").toBe(1);
		const afterClaim = [...r.notices];

		await reread();
		await r.drain();

		expect(afterClaim.length, "one line after the claim").toBe(1);
		expect(afterClaim[0]!.startsWith(DUPLICATE_HEAD), "the duplicate line").toBe(true);
		expect(r.notices, "no 'saving is back on' while the duplicate lock holds").toEqual(afterClaim);
		expect(r.live(), "the file was written while the duplicate lock holds").toEqual(OLD);
	});
});
