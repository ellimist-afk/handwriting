import { describe, expect, it } from "vitest";
import { keepTintShown, setTint, tintOf, tintStillOn, tintedIds, type WordTint } from "./AttachSelection";
import { targetAt, type AttachmentData } from "./InkAttachments";

const DOC = "The chemist wrote benzene here. A last line with plain words.";
const at = (w: string) => DOC.indexOf(w);
const rec = (id: string, w: string): AttachmentData => ({
	v: 1, id, strokeIds: [`${id}-s0`], target: targetAt(DOC, at(w), at(w) + w.length, "range"),
	ref: { x: 0, y: 0 }, layout: { width: 600, font: 16 }, probe: { id: `${id}-s0`, x: 0, y: 0 },
}) as AttachmentData;
const tint: WordTint = { path: "a.md", from: at("benzene"), to: at("benzene") + 7, ids: ["g-a", "g-b"] };
const all = () => true;

describe("a word's tint after a group's pin moves off the word", () => {
	it("keeps only the tinted groups still on the word", () => {
		expect(tintStillOn(tint, [rec("g-a", "benzene"), rec("g-b", "benzene")], all)).toEqual(["g-a", "g-b"]);
		expect(tintStillOn(tint, [rec("g-a", "plain"), rec("g-b", "benzene")], all)).toEqual(["g-b"]);
		expect(tintStillOn(tint, [rec("g-a", "plain"), rec("g-b", "plain")], all)).toEqual([]);
	});

	it("leaves out a group that no longer follows its text, and one that is gone", () => {
		expect(tintStillOn(tint, [rec("g-a", "benzene"), rec("g-b", "benzene")], (id) => id !== "g-a")).toEqual(["g-b"]);
		expect(tintStillOn(tint, [rec("g-b", "benzene")], all)).toEqual(["g-b"]);
	});

	it("never adds a group the double-click did not tint", () => {
		expect(tintStillOn(tint, [rec("g-a", "benzene"), rec("g-c", "benzene")], all)).toEqual(["g-a"]);
	});

	it("shows the kept ids, keeps the picked record, and a new tint shows all its ids again", () => {
		const o = {};
		expect(tintedIds(o)).toEqual([]);
		expect(keepTintShown(o, [])).toBe(false);
		setTint(o, tint);
		expect(tintedIds(o)).toEqual(["g-a", "g-b"]);
		expect(keepTintShown(o, ["g-a", "g-b"])).toBe(false);
		expect(keepTintShown(o, ["g-b"])).toBe(true);
		expect([tintedIds(o), tintOf(o)?.ids]).toEqual([["g-b"], ["g-a", "g-b"]]);
		expect(keepTintShown(o, [])).toBe(true);
		expect(tintedIds(o)).toEqual([]);
		expect(keepTintShown(o, ["g-a", "g-b"])).toBe(true);
		expect(tintedIds(o)).toEqual(["g-a", "g-b"]);
		keepTintShown(o, []);
		setTint(o, { ...tint });
		expect(tintedIds(o)).toEqual(["g-a", "g-b"]);
		setTint(o, null);
		expect([tintedIds(o), tintOf(o)]).toEqual([[], null]);
	});
});
