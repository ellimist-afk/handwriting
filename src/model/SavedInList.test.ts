import { describe, expect, it } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, savedInList, serializePage, serializePageSliced, type PageData } from "./PageData";

function stroke(id: string, x = 10): InkStroke {
	const points = [0, 1, 2].map((i) => ({ x: x + i * 1.2345, y: 20 + i, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) };
}
const page = (strokes: InkStroke[], over: Partial<PageData> = {}): PageData => ({ ...emptyPage("p"), surface: "inline", strokes, ...over });
const record = (s: InkStroke): unknown => (JSON.parse(serializePage(page([s]))) as { strokes: unknown[] }).strokes[0];

const a = stroke("a"), b = stroke("b", 40), c = stroke("c", 80);

describe("in the page's own stroke list", () => {
	it.each([["first", a], ["middle", b], ["last", c]] as const)("the %s stroke, in both texts a save can write", async (_, s) => {
		expect(savedInList(serializePage(page([a, b, c])), s)).toBe(true);
		expect(savedInList(await serializePageSliced(page([a, b, c]), async () => {}), s)).toBe(true);
	});

	it("as the file rounds it, and no further off", () => {
		const text = serializePage(page([a, b]));
		const moved = (by: number): InkStroke => ({ ...a, points: a.points.map((p) => ({ ...p, x: Math.round(p.x * 100) / 100 + by })) });
		expect(savedInList(text, moved(0.004))).toBe(true);
		expect(savedInList(text, moved(0.01))).toBe(false);
	});

	it("before strokes whose unknown fields hold brackets, quotes and lists, and beside a field a newer build wrote on the page", () => {
		const over = { unknownTop: { erased: [record(c)] }, unknownByObject: { b: { note: 'x]}[{"\\', was: [{ list: [[1], {}] }] } } };
		expect(savedInList(serializePage(page([a, b], over)), a)).toBe(true);
	});

	it("also where the same letters stand elsewhere first", () => {
		expect(savedInList(serializePage(page([a, b], { unknownTop: { erased: [record(b)] } })), b)).toBe(true);
	});
});

describe("the same letters somewhere else", () => {
	it("in a list of erased strokes on the page", () => {
		const text = serializePage(page([a], { unknownTop: { erased: [record(b)] } }));
		expect(text, "premise: the letters are there").toContain(JSON.stringify(record(b)));
		expect(savedInList(text, b)).toBe(false);
	});

	it.each([["first", [a, c]], ["last", [c, a]]] as const)("in a field of the %s stroke, as a list or as a page of its own", (_, strokes) => {
		for (const field of [{ history: [record(b)] }, { copy: { strokes: [record(b)] } }, { copy: record(b) }]) {
			const text = serializePage(page([...strokes], { unknownByObject: { a: field } }));
			expect(text, "premise: the letters are there").toContain(JSON.stringify(record(b)));
			expect(savedInList(text, b)).toBe(false);
		}
	});

	it("in a string", () => {
		expect(savedInList(serializePage(page([a], { unknownTop: { note: JSON.stringify(record(b)) } })), b)).toBe(false);
	});
});

describe("another record", () => {
	it("one that says more: a field this build does not know", () => {
		const text = serializePage(page([a], { unknownByObject: { a: { later: 1 } } }));
		expect(parsePage(text, "p").data.strokes.map((s) => s.id), "premise").toEqual(["a"]);
		expect(savedInList(text, a)).toBe(false);
	});

	it("one whose id only begins or ends the same, and one with another colour", () => {
		expect(savedInList(serializePage(page([stroke("ab"), stroke("ba")])), a)).toBe(false);
		expect(savedInList(serializePage(page([{ ...a, color: "#ff0000" }])), a)).toBe(false);
	});

	it("a page with no such stroke, or no text", () => {
		expect(savedInList(serializePage(page([])), a)).toBe(false);
		expect(savedInList("", a)).toBe(false);
	});
});
