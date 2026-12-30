import { describe, expect, it, vi } from "vitest";
import { inlineInk } from "./InkOverlayRegistry";
import { inkToSvg } from "../ink/SvgExport";
import { codeOnly } from "../CodeOnly";
import { ATTACH_STRINGS, drawLinkIcon, linkIconRect } from "./AttachDecoration";
import * as obsidian from "obsidian";
import { TailRenderer } from "../ink/TailRenderer";
import { readAttachment, targetAt } from "./InkAttachments";
import { noteGroups, tapRig } from "./attachTapRig.test.util";

const G1 = ["c1", "c2"], G2 = ["d1", "d2"];
const MUTED = "#999999";

function iconsIn(ops: string[]): { at: string; colour: string; rings: string[] }[] {
	const out: { at: string; colour: string; rings: string[] }[] = [];
	let at = "", colour = "";
	for (const op of ops) {
		if (op.startsWith("translate ")) at = op.slice(10);
		else if (op.startsWith("strokeStyle ")) colour = op.slice(12);
		else if (op.startsWith("arc ") && op.split(",")[2] === "2.44") {
			const last = out[out.length - 1];
			if (last && last.at === at && last.rings.length === 1) last.rings.push(op.slice(4));
			else out.push({ at, colour, rings: [op.slice(4)] });
		}
	}
	return out;
}
const corner = (b: { x: number; y: number }, zoom = 1, cam = { x: 0, y: 0 }) => `${Math.round((b.x - cam.x) * zoom * 100) / 100},${Math.round((b.y - cam.y) * zoom * 100) / 100}`;

describe("an icon on every following group that is not selected", () => {
	it("nothing selected: g1 and g2 each show the icon at their box's top-left, in the muted colour", () => {
		const r = tapRig("icon-both.md");
		r.redraw();
		const icons = iconsIn(r.paint("all"));
		expect(icons.map((i) => [i.at, i.colour, i.rings.length]), "one icon per group, two rings each, muted").toEqual([
			[corner(r.shownBox(G1)), MUTED, 2],
			[corner(r.shownBox(G2)), MUTED, 2],
		]);
	});

	it("g1 selected: no icon on g1 (its outline instead), the icon on g2", () => {
		const r = tapRig("icon-selected.md");
		r.selection.selectExactly(G1);
		r.redraw();
		const icons = iconsIn(r.paint("all"));
		expect(icons.map((i) => i.at), "the icon on the unselected group only").toEqual([corner(r.shownBox(G2))]);
	});

	it("g2 needs reattachment: its tag and no icon; g1 its icon", () => {
		const r = tapRig("icon-needs.md", { held: ["g2"] });
		r.redraw();
		const ops = r.paint("all");
		expect(iconsIn(ops).map((i) => i.at), "the icon on the following group only").toEqual([corner(r.shownBox(G1))]);
		expect(ops.filter((op) => op.startsWith(`fillText ${ATTACH_STRINGS.needs},`)), "the held group's tag still drawn").toHaveLength(1);
	});

	it("let go of g1: its icon comes back in the next repaint", () => {
		const r = tapRig("icon-letgo.md");
		r.selection.selectExactly(G1);
		r.redraw();
		r.paint("all");
		r.selection.clear();
		const before = r.repaints();
		r.redraw();
		expect(r.repaints() - before, "the redraw asked a repaint").toBeGreaterThan(0);
		expect(iconsIn(r.paint([])).map((i) => i.at), "the icon back on g1 in that repaint").toContain(corner(r.shownBox(G1)));
	});
});

describe("the icon's look: fixed css size, just outside the top-left corner", () => {
	it("the rings are the same at zoom 1 and zoom 2, and sit up and left of the box's corner", () => {
		const one = tapRig("icon-zoom1.md");
		one.redraw();
		const a = iconsIn(one.paint("all"));
		const two = tapRig("icon-zoom2.md", { zoom: 2 });
		two.redraw();
		const b = iconsIn(two.paint("all"));
		expect(b.map((i) => i.rings), "g1's rings drawn the same at zoom 2 (css px after the corner's translate)").toEqual([a[0]!.rings]);
		expect(b.map((i) => i.at), "the corner moves with the zoom").toEqual([corner(two.shownBox(G1), 2)]);
		const ext = a[0]!.rings.map((ring) => ring.split(",").map(Number)).map(([x, y, rad]) => [x! + rad!, y! + rad!]);
		expect(ext.every(([right, bottom]) => right! < 0 && bottom! < 0), `the icon clear of the box, up and left: ${JSON.stringify(a[0]!.rings)}`).toBe(true);
	});

	it("a camera move redraws the icon from the kept boxes, no layout read", () => {
		const r = tapRig("icon-camera.md");
		r.redraw();
		r.paint("all");
		r.camera.snapshot = { x: 5, y: 40, zoom: 1.5 };
		const icons = iconsIn(r.paint("all"));
		expect(icons.map((i) => i.at), "both icons at the moved camera").toEqual([
			corner(r.shownBox(G1), 1.5, { x: 5, y: 40 }),
			corner(r.shownBox(G2), 1.5, { x: 5, y: 40 }),
		]);
	});

	it("the icon moves with its ink: a store move of g1 lands the icon at the new place and clears the old", () => {
		const r = tapRig("icon-move.md");
		r.redraw();
		r.paint("all");
		const old = r.shownBox(G1);
		const rec = inlineInk.record("icon-move.md");
		rec.strokes = rec.strokes.map((s) => {
			if (!G1.includes(s.id)) return s;
			const points = s.points.map((p) => ({ ...p, y: p.y + 30 }));
			return { ...s, points, bbox: { ...s.bbox, y: s.bbox.y + 30 } };
		});
		r.redraw();
		const ops = r.paint([]);
		expect(iconsIn(ops).map((i) => i.at), "the icon drawn at the moved group").toContain(corner(r.shownBox(G1)));
		const cleared = ops.filter((op) => op.startsWith("clearRect ")).map((op) => op.slice(10).split(",").map(Number));
		const left = Math.max(0, old.x - 15), oldIcon = { x: left, y: old.y - 15, width: old.x - 3 - left, height: 12 };
		expect(cleared.some(([x, y, w, h]) => x! <= oldIcon.x && y! <= oldIcon.y && x! + w! >= oldIcon.x + oldIcon.width && y! + h! >= oldIcon.y + oldIcon.height),
			`the old icon's place cleared: ${JSON.stringify(cleared)}`).toBe(true);
	});

	it("the icon is drawn 9 css px across, centred where the 12 px one was, and a finger still takes it as far out as before, at zoom 1 and zoom 2", () => {
		const d = "M1 2L3 4";
		const icon = vi.spyOn(obsidian, "getIcon").mockImplementation((name) => name === "link" ? {
			querySelectorAll: () => [{ getAttribute: () => d }],
		} as unknown as SVGSVGElement : null);
		vi.stubGlobal("Path2D", class {
			constructor(readonly path: string) {}
			toString(): string { return this.path; }
		});
		try {
			for (const zoom of [1, 2]) {
				const box = { x: 200, y: 120, width: 80, height: 40 };
				const drawn = (noteLink: boolean) => {
					const ops: [string, number[]][] = [], props: Record<string, unknown> = {};
					const ctx = new Proxy(props, {
						get: (t, k) => k in t ? t[k as string] : (...a: unknown[]) => void ops.push([String(k), a.filter((v): v is number => typeof v === "number")]),
						set: (t, k, v) => {
							t[k as string] = v;
							return true;
						},
					}) as unknown as CanvasRenderingContext2D;
					drawLinkIcon(ctx, { x: 0, y: 0, zoom }, box, MUTED, 1, noteLink);
					const first = ops.findIndex(([k]) => k === "translate");
					expect(ops[first], `premise: the icon's frame starts at the box's corner on screen, zoom ${zoom}`).toEqual(["translate", [box.x * zoom, box.y * zoom]]);
					return { ops: ops.slice(first + 1), line: props.lineWidth as number };
				};
				const link = drawn(true);
				const [tx, ty] = link.ops.filter(([k]) => k === "translate").at(-1)![1];
				const s = link.ops.filter(([k]) => k === "scale").at(-1)![1][0]!;
				const side = s * 24;
				expect([side, tx! + side / 2, ty! + side / 2, link.line * s], `note link [side, centre x, centre y, css line], zoom ${zoom}`).toEqual([9, -9, -9, 1]);
				const rings = drawn(false);
				const arcs = rings.ops.filter(([k]) => k === "arc").map(([, a]) => a.slice(0, 3));
				expect([arcs, rings.line], `rings [[x, y, radius]...], line, zoom ${zoom}`).toEqual([[[-9 - 1.875, -9, 2.4375], [-9 + 1.875, -9, 2.4375]], 1.5]);
				const r = linkIconRect(box, zoom, 1);
				expect([r.x, r.y, r.width, r.height].map((v) => v * zoom), `grab square in css px, zoom ${zoom}`).toEqual([box.x * zoom - 15, box.y * zoom - 15, 12, 12]);
			}
		} finally {
			icon.mockRestore();
			vi.unstubAllGlobals();
		}
		for (const zoom of [1, 2]) {
			for (const [out, taken] of [[22.5, true], [23.5, false]] as const) {
				const r = tapRig(`icon-grab-${zoom}-${out}.md`, { zoom });
				r.redraw();
				r.paint("all");
				const b = r.shownBox(G1);
				r.tapAt(b.x - out / zoom, b.y - out / zoom);
				expect(r.selected(), `a tap ${out} css px out from g1's corner at zoom ${zoom}`).toEqual(taken ? G1 : []);
			}
		}
	});
});

describe("reading view, print, export and Slides draw no icon", () => {
	const ALL_TS = import.meta.glob("/src/**/*.ts", { query: "?raw", eager: true, import: "default" }) as Record<string, string>;
	const OFF_EDITOR = (p: string) => !p.endsWith(".test.ts") && !p.includes(".test.") &&
		(/^\/src\/inline\/EmbedInk[A-Za-z]*\.ts$/.test(p) || /^\/src\/ink\/(SvgExport|InkPdf[A-Za-z]*)\.ts$/.test(p) ||
			p.startsWith("/src/slides/") || p.startsWith("/src/export/") || p === "/src/commands/RegisterExportCommands.ts");

	it("no reading view, print, export or Slides file names the icon or the marks", () => {
		const files = Object.keys(ALL_TS).filter(OFF_EDITOR);
		expect(files.length, "premise: the off-editor files were found").toBeGreaterThan(10);
		const hits = files.filter((p) => /\b(drawLinkIcon|linkIconRect|attachMarks|paintHeldTags|LINK_ICON_PX|LINK_ICON_DRAW_PX)\b/.test(codeOnly(ALL_TS[p]!)));
		expect(hits, "files reaching the icon").toEqual([]);
	});

	it("a note with two groups exports the same SVG bytes as at the base", () => {
		const r = tapRig("icon-export.md");
		r.redraw();
		r.paint("all");
		const svg = inkToSvg(inlineInk.strokes("icon-export.md"));
		expect(`${svg.length} ${fnv1a(svg)}`, "the export's length and FNV-1a hash, as at the base").toBe(BASE_SVG);
	});
});

function fnv1a(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
	return h.toString(16).padStart(8, "0");
}

const BASE_SVG = "5506 ec5f48d4";

it("only a whole note-link range shows Obsidian’s icon on the button and tag, including after reopen", () => {
	const d = "M1 2L3 4";
	const icon = vi.spyOn(obsidian, "getIcon").mockImplementation((name) => name === "link" ? {
		querySelectorAll: () => [{ getAttribute: () => d }],
	} as unknown as SVGSVGElement : null);
	vi.stubGlobal("Path2D", class {
		constructor(readonly path: string) {}
		toString(): string { return this.path; }
	});
	try {
		const cases = [
			["word", "fox", false], ["wiki", "[[Fox]]", true], ["manual", "[[Fox]]", true],
			["alias", "[[Fox|animal]]", true], ["markdown", "[fox](Red%20Fox.md)", true],
			["paragraph", "[[Fox]]", false], ["embedded", "![[Fox]]", false],
			["external", "[fox](https://example.org)", false], ["mixed", "see [[Fox]]", false],
			["ambiguous", "[[Fox]][[Dog]]", false], ["file", "[[Fox.pdf]]", false],
		] as const;
		for (const [name, text, link] of cases) {
			const a = { ...noteGroups()[0]!, target: targetAt(text, 0, text.length, name === "paragraph" ? "paragraph" : "range") };
			const bytes = JSON.stringify(a);
			const reopened = readAttachment(JSON.parse(bytes) as Record<string, unknown>, (id): id is string => typeof id === "string");
			expect(JSON.stringify(reopened)).toBe(bytes);
			for (const [i, group] of [a, reopened!].entries()) {
				const path = `symbol-${name}-${i}.md`;
				const r = tapRig(path, { attachments: [group] });
				const ink = JSON.stringify(inlineInk.strokes(path));
				const layer = r.overlay as unknown as { tail: object; committedCtx: CanvasRenderingContext2D };
				Object.assign(layer.tail, { ctx: layer.committedCtx, markPaint: () => {}, drawAttachButton: TailRenderer.prototype.drawAttachButton });
				r.selection.selectExactly(G1);
				r.redraw();
				const button = [...r.committed];
				r.selection.clear();
				r.redraw();
				const tag = r.paint("all");
				for (const [ops, radius] of [[button, "4"], [tag, "2.44"]] as const) {
					const rings = ops.filter((op) => op.startsWith("arc ") && op.split(",")[2] === radius);
					expect.soft([ops.includes("stroke " + d), rings.length], path + " radius " + radius).toEqual([link, link ? 0 : 2]);
				}
				expect(JSON.stringify(inlineInk.strokes(path))).toBe(ink);
			}
		}
	} finally {
		icon.mockRestore();
		vi.unstubAllGlobals();
	}
});
