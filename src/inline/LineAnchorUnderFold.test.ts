(globalThis as { window?: unknown }).window = globalThis;
if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === "undefined") (globalThis as { HTMLElement?: unknown }).HTMLElement = class {};

import { describe, expect, it } from "vitest";
import { ChangeSet } from "@codemirror/state";
import { NOTE, Pane, fileOf, fileWith, opened, savedLine } from "../../test/foldedNote";

const TOOLS = ["highlighter", "pen"] as const;

describe("ink on the first line under a closed section", () => {
	it.each(TOOLS)("a second pane has the section open: the line deleted in the closed pane and undone, %s ink is on it again in both", (tool) => {
		const p = opened(fileWith((q) => q.write(tool, "s", 11))), open = new Pane(p.path, NOTE, { focus: false });
		open.wait();
		const file = fileOf(p.path), place = open.shownAt("s");
		p.fold(5, 10);
		p.wait();
		const out = ChangeSet.of({ from: p.doc.line(10).to, to: p.doc.line(11).to }, p.doc.length), undo = out.invert(p.doc);
		for (const change of [out, undo]) {
			for (const pane of [p, open]) pane.edit(change);
			for (const pane of [p, open]) pane.wait();
		}
		expect(p.doc.eq(NOTE), "premise: the text is back").toBe(true);
		expect(open.shownAt("s"), "the open pane").toBe(place);
		p.unfold();
		p.wait();
		open.wait();
		expect(p.shownAt("s"), "the closed pane, opened").toBe(place);
		expect(savedLine(fileOf(p.path), "s")).toEqual(savedLine(file, "s"));
	});

	it("joined to the closed row with Backspace and left so: a highlight goes onto the line it is shown on, and stays with it when the section opens", () => {
		const p = opened(fileWith((q) => q.write("highlighter", "s", 11))), place = p.shownAt("s");
		p.fold(5, 10);
		p.wait();
		const closed = p.shownAt("s");
		p.edit(ChangeSet.of({ from: p.doc.line(10).to, to: p.doc.line(11).from }, p.doc.length));
		p.wait();
		expect(p.shownAt("s"), "typing moves no ink").toBe(closed);
		expect(savedLine(fileOf(p.path), "s")!.line, "tied to the line in sight under it").toBe(11);
		p.unfold();
		p.wait();
		expect(p.shownAt("s")).toBe(place);
	});
});
