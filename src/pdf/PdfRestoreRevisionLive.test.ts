import { describe, expect, it } from "vitest";
import { InkStroke, computeBBox } from "../ink/Stroke";
import { PageData, ParseResult, emptyPage, parsePage, serializePage } from "../model/PageData";
import { PdfInkHost, PdfInkStore } from "./PdfInkStore";

const DOC = "pdf-restore-live";

function stroke(id: string, page: number): InkStroke {
	const points = [
		{ x: 10, y: 10, pressure: 0.5, t: 0 },
		{ x: 20, y: 20, pressure: 0.5, t: 8 },
	];
	return { id, tool: "pen", color: "#4b7bec", width: 2, points, bbox: computeBBox(points, 4), createdAt: 0, page };
}

function page(strokes: InkStroke[]): PageData {
	return { ...emptyPage(DOC), surface: "pdf", strokes };
}

const ids = (list: readonly InkStroke[]): string[] => list.map((s) => s.id);

async function loaded(): Promise<{ store: PdfInkStore; saved: PageData[] }> {
	const saved: PageData[] = [];
	const empty: ParseResult = { data: page([]), recovered: false };
	const host: PdfInkHost = {
		load: async (id) => ({ ...empty, data: { ...empty.data, pageId: id } }),
		schedule: (_id, data) => void saved.push(data),
		notice: () => {},
	};
	const store = new PdfInkStore();
	store.attachHost(host);
	await store.ensureLoaded(DOC);
	return { store, saved };
}

function eraseLive(store: PdfInkStore, a: InkStroke): void {
	store.applyLivePage(DOC, { type: "replace", path: DOC, removed: [a], removedAt: [0], inserted: [], insertedAt: [] });
}

function thrownBy(act: () => void): unknown {
	try {
		act();
		return null;
	} catch (err) {
		return err;
	}
}

describe("fix ink de-sync restores a revision while an erase is live", () => {
	it("the copies differ at the live page's positions: the page read, a whole read and the next save hold the picked copy whole", async () => {
		const { store, saved } = await loaded();
		const a = stroke("a", 1), x = stroke("x", 2), b = stroke("b", 1), y = stroke("y", 2);
		store.replaceAll(DOC, [a, x, b, y]);
		eraseLive(store, a);
		expect(ids(store.strokesOnPage(DOC, 1)), "premise: the erase is live on page 1").toEqual(["b"]);

		const picked = [stroke("p", 1), stroke("q", 2), stroke("r", 1), stroke("s", 2)];
		expect(store.restoreRevision(DOC, page(picked)), "premise: a loaded record took the picked copy").toBe(true);

		expect.soft(ids(store.strokesOnPage(DOC, 1)), "W1 the page read serves the picked copy's page 1").toEqual(["p", "r"]);
		expect.soft(ids(store.strokesOnPage(DOC, 2)), "W2 the other page reads the picked copy").toEqual(["q", "s"]);
		expect.soft(ids(store.strokes(DOC)), "W3 a whole read holds the picked copy whole").toEqual(["p", "q", "r", "s"]);
		const before = saved.length;
		const thrown = thrownBy(() => store.save(DOC));
		expect.soft(thrown, "W4 the save after the restore does not throw").toBeNull();
		expect.soft(saved.slice(before).map((d) => ids(d.strokes)), "W5 the save writes the picked copy whole").toEqual([["p", "q", "r", "s"]]);
	});

	it("a position past the end of the picked copy: the save does not throw and writes the picked copy, and a read holds it", async () => {
		const { store, saved } = await loaded();
		const a = stroke("a", 1), x = stroke("x", 2), b = stroke("b", 1);
		store.replaceAll(DOC, [a, x, b]);
		eraseLive(store, a);
		expect(ids(store.strokesOnPage(DOC, 1)), "premise: the erase is live on page 1, at positions 0 and 2").toEqual(["b"]);

		const picked = [stroke("p", 1)];
		expect(store.restoreRevision(DOC, page(picked)), "premise: a loaded record took the picked copy").toBe(true);

		expect.soft(ids(store.strokesOnPage(DOC, 1)), "W1 the page read serves the picked copy's page 1").toEqual(["p"]);
		const before = saved.length;
		const thrown = thrownBy(() => store.save(DOC));
		expect.soft(thrown, "W2 the save after the restore does not throw").toBeNull();
		expect.soft(saved.slice(before).map((d) => ids(d.strokes)), "W3 the save writes the picked copy").toEqual([["p"]]);
		expect.soft(ids(store.strokes(DOC)), "W4 a whole read holds the picked copy").toEqual(["p"]);
	});

	it("the eraser's next sample after the restore cuts the picked copy's stroke under the nib, and the save holds the rest whole", async () => {
		const { store, saved } = await loaded();
		const a = stroke("a", 1), x = stroke("x", 2), b = stroke("b", 1), y = stroke("y", 2);
		store.replaceAll(DOC, [a, x, b, y]);
		eraseLive(store, a);
		expect(ids(store.strokesOnPage(DOC, 1)), "premise: the erase is live on page 1").toEqual(["b"]);

		const picked = [stroke("p", 1), stroke("q", 2), stroke("r", 1), stroke("s", 2)];
		expect(store.restoreRevision(DOC, page(picked)), "premise: a loaded record took the picked copy").toBe(true);

		const onPage = store.strokesOnPage(DOC, 1);
		const under = onPage[0]!;
		const piece = stroke(`${under.id}1`, 1);
		store.applyLivePage(DOC, { type: "replace", path: DOC, removed: [under], removedAt: [0], inserted: [piece], insertedAt: [0] });

		expect.soft(under.id, "W1 the stroke under the nib is the picked copy's").toBe("p");
		expect.soft(ids(store.strokesOnPage(DOC, 1)), "W2 the page read after the sample").toEqual(["p1", "r"]);
		expect.soft(ids(store.strokes(DOC)), "W3 a whole read: the piece in p's place, the rest of the picked copy whole").toEqual(["p1", "q", "r", "s"]);
		const before = saved.length;
		const thrown = thrownBy(() => store.save(DOC));
		expect.soft(thrown, "W4 the save at pen-up does not throw").toBeNull();
		expect.soft(saved.slice(before).map((d) => ids(d.strokes)), "W5 the save writes it").toEqual([["p1", "q", "r", "s"]]);
	});

	it("pin: a restore with no erase live holds the picked copy, read and saved", async () => {
		const { store, saved } = await loaded();
		store.replaceAll(DOC, [stroke("a", 1), stroke("x", 2), stroke("b", 1), stroke("y", 2)]);
		const picked = [stroke("p", 1), stroke("q", 2), stroke("r", 1), stroke("s", 2)];
		expect(store.restoreRevision(DOC, page(picked)), "premise: a loaded record took the picked copy").toBe(true);

		expect.soft(ids(store.strokesOnPage(DOC, 1)), "W1 the page read serves the picked copy's page 1").toEqual(["p", "r"]);
		expect.soft(ids(store.strokes(DOC)), "W2 a whole read holds the picked copy").toEqual(["p", "q", "r", "s"]);
		const before = saved.length;
		const thrown = thrownBy(() => store.save(DOC));
		expect.soft(thrown, "W3 the save does not throw").toBeNull();
		expect.soft(saved.slice(before).map((d) => ids(d.strokes)), "W4 the save writes the picked copy").toEqual([["p", "q", "r", "s"]]);
	});
});

describe("PDF recovery revision", () => {
	const a = { id: "a", page: 1, strokeIds: ["a"], target: { path: "A.md" } };
	const b = { id: "b", page: 2, strokeIds: ["b"], target: { path: "B.md" } };
	const opaque = { future: [null, 7] };
	function revision(field: unknown): PageData {
		const sheet = { ...page([stroke("a", 1), stroke("b", 2)]), coordSpace: "page-css@1", pdfPaths: ["Live.pdf"] };
		return parsePage(JSON.stringify({ ...JSON.parse(serializePage(sheet)), pdfLinks: field, extra: "kept" }), DOC).data;
	}
	async function session(first: PageData) {
		const file = { bytes: serializePage(first) };
		const open = async () => {
			const store = new PdfInkStore();
			store.attachHost({
				load: async () => parsePage(file.bytes, DOC),
				schedule: (_, value) => { file.bytes = serializePage(value); },
				notice: () => {},
			});
			await store.ensureLoaded(DOC);
			return store;
		};
		return { store: await open(), file, open };
	}
	const rows: [string, unknown, unknown][] = [
		["decoded over opaque", opaque, [a]], ["opaque over decoded", [a], null],
		["other opaque", null, opaque], ["absent over opaque", opaque, undefined],
		["empty over opaque", null, []], ["empty over absent", undefined, []],
		["absent over decoded", [a], undefined], ["clear", [a], []],
		["middle opaque slot", null, { z: "kept", a: [{ z: 3, a: 2 }] }],
	];
	it.each(rows)("restore %s", async (name, old, pick) => {
		if (name === "middle opaque slot") return middleSlot(pick);
		const initial = revision(old), chosen = revision(pick);
		const { store, file, open } = await session(initial), before = file.bytes;
		chosen.pdfPaths = ["Other.pdf"];
		chosen.unknownTop.extra = "unrelated";
		expect(store.restoreRevision(DOC, chosen)).toBe(true);
		expect(file.bytes).toBe(before);
		const carried = store.carrySource(DOC)!;
		expect(carried.pdfLinks, "chosen decoded slot").toEqual(chosen.pdfLinks);
		expect(Object.hasOwn(carried.unknownTop, "pdfLinks"), "chosen opaque presence").toBe(Object.hasOwn(chosen.unknownTop, "pdfLinks"));
		expect(carried.unknownTop.pdfLinks).toEqual(chosen.unknownTop.pdfLinks);
		expect(store.links(DOC)).toEqual(chosen.pdfLinks ?? []);
		store.save(DOC);
		expect(file.bytes).toBe(serializePage(revision(pick)));
		const reopened = await open();
		expect(reopened.strokes(DOC)).toEqual(initial.strokes);
		expect(reopened.links(DOC)).toEqual(chosen.pdfLinks ?? []);
		expect(reopened.carrySource(DOC)?.unknownTop).toEqual(revision(pick).unknownTop);
		reopened.save(DOC);
		expect(file.bytes).toBe(serializePage(revision(pick)));
	});

	async function middleSlot(pick: unknown) {
		const initial = revision(null), chosen = revision(pick);
		initial.unknownTop = { zKeep: { n: 4 }, pdfLinks: null, aKeep: ["live"] };
		chosen.unknownTop = { before: "other", pdfLinks: pick, after: "other" };
		chosen.pdfPaths = ["Other.pdf"];
		const { store, file, open } = await session(initial);
		const before = file.bytes;
		expect(before).toContain('"zKeep":{"n":4},"pdfLinks":null,"aKeep":["live"]');
		const expected = before.replace('"pdfLinks":null', '"pdfLinks":' + JSON.stringify(pick));
		const rawInk = before.slice(before.indexOf('"strokes":'));
		expect(store.restoreRevision(DOC, chosen)).toBe(true);
		expect(file.bytes).toBe(before);
		const carried = store.carrySource(DOC)!;
		expect(carried.pdfLinks).toBeUndefined();
		expect(store.links(DOC)).toEqual([]);
		expect(serializePage(carried), "middle slot in carry").toBe(expected);
		store.save(DOC);
		expect(file.bytes).toBe(expected);
		expect(file.bytes.slice(file.bytes.indexOf('"strokes":'))).toBe(rawInk);
		const reopened = await open();
		expect(reopened.strokes(DOC)).toEqual(initial.strokes);
		expect(serializePage(reopened.carrySource(DOC)!)).toBe(expected);
		reopened.save(DOC);
		expect(file.bytes).toBe(expected);
		expect(file.bytes.slice(file.bytes.indexOf('"strokes":'))).toBe(rawInk);
	}

	const damaged: [string, unknown, unknown, boolean][] = [
		["missing", [a], undefined, false], ["changed", [a], [{ ...a, target: b.target }], false],
		["opaque", null, undefined, false], ["opaque replaced", opaque, [a], false],
		["superset", [a], [b, a], true], ["same opaque", opaque, opaque, true],
	];
	it.each(damaged)("damaged %s", async (_name, held, target, allowed) => {
		const initial = revision(held);
		const { store, file } = await session(initial);
		file.bytes = "{";
		expect(await store.reloadExternal(DOC)).toBe(false);
		expect(store.inkReady(DOC)).toBe(false);
		expect(store.links(DOC)).toEqual(initial.pdfLinks ?? []);
		expect(store.damagedLockLosesNothing(DOC, revision(target)), "held links survive").toBe(allowed);
		expect(file.bytes).toBe("{");
		file.bytes = serializePage(revision(undefined));
		expect(await store.reloadExternal(DOC)).toBe(Boolean(initial.pdfLinks?.length));
		expect(store.inkReady(DOC)).toBe(true);
		expect(store.links(DOC)).toEqual([]);
		expect(store.strokes(DOC)).toEqual(initial.strokes);
	});
});
