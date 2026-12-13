import { afterEach, describe, expect, it, vi } from "vitest";

// tl(): Obsidian's language picks a table by exact code; English when there is none; each {slot} filled once.

type Tl = typeof import("./tl").tl;

async function load(language: () => string, tables?: Record<string, Record<string, string>>): Promise<Tl> {
	vi.resetModules();
	vi.doMock("obsidian", () => ({ getLanguage: language }));
	if (tables) vi.doMock("./tables", () => ({ TABLES: tables }));
	return (await import("./tl")).tl;
}

afterEach(() => {
	vi.doUnmock("obsidian");
	vi.doUnmock("./tables");
	vi.resetModules();
});

const ONLY_ZH_TW = { "zh-TW": { "Highlighter": "螢光筆", "Handwriting: {tool} preset {index} is empty.": "手寫：第{index}個{tool}預設是空的。" } };

describe("language", () => {
	it.each(["en", "zh", "zh-TW", "ja", "xx", ""])("shipped tables: %j shows English", async (code) => {
		const tl = await load(() => code);
		expect(tl("Highlighter")).toBe("Highlighter");
		expect(tl("Handwriting: {tool} preset {index} is empty.", { tool: "pen", index: 2 })).toBe("Handwriting: pen preset 2 is empty.");
	});

	it("getLanguage throws: English", async () => {
		const tl = await load(() => {
			throw new Error("no app");
		}, ONLY_ZH_TW);
		expect(tl("Highlighter")).toBe("Highlighter");
	});

	it("zh-TW reads its table", async () => {
		const tl = await load(() => "zh-TW", ONLY_ZH_TW);
		expect(tl("Highlighter")).toBe("螢光筆");
	});

	it("zh never reads zh-TW", async () => {
		const tl = await load(() => "zh", ONLY_ZH_TW);
		expect(tl("Highlighter")).toBe("Highlighter");
	});

	it("an entry the table lacks shows English", async () => {
		const tl = await load(() => "zh-TW", ONLY_ZH_TW);
		expect(tl("Keyboard on / off")).toBe("Keyboard on / off");
	});

	it("language is read once", async () => {
		const language = vi.fn(() => "zh-TW");
		const tl = await load(language, ONLY_ZH_TW);
		tl("Highlighter");
		tl("Keyboard on / off");
		expect(language).toHaveBeenCalledTimes(1);
	});
});

describe("slots", () => {
	it("fills each slot with its value, numbers as text", async () => {
		const tl = await load(() => "en");
		expect(tl("Save current {tool} as preset {index}", { tool: "pen", index: 3 })).toBe("Save current pen as preset 3");
	});

	it("a translation may move slots", async () => {
		const tl = await load(() => "zh-TW", ONLY_ZH_TW);
		expect(tl("Handwriting: {tool} preset {index} is empty.", { tool: "pen", index: 2 })).toBe("手寫：第2個pen預設是空的。");
	});

	it("replacement patterns in a value stay literal", async () => {
		const tl = await load(() => "en");
		expect(tl("Handwriting: {tool} preset {index} is empty.", { tool: "$&", index: "$1$$" })).toBe("Handwriting: $& preset $1$$ is empty.");
	});

	it("one pass: a {slot} inside a value is not filled again", async () => {
		const tl = await load(() => "en");
		expect(tl("Handwriting: {tool} preset {index} is empty.", { tool: "{index}", index: 2 })).toBe("Handwriting: {index} preset 2 is empty.");
	});
});
