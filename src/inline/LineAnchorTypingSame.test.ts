import { expect, it } from "vitest";
import { ChangeSet, Text, type ChangeSpec } from "@codemirror/state";
import { LineAnchors, lineKey, mapRising, type LineLayout } from "./LineAnchor";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const PATH = "note.md", ROW = 24, SIG = { width: 700, fontPx: 16, charWidth: 8 };
const TEXT = Array.from({ length: 10 }, (_, i) => `paragraph ${i + 1} ` + "of many words ".repeat(3 + ((i * 7) % 11)));
const rows = (text: string, letters: number): number => Math.max(1, Math.ceil(text.length / letters));
const tops = (heights: readonly number[]): number[] => heights.reduce((t, h) => [...t, t.at(-1)! + h], [0]);

const BEFORE: Record<string, string> = {
	"a letter, unread": "1:0 2:24 2:24 3:96 3:96 4:144 4:144 5:240 5:240 6:312 6:312 7:360 7:360 8:432 8:432 9:504 9:504 10:552 10:552",
	"a letter, read": "1:0 2:24 2:24 3:96 3:96 4:144 4:144 5:240 5:240 6:312 6:312 7:360 7:360 8:432 8:432 9:504 9:504 10:552 10:552",
	"a row more, unread": "1:0 2:24 2:24 3:96 3:96 4:168 4:168 5:264 5:264 6:336 6:336 7:384 7:384 8:456 8:456 9:528 9:528 10:576 10:576",
	"a row more, read": "1:0 2:24 2:24 3:96 3:96 4:168 4:168 5:264 5:264 6:336 6:336 7:384 7:384 8:456 8:456 9:528 9:528 10:576 10:576",
	"Enter at the end, unread": "1:0 2:24 2:24 3:96 3:96 5:192 5:192 6:288 6:288 7:360 7:360 8:408 8:408 9:480 9:480 10:552 10:552 11:600 11:600",
	"Enter at the end, read": "1:0 2:24 2:24 3:96 3:96 5:192 5:192 6:288 6:288 7:360 7:360 8:408 8:408 9:480 9:480 10:552 10:552 11:600 11:600",
	"Enter in the middle, unread": "1:0 2:24 2:24 3:96 3:96 5:192 5:192 6:288 6:288 8:360 8:360 9:408 9:408 10:480 10:480 11:552 11:552 12:600 12:600",
	"Enter in the middle, read": "1:0 2:24 2:24 3:96 3:96 5:192 5:192 6:288 6:288 8:360 8:360 9:408 9:408 10:480 10:480 11:552 11:552 12:600 12:600",
	"the empty line taken out, unread": "1:0 2:24 2:24 3:96 3:96 3:96 3:96 4:216 4:216 6:288 6:288 7:336 7:336 8:408 8:408 9:480 9:480 10:528 10:528",
	"the empty line taken out, read": "1:0 2:24 2:24 3:96 3:96 3:96 3:96 4:240 4:240 6:312 6:312 7:360 7:360 8:432 8:432 9:504 9:504 10:552 10:552",
	"three lines pasted, unread": "1:0 2:24 2:24 3:96 3:96 3:96 3:96 4:240 4:240 9:432 9:432 10:480 10:480 11:552 11:552 12:624 12:624 13:672 13:672",
	"three lines pasted, read": "1:0 2:24 2:24 3:96 3:96 3:96 3:96 4:240 4:240 9:432 9:432 10:480 10:480 11:552 11:552 12:624 12:624 13:672 13:672",
	"words over three lines replaced, unread": "1:0 2:24 2:24 2:24 2:24 2:24 2:24 2:24 2:24 7:216 7:216 8:264 8:264 9:336 9:336 10:408 10:408 11:456 11:456",
	"words over three lines replaced, read": "1:0 2:24 2:24 2:24 2:24 2:24 2:24 2:24 2:24 7:216 7:216 8:264 8:264 9:336 9:336 10:408 10:408 11:456 11:456",
	"taken back, 7, unread": "1:0 2:24 2:24 3:96 3:96 3:96 4:216 4:216 4:216 9:408 9:408 10:456 10:456 11:528 11:528 12:600 12:600 13:648 13:648",
	"taken back, 7, read": "1:0 2:24 2:24 3:96 3:96 3:96 4:240 4:240 4:240 9:432 9:432 10:480 10:480 11:552 11:552 12:624 12:624 13:672 13:672",
	"taken back, 6, unread": "1:0 2:24 2:24 3:96 3:96 3:96 4:240 4:240 4:240 6:312 6:312 7:360 7:360 8:432 8:432 9:504 9:504 10:552 10:552",
	"taken back, 6, read": "1:0 2:24 2:24 3:96 3:96 3:96 4:240 4:240 4:240 6:312 6:312 7:360 7:360 8:432 8:432 9:504 9:504 10:552 10:552",
	"taken back, 5, unread": "1:0 2:24 2:24 3:96 3:96 3:96 6:264 6:264 6:264 8:336 8:336 9:384 9:384 10:456 10:456 11:528 11:528 12:576 12:576",
	"taken back, 5, read": "1:0 2:24 2:24 3:96 3:96 3:96 6:288 6:288 6:288 8:360 8:360 9:408 9:408 10:480 10:480 11:552 11:552 12:600 12:600",
	"taken back, 4, unread": "1:0 2:24 2:24 3:96 3:96 3:96 6:288 6:288 6:288 7:336 7:336 8:384 8:384 9:456 9:456 10:528 10:528 11:576 11:576",
	"taken back, 4, read": "1:0 2:24 2:24 3:96 3:96 3:96 6:288 6:288 6:288 7:360 7:360 8:408 8:408 9:480 9:480 10:552 10:552 11:600 11:600",
	"taken back, 3, unread": "1:0 2:24 2:24 3:96 3:96 3:96 5:264 5:264 5:264 6:336 6:336 7:384 7:384 8:456 8:456 9:528 9:528 10:576 10:576",
	"taken back, 3, read": "1:0 2:24 2:24 3:96 3:96 3:96 5:264 5:264 5:264 6:336 6:336 7:384 7:384 8:456 8:456 9:528 9:528 10:576 10:576",
	"taken back, 2, unread": "1:0 2:24 2:24 3:96 3:96 3:96 5:240 5:240 5:240 6:312 6:312 7:360 7:360 8:432 8:432 9:504 9:504 10:552 10:552",
	"taken back, 2, read": "1:0 2:24 2:24 3:96 3:96 3:96 5:240 5:240 5:240 6:312 6:312 7:360 7:360 8:432 8:432 9:504 9:504 10:552 10:552",
	"taken back, 1, unread": "1:0 2:24 2:24 3:96 3:96 3:96 5:240 5:240 5:240 6:312 6:312 7:360 7:360 8:432 8:432 9:504 9:504 10:552 10:552",
	"taken back, 1, read": "1:0 2:24 2:24 3:96 3:96 3:96 5:240 5:240 5:240 6:312 6:312 7:360 7:360 8:432 8:432 9:504 9:504 10:552 10:552",
};

const NOW: Record<string, string> = { ...BEFORE, "the empty line taken out, unread": BEFORE["the empty line taken out, read"]! };

it("letters, a row more, Enter, a line taken out, three lines pasted, each taken back: every stroke's line and top as before the one amount", () => {
	let doc = Text.of(TEXT), map = doc.toJSON().map((t) => rows(t, 60) * ROW);
	const layout = (): LineLayout => {
		const held = tops(map), at = doc;
		return { lines: at.lines, lineText: (n: number) => at.line(n).text, lineTop: (n: number) => held[n - 1]!, pxPerWorld: 1, row: ROW, text: () => true } as LineLayout;
	};
	const anchors = new LineAnchors(layout, () => true, () => true);
	anchors.setSignature(SIG);
	const start = tops(map);
	const strokes: InkStroke[] = map.flatMap((h, k) => [0, h - ROW].filter((y, i) => i === 0 || y > 0).map((y, i) => {
		const points = [0, 1, 2, 3].map((p) => ({ x: 740 + p * 4, y: start[k]! + y + 5 + (p % 2) * 2, pressure: 0.5, t: p }));
		return { id: `${k + 1}.${i}`, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 } as InkStroke;
	}));
	anchors.measuredFor(PATH);
	const read = (): void => {
		map = doc.toJSON().map((t) => rows(t, 60) * ROW);
		anchors.drawn(1, doc.lines, true, true);
		anchors.layoutChanged(PATH, strokes, "measure");
	};
	anchors.drawn(1, doc.lines);
	for (const s of strokes) anchors.anchorNew(PATH, s);
	read();
	const said: Record<string, string> = {};
	const say = (step: string): void => {
		for (const s of strokes) expect(anchors.dyOf(s), `${step}: ${s.id} stands where it was written`).toBe(0);
		anchors.fold();
		said[step] = strokes.map((s) => `${s.lineAnchor!.line}:${Math.round(s.lineAnchor!.top * 100) / 100}`).join(" ");
		for (const s of strokes) expect(s.lineAnchor!.key, `${step}: ${s.id} names its line's words`).toBe(lineKey(doc.line(s.lineAnchor!.line).text));
	};
	const change = (step: string, spec: ChangeSpec): ChangeSet => {
		const before = doc, changes = ChangeSet.of(spec, before.length), back = changes.invert(before), was = map;
		doc = changes.apply(before);
		const kept = new Map(before.toJSON().map((t, i) => [t, was[i]!]));
		map = doc.toJSON().map((t) => kept.get(t) ?? rows(t, 70) * ROW);
		anchors.docChanged(PATH, strokes, before, changes, doc);
		anchors.drawn(anchors.changedLines.from, anchors.changedLines.to, false);
		say(`${step}, unread`);
		read();
		say(`${step}, read`);
		return back;
	};
	const at = (n: number): number => doc.line(n).from, end = (n: number): number => doc.line(n).to, undo: ChangeSet[] = [];
	undo.push(change("a letter", { from: at(3) + 20, insert: "a" }));
	undo.push(change("a row more", { from: at(3) + 20, insert: "some more words that take the paragraph a row further down " }));
	undo.push(change("Enter at the end", { from: end(3), insert: "\n" }));
	undo.push(change("Enter in the middle", { from: at(6) + 40, insert: "\n" }));
	undo.push(change("the empty line taken out", { from: end(3), to: at(5) }));
	undo.push(change("three lines pasted", { from: at(5), insert: "one short line\n" + "a long line that takes more than one row on this page ".repeat(3) + "\nand a last one\n" }));
	undo.push(change("words over three lines replaced", { from: at(2) + 10, to: at(4) + 30, insert: "just these few" }));
	expect(anchors.changePaths.eager, "premise: the heights are read, every change goes on the log").toBe(0);
	for (let i = undo.length; i-- > 0; ) change(`taken back, ${i + 1}`, undo[i]!);
	expect(doc.toJSON(), "premise: the text is as it was").toEqual(TEXT);
	expect(said).toEqual(NOW);
});

it("one walk over the changed ranges says of every line's start and end what the editor's own mapPos says", () => {
	let seed = 7;
	const upTo = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
	let asked = 0;
	for (let round = 0; round < 300; round++) {
		const doc = Text.of(Array.from({ length: 12 }, () => "x".repeat(upTo(6)))), specs: { from: number; to: number; insert: string }[] = [];
		for (let pos = upTo(5); pos <= doc.length; pos += 1 + upTo(9)) {
			const to = Math.min(doc.length, pos + upTo(4)), insert = ["", "a", "\n", "ab\n"][upTo(4)]!;
			if (to > pos || insert) specs.push({ from: pos, to, insert });
			pos = to;
		}
		const changes = ChangeSet.of(specs, doc.length), map = mapRising(changes);
		for (let n = 1; n <= doc.lines; n++) {
			const l = doc.line(n);
			expect([map(l.from, 1), map(l.to, -1)], `${JSON.stringify(doc.toString())} ${JSON.stringify(specs)} line ${n}`).toEqual([changes.mapPos(l.from, 1), changes.mapPos(l.to, -1)]);
			asked++;
		}
	}
	expect(asked).toBe(3600);
});
