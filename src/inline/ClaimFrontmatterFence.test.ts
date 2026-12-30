import { describe, expect, it } from "vitest";
import { claimMarkdown, hasFrontmatterBlock } from "./InlineClaim";

describe("claimMarkdown and an indented ---", () => {
	it("inside a block-scalar property: adds the id line and changes nothing else", () => {
		const md = "---\nnotes: |\n  ---\n  keep me\ntags: work\n---\nBody text\n";
		expect(hasFrontmatterBlock(md)).toBe(true);
		const r = claimMarkdown(md, "abc-123");
		expect(r.content).toBe(
			"---\nnotes: |\n  ---\n  keep me\ntags: work\nhandwriting-page-id: abc-123\n---\nBody text\n"
		);
	});

	it("as the first line: body text is not pulled into the new frontmatter", () => {
		const md = "  ---\nMy paragraph\n---\nrest\n";
		expect(hasFrontmatterBlock(md)).toBe(false);
		const r = claimMarkdown(md, "abc-123");
		expect(r.content).toBe("---\nhandwriting-page-id: abc-123\n---\n" + md);
	});
});
