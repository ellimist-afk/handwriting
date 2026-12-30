import { describe, expect, it } from "vitest";
import { noticeBlocks } from "./main";
import { EN } from "./i18n/en";

async function shippedAdoptionMessage(): Promise<string> {
	const raw = (await import("./inline/InlineInkStore.ts?raw")).default as string;
	const src = raw.replace(/\r\n/g, "\n");
	const marker = "const ADOPTION_STILL_FAILING =";
	const at = src.indexOf(marker);
	expect(at, "ADOPTION_STILL_FAILING is gone or renamed").toBeGreaterThan(0);
	const semi = src.indexOf(";", at);
	expect(semi, "no statement end after ADOPTION_STILL_FAILING").toBeGreaterThan(at);
	const decl = src.slice(at + marker.length, semi).trim();
	expect(decl.startsWith('tl("') && decl.endsWith('")'), `unexpected shape: ${decl}`).toBe(true);
	const text = JSON.parse(decl.slice(3, -1)) as string;
	expect(EN, "the toast's English is a table entry").toContain(text);
	return text;
}

describe("a notice written in blocks arrives in blocks", () => {
	it("splits on a blank line", () => {
		expect(noticeBlocks("one\n\ntwo")).toEqual(["one", "two"]);
	});

	it("leaves a single newline INSIDE its block, because wrapping is the theme's business", () => {
		expect(noticeBlocks("one\ntwo")).toEqual(["one\ntwo"]);
	});

	it("a one-block message stays one block, so it can take the cheap path", () => {
		expect(noticeBlocks("just the one")).toHaveLength(1);
	});

	it("tolerates trailing whitespace on the blank line", () => {
		expect(noticeBlocks("one\n   \ntwo")).toEqual(["one", "two"]);
	});

	it("drops nothing and invents nothing on an empty message", () => {
		expect(noticeBlocks("")).toEqual([]);
	});
});

describe("THE SHIPPED stalled-adoption message", () => {
	it("is written in exactly two blocks", async () => {
		const msg = await shippedAdoptionMessage();
		const blocks = noticeBlocks(msg);
		expect(
			blocks,
			`the toast must arrive as two lines; got ${blocks.length}: ${JSON.stringify(blocks)}`
		).toHaveLength(2);
	});

	it("asks the question first, then reassures - that order is the point", async () => {
		const blocks = noticeBlocks(await shippedAdoptionMessage());
		expect(blocks[0]).toBe("ink not appearing on this device?");
		expect(blocks[1]).toBe("your ink is safe. still trying to load from your other device...");
	});

	it("keeps the ellipsis, which is what says it has not given up", async () => {
		const blocks = noticeBlocks(await shippedAdoptionMessage());
		expect(blocks[blocks.length - 1]!.endsWith("...")).toBe(true);
	});

	it("promises no action, because there is none the reader can take", async () => {
		const msg = (await shippedAdoptionMessage()).toLowerCase();
		for (const wrong of ["restart", "reload", "settings", ".handwriting", "try again"]) {
			expect(msg, `the copy tells the reader to "${wrong}"`).not.toContain(wrong);
		}
	});
});
