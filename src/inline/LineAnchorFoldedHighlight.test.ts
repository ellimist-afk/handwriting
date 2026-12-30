(globalThis as { window?: unknown }).window = globalThis;
if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === "undefined") (globalThis as { HTMLElement?: unknown }).HTMLElement = class {};

import { describe, expect, it } from "vitest";
import { ChangeSet } from "@codemirror/state";
import { inlineInk } from "./InkOverlay";
import { NOTE, Pane, ROW, fileOf, fileWith, freshPath, inkOf, opened, savedLine, strokeOf } from "../../test/foldedNote";

const HIDDEN = [["first", 5, ROW / 2], ["middle", 6, 1.5 * ROW], ["last", 10, ROW / 2]] as const;

const inkOn = (lines: readonly (readonly [string, number, number])[]) => (p: Pane): void => {
	for (const tool of ["highlighter", "pen"] as const) for (const [name, n, y] of lines) p.write(tool, `${tool}-${name}`, n, y, tool === "pen" ? 40 : 300);
};
const inkEverywhere = inkOn([...HIDDEN, ["heading", 4, ROW / 2], ["after", 11, ROW / 2]]);
const idsIn = (file: string): string[] => (JSON.parse(file) as { strokes: { id: string }[] }).strokes.map((s) => s.id);
const placesIn = (p: Pane): number[] => idsIn(fileOf(p.path)).map((id) => p.shownAt(id));

function keepsAll(file: string, close: (p: Pane) => void, open: (p: Pane) => void = (p) => p.unfold(), o: Parameters<typeof opened>[1] = {}): void {
	const p = opened(file, o), places = placesIn(p);
	expect(fileOf(p.path), "premise: opening the note changes nothing in its ink file").toBe(file);
	close(p);
	expect(p.wait(), "premise: the quiet pass was due while closed").toBe(true);
	expect(fileOf(p.path), "a save while closed").toBe(file);
	open(p);
	p.wait();
	expect(fileOf(p.path), "a save after opening").toBe(file);
	expect(placesIn(p), "the ink is shown where it was").toEqual(places);
	expect(placesIn(opened(fileOf(p.path), o)), "and so it is in the note opened again").toEqual(places);
}

describe("a highlight on a hidden line of a closed section", () => {
	it.each(HIDDEN)("stays on the %s hidden line when the section is closed, left alone and opened", (_name, n, y) => {
		keepsAll(fileWith((p) => p.write("highlighter", "h", n, y)), (p) => p.fold(5, 10));
	});

	it("two highlights stay on their own two lines", () => {
		keepsAll(fileWith((p) => {
			p.write("highlighter", "a", 5);
			p.write("highlighter", "b", 9);
		}), (p) => p.fold(5, 10));
	});

	it("the whole ink file is byte for byte as before, pen ink and the ink beside the section with it", () => {
		keepsAll(fileWith(inkEverywhere), (p) => p.fold(5, 10));
	});

	it("pen ink alone keeps its line in the same steps", () => {
		keepsAll(fileWith((p) => {
			for (const [name, n, y] of HIDDEN) p.write("pen", name, n, y);
		}), (p) => p.fold(5, 10));
	});

	it("stays when a section inside is closed first, and each is opened after the other", () => {
		const both = (p: Pane) => {
			p.fold(8, 10);
			p.wait();
			p.fold(5, 10);
		};
		keepsAll(fileWith(inkEverywhere), both, (p) => {
			p.unfold(5);
			p.wait();
			expect(p.top(9), "premise: the inner section is still closed").toBe(p.top(7));
			p.unfold(8);
		});
	});

	it.each([["list item", 14, 15], ["callout's source", 18, 19]] as const)("stays on the lines hidden under a closed %s", (_name, first, last) => {
		keepsAll(fileWith((p) => {
			p.write("highlighter", "a", first);
			p.write("highlighter", "b", last);
		}), (p) => p.fold(first, last));
	});

	it("stays on a blank line the closed section ends in", () => {
		expect(NOTE.line(12).text, "premise").toBe("");
		keepsAll(fileWith((p) => p.write("highlighter", "h", 12)), (p) => p.fold(5, 12));
	});

	it("stays under a closed heading that a handwriting block stands over", () => {
		const o = { over: [[4, 120]] as [number, number][] }, p = new Pane(freshPath(), NOTE, o);
		inkEverywhere(p);
		p.wait();
		keepsAll(fileOf(p.path), (q) => {
			const heading = q.top(5) - q.top(4);
			q.fold(5, 10);
			expect(q.top(11) - q.top(4), "premise: the block still stands over the closed heading").toBe(heading);
			expect(heading).toBeGreaterThan(120);
		}, undefined, o);
	});

	it("stays on a table drawn in the closed section, and on the line after that table", () => {
		const o = { widgets: [[21, 24, 126]] as [number, number, number][] }, p = new Pane(freshPath(), NOTE, o);
		p.write("highlighter", "on-the-table", 21, 70);
		p.write("highlighter", "after-it", 25);
		p.wait();
		keepsAll(fileOf(p.path), (q) => q.fold(5, 28), undefined, o);
	});

	it("stays when the note is closed and opened again with its section closed", () => {
		const file = fileWith(inkEverywhere), places = placesIn(opened(file));
		const p = opened(file, { folded: [[5, 10]] });
		expect(fileOf(p.path), "a save while closed").toBe(file);
		p.unfold();
		p.wait();
		expect(fileOf(p.path), "a save after opening").toBe(file);
		expect(placesIn(p)).toEqual(places);
	});

	it("stays in a second pane where the section is open", () => {
		const p = opened(fileWith(inkEverywhere)), open = new Pane(p.path, NOTE, { focus: false });
		open.wait();
		const file = fileOf(p.path), places = placesIn(open);
		p.fold(5, 10);
		p.wait();
		open.wait();
		open.anchors.layoutChanged(p.path, inkOf(p.path), "measure");
		expect(placesIn(open), "the open pane while the other one is closed").toEqual(places);
		p.unfold();
		p.wait();
		expect(fileOf(p.path)).toBe(file);
		expect(placesIn(p)).toEqual(places);
	});

	it("stays with its words in a group attached to a hidden line", () => {
		const p = new Pane(freshPath(), NOTE);
		p.write("highlighter", "h", 6, 1.5 * ROW, 300);
		p.write("pen", "ink", 6);
		p.attach("group", ["ink", "h"], 6);
		p.wait();
		const file = fileOf(p.path), places = placesIn(p);
		p.fold(5, 10);
		p.wait();
		expect(p.shownAt("h"), "premise: while closed the group is up by the heading, where its words went").toBeLessThan(places[0]!);
		p.unfold();
		p.wait();
		expect(placesIn(p)).toEqual(places);
		expect(fileOf(p.path)).toBe(file);
	});

	it("is, after text typed above the closed section, where it is in a section never closed", () => {
		const file = fileWith(inkOn(HIDDEN));
		const typed = (close: boolean): Pane => {
			const p = opened(file);
			if (close) p.fold(5, 10);
			p.wait();
			p.edit(ChangeSet.of({ from: p.doc.line(2).to, insert: "\nadded words" }, p.doc.length));
			expect(p.anchors.changePaths.lazy, "premise: typed on a line in view").toBe(1);
			p.wait();
			if (close) p.unfold();
			p.wait();
			return p;
		};
		const closed = typed(true), never = typed(false);
		expect(placesIn(closed)).toEqual(placesIn(never));
		expect(fileOf(closed.path)).toBe(fileOf(never.path));
	});
});

describe("a highlight on a line the reader sees goes onto the line under it as before", () => {
	it.each([["table", 21, 24, 23], ["embed", 17, 19, 19], ["formula of several lines", 26, 28, 27]] as const)("written on the text of a %s that is then drawn: onto its first line, at the place it is shown", (_name, first, last, n) => {
		const file = fileWith((p) => p.write("highlighter", "h", n)), was = savedLine(file, "h")!;
		expect(was.line, "premise: written on its own line").toBe(n);
		const height = (last - first + 1) * ROW + 30;
		const p = opened(file, { widgets: [[first, last, height]] });
		expect(p.top(n), "premise: the drawn block's lines share one top").toBe(p.top(first));
		expect(p.shownAt("h") - p.top(first)).toBe(strokeOf(p.path, "h").bbox.y - was.top);
		expect(savedLine(fileOf(p.path), "h")).toEqual({ line: first, top: was.top });
	});

	it("one an older build tied to the line above goes onto the row it covers, with a section closed or not", () => {
		const page = JSON.parse(fileWith((p) => p.write("highlighter", "h", 13))) as { strokes: { lineAnchor: Record<string, unknown> }[] };
		const old = { ...page, strokes: page.strokes.map((s) => ({ ...s, lineAnchor: { ...s.lineAnchor } })) };
		const above = JSON.parse(fileWith((p) => p.write("highlighter", "h", 12))) as typeof page;
		const a = old.strokes[0]!.lineAnchor, b = above.strokes[0]!.lineAnchor;
		Object.assign(a, { line: b.line, top: b.top, key: b.key, above: b.above });
		for (const folded of [undefined, [[5, 10]]] as ([number, number][] | undefined)[]) {
			const p = opened(JSON.stringify(old), { folded });
			expect(savedLine(fileOf(p.path), "h")!.line, folded ? "the section above closed" : "nothing closed").toBe(13);
		}
	});

	it("a piece cut from one whose line was just joined to the closed row goes with it onto the line under it", () => {
		const p = opened(fileWith((q) => q.write("highlighter", "h", 11)));
		p.fold(5, 10);
		p.wait();
		p.edit(ChangeSet.of({ from: p.doc.line(10).to, to: p.doc.line(11).from }, p.doc.length));
		const parent = strokeOf(p.path, "h"), piece = { ...parent, id: "piece", points: parent.points.slice(0, 3), lineAnchor: undefined };
		p.anchors.inherit(piece, parent);
		inlineInk.commit(p.path, piece);
		p.wait();
		expect(["h", "piece"].map((id) => savedLine(fileOf(p.path), id)!.line)).toEqual([11, 11]);
	});

	it("text typed above an open section leaves highlights and pen ink tied as before", () => {
		const p = opened(fileWith(inkEverywhere)), places = placesIn(p);
		p.edit(ChangeSet.of({ from: p.doc.line(2).to, insert: "\nadded words" }, p.doc.length));
		p.wait();
		expect(placesIn(p), "typing moves no ink").toEqual(places);
		const file = fileOf(p.path);
		expect(HIDDEN.map(([name]) => savedLine(file, `highlighter-${name}`))).toEqual([{ line: 5, top: 112 }, { line: 7, top: 176 }, { line: 10, top: 312 }]);
		expect(HIDDEN.map(([name]) => savedLine(file, `pen-${name}`))).toEqual([{ line: 6, top: 152 }, { line: 7, top: 176 }, { line: 11, top: 336 }]);
	});
});

it("a highlight written beside a closed heading is tied to the heading, and stays by it when the section opens", () => {
	const path = freshPath(), p = new Pane(path, NOTE, { folded: [[5, 10]] });
	p.write("highlighter", "h", 4);
	p.wait();
	const place = p.shownAt("h");
	p.unfold();
	p.wait();
	expect(savedLine(fileOf(path), "h")!.line).toBe(4);
	expect(p.shownAt("h"), "the heading did not move").toBe(place);
});
