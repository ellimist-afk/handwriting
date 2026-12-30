import { afterEach, expect, it, vi } from "vitest";
import type { PageData } from "../model/PageData";
import { blockFileNames, blockMakeHost } from "./BlockInsert";
import { freeBlockNumber, makeBlock, makeDraft, type BlockMakeHost } from "./BlockMake";
import type { BlockPictureOutcome } from "./BlockSvgWriter";

type RandomValues = (into: Uint32Array<ArrayBuffer>) => void;

function fakeHost(noteId: string, note: string, ink: string[] = []) {
	const saved = new Map<string, PageData>();
	const waiting = new Map<string, (o: BlockPictureOutcome) => void>();
	const host: BlockMakeHost = {
		readPageId: () => noteId,
		claimId: async (_path, proposed) => ({ pageId: proposed }),
		newPageId: () => "unused",
		inkFileNames: async () => ink,
		namesBesideNote: async () => [],
		savePage: async (pageId, page) => {
			saved.set(pageId, page);
			waiting.get(pageId)?.({ kind: "written", path: `${note.slice(0, -3)}${pageId.slice(pageId.lastIndexOf(".block"))}.svg` });
			return true;
		},
		pictureOutcome: (pageId) => new Promise((resolve) => void waiting.set(pageId, resolve)),
		noteHolding: () => note,
		sleep: async () => {},
	};
	return { host, saved };
}

const SIZE = { width: 640, rowPx: 24 };

const numberOf = (pageId: string): number => Number(/\.block([0-9]+)$/.exec(pageId)?.[1]);

function pinned(numbers: number[], drawn: number[]): RandomValues {
	return (into) => {
		const n = numbers.shift();
		if (n === undefined) throw new Error("no draw left");
		drawn.push(n);
		into[0] = n - 100000;
		return into;
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

it("the plugin's host gives a random source from crypto, and a block made with it takes a six-digit number", async () => {
	const plugin = blockMakeHost({ app: {} } as never, {} as never, {} as never) as BlockMakeHost & { randomValues?: RandomValues };
	expect(typeof plugin.randomValues, "the plugin's host gives a random source").toBe("function");
	const fromCrypto = vi.spyOn(globalThis.crypto, "getRandomValues");
	const fromMath = vi.spyOn(Math, "random");
	const taken = new Set<number>();
	for (let i = 0; i < 40; i++) {
		const { host } = fakeHost("c2-id", "C2.md", ["c2-id.block1.json", "c2-id.block2.json"]);
		const made = await makeBlock({ ...host, randomValues: plugin.randomValues } as BlockMakeHost, "C2.md", SIZE);
		const n = numberOf(made.pageId);
		expect(n, `${made.pageId}: six digits`).toBeGreaterThanOrEqual(100000);
		expect(n, `${made.pageId}: six digits`).toBeLessThanOrEqual(999999);
		expect(made.pageId, "today's shape").toBe(`c2-id.block${n}`);
		expect(made.svgPath, "today's shape").toBe(`C2.block${n}.svg`);
		taken.add(n);
	}
	expect(taken.size, "no number is taken twice in one session").toBe(40);
	expect(fromCrypto, "drawn from crypto.getRandomValues").toHaveBeenCalled();
	expect(fromMath, "never from Math.random").not.toHaveBeenCalled();
});

it.each(["makeDraft", "freeBlockNumber"] as const)("%s with the plugin's file names host draws a six-digit number from crypto", async (path) => {
	const plugin = blockFileNames({ app: {} } as never) as Partial<BlockMakeHost> & { randomValues?: RandomValues };
	expect(typeof plugin.randomValues, "the plugin's file names host gives a random source").toBe("function");
	const fromCrypto = vi.spyOn(globalThis.crypto, "getRandomValues");
	const noteId = `c2-${path}`;
	const { host } = fakeHost(noteId, "C2.md", [`${noteId}.block1.json`]);
	const random = { ...host, randomValues: plugin.randomValues } as BlockMakeHost;
	const id = path === "makeDraft" ? (await makeDraft(random, () => "C2.md", SIZE)).pageId : `${noteId}.block${await freeBlockNumber(random, noteId, "C2.md")}`;
	const n = numberOf(id);
	expect(n, `${id}: six digits`).toBeGreaterThanOrEqual(100000);
	expect(n, `${id}: six digits`).toBeLessThanOrEqual(999999);
	expect(id, "today's shape").toBe(`${noteId}.block${n}`);
	expect(fromCrypto, "drawn from crypto.getRandomValues").toHaveBeenCalled();
});

it("a pinned random source that gives a used number, then one this session holds, then a free one: the make takes the free one", async () => {
	const drawn: number[] = [];
	const { host, saved } = fakeHost("g2-id", "G2.md", ["g2-id.block123456.json"]);
	const first = await makeBlock({ ...host, randomValues: pinned([234567], drawn) } as BlockMakeHost, "G2.md", SIZE);
	expect(first.pageId, "precondition: this session holds 234567").toBe("g2-id.block234567");
	const second = await makeBlock({ ...host, randomValues: pinned([123456, 234567, 345678], drawn) } as BlockMakeHost, "G2.md", SIZE);
	expect(second.pageId).toBe("g2-id.block345678");
	expect(drawn, "a used number and a held one are drawn again").toEqual([234567, 123456, 234567, 345678]);
	expect([...saved.keys()], "only the two new pages are saved").toEqual(["g2-id.block234567", "g2-id.block345678"]);
});

it("a host with no random source takes the lowest free number, as before", async () => {
	const { host } = fakeHost("g3-id", "G3.md", ["g3-id.block1.json", "g3-id.block3.json"]);
	expect("randomValues" in host, "precondition: no random source").toBe(false);
	expect((await makeBlock(host, "G3.md", SIZE)).pageId).toBe("g3-id.block2");
	expect((await makeBlock(host, "G3.md", SIZE)).pageId).toBe("g3-id.block4");
});
