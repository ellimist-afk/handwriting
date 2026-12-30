import { afterEach, describe, expect, it, vi } from "vitest";
import { installPluginOnloadReload } from "./PluginOnloadReload";
import { embedInkIsSectionEmbed, embedInkPart, initEmbedInkCards } from "./inline/EmbedInkRoot";
import type { HandwritingPlugin } from "./main";

interface Card { nodeEl?: { contains(el: unknown): boolean }; getData?(): unknown }

const section = { isConnected: true, parentElement: null, closest: (s: string) => (s === ".canvas-node-content" ? {} : null) } as unknown as HTMLElement;
const holds = { contains: (el: unknown) => el === section }, other: Card = { nodeEl: { contains: () => false }, getData: () => ({ type: "file", file: "Note.md", subpath: "#Other" }) };

function told(...canvases: (Card[] | null)[]): [string | null, boolean] {
	const leaves = canvases.map((cards) => ({ view: cards ? { canvas: { nodes: new Map(cards.map((card, i) => [String(i), card])) } } : {} }));
	const plugin = {
		registerMarkdownPostProcessor: vi.fn(), registerEvent: vi.fn(), settings: {},
		app: { workspace: { getLeavesOfType: (type: string) => (type === "canvas" ? leaves : []) }, metadataCache: { on: vi.fn() } },
	} as unknown as HandwritingPlugin;
	installPluginOnloadReload(plugin);
	plugin.onloadEmbeds();
	return [embedInkPart(section, null), embedInkIsSectionEmbed(section, null)];
}
afterEach(() => initEmbedInkCards(null));

describe("the part of its note a canvas card shows, as its canvas says it", () => {
	it("a card of a whole note, whose data has no subpath: the whole note", () => {
		expect(told([other, { nodeEl: holds, getData: () => ({ type: "file", file: "Note.md" }) }])).toEqual(["", false]);
	});

	it("a card of a whole note whose subpath is empty: the whole note", () => {
		expect(told([{ nodeEl: holds, getData: () => ({ type: "file", file: "Note.md", subpath: "" }) }])).toEqual(["", false]);
	});

	it.each(["#Noon", "#Noon#Late", "#^bread"])("a card of %s: that part", (subpath) => {
		expect(told(null, [other], [{ nodeEl: holds, getData: () => ({ type: "file", file: "Note.md", subpath }) }])).toEqual([subpath, true]);
	});

	it.each<[string, (Card[] | null)[]]>([
		["no canvas is open", []],
		["the canvas has no list of its cards", [null]],
		["the card is not in the list", [[other]]],
		["the card has no element", [[{ getData: () => ({}) }]]],
		["the card has no getData", [[{ nodeEl: holds }]]],
		["the card has no data", [[{ nodeEl: holds, getData: () => undefined }]]],
		["the card's getData breaks", [[{ nodeEl: holds, getData: () => { throw new Error("no such card"); } }]]],
	])("%s: nothing is known of it, and it counts as no part", (_why, canvases) => {
		expect(told(...canvases)).toEqual([null, false]);
	});
});
