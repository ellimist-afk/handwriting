import { expect } from "vitest";
import { strokeOutline } from "../../src/ink/StrokeOutline";
import { parsePage } from "../../src/model/PageData";

type StoredStroke = Record<string, unknown> & { pts: number[] };

const beside = (text: string): string => {
	const o = JSON.parse(text) as { textBoxes?: unknown; images?: unknown; attachments?: unknown };
	return JSON.stringify([o.textBoxes ?? [], o.images ?? [], o.attachments ?? []]);
};
const stored = (text: string): StoredStroke[] => (JSON.parse(text) as { strokes: StoredStroke[] }).strokes;
const steps = (n: number): number => Math.round(n * 100);

export function drawnLeft(text: string): number {
	let left = Infinity;
	for (const stroke of parsePage(text, "page").data.strokes) {
		const shape = strokeOutline(stroke);
		if (shape === null) continue;
		for (const p of [...shape.left, ...shape.right]) left = Math.min(left, p.x);
		for (const d of shape.discs) left = Math.min(left, d.x - d.r);
	}
	return left;
}

export function expectAtTextEdge(source: string, made: string): number {
	const was = stored(source);
	const now = stored(made);
	expect(was.length, "precondition: the block's file holds ink").toBeGreaterThan(0);
	const by = steps(now[0]!.pts[0]!) - steps(was[0]!.pts[0]!);
	const wanted = was.map((s) => ({ ...s, pts: s.pts.map((n, i) => (i % 4 === 0 ? (steps(n) + by) / 100 : n)) }));
	expect(JSON.stringify(now), "every stroke as the block's file has it, moved sideways by one amount").toBe(JSON.stringify(wanted));
	expect(beside(made), "text boxes and pictures as the block's file has them").toBe(beside(source));
	const left = drawnLeft(made);
	expect(left, "no ink left of the text's left edge").toBeGreaterThan(-0.05);
	expect(left, "the ink starts at the text's left edge").toBeLessThan(0.5);
	return by / 100;
}
