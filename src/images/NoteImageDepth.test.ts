import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { BEHIND_ALPHA, BEHIND_CLASS, depthBehind, isBehind, nextDepth, orderedImages } from "./NoteImage";

it("a depth below zero is behind the text, and zero and above are in front", () => {
	expect([-3, -1, -0.5, 0, 1, 7].map(z => isBehind({ z }))).toEqual([true, true, true, false, false, false]);
});

it("going behind and coming back gives a picture the depth it had", () => {
	for (const z of [0, 1, 2, 9]) {
		const behind = depthBehind(z, true);
		expect(behind, "depth " + z + " behind").toBeLessThan(0);
		expect(depthBehind(behind, false), "depth " + z + " back in front").toBe(z);
	}
	expect([0, 1, 2].map(z => depthBehind(z, true))).toEqual([-1, -2, -3]);
});

it("a picture already on that side keeps its depth", () => {
	expect([0, 3].map(z => depthBehind(z, false))).toEqual([0, 3]);
	expect([-1, -4, -0.5].map(z => depthBehind(z, true))).toEqual([-1, -4, -0.5]);
});

it("a depth between minus one and zero comes back in front as zero", () => {
	expect(depthBehind(-0.5, false)).toBe(0);
	expect(depthBehind(-1, false)).toBe(0);
});

it("the next picture put on a note is over every picture in front and never behind the text", () => {
	expect(nextDepth([])).toBe(0);
	expect(nextDepth([{ z: 0 }, { z: 4 }, { z: 2 }])).toBe(5);
	expect(nextDepth([{ z: -5 }, { z: -2 }])).toBe(0);
	expect(nextDepth([{ z: -5 }, { z: 1 }])).toBe(2);
});

it("pictures behind the text sort under every picture in front", () => {
	const of = (id: string, z: number) => ({ id, x: 0, y: 0, width: 1, height: 1, z });
	expect(orderedImages([of("c", 1), of("a", -2), of("d", 0), of("b", -1)]).map(i => i.id)).toEqual(["a", "b", "d", "c"]);
});

it("the stylesheet's behind rule fades by the same number the exports draw with, under the text, with no input", () => {
	const css = readFileSync("styles.css", "utf8").replace(/\r\n/g, "\n");
	const rules = [...css.matchAll(/(^|\n)\.([\w-]+)\s*\{([^}]*)\}/g)].filter(m => m[2] === BEHIND_CLASS);
	expect(rules.length, "one rule for the box of pictures behind the text").toBe(1);
	const body = rules[0]![3]!;
	const value = (name: string) => new RegExp("(?:^|[;\\s])" + name + ":\\s*([^;]+);").exec(body)?.[1]?.trim();
	expect(Number(value("opacity"))).toBe(BEHIND_ALPHA);
	expect({ z: value("z-index"), position: value("position"), input: value("pointer-events") }).toEqual({ z: "-1", position: "absolute", input: "none" });
	expect(BEHIND_ALPHA).toBeGreaterThan(0);
	expect(BEHIND_ALPHA).toBeLessThan(1);
});
