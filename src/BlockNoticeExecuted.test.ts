import { describe, expect, it } from "vitest";
import { transformSync } from "esbuild";
import noticesSource from "./view/Notices.ts?raw";

interface FakeNode {
	tag: string;
	text?: string;
	children: FakeNode[];
}

function fakeFragment(): FakeNode & { createDiv(opts: { text?: string }): FakeNode } {
	const node: FakeNode = { tag: "fragment", children: [] };
	return Object.assign(node, {
		createDiv(opts: { text?: string }): FakeNode {
			const child: FakeNode = { tag: "div", text: opts.text, children: [] };
			node.children.push(child);
			return child;
		},
	});
}

interface Built {
	message: unknown;
	durationMs: unknown;
}

const src = noticesSource.replace(/\r\n/g, "\n");
const START = "function blockNotice(message: string, durationMs?: number): Notice {";
const END = "\n}\n";

expect(src.split(START), "blockNotice's signature changed or it is gone").toHaveLength(2);
const from = src.indexOf(START);
const to = src.indexOf(END, from);
expect(to, "no function end found after blockNotice").toBeGreaterThan(from);
const fn = src.slice(from, to + END.length);
expect(fn.match(/noticeBlocks\(/g), "blockNotice no longer calls noticeBlocks").toHaveLength(1);
expect(fn.match(/createFragment\(/g), "blockNotice no longer builds a fragment").toHaveLength(1);
expect(fn.match(/new Notice\(/g), "blockNotice's Notice construction changed").toHaveLength(2);

const built: Built[] = [];
const run = new Function(
	"Notice",
	"createFragment",
	"noticeBlocks",
	`${transformSync(fn, { loader: "ts", target: "es2022" }).code}\nreturn blockNotice;`
)(
	class {
		constructor(message: unknown, durationMs: unknown) {
			built.push({ message, durationMs });
		}
	},
	(fill: (f: ReturnType<typeof fakeFragment>) => void) => {
		const f = fakeFragment();
		fill(f);
		return f;
	},
	(message: string): string[] => message.split(/\n\s*\n/).filter((s) => s.length > 0)
) as (message: string, durationMs?: number) => unknown;

describe("blockNotice, executed", () => {
	it("builds ONE DIV PER BLOCK for a two-block message", () => {
		built.length = 0;
		run("ink not appearing on this device?\n\nyour ink is safe. still trying...");
		expect(built).toHaveLength(1);
		const frag = built[0]!.message as FakeNode;
		expect(frag.tag, "a two-block message did not become a fragment").toBe("fragment");
		expect(frag.children.map((c) => c.tag)).toEqual(["div", "div"]);
		expect(frag.children.map((c) => c.text)).toEqual([
			"ink not appearing on this device?",
			"your ink is safe. still trying...",
		]);
	});

	it("passes a one-block message through as a STRING, so it pays for no fragment", () => {
		built.length = 0;
		run("just the one line");
		expect(built).toHaveLength(1);
		expect(built[0]!.message).toBe("just the one line");
	});

	it("carries the duration through on both branches", () => {
		built.length = 0;
		run("one\n\ntwo", 8000);
		run("single", 8000);
		expect(built.map((b) => b.durationMs)).toEqual([8000, 8000]);
	});

	it("builds three divs for three blocks, so the boox and ipad hints are covered too", () => {
		built.length = 0;
		run("a\n\nb\n\nc");
		expect((built[0]!.message as FakeNode).children).toHaveLength(3);
	});
});
