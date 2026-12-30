import { describe, expect, it } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { readCardAttachment, type CardAttachment } from "../inline/InkAttachments";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { BoardInkHistory, recordCut } from "./BoardInkHistory";
import { BoardStore, liveMembers, type BoardInkFiles, type BoardRead, type BoardStoreHost } from "./BoardStore";

class History {
	data: unknown[] = [{ card: 0 }];
	current = 0;
	push(t: unknown): void { this.data.length = this.current + 1; this.data.push(t); this.current = this.data.length - 1; }
}
const boardView = () => {
	const history = new History();
	return { history, undo() { if (history.current > 0) history.current--; }, redo() { if (history.current < history.data.length - 1) history.current++; } };
};
const s = (id: string, x = 0): InkStroke => {
	const points = [{ x, y: 0, pressure: 0.5, t: 0 }, { x: x + 10, y: 5, pressure: 0.5, t: 8 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: { x: x - 4, y: -4, width: 18, height: 13 } };
};

function twoPanes(withCutHost: boolean) {
	let ink: readonly InkStroke[] = [];
	const cuts = new Map<string, readonly InkStroke[]>();
	const host = () => withCutHost ? {
		groups: (): CardAttachment[] => [],
		commit: (next: InkStroke[], _removed: string[], accept: () => CardAttachment[]) => { accept(); ink = next; return true; },
	} : undefined;
	const make = () => {
		const b = boardView();
		const h = new BoardInkHistory(b, (next) => { ink = next; }, () => ink, () => cuts, undefined, undefined, undefined, host());
		expect(h.wrap()).toBe(true);
		return { b, h };
	};
	const p1 = make(), p2 = make();
	const ids = () => ink.map((x) => x.id).join(",") || "-";
	const step = (p: { h: BoardInkHistory }, next: readonly InkStroke[]) => { const before = ink; ink = next; p.h.record(before, ink); };
	return { p1, p2, ids, step, cuts, set: (next: readonly InkStroke[]) => { ink = next; }, get: () => ink };
}

describe("board Undo and Redo after another pane's erase", () => {
	for (const cutHost of [false, true]) {
		it(`(cutHost=${cutHost}) pane 1 draws S, pane 2 erases S whole, pane 1 Undo (takes nothing) then Redo: S stays gone`, () => {
			const r = twoPanes(cutHost);
			r.step(r.p1, [s("S")]);
			r.step(r.p2, []);
			r.p1.b.undo();
			const afterUndo = r.ids();
			r.p1.b.redo();
			expect(`undo=${afterUndo} redo=${r.ids()}`).toBe("undo=- redo=-");
		});

		it(`(cutHost=${cutHost}) pane 1 deletes S, Undo, pane 2 erases S, pane 1 Redo (takes nothing) then Undo: S stays gone`, () => {
			const r = twoPanes(cutHost);
			r.set([s("S")]);
			r.step(r.p1, []);
			r.p1.b.undo();
			r.step(r.p2, []);
			r.p1.b.redo();
			r.p1.b.undo();
			expect(r.ids()).toBe("-");
		});

		it(`(cutHost=${cutHost}) one pane, draw S, Undo, Redo: S once`, () => {
			const r = twoPanes(cutHost);
			r.step(r.p1, [s("S")]);
			r.p1.b.undo();
			const u = r.ids();
			r.p1.b.redo();
			expect(`undo=${u} redo=${r.ids()}`).toBe("undo=- redo=S");
		});

		it(`(cutHost=${cutHost}) pane 2 erases S in part (a cut): pane 1 Undo then Redo puts back no whole S`, () => {
			const r = twoPanes(cutHost);
			r.step(r.p1, [s("S")]);
			const S = r.get()[0]!;
			const pieces = recordCut(S, [s("S-a", 0), s("S-b", 6)]);
			r.cuts.set("S", pieces);
			r.step(r.p2, [...pieces]);
			r.p1.b.undo();
			const u = r.ids();
			r.p1.b.redo();
			expect(`undo=${u} redo=${r.ids()}`).toBe("undo=- redo=S-a,S-b");
			expect(r.get().filter((x) => x.id === "S")).toHaveLength(0);
		});

		it(`(cutHost=${cutHost}) pane 1 moves S (the moved stroke under a new id), pane 2 erases it, pane 1 Undo then Redo: neither comes back`, () => {
			const r = twoPanes(cutHost);
			r.set([s("S")]);
			r.step(r.p1, [s("S-moved", 40)]);
			r.step(r.p2, []);
			r.p1.b.undo();
			const u = r.ids();
			r.p1.b.redo();
			expect(`undo=${u} redo=${r.ids()}`).toBe("undo=- redo=-");
		});

		it(`(cutHost=${cutHost}) pane 1 deletes S and T in one gesture, Undo, pane 2 erases S, pane 1 Redo takes T, Undo puts back T alone`, () => {
			const r = twoPanes(cutHost);
			r.set([s("S"), s("T", 20), s("U", 40)]);
			r.step(r.p1, [s("U", 40)]);
			r.p1.b.undo();
			expect(r.ids()).toBe("S,T,U");
			r.step(r.p2, r.get().filter((x) => x.id !== "S"));
			r.p1.b.redo();
			const redo = r.ids();
			r.p1.b.undo();
			expect(`redo=${redo} undo=${r.ids()}`).toBe("redo=U undo=T,U");
		});

		it(`(cutHost=${cutHost}) pane 2 cuts S, then erases one piece whole: pane 1 Undo then Redo puts back the other piece alone`, () => {
			const r = twoPanes(cutHost);
			r.step(r.p1, [s("S")]);
			const pieces = recordCut(r.get()[0]!, [s("S-a", 0), s("S-b", 6)]);
			r.cuts.set("S", pieces);
			r.step(r.p2, [...pieces]);
			r.step(r.p2, [pieces[1]!]);
			r.p1.b.undo();
			const u = r.ids();
			r.p1.b.redo();
			expect(`undo=${u} redo=${r.ids()}`).toBe("undo=- redo=S-b");
		});

		it(`(cutHost=${cutHost}) one gesture cuts A and takes B whole, Undo, pane 2 erases B, pane 1 Redo then Undo: A is whole again and B stays gone`, () => {
			const r = twoPanes(cutHost);
			r.set([s("A"), s("B", 20)]);
			const cut = recordCut(r.get()[0]!, [s("A-a", 0), s("A-b", 6)]);
			r.cuts.set("A", cut);
			r.step(r.p1, [...cut]);
			r.p1.b.undo();
			expect(r.ids()).toBe("A,B");
			r.step(r.p2, r.get().filter((x) => x.id !== "B"));
			r.p1.b.redo();
			const redo = r.ids();
			r.p1.b.undo();
			expect(`redo=${redo} undo=${r.ids()}`).toBe("redo=A-a,A-b undo=A");
		});

		it(`(cutHost=${cutHost}) control: one gesture cuts A and takes B whole, no other pane: Undo, Redo and Undo keep both`, () => {
			const r = twoPanes(cutHost);
			r.set([s("A"), s("B", 20)]);
			const cut = recordCut(r.get()[0]!, [s("A-a", 0), s("A-b", 6)]);
			r.cuts.set("A", cut);
			r.step(r.p1, [...cut]);
			r.p1.b.undo();
			r.p1.b.redo();
			const redo = r.ids();
			r.p1.b.undo();
			expect(`redo=${redo} undo=${r.ids()}`).toBe("redo=A-a,A-b undo=A,B");
		});

		for (const plain of ["cut", "wipe"] as const) {
			it(`(cutHost=${cutHost}) control: a plain ${plain}, one pane: Undo, Redo, Undo, Redo`, () => {
				const r = twoPanes(cutHost);
				r.set([s("A"), s("B", 20)]);
				const cut = plain === "cut" ? recordCut(r.get()[0]!, [s("A-a", 0), s("A-b", 6)]) : [];
				if (plain === "cut") r.cuts.set("A", cut);
				r.step(r.p1, [...cut, s("B", 20)]);
				const seen: string[] = [];
				for (const kind of ["undo", "redo", "undo", "redo"] as const) { r.p1.b[kind](); seen.push(r.ids()); }
				const done = plain === "cut" ? "A-a,A-b,B" : "B";
				expect(seen).toEqual(["A,B", done, "A,B", done]);
			});
		}

		it(`(cutHost=${cutHost}) control: pane 2 erases another stroke T; pane 1 Undo and Redo of S work as before`, () => {
			const r = twoPanes(cutHost);
			r.set([s("T", 20)]);
			r.step(r.p1, [s("T", 20), s("S")]);
			r.step(r.p2, [s("S")]);
			r.p1.b.undo();
			const u = r.ids();
			r.p1.b.redo();
			expect(`undo=${u} redo=${r.ids()}`).toBe("undo=- redo=S");
			expect(r.p1.h.depth).toEqual({ done: 1, undone: 0 });
		});

		it(`(cutHost=${cutHost}) the step that finds none of its strokes leaves both stacks, and the press does not reach the board's own undo`, () => {
			const r = twoPanes(cutHost);
			r.p1.b.history.push({ card: 1 });
			r.step(r.p1, [s("S")]);
			r.step(r.p2, []);
			r.p1.b.undo();
			expect(r.p1.h.depth, "pane 1's stacks").toEqual({ done: 0, undone: 0 });
			expect(r.p1.b.history.current, "the board's own history").toBe(1);
			expect(r.ids()).toBe("-");
		});
	}
});

function cardPane(ink: readonly InkStroke[], wrapped = true) {
	const now = { ink, cards: new Map<string, CardAttachment>(), copies: 0 };
	const cuts = new Map<string, readonly InkStroke[]>();
	const b = wrapped ? boardView() : { undo: () => undefined, redo: () => undefined };
	const members = (g: CardAttachment) => liveMembers(g.strokeIds, new Set(now.ink.map((x) => x.id)), cuts);
	const settle = (records: readonly CardAttachment[]): InkStroke[] | null => {
		const ids = new Set(records.flatMap(members));
		const mark = ++now.copies;
		return now.ink.some((x) => ids.has(x.id)) ? now.ink.map((x) => (ids.has(x.id) ? s(`${x.id}-moved${mark}`, 40) : x)) : null;
	};
	const h = new BoardInkHistory(b, (next) => { now.ink = next; }, () => now.ink, () => cuts, undefined, (changes) => {
		for (const c of changes) if (c.after) now.cards.set(c.id, c.after); else now.cards.delete(c.id);
	}, settle);
	expect(h.wrap()).toBe(wrapped);
	const group: CardAttachment = { v: 2, id: "g", strokeIds: ink.map((x) => x.id), target: { kind: "card", card: "c" }, ref: { x: 0, y: 0 } };
	const other = new BoardInkHistory({ undo: () => undefined, redo: () => undefined }, (next) => { now.ink = next; }, () => now.ink, () => cuts);
	const change = (next: readonly InkStroke[]) => { const before = now.ink; now.ink = next; other.record(before, next); };
	const erase = (...ids: string[]) => change(now.ink.filter((x) => !ids.includes(x.id)));
	const cut = (id: string) => {
		const parent = now.ink.find((x) => x.id === id)!;
		const pieces = recordCut(parent, [s(`${id}-a`, 1), s(`${id}-b`, 6)]);
		cuts.set(id, pieces);
		change(now.ink.flatMap((x) => (x === parent ? pieces : [x])));
	};
	const ids = () => now.ink.map((x) => x.id).join(",") || "-";
	const read = () => `${ids()} | ${[...now.cards.values()].flatMap(members).join(",") || "-"}`;
	return { h, other, now, group, settle, erase, cut, ids, read };
}

describe("board Detach and Attach steps after another pane's erase", () => {
	const detached = () => {
		const r = cardPane([s("S"), s("T", 20)]);
		const before = r.now.ink;
		r.now.ink = r.settle([r.group])!;
		r.h.recordCards([{ id: "g", before: r.group, after: null }], { before, after: r.now.ink });
		return r;
	};

	it("control: Detach, Undo, Redo: the old strokes and the record back, then the moved ones", () => {
		const r = detached();
		r.h.toolbar("undo");
		expect(`${r.ids()} ${r.now.cards.size}`).toBe("S,T 1");
		r.h.toolbar("redo");
		expect(`${r.ids()} ${r.now.cards.size}`).toBe("S-moved1,T-moved1 0");
	});

	it("both moved strokes erased in another pane: Undo and Redo of the Detach bring back no stroke and no record", () => {
		const r = detached();
		r.erase("S-moved1", "T-moved1");
		r.h.toolbar("undo");
		const undo = `${r.ids()} ${r.now.cards.size}`;
		r.h.toolbar("redo");
		expect(`undo=${undo} redo=${r.ids()} ${r.now.cards.size}`).toBe("undo=- 0 redo=- 0");
		expect(r.h.depth).toEqual({ done: 0, undone: 0 });
	});

	it("one moved stroke erased in another pane: Undo and Redo of the Detach move the other one alone", () => {
		const r = detached();
		r.erase("S-moved1");
		r.h.toolbar("undo");
		const undo = r.ids();
		r.h.toolbar("redo");
		expect(`undo=${undo} redo=${r.ids()}`).toBe("undo=T redo=T-moved1");
	});

	it("Attach undone from the toolbar with the card moved, a settled stroke erased in another pane: Redo puts back the other alone, and a second Undo settles it", () => {
		const r = cardPane([s("S"), s("T", 20)], false);
		r.now.cards.set("g", r.group);
		r.h.recordCards([{ id: "g", before: null, after: r.group }]);
		r.h.toolbar("undo");
		expect(r.ids()).toBe("S-moved1,T-moved1");
		r.erase("S-moved1");
		r.h.toolbar("redo");
		const redo = `${r.ids()} ${r.now.cards.get("g")?.strokeIds.join(",")}`;
		r.h.toolbar("undo");
		expect(`redo=${redo} undo=${r.ids()}`).toBe("redo=T T undo=T-moved2");
	});

	it("a moved stroke cut in another pane: Undo and Redo of the Detach leave its pieces where they are and move the other stroke alone", () => {
		const r = detached();
		r.cut("S-moved1");
		const pieces = r.now.ink.slice(0, 2);
		const seen: string[] = [];
		for (const kind of ["undo", "redo", "undo", "redo"] as const) {
			r.h.toolbar(kind);
			seen.push(r.read());
			expect(r.now.ink.slice(0, 2), `the pieces after ${kind}`).toEqual(pieces);
		}
		expect(seen).toEqual([
			"S-moved1-a,S-moved1-b,T | T", "S-moved1-a,S-moved1-b,T-moved1 | -",
			"S-moved1-a,S-moved1-b,T | T", "S-moved1-a,S-moved1-b,T-moved1 | -",
		]);
	});

	it("a moved stroke cut in another pane and one of its pieces erased: Undo and Redo of the Detach bring neither back", () => {
		const r = detached();
		r.cut("S-moved1");
		r.erase("S-moved1-a");
		r.h.toolbar("undo");
		const undo = r.read();
		r.h.toolbar("redo");
		expect(`${undo} / ${r.read()}`).toBe("S-moved1-b,T | T / S-moved1-b,T-moved1 | -");
	});

	it("the only moved stroke cut in another pane: Undo and Redo of the Detach change nothing", () => {
		const r = cardPane([s("S")]);
		const before = r.now.ink;
		r.now.ink = r.settle([r.group])!;
		r.h.recordCards([{ id: "g", before: r.group, after: null }], { before, after: r.now.ink });
		r.cut("S-moved1");
		r.h.toolbar("undo");
		const undo = r.read();
		r.h.toolbar("redo");
		expect(`${undo} / ${r.read()}`).toBe("S-moved1-a,S-moved1-b | - / S-moved1-a,S-moved1-b | -");
	});

	it("control: a moved stroke cut in another pane, and that pane's Undo first: Undo of the Detach puts both old strokes back whole", () => {
		const r = detached();
		r.cut("S-moved1");
		r.other.toolbar("undo");
		expect(r.read()).toBe("S-moved1,T-moved1 | -");
		r.h.toolbar("undo");
		const undo = r.read();
		r.h.toolbar("redo");
		expect(`${undo} / ${r.read()}`).toBe("S,T | S,T / S-moved1,T-moved1 | -");
	});

	it("a stroke cut in another pane after the Detach's Undo: Redo detaches the other stroke, and the pieces stay on the card", () => {
		const r = detached();
		r.h.toolbar("undo");
		r.cut("S");
		expect(r.read()).toBe("S-a,S-b,T | S-a,S-b,T");
		r.h.toolbar("redo");
		const redo = r.read();
		r.h.toolbar("undo");
		expect(`${redo} / ${r.read()}`).toBe("S-a,S-b,T-moved1 | S-a,S-b / S-a,S-b,T | S-a,S-b,T");
	});

	it("a moved stroke erased in another pane and put back there between this pane's Undo and Redo: no later Undo loses it", () => {
		const r = detached();
		r.erase("S-moved1");
		r.h.toolbar("undo");
		r.other.toolbar("undo");
		expect(r.ids().split(",").sort().join()).toBe("S-moved1,T");
		r.h.toolbar("redo");
		expect(r.ids().split(",").sort().join()).toBe("S-moved1,T-moved1");
		r.h.toolbar("undo");
		expect(r.ids().split(",").sort().join()).toBe("S,T");
	});

	it("Attach undone from the toolbar with the card moved, a settled stroke cut in another pane: Redo leaves the pieces loose and rides the other", () => {
		const r = cardPane([s("S"), s("T", 20)], false);
		r.now.cards.set("g", r.group);
		r.h.recordCards([{ id: "g", before: null, after: r.group }]);
		r.h.toolbar("undo");
		r.cut("S-moved1");
		r.h.toolbar("redo");
		expect(r.read()).toBe("S-moved1-a,S-moved1-b,T | T");
	});
});

const P = "B.canvas";
const boardPage = (id: string, strokes: InkStroke[]): PageData => ({ ...emptyPage(id), surface: "canvas-board", boardPaths: [P], strokes });
const onDisk = (disk: Map<string, string>, id: string): string[] => {
	const text = disk.get(id);
	return text === undefined ? [] : parsePage(text, id).data.strokes.map((x) => x.id);
};

function device(name: string) {
	const disk = new Map<string, string>();
	const known = new Map<string, string | null>();
	const waiting = new Map<string, PageData>();
	const owners: Record<string, string> = {};
	const clock = { t: 1_000_000 };
	let seq = 0;
	const put = (id: string, page: PageData): void => {
		const text = serializePage(page);
		disk.set(id, text);
		known.set(id, text);
	};
	const host: BoardStoreHost & { now(): number } = {
		owners: () => owners,
		saveOwners: () => undefined,
		newId: () => `${name}${++seq}.board`,
		load: async (id): Promise<BoardRead | null> => {
			const held = waiting.get(id);
			if (held) return { data: held };
			const text = disk.get(id);
			if (text === undefined) {
				known.set(id, null);
				return null;
			}
			known.set(id, text);
			return { data: parsePage(text, id).data };
		},
		schedule: (id, page) => void waiting.set(id, page),
		saveNow: async (id, page) => {
			waiting.delete(id);
			put(id, page);
		},
		landed: () => true,
		remove: async (id) => disk.delete(id),
		exists: (path) => path === P,
		setTimer: () => 0,
		clearTimer: () => undefined,
		notice: () => undefined,
		now: () => clock.t,
	};
	const files: BoardInkFiles = {
		externallyChanged: async (id) => !waiting.has(id) && disk.has(id) && disk.get(id) !== known.get(id),
		hasQueuedWrite: (id) => waiting.has(id),
		resolveFor: async (id) => ({ path: id, found: disk.has(id) }),
		readText: async (path) => disk.get(path) ?? "",
	};
	const store = new BoardStore(host);
	return {
		disk, owners, store,
		land(): void {
			for (const [id, page] of waiting) put(id, page);
			waiting.clear();
		},
		check(): Promise<boolean> {
			clock.t += 2000;
			return store.reloadOpen(files, false);
		},
	};
}

function sync(from: ReturnType<typeof device>, to: ReturnType<typeof device>, id: string): void {
	to.disk.set(id, from.disk.get(id)!);
	to.owners[id] = from.owners[id]!;
}

function storePane(store: BoardStore) {
	const b = boardView();
	const h = new BoardInkHistory(
		b,
		(next, removed) => store.commit(P, next, removed),
		() => store.strokes(P),
		() => store.cuts(P),
		undefined,
		undefined,
		undefined,
		{
			groups: () => store.cardGroups(P),
			commit: (next, removed, accept) => {
				let accepted = false;
				store.commit(P, next, removed, () => {
					accepted = true;
					return accept();
				});
				return accepted;
			},
		}
	);
	expect(h.wrap()).toBe(true);
	const draw = (stroke: InkStroke) => {
		const before = store.strokes(P).slice();
		store.commit(P, [...before, stroke]);
		h.record(before, store.strokes(P).slice());
	};
	return { b, h, draw };
}

const ATT = "att-12345678";
async function movedCard(strokes: InkStroke[]) {
	const d = device("a");
	const { store } = d;
	await store.open(P);
	store.commit(P, strokes);
	const group: CardAttachment = { v: 2, id: ATT, strokeIds: strokes.map((x) => x.id), target: { kind: "card", card: "c" }, ref: { x: 0, y: 0 } };
	expect(store.setCards(P, [{ id: ATT, after: group }])).toBe(true);
	let copies = 0;
	const riding = () => new Set(store.cardGroups(P).flatMap((g) => store.members(P, g)));
	const settle = (records: readonly CardAttachment[], removed?: string[]): InkStroke[] => {
		const members = new Set(records.flatMap((g) => store.members(P, g)));
		copies++;
		return store.strokes(P).map((x) => {
			if (!members.has(x.id)) return x;
			removed?.push(x.id);
			return s(`${x.id}-moved${copies}`, x.points[0]!.x + 100);
		});
	};
	const pane = () => {
		const h = new BoardInkHistory({ undo: () => undefined, redo: () => undefined }, (next, removed) => store.commit(P, next, removed),
			() => store.strokes(P), () => store.cuts(P), undefined, (changes) => { store.setCards(P, changes); }, (records) => settle(records), {
				groups: () => store.cardGroups(P),
				commit: (next, removed, accept) => {
					let accepted = false;
					store.commit(P, next, removed, () => { accepted = true; return accept(); });
					return accepted;
				},
			});
		expect(h.wrap()).toBe(false);
		const erase = (id: string, pieces: readonly InkStroke[]) => {
			const before = store.strokes(P).slice();
			const parent = before.find((x) => x.id === id)!;
			if (pieces.length) store.cuts(P).set(id, recordCut(parent, pieces));
			const after = before.flatMap((x) => (x === parent ? pieces : [x]));
			const removals = h.captureMixed([id]);
			store.commit(P, after, [id]);
			h.record(before, after, removals);
		};
		return {
			undo: () => h.toolbar("undo"),
			redo: () => h.toolbar("redo"),
			wipe: (id: string) => erase(id, []),
			cut: (id: string) => {
				const { x } = store.strokes(P).find((y) => y.id === id)!.points[0]!;
				erase(id, [s(`${id}-a`, x), s(`${id}-b`, x + 6)]);
			},
			detach: () => {
				const going = store.cardGroups(P).slice();
				const before = store.strokes(P).slice();
				const removed: string[] = [];
				const after = settle(going, removed);
				store.setCards(P, going.map((g) => ({ id: g.id, after: null })));
				store.commit(P, after, removed);
				h.recordCards(going.map((g) => ({ id: g.id, before: g, after: null })), { before, after });
			},
		};
	};
	const shown = () => {
		const on = riding();
		return store.strokes(P).map((x) => x.points[0]!.x + (on.has(x.id) ? 100 : 0)).sort((a, b) => a - b).join(",");
	};
	const onCard = () => [...riding()].sort().join(",") || "-";
	const inFile = async () => {
		await store.flush(P);
		d.land();
		const [id] = [...d.disk.keys()];
		const cards = (parsePage(d.disk.get(id!)!, id!).data.attachments ?? []).map(readCardAttachment);
		return cards.flatMap((c) => c?.strokeIds ?? ["not a card record"]).sort().join(",") || "-";
	};
	return { store, one: pane(), two: pane(), shown, onCard, inFile };
}

describe("board Redo of a Detach when its ink was erased in part before it, on a card that has moved", () => {
	for (const beside of [true, false]) {
		const seed = () => [s("S"), ...(beside ? [s("T", 200)] : [])];
		const name = beside ? "S and T on the card" : "S alone on the card";

		it(`${name}: S cut, Detach, Undo, pane 2 cuts a piece, Redo: that piece's ink stays on the card and nothing moves`, async () => {
			const r = await movedCard(seed());
			r.one.cut("S");
			r.one.detach();
			r.one.undo();
			r.two.cut("S-a");
			const was = r.shown();
			r.one.redo();
			expect(r.shown(), "on screen after Redo").toBe(was);
			expect(r.onCard()).toBe("S-a-a,S-a-b");
			expect(await r.inFile()).toBe("S-a-a,S-a-b");
			r.one.undo();
			expect(r.shown(), "on screen after the next Undo").toBe(was);
			expect(r.onCard()).toBe(beside ? "S-a-a,S-a-b,S-b,T" : "S-a-a,S-a-b,S-b");
		});

		it(`${name}: pane 2 cuts S, Detach, Undo, pane 2 Undo, Redo: S stays whole on the card and nothing moves`, async () => {
			const r = await movedCard(seed());
			r.two.cut("S");
			r.one.detach();
			r.one.undo();
			r.two.undo();
			expect(r.onCard(), "premise: S is whole on the card").toBe(beside ? "S,T" : "S");
			const was = r.shown();
			r.one.redo();
			expect(r.shown(), "on screen after Redo").toBe(was);
			expect(r.onCard()).toBe("S");
			expect(await r.inFile()).toBe("S");
		});

		it(`${name}, control: one pane, S cut, Detach, Undo, Redo: every piece leaves the card where it is shown`, async () => {
			const r = await movedCard(seed());
			r.one.cut("S");
			const was = r.shown();
			for (const step of [r.one.detach, r.one.undo, r.one.redo]) {
				step();
				expect(r.shown()).toBe(was);
			}
			expect(r.onCard()).toBe("-");
			expect(r.store.cardGroups(P)).toEqual([]);
			expect(await r.inFile()).toBe("-");
		});
	}

	it("pane 2 wipes S, Detach of T, Undo, pane 2 Undo, Redo: S stays on the card and nothing moves", async () => {
		const r = await movedCard([s("S"), s("T", 200)]);
		r.two.wipe("S");
		r.one.detach();
		r.one.undo();
		r.two.undo();
		expect(r.onCard(), "premise: S is back on the card").toBe("S,T");
		const was = r.shown();
		r.one.redo();
		expect(r.shown(), "on screen after Redo").toBe(was);
		expect(r.onCard()).toBe("S");
	});
});

describe("board Undo and Redo after another device's erase is taken in", () => {
	it("pane draws S, the other device erases S and the reload takes it in, then Undo and Redo: S stays gone, on the board and in its file", async () => {
		const here = device("a");
		const there = device("b");
		here.owners["x.board"] = P;
		here.disk.set("x.board", serializePage(boardPage("x.board", [s("s0", 60)])));
		expect((await here.store.open(P)).map((x) => x.id)).toEqual(["s0"]);
		const pane = storePane(here.store);
		pane.draw(s("S"));
		here.land();
		sync(here, there, "x.board");
		expect((await there.store.open(P)).map((x) => x.id), "the other device's board").toEqual(["s0", "S"]);
		there.store.commit(P, there.store.strokes(P).filter((x) => x.id !== "S"), ["S"]);
		there.land();
		sync(there, here, "x.board");
		expect(await here.check(), "the reload took the erase in").toBe(true);
		expect(here.store.strokes(P).map((x) => x.id), "premise: the erase landed").toEqual(["s0"]);
		pane.b.undo();
		const undo = here.store.strokes(P).map((x) => x.id).join(",");
		pane.b.redo();
		const redo = here.store.strokes(P).map((x) => x.id).join(",");
		await here.store.flush(P);
		here.land();
		expect(`undo=${undo} redo=${redo} file=${onDisk(here.disk, "x.board").join(",")}`).toBe("undo=s0 redo=s0 file=s0");
	});
});
