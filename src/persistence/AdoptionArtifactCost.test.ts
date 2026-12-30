import { describe, expect, it } from "vitest";
import { EXACT_OUTGOING_KEY, PageStore, PageAdapterLike } from "./PageStore";
import { PageData, parsePage, serializePage } from "../model/PageData";

const PAGE = "504fdb34-aed8-42a0-8df8-66f7db7a02de";
const FOLDER = ".handwriting";
const LIVE = `${FOLDER}/${PAGE}.json`;

function pageOf(n: number, pts = 40, seed = 0): PageData {
	return {
		schemaVersion: 1,
		pageId: PAGE,
		surface: "inline",
		textBoxes: [],
		images: [],
		unknownTop: {},
		unknownByObject: {},
		strokes: Array.from({ length: n }, (_, i) => ({
			id: `stroke-${seed}-${i}`,
			tool: "pen" as const,
			color: "#5f6673",
			width: 2.86,
			createdAt: 1788853814257 + i,
			points: Array.from({ length: pts }, (_, k) => ({
				x: 100 + k * 1.37,
				y: 200 + k * 0.91,
				pressure: 0.4 + (k % 10) / 40,
				t: k * 8,
			})),
		})),
	} as unknown as PageData;
}

interface Captured {
	adapter: PageAdapterLike;
	files: Map<string, string>;
	removed: string[];
	written: string[];
}

function capturing(seed: Record<string, string>): Captured {
	const files = new Map(Object.entries(seed));
	const removed: string[] = [];
	const written: string[] = [];
	const adapter: PageAdapterLike = {
		exists: async (p) => files.has(p),
		read: async (p) => {
			const t = files.get(p);
			if (t === undefined) throw new Error(`no such file ${p}`);
			return t;
		},
		write: async (p, d) => {
			written.push(p);
			files.set(p, d);
		},
		rename: async (from, to) => {
			const t = files.get(from);
			if (t !== undefined) {
				files.set(to, t);
				files.delete(from);
			}
		},
		remove: async (p) => {
			removed.push(p);
			files.delete(p);
		},
		mkdir: async () => {},
		stat: async (p) => (files.has(p) ? { mtime: 1_700_000_000_000 } : null),
	};
	return { adapter, files, removed, written };
}

function artifacts(c: Captured): { outgoing: string; incoming: string } {
	const out = [...c.files.keys()].find((p) => p.includes("-outgoing.json"));
	const inc = [...c.files.keys()].find((p) => p.includes("-incoming.json"));
	expect(out, "no outgoing artifact was written").toBeTypeOf("string");
	expect(inc, "no incoming artifact was written").toBeTypeOf("string");
	return { outgoing: c.files.get(out!)!, incoming: c.files.get(inc!)! };
}

function lessLast(page: PageData): PageData {
	return { ...page, strokes: page.strokes.slice(0, -1) };
}

async function adopt(outgoing: PageData, incoming: PageData) {
	const liveText = serializePage(incoming);
	const c = capturing({ [LIVE]: liveText });
	const store = new PageStore({ vault: { adapter: c.adapter } }, FOLDER);
	const prep = await store.prepareExternalAdoption(PAGE, outgoing);
	expect(prep.kind, "the store refused to prepare").toBe("prepared");
	return { c, liveText, ...artifacts(c) };
}

describe("the outgoing recovery artifact costs several times the sidecar it preserves", () => {
	it("carries a second, UNPACKED copy of the whole page", async () => {
		const page = pageOf(200);
		const r = await adopt(page, lessLast(page));

		const parsed = JSON.parse(r.outgoing) as Record<string, unknown>;
		expect(Object.keys(parsed)).toContain(EXACT_OUTGOING_KEY);
		const nested = parsed[EXACT_OUTGOING_KEY] as { strokes: { points?: unknown; pts?: unknown }[] };
		expect(nested.strokes[0]!.points, "the nested copy is not unpacked").toBeInstanceOf(Array);
		expect(r.liveText).toContain('"pts"');
	});

	it("is about three times the sidecar, across every realistic geometry", async () => {
		for (const pts of [8, 40, 400]) {
			const page = pageOf(300, pts);
			const r = await adopt(page, lessLast(page));

			const ratio = r.outgoing.length / r.liveText.length;
			const msg = `${pts} pts: outgoing ${r.outgoing.length}B vs sidecar ${r.liveText.length}B = ${ratio.toFixed(2)}x`;
			expect(ratio, msg).toBeGreaterThan(2.5);
			expect(ratio, msg).toBeLessThan(4);
		}
	});

	it("the pair together is about four and a half times the sidecar at worst", async () => {
		const page = pageOf(300, 400);
		const r = await adopt(page, lessLast(page));

		const pair = (r.outgoing.length + r.incoming.length) / r.liveText.length;
		expect(pair, `pair ${pair.toFixed(2)}x`).toBeGreaterThan(3.8);
		expect(pair, `pair ${pair.toFixed(2)}x`).toBeLessThan(4.7);
	});

	it("the incoming leg is the other device's bytes and costs one sidecar", async () => {
		const page = pageOf(500);
		const r = await adopt(page, lessLast(page));

		expect(r.incoming.length).toBe(r.liveText.length);
	});

	it("the multiplier is independent of how many strokes the page has", async () => {
		const small = await adopt(pageOf(100), lessLast(pageOf(100)));
		const large = await adopt(pageOf(1000), lessLast(pageOf(1000)));

		const rs = small.outgoing.length / small.liveText.length;
		const rl = large.outgoing.length / large.liveText.length;
		expect(Math.abs(rs - rl), `100 strokes ${rs.toFixed(2)}x, 1000 strokes ${rl.toFixed(2)}x`).toBeLessThan(0.05);
	});
});

describe("a pair is written only when the incoming revision would lose something", () => {
	async function pairsAfter(mine: PageData, theirs: PageData): Promise<string[]> {
		const c = capturing({ [LIVE]: serializePage(theirs) });
		const store = new PageStore({ vault: { adapter: c.adapter } }, FOLDER);
		const prep = await store.prepareExternalAdoption(PAGE, mine);
		expect(prep.kind).toBe("prepared");
		return [...c.files.keys()].filter((p) => p.includes(".conflict-external-"));
	}

	it("writes nothing when the incoming revision is a strict superset", async () => {
		expect(await pairsAfter(pageOf(100), pageOf(140))).toEqual([]);
	});

	it("writes nothing when the two revisions are byte-identical", async () => {
		expect(await pairsAfter(pageOf(100), pageOf(100))).toEqual([]);
	});

	it("writes the pair when the incoming revision lacks a stroke the outgoing one has", async () => {
		expect(await pairsAfter(pageOf(100), lessLast(pageOf(100)))).toHaveLength(2);
	});

	it("writes the pair when a stroke kept its id but changed", async () => {
		const mine = pageOf(100);
		const theirs = pageOf(100);
		theirs.strokes[0] = { ...theirs.strokes[0]!, color: "#123456" };
		expect(await pairsAfter(mine, theirs)).toHaveLength(2);
	});
});

describe("nothing removes an artifact", () => {
	it("the adoption path never calls remove", async () => {
		const page = pageOf(100);
		const r = await adopt(page, lessLast(page));

		expect(r.c.removed).toEqual([]);
	});

	it("a second adoption adds a second pair rather than replacing the first", async () => {
		const c = capturing({ [LIVE]: serializePage(pageOf(100)) });
		const store = new PageStore({ vault: { adapter: c.adapter } }, FOLDER);

		await store.prepareExternalAdoption(PAGE, pageOf(100, 40, 1));
		c.files.set(LIVE, serializePage(pageOf(120)));
		await store.prepareExternalAdoption(PAGE, pageOf(100, 40, 2));

		const pairs = [...c.files.keys()].filter((p) => p.includes("-outgoing.json"));
		expect(pairs.length).toBe(2);
		expect(c.removed).toEqual([]);
	});
});

function countingJson() {
	const parses: number[] = [];
	const stringifies: number[] = [];
	const realParse = JSON.parse;
	const realStringify = JSON.stringify;
	JSON.parse = ((text: string, ...rest: unknown[]) => {
		if (typeof text === "string") parses.push(text.length);
		return (realParse as (t: string, ...r: unknown[]) => unknown)(text, ...rest);
	}) as typeof JSON.parse;
	JSON.stringify = ((value: unknown, ...rest: unknown[]) => {
		const out = (realStringify as (v: unknown, ...r: unknown[]) => string)(value, ...rest);
		if (typeof out === "string") stringifies.push(out.length);
		return out;
	}) as typeof JSON.stringify;
	return {
		parses,
		stringifies,
		restore: () => {
			JSON.parse = realParse;
			JSON.stringify = realStringify;
		},
	};
}

describe("what one adoption costs the CPU, counted rather than timed", () => {
	it("parses and re-stringifies the inflated artifact, so the cost is paid on ~3x twice", async () => {
		const page = pageOf(300, 40);
		const liveText = serializePage(lessLast(page));
		const c = capturing({ [LIVE]: liveText });
		const store = new PageStore({ vault: { adapter: c.adapter } }, FOLDER);

		const j = countingJson();
		try {
			await store.prepareExternalAdoption(PAGE, page);
		} finally {
			j.restore();
		}

		const sidecar = liveText.length;
		const parsed = j.parses.reduce((a, b) => a + b, 0);
		const stringified = j.stringifies.reduce((a, b) => a + b, 0);
		const biggestParse = Math.max(...j.parses);
		const biggestStringify = Math.max(...j.stringifies);
		const note = `sidecar ${sidecar}B | parsed ${parsed}B in ${j.parses.length} calls (max ${biggestParse}B) | stringified ${stringified}B in ${j.stringifies.length} calls (max ${biggestStringify}B)`;

		expect(biggestParse, note).toBeGreaterThan(sidecar * 2);
		expect(biggestStringify, note).toBeGreaterThan(sidecar * 2);
		expect(parsed + stringified, note).toBeGreaterThan(sidecar * 6);
	});

	it("a reused pair skips the write and the parse but still pays the serialise", async () => {
		const page = pageOf(300, 40);
		const liveText = serializePage(lessLast(page));
		const c = capturing({ [LIVE]: liveText });
		const store = new PageStore({ vault: { adapter: c.adapter } }, FOLDER);

		await store.prepareExternalAdoption(PAGE, page);
		const afterFirst = c.written.length;

		const j = countingJson();
		try {
			await store.prepareExternalAdoption(PAGE, page);
		} finally {
			j.restore();
		}

		expect(c.written.length, "a retry wrote new artifacts").toBe(afterFirst);
		const stringified = j.stringifies.reduce((a, b) => a + b, 0);
		expect(stringified, `retry stringified ${stringified}B`).toBeGreaterThan(liveText.length * 2);
	});
});

describe("PDF recovery cost", () => {
	const a = { id: "a", page: 1, strokeIds: ["stroke-0-0"], target: { path: "A.md", extra: { n: 1 } } };
	const b = { id: "b", page: 1, strokeIds: ["stroke-0-1"], target: { path: "B.md" } };
	const opaque = { future: [true, 3] };
	const rows: [string, unknown, unknown, number][] = [
		["remove", [a, b], [b], 2],
		["path", [a], [{ ...a, target: { ...a.target, path: "C.md" } }], 2],
		["page", [a], [{ ...a, page: 2 }], 2],
		["membership", [a], [{ ...a, strokeIds: b.strokeIds }], 2],
		["nested", [a], [{ ...a, target: { ...a.target, extra: { n: 2 } } }], 2],
		["opaque removed", opaque, undefined, 2],
		["opaque changed", opaque, { future: [false, 3] }, 2],
		["null removed", null, undefined, 2],
		["opaque to decoded", null, [a], 2],
		["decoded to opaque", [a], opaque, 2],
		["new id", [a], [a, b], 0],
		["reorder", [a, b], [b, a], 0],
		["empty to absent", [], undefined, 0],
		["absent to empty", undefined, [], 0],
		["opaque unchanged", opaque, opaque, 0],
		["first opaque", undefined, null, 0],
		["unrelated metadata", [a], [a], 0],
		["inline", opaque, undefined, 0],
	];
	it.each(rows)("%s", async (name, before, after, count) => {
		const base = pageOf(2);
		const pdf = name !== "inline";
		if (pdf) {
			base.surface = "pdf";
			base.coordSpace = "page-css@1";
			for (const s of base.strokes) s.page = 1;
		}
		const file = (links: unknown) => JSON.stringify({ ...JSON.parse(serializePage(base)), pdfLinks: links });
		const mine = parsePage(file(before), PAGE).data;
		if (name === "unrelated metadata") mine.unknownTop.future = { keep: true };
		const c = capturing({ [LIVE]: file(after) });
		const store = new PageStore({ vault: { adapter: c.adapter } }, FOLDER);
		const prep = await store.prepareExternalAdoption(PAGE, mine, pdf ? "pdf" : "inline");
		expect(prep.kind).toBe("prepared");
		expect(c.written.filter((p) => p.includes(".conflict-external-")), name).toHaveLength(count);
		if (count) expect(artifacts(c).incoming).toBe(file(after));
	});
});
