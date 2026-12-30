import { describe, expect, it, vi } from "vitest";
import type { BlockInkWidget } from "./BlockEmbedExtension";
import { BLOCK, blockPage, drawn, look, MARKED, noteState, obsidianImageEmbed, obsidianImageEmbeds } from "./blockEmbedDrawRig.test.util";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});

const ONE = `Text before the block.\n\n![[${BLOCK}]]\n\nText after the block.`;

describe("a block embed in Live Preview, beside Obsidian's own image embed", () => {
	it("is drawn as the block, not as Obsidian's picture of it", () => {
		const at = ONE.indexOf("![[");
		const obsidian = obsidianImageEmbed(at, ONE.indexOf("]]") + 2).value;
		expect([obsidian.startSide, obsidian.endSide], "precondition: Obsidian's embed has the sides measured on the device").toEqual([-300000001, 200000001]);
		const { state, field } = noteState({ doc: ONE, obsidian: obsidianImageEmbeds(ONE) });
		const ours: number[] = [];
		state.field(field).blocks.between(0, ONE.length, (from, _to, block) => void ours.push(from, block.startSide, block.endSide));
		expect(ours, "the block opens where Obsidian's embed does, on the same side").toEqual([at, -300000001, 200000001]);
		expect(look({ doc: ONE, obsidian: obsidianImageEmbeds(ONE) }).drawn).toEqual([`the block ![[${BLOCK}]]`]);
	});

	it("leaves an embed the block does not draw to Obsidian", () => {
		expect(look({ doc: ONE, obsidian: obsidianImageEmbeds(ONE), marks: { [BLOCK]: null } }).drawn).toEqual([`Obsidian's image embed ![[${BLOCK}]]`]);
	});

	it("leaves a plain svg, and an svg named like a block with no handwriting mark, to Obsidian", () => {
		const doc = `![[drawing.svg]]\n\n![[other.block1.svg]]\n\n![[${BLOCK}]]`;
		expect(look({ doc, obsidian: obsidianImageEmbeds(doc), marks: { ...MARKED, "drawing.svg": null, "other.block1.svg": null } }).drawn).toEqual([
			"Obsidian's image embed ![[drawing.svg]]",
			"Obsidian's image embed ![[other.block1.svg]]",
			`the block ![[${BLOCK}]]`,
		]);
	});

	it("draws nothing of its own with the cursor or a selection on the block's embed, so Obsidian's embed shows", () => {
		const at = ONE.indexOf("![[");
		const end = ONE.indexOf("]]") + 2;
		for (const selection of [{ from: at + 3, to: at + 3 }, { from: end, to: end }, { from: 0, to: at + 1 }]) {
			expect(look({ doc: ONE, obsidian: obsidianImageEmbeds(ONE), selection }).drawn).toEqual([`Obsidian's image embed ![[${BLOCK}]]`]);
		}
	});

	it("while a newer picture of the block is read, the page read before is drawn: the block stays, Obsidian's embed does not show", () => {
		const newer = { [BLOCK]: { ...MARKED[BLOCK]!, stamp: "4:5:6" } };
		const reads = { pageOf: () => undefined, held: (pageId: string) => ({ stamp: "1:2:3", page: blockPage(pageId) }) };
		const { state, field } = noteState({ doc: ONE, obsidian: obsidianImageEmbeds(ONE), marks: newer, reads });
		expect(drawn(state)).toEqual([`the block ![[${BLOCK}]]`]);
		const stamps: (string | undefined)[] = [];
		state.field(field).blocks.between(0, ONE.length, (_from, _to, block) => void stamps.push((block.spec.widget as BlockInkWidget).stamp));
		expect(stamps, "drawn under the stamp it was read at").toEqual(["1:2:3"]);
	});
});
