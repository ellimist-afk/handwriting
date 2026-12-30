import { describe, expect, it } from "vitest";
import { composeMarkdownPage, parseMarkdownPage } from "./MarkdownPage";

const wrap = (body: string[]) =>
	["---", "handwriting: page", "handwriting-page-id: p1", "---", "", ...body].join("\n");

describe("image block prose loss (torn markers, captions, pseudo-embeds)", () => {
	it("keeps every line after the embed when the closing marker is torn off", () => {
		const md = wrap([
			"<!-- handwriting:image id=im-1 -->",
			"![[cat.png]]",
			"",
			"First paragraph the user wrote after the image.",
			"",
			"Second paragraph, still theirs.",
		]);
		const parsed = parseMarkdownPage(md);
		expect(parsed.images).toEqual([{ id: "im-1", target: "cat.png" }]);
		expect(parsed.extra).toContain("First paragraph the user wrote after the image.");
		expect(parsed.extra).toContain("Second paragraph, still theirs.");

		const composed = composeMarkdownPage({
			pageId: "p1",
			frontmatter: parsed.frontmatter,
			blocks: parsed.blocks,
			images: parsed.images,
			extra: parsed.extra,
		});
		expect(composed).toContain("First paragraph the user wrote after the image.");
		expect(composed).toContain("Second paragraph, still theirs.");
		const reparsed = parseMarkdownPage(composed);
		expect(reparsed.images).toEqual([{ id: "im-1", target: "cat.png" }]);
		expect(reparsed.extra).toContain("First paragraph the user wrote after the image.");
		expect(reparsed.extra).toContain("Second paragraph, still theirs.");
	});

	it("finds the embed when it is NOT the first line of the block", () => {
		const md = wrap([
			"<!-- handwriting:image id=im-1 -->",
			"A caption typed above it.",
			"![[cat.png]]",
			"<!-- /handwriting:image -->",
		]);
		const parsed = parseMarkdownPage(md);
		expect(parsed.images).toEqual([{ id: "im-1", target: "cat.png" }]);
		expect(parsed.extra).toContain("A caption typed above it.");
	});

	it("keeps a hand-typed caption beside the embed", () => {
		const md = wrap([
			"<!-- handwriting:image id=im-1 -->",
			"![[cat.png]]",
			"A caption I typed by hand.",
			"<!-- /handwriting:image -->",
		]);
		const parsed = parseMarkdownPage(md);
		expect(parsed.images).toEqual([{ id: "im-1", target: "cat.png" }]);
		expect(parsed.extra).toContain("A caption I typed by hand.");

		const composed = composeMarkdownPage({
			pageId: "p1",
			frontmatter: parsed.frontmatter,
			blocks: parsed.blocks,
			images: parsed.images,
			extra: parsed.extra,
		});
		expect(composed).toContain("A caption I typed by hand.");
	});

	it("leaves an ordinary well-formed block byte-identical (fix is inert on real files)", () => {
		const canonical = composeMarkdownPage({
			pageId: "p1",
			frontmatter: ["handwriting: page"],
			blocks: [],
			images: [{ id: "im-1", target: "cat.png" }],
		});
		const parsed = parseMarkdownPage(canonical);
		expect(parsed.images).toEqual([{ id: "im-1", target: "cat.png" }]);
		expect(parsed.extra).toBe("");

		const composed = composeMarkdownPage({
			pageId: "p1",
			frontmatter: parsed.frontmatter,
			blocks: parsed.blocks,
			images: parsed.images,
			extra: parsed.extra,
		});
		expect(composed).toBe(canonical);
	});

	it("does not invent a link out of a two-line pseudo-embed, and keeps both lines", () => {
		const md = wrap([
			"<!-- handwriting:image id=im-1 -->",
			"![[a",
			"b]]",
			"<!-- /handwriting:image -->",
		]);
		const parsed = parseMarkdownPage(md);
		expect(parsed.images).toEqual([]);
		expect(parsed.extra).toContain("![[a");
		expect(parsed.extra).toContain("b]]");

		const composed = composeMarkdownPage({
			pageId: "p1",
			frontmatter: parsed.frontmatter,
			blocks: parsed.blocks,
			images: parsed.images,
			extra: parsed.extra,
		});
		expect(composed).toContain("![[a");
		expect(composed).toContain("b]]");
	});
});
