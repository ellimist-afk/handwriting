import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockKeeper, type BlockKeepHost } from "./BlockKeep";
import { BlockSvgWriter, type BlockSvgHost } from "./BlockSvgWriter";
import { emptyPage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;

function stroke(id: string, x = 20): InkStroke {
	const width = 2;
	const points = [{ x, y: 20, pressure: 0.5, t: 0 }, { x: x + 30, y: 40, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
}

function blockPage(id: string, box: { width: number; height: number } | null = { width: 600, height: 120 }): PageData {
	const page = emptyPage(id);
	page.surface = "block";
	if (box) page.blockBox = box;
	page.strokes = [stroke("s1")];
	return page;
}

function vault(opts: { note?: string | null; embeds?: string[] } = {}) {
	const files = new Map<string, string>();
	const mtimes = new Map<string, number>();
	let clock = 1;
	const put = (p: string, t: string): void => {
		files.set(p, t);
		mtimes.set(p, ++clock);
	};
	const reads: string[] = [];
	const created: string[] = [];
	const modified: string[] = [];
	const state = {
		note: opts.note === undefined ? "Notes/n.md" : opts.note,
		embeds: opts.embeds ?? [],
		queued: new Set<string>(),
		landed: new Map<string, { page: PageData; stamp: string | undefined }>(),
	};
	const host: BlockSvgHost = {
		noteForId: (id) => (id === NOTE_ID ? state.note : null),
		svgEmbedsOf: (p) => (p === state.note ? state.embeds : []),
		hasQueuedWrite: (id) => state.queued.has(id),
		landedPage: (id) => (state.queued.has(id) ? null : (state.landed.get(id) ?? null)),
		exists: async (p) => files.has(p),
		read: async (p) => {
			reads.push(p);
			const t = files.get(p);
			if (t === undefined) throw new Error(`ENOENT ${p}`);
			return t;
		},
		stat: async (p) => (files.has(p) ? { mtime: mtimes.get(p)!, size: files.get(p)!.length } : null),
		create: async (p, t) => {
			if (files.has(p)) throw new Error(`exists ${p}`);
			created.push(p);
			put(p, t);
		},
		modify: async (p, t) => {
			modified.push(p);
			put(p, t);
		},
		now: () => 0,
	};
	return { host, files, put, reads, created, modified, state };
}

const viewBoxOf = (svg: string): string | undefined => /viewBox="([^"]*)"/.exec(svg)?.[1];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("the picture holds all the ink, wherever the box stops", () => {
	const wideLow = (): InkStroke[] => {
		const pts = Array.from({ length: 9 }, (_, i) => {
			const a = (i * Math.PI) / 16;
			return { x: 500 + 260 * Math.sin(a), y: 100 + 120 * Math.sin(2 * a), pressure: 0.5, t: i * 8 };
		});
		const past = { id: "past", color: "#000", width: 2, tool: "pen", points: pts, bbox: { x: 498, y: 98, width: 264, height: 124 }, createdAt: 1 };
		return [stroke("s1"), past as InkStroke];
	};
	const drawnIn = (svg: string) => {
		const root = /<svg\b[^>]*>/.exec(svg)![0];
		const attr = (n: string): string | undefined => new RegExp(`\\s${n}="([^"]*)"`).exec(root)?.[1];
		const xs: number[] = [];
		const ys: number[] = [];
		for (const m of svg.matchAll(/\sd="([^"]*)"/g)) {
			const n = (m[1]!.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
			for (let i = 0; i + 1 < n.length; i += 2) {
				xs.push(n[i]!);
				ys.push(n[i + 1]!);
			}
		}
		for (const m of svg.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g)) {
			const [cx, cy, r] = [m[1], m[2], m[3]].map(Number) as [number, number, number];
			xs.push(cx - r, cx + r);
			ys.push(cy - r, cy + r);
		}
		return { viewBox: attr("viewBox"), width: attr("width"), height: attr("height"), x: [Math.min(...xs), Math.max(...xs)], y: [Math.min(...ys), Math.max(...ys)] };
	};
	const expectPicture = (svg: string, w: number, h: number, what: string): void => {
		const d = drawnIn(svg);
		expect({ viewBox: d.viewBox, width: d.width, height: d.height }, `${what}: the frame`).toEqual({ viewBox: `0 0 ${w} ${h}`, width: `${w}`, height: `${h}` });
		expect(d.x[1], `${what}: the ink's right reach`).toBeGreaterThan(759);
		expect(d.x[1], `${what}: the ink's right reach`).toBeLessThanOrEqual(762);
		expect(d.y[1], `${what}: the ink's lowest reach`).toBeGreaterThan(214);
		expect(d.y[1], `${what}: the ink's lowest reach`).toBeLessThanOrEqual(222);
	};

	it("a locked block: the picture reaches the ink past its bottom and right edges, the box is kept", async () => {
		const v = vault();
		const page = { ...blockPage(BLOCK_1), strokes: wideLow() };
		page.blockBox = { width: 600, height: 120, locked: true };
		v.state.landed.set(BLOCK_1, { page, stamp: "st1" });
		await new BlockSvgWriter(v.host).saved(BLOCK_1, "Notes/n.md");
		expectPicture(v.files.get("Notes/n.block1.svg")!, 762, 222, "the locked block's picture");
		expect(page.blockBox, "the write changed the box").toEqual({ width: 600, height: 120, locked: true });
	});

	it("an unlocked block whose box a pane cap held: the picture reaches the ink past the cap", async () => {
		const v = vault();
		const page = { ...blockPage(BLOCK_1), strokes: wideLow() };
		page.blockBox = { width: 600, height: 240 };
		v.state.landed.set(BLOCK_1, { page, stamp: "st1" });
		await new BlockSvgWriter(v.host).saved(BLOCK_1, "Notes/n.md");
		expectPicture(v.files.get("Notes/n.block1.svg")!, 762, 240, "the capped block's picture");
	});

	it("an unlocked block whose ink fits its box: the picture is the box, as before (control)", async () => {
		const v = vault();
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
		await new BlockSvgWriter(v.host).saved(BLOCK_1, "Notes/n.md");
		expect(viewBoxOf(v.files.get("Notes/n.block1.svg")!)).toBe("0 0 600 120");
	});

	it("a locked block whose picture went to the trash, back by an undo: the picture written again reaches the ink past its bottom and right edges", async () => {
		const page = { ...blockPage(BLOCK_1), strokes: wideLow() };
		page.blockBox = { width: 600, height: 120, locked: true };
		const at = "Notes/n.block1.svg";
		const svgs = new Map<string, string>([[at, "<svg/>"]]);
		const host: BlockKeepHost = {
			noteId: (p) => (p === "Notes/n.md" ? NOTE_ID : null),
			noteFor: (id) => (id === NOTE_ID ? "Notes/n.md" : null),
			resolveSvg: (link, notePath) => (svgs.has(`${notePath.slice(0, notePath.lastIndexOf("/") + 1)}${link}`) ? at : null),
			linkText: (p) => p,
			markAt: async (p) => (svgs.has(p) ? { pageId: BLOCK_1 } : null),
			embedLinksOf: () => [],
			shownElsewhere: () => false,
			embedsElsewhere: () => false,
			loadPage: async (id) => (id === BLOCK_1 ? page : null),
			removePage: async () => true,
			trashSvg: async (p) => void svgs.delete(p),
			stampOf: () => undefined,
			createSvg: async (p, text) => {
				if (svgs.has(p)) return false;
				svgs.set(p, text);
				return true;
			},
			makeBlock: async () => {
				throw new Error("no block is made here");
			},
			savePage: async () => null,
			setTimeout: (run) => {
				void Promise.resolve().then(run);
				return 0;
			},
			clearTimeout: () => undefined,
		};
		const keeper = new BlockKeeper(host);
		await keeper.trashIfGone(BLOCK_1, at);
		expect(svgs.has(at), "premise: the picture went to the trash").toBe(false);
		const came = await keeper.came("Notes/n.md", () => ({ link: "n.block1.svg", others: [], byHistory: true }), null);
		expect(came, "premise: the undo brought the block back").toEqual({ kind: "restored", pageId: BLOCK_1, path: at });
		expectPicture(svgs.get(at)!, 762, 222, "the picture written again");
		expect(page.blockBox, "the restore changed the box").toEqual({ width: 600, height: 120, locked: true });
	});
});
