import { describe, expect, it } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { type BlockBox, type BlockLines, editorSpan, type LineSpans, lineTopIn, type PlacedBlock, shownStrokes } from "./EmbedInkLines";
import { lineKey } from "./LineAnchor";

const SIG = { width: 668, fontPx: 16, charWidth: 0 };

function stroke(lines: readonly string[], id: string, i: number, top: number, y = top + 8): InkStroke {
	const points = [0, 1].map((k) => ({ x: 10 + k * 4, y: y + k * 4, pressure: 0.5, t: k })), bbox = computeBBox(points, 2);
	return { id, tool: "pen", color: "#111", width: 1, points, bbox, createdAt: 1, lineAnchor: { line: i + 1, top, y: bbox.y, key: lineKey(lines[i]!), width: SIG.width, fontPx: SIG.fontPx } };
}

describe("a note of 1001 lines, 20 blocks and 2000 strokes written before the blocks went in", () => {
	const LINE = 24, BLOCK = 72;
	const lines = Array.from({ length: 1001 }, (_, i) => (i % 2 ? "" : `Paragraph ${i / 2 + 1} words.`));

	it("reads no more line heights than the note has lines", () => {
		let reads = 0;
		const height = (): number => (reads++, LINE);
		const blocks = lines.flatMap((l, i): BlockLines[] => (l ? [{ lineStart: i, lineEnd: i, box: () => ({ top: i * LINE, height: LINE }), lineHeight: height }] : []));
		const placed = Array.from({ length: 20 }, (_, k): PlacedBlock => ({ line: 50 * k, height: () => BLOCK, picture: () => null }));
		const spans: LineSpans = { lines, blocks, skip: [], blankHeight: height, placed };
		const ink = Array.from({ length: 2000 }, (_, k) => stroke(lines, `s${k}`, 2 * (k % 501), 2 * (k % 501) * LINE));
		const shown = shownStrokes(ink, spans, 1, SIG);
		expect(shown.some((s, k) => s.bbox.y !== ink[k]!.bbox.y), "premise: the blocks move some of the ink here").toBe(true);
		expect(reads).toBeLessThanOrEqual(lines.length);
	});
});

function numbers(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 4294967296;
	};
}

function randomNote(seed: number): () => LineSpans {
	const next = numbers(seed), upTo = (n: number): number => Math.floor(next() * n);
	const lines: string[] = [], runs: { from: number; to: number; above: number; below: number; lineHeight: number }[] = [];
	const parts: { from: number; to: number; box: BlockBox | null; row: number | null; lineHeight: number }[] = [];
	let y = next() * 30;
	for (let k = 0; k < 12 + upTo(30); k++) {
		const gap = k === 0 ? upTo(2) : 1 + upTo(4), from = lines.length;
		for (let i = 0; i < gap; i++) lines.push("");
		if (gap > 1 && next() < 0.4) runs.push({ from, to: from + gap - 1, above: k - 1, below: k, lineHeight: 20 + next() * 9 });
		const n = 1 + upTo(4), lineHeight = 18 + next() * 13, start = lines.length, first = next() < 0.15 ? next() * 200 : 0;
		for (let i = 0; i < n; i++) lines.push(`words ${k} ${i}`);
		y += next() * 40;
		const box: BlockBox = { top: y, height: first + (n === 1 && k % 3 === 0 ? 2 : n * lineHeight) };
		if (first > 0) box.textTop = y + first;
		parts.push({ from: start, to: start + n - 1, box: next() < 0.04 ? null : box, row: next() < 0.6 ? lineHeight * (1 + next() / 10) : null, lineHeight });
		y += box.height;
	}
	const placed = Array.from({ length: upTo(7) }, (): PlacedBlock => {
		const line = upTo(lines.length + 1), height = 20 + next() * 300, top = next() * y, picture = next() < 0.3 ? null : { top, height: height * next(), gap: upTo(parts.length), push: height * next(), lead: 0 };
		return { line, height: () => height, picture: () => picture };
	}).sort((a, b) => a.line - b.line);
	return () => ({
		lines, skip: [], kept: runs, placed,
		blankHeight: (above) => 17.3 + ((above + 2) * 7919 % 13) / 3,
		blocks: parts.map((p): BlockLines => ({
			lineStart: p.from, lineEnd: p.to, box: () => p.box, lineHeight: () => p.lineHeight,
			rows: () => (p.row === null ? null : { kind: "breaks", count: p.to - p.from + 1, top: (k) => k * p.row! }),
		})),
	});
}

function walked(spans: LineSpans, from: number, to: number, zoom: number): number {
	let px = 0;
	for (let i = from; i < to; ) {
		const at = spans.blocks.findIndex((b) => i >= b.lineStart && i <= b.lineEnd);
		if (at < 0) {
			const above = spans.blocks.filter((b) => b.lineEnd < i).length - 1;
			px += spans.kept?.find((r) => i >= r.from && i <= r.to)?.lineHeight ?? spans.blankHeight!(above, above + 1 < spans.blocks.length ? above + 1 : -1);
			i++;
			continue;
		}
		const b = spans.blocks[at]!, box = b.box(), top = lineTopIn(spans, i);
		if (!box || top === null) break;
		const foot = to <= b.lineEnd ? lineTopIn(spans, to) : box.textFoot ?? box.top + box.height;
		px += Math.max(b.lineStart === b.lineEnd ? b.lineHeight() : 0, (foot ?? top) - top);
		i = Math.min(to, b.lineEnd + 1);
	}
	return px / zoom;
}

describe("control: the heights kept from one reading of a random note", () => {
	const SEEDS = Array.from({ length: 60 }, (_, k) => k + 1);

	it("are the heights a walk gives, to the last digit, from any line to any other and in any order", () => {
		for (const seed of SEEDS) {
			const spans = randomNote(seed)(), next = numbers(seed + 1000), n = spans.lines.length, zoom = seed % 3 === 0 ? 1.25 : 1;
			for (let k = 0; k < 300; k++) {
				const from = Math.floor(next() * n), to = Math.floor(next() * (n + 1));
				const got = editorSpan(spans, from, to, zoom);
				if (!Object.is(got, walked(spans, from, to, zoom))) expect.fail(`note ${seed}, line ${from} to ${to}: ${got}, not ${walked(spans, from, to, zoom)}`);
			}
		}
	});

	it("place each stroke where it is placed alone", () => {
		let moved = 0;
		for (const seed of SEEDS) {
			const fresh = randomNote(seed), { lines } = fresh(), next = numbers(seed + 2000);
			const ink = Array.from({ length: 40 }, (_, k) => {
				const i = Math.floor(next() * lines.length);
				return stroke(lines, `s${k}`, i, i * 24, i * 24 + next() * 500);
			});
			const together = shownStrokes(ink, fresh(), 1, SIG);
			ink.forEach((s, k) => {
				const y = together[k]!.bbox.y, [alone] = shownStrokes([s], fresh(), 1, SIG);
				if (y !== s.bbox.y) moved++;
				if (!Object.is(y, alone!.bbox.y)) expect.fail(`note ${seed}, stroke ${k}: ${y}, not ${alone!.bbox.y}`);
			});
		}
		expect(moved, "premise: most of the ink moves").toBeGreaterThan(1000);
	});
});
