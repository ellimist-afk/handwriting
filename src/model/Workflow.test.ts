import { describe, expect, it } from "vitest";
import { InkStroke, computeBBox } from "../ink/Stroke";
import { composeMarkdownPage, newPageMarkdown, parseMarkdownPage } from "./MarkdownPage";
import { emptyPage, parsePage, serializePage } from "./PageData";
import { joinPage } from "./PageJoin";
import { translateStroke } from "../objects/Selection";

function ink(id: string, at: [number, number]): InkStroke {
	const points = [
		{ x: at[0], y: at[1], pressure: 0.4, t: 0 },
		{ x: at[0] + 20, y: at[1] + 5, pressure: 0.5, t: 8 },
		{ x: at[0] + 35, y: at[1] - 4, pressure: 0.45, t: 16 },
	];
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points,
		bbox: computeBBox(points, 4.4),
		createdAt: 1700000000000,
	};
}

describe("end-to-end page workflow", () => {
	it("survives new page → text → ink → move → close → reopen", () => {
		const md0 = newPageMarkdown("page-uuid-1");
		const parsed0 = parseMarkdownPage(md0);
		expect(parsed0.isHandwritingPage).toBe(true);
		const page = emptyPage(parsed0.pageId!);

		page.textBoxes.push({ id: "tb-1", x: 120, y: 80, width: 320, z: 0 });
		const blocks = [{ id: "tb-1", text: "## Meeting\nTalked about [[LanMouse]] #meeting-notes" }];

		page.strokes.push(ink("s-1", [200, 200]), ink("s-2", [400, 260]));

		translateStroke(page.strokes[0]!, 40, -15);
		page.textBoxes[0]!.x += 40;
		page.textBoxes[0]!.y -= 15;

		const savedMd = composeMarkdownPage({
			pageId: page.pageId,
			frontmatter: parsed0.frontmatter,
			blocks,
			extra: parsed0.extra,
		});
		const savedSidecar = serializePage(page);

		const reopened = parseMarkdownPage(savedMd);
		const sidecar = parsePage(savedSidecar, reopened.pageId!);
		expect(sidecar.recovered).toBe(false);
		const joined = joinPage(reopened.blocks, sidecar.data.textBoxes, {
			defaultWidth: 320,
		});

		expect(reopened.pageId).toBe("page-uuid-1");

		expect(joined.boxes).toHaveLength(1);
		expect(joined.boxes[0]!.text).toContain("[[LanMouse]]");
		expect(joined.boxes[0]!.text).toContain("#meeting-notes");

		expect(joined.boxes[0]!.data.x).toBe(160);
		expect(joined.boxes[0]!.data.y).toBe(65);
		expect(sidecar.data.strokes[0]!.points[0]!.x).toBeCloseTo(240, 2);
		expect(sidecar.data.strokes[0]!.points[0]!.y).toBeCloseTo(185, 2);

		expect(sidecar.data.strokes).toHaveLength(2);
		for (const s of sidecar.data.strokes) {
			expect(s.bbox.width).toBeGreaterThan(0);
			expect(s.points.length).toBeGreaterThanOrEqual(3);
		}
	});

	it("keeps the words when the sidecar is lost entirely", () => {
		const md = composeMarkdownPage({
			pageId: "page-2",
			blocks: [
				{ id: "tb-1", text: "first thought" },
				{ id: "tb-2", text: "second thought" },
			],
		});
		const reopened = parseMarkdownPage(md);
		const joined = joinPage(reopened.blocks, [], { defaultWidth: 320 });
		expect(joined.boxes.map((b) => b.text)).toEqual(["first thought", "second thought"]);
		expect(joined.orphanedText).toBe(2);
		expect(joined.boxes[1]!.data.y).toBeGreaterThan(joined.boxes[0]!.data.y);
	});

	it("does not eat text a user typed in the markdown editor", () => {
		const md = [
			"---",
			"handwriting: page",
			"handwriting-page-id: page-3",
			"tags: [meeting]",
			"---",
			"",
			"<!-- handwriting:textbox id=tb-1 -->",
			"canvas text",
			"<!-- /handwriting:textbox -->",
			"",
			"A paragraph typed outside the canvas.",
		].join("\n");
		const parsed = parseMarkdownPage(md);
		const again = parseMarkdownPage(
			composeMarkdownPage({
				pageId: parsed.pageId!,
				frontmatter: parsed.frontmatter,
				blocks: parsed.blocks,
				extra: parsed.extra,
			})
		);
		expect(again.extra).toBe("A paragraph typed outside the canvas.");
		expect(again.frontmatter).toContain("tags: [meeting]");
		expect(again.blocks[0]!.text).toBe("canvas text");
	});
});
