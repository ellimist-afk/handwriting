// A read through ensureLoaded tells the note's panes what it changed: strokes, groups, and the stored font reference.
import { afterEach, beforeEach, expect, it } from "vitest";
import { InlineInkStore, type InlineInkHost } from "./InlineInkStore";
import { onInkChanged, onInkReread } from "./InkEvents";
import { emptyPage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const PATH = "notes/read-tells.md";
const ID = "pg-read-tells";

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2,
		points: [{ x: 40, y, pressure: 0.5, t: 0 }, { x: 60, y: y + 10, pressure: 0.5, t: 8 }],
		bbox: { x: 38, y: y - 2, width: 24, height: 14 },
		createdAt: 1,
	} as InkStroke;
}

function page(ref: number, strokes: InkStroke[]): PageData {
	const p = emptyPage(ID);
	p.surface = "inline";
	p.fontRefPx = ref;
	p.strokes = strokes;
	return p;
}

/** A read that threw, a file, or no file. */
type Answer = "throws" | PageData | null;

/** A store over a host that answers each read in turn; `id` is the note's page id now; `disk` is what a reopen adopts. */
function storeOver(answers: Answer[], opts: { id?: () => string | null; disk?: () => PageData | null } = {}): InlineInkStore {
	const host: InlineInkHost = {
		readPageId: (p) => (p === PATH ? (opts.id ? opts.id() : ID) : null),
		claimId: async (_p, id) => ({ pageId: id }),
		loadSidecar: async (id) => {
			const a = answers.shift() ?? null;
			if (a === null) return null;
			if (a === "throws") return { data: emptyPage(id), recovered: true, damaged: true, transient: true, problem: "Error: EIO", damagedPath: `.handwriting/${id}.json` };
			return { data: structuredClone(a), recovered: false };
		},
		scheduleSidecar: () => {},
		notify: () => {},
	};
	const disk = opts.disk;
	if (disk) {
		Object.assign(host, {
			sidecarChanged: async () => disk() !== null,
			prepareExternalAdoption: async (id: string) => ({
				kind: "prepared",
				prepared: { pageId: id, data: structuredClone(disk()!), reused: false, mtime: 2, stamp: "b" },
			}),
			acceptExternalAdoption: () => {},
		});
	}
	const store = new InlineInkStore();
	store.attachHost(host);
	return store;
}

const heard = { ink: [] as string[], reread: [] as string[] };
let off: Array<() => unknown> = [];
const forget = () => {
	heard.ink = [];
	heard.reread = [];
};
beforeEach(() => {
	forget();
	off = [onInkChanged((p) => heard.ink.push(p)), onInkReread((p) => heard.reread.push(p))];
});
afterEach(() => {
	for (const f of off) f();
});

it("a held note read again by the header's refresh tells its panes the strokes and the stored reference", async () => {
	const store = storeOver(["throws", page(12, [stroke("a", 40), stroke("b", 80)])]);
	await store.ensureLoaded(PATH);
	expect(store.isDamagedLocked(PATH), "premise: the first read threw and holds the note").toBe(true);
	// The open pane's measure latched its own size while the note was held.
	expect(store.setFontRefPx(PATH, 10)).toBe(true);
	forget();
	const changed = await store.ensureLoaded(PATH);
	expect([changed, store.isDamagedLocked(PATH), store.fontRefPx(PATH)], "premise: the read landed").toEqual([true, false, 12]);
	expect(heard.ink, "told once: the ink changed").toEqual([PATH]);
	expect(heard.reread, "told once: take the stored reference").toEqual([PATH]);
});

it("a load no pane asked, after the note gained its id, tells a changed reference alone", async () => {
	let id: string | null = null;
	const store = storeOver([page(12, [])], { id: () => id });
	await store.ensureLoaded(PATH);
	expect(store.setFontRefPx(PATH, 10), "premise: opened before its id, the pane latched 10").toBe(true);
	id = ID;
	forget();
	await store.ensureLoaded(PATH);
	expect([store.fontRefPx(PATH), store.strokes(PATH).length], "premise: the file's reference, no strokes").toEqual([12, 0]);
	expect(heard.reread, "told once: take the stored reference").toEqual([PATH]);
});

it("a reopen that adopts a file differing only in its reference tells the reference", async () => {
	const ink = [stroke("a", 40)];
	let disk: PageData | null = null;
	const store = storeOver([page(10, ink)], { disk: () => disk });
	await store.ensureLoaded(PATH, true);
	expect(store.fontRefPx(PATH), "premise: loaded at 10").toBe(10);
	disk = page(12, ink);
	forget();
	expect(await store.ensureLoaded(PATH), "premise: the strokes did not change").toBe(false);
	expect(store.fontRefPx(PATH), "premise: the adopted file's reference").toBe(12);
	expect(heard.reread, "told once: take the stored reference").toEqual([PATH]);
});

it("control: the open pane's own first read is left to the pane", async () => {
	const store = storeOver([page(12, [stroke("a", 40)])]);
	await store.ensureLoaded(PATH, true);
	expect(store.fontRefPx(PATH), "premise: the read landed").toBe(12);
	expect(heard, "the store tells nothing").toEqual({ ink: [], reread: [] });
});

it("control: a reopen whose file did not change tells nothing", async () => {
	const store = storeOver([page(12, [stroke("a", 40)])], { disk: () => null });
	await store.ensureLoaded(PATH, true);
	forget();
	expect(await store.ensureLoaded(PATH)).toBe(false);
	expect(heard, "the store tells nothing").toEqual({ ink: [], reread: [] });
});

it("control: a held note whose file still throws tells nothing", async () => {
	const store = storeOver(["throws", "throws"]);
	await store.ensureLoaded(PATH, true);
	forget();
	expect(await store.ensureLoaded(PATH)).toBe(false);
	expect(store.isDamagedLocked(PATH), "premise: still held").toBe(true);
	expect(heard, "the store tells nothing").toEqual({ ink: [], reread: [] });
});
