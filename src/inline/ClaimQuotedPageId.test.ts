import { describe, expect, it } from "vitest";
import { claimMarkdown } from "./InlineClaim";

const ID = "9201c8e4-1111-4222-8333-444455556666";

describe("claimMarkdown with an existing id written in other YAML forms", () => {
	it.each([`"${ID}"`, `'${ID}'`, `${ID} # do not edit`])("keeps %s", (value) => {
		const md = `---\nhandwriting-page-id: ${value}\n---\nbody\n`;
		const r = claimMarkdown(md, "fresh-id");
		expect(r.pageId).toBe(ID);
		expect(r.changed).toBe(false);
		expect(r.content).toBe(md);
	});
});
