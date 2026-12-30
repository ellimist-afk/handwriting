import { describe, expect, it, vi } from "vitest";
import { lineTopIn } from "./EmbedInkLines";
import { holdBlankRoom, measureSpans, recordLines, releaseBlankRoom, tellPlacedBlock } from "./EmbedInkMeasure";

vi.mock("./EmbedInkRoot", async (original) => ({ ...(await original<object>()), embedInkAnchor: () => ({ left: 0, top: 0 }) }));

const LINE = 24, MARGIN = 16;
type Kind = "reading" | "print" | "embed";
const KINDS: Kind[] = ["reading", "print", "embed"];

const view = {
	getComputedStyle: (el: Box) => ({ lineHeight: `${LINE}px`, fontSize: "16px", getPropertyValue: (p: string) => `${el.margin(p.endsWith("top") ? "top" : "bottom")}px` }),
};

class Box {
	parentElement: Box | null = null;
	readonly children: Box[] = [];
	readonly props = new Map<string, string>();
	readonly ownerDocument = { defaultView: view };
	readonly isConnected = true;
	constructor(
		readonly tagName: string,
		readonly cls = "",
		readonly height = 0,
		private readonly own = 0,
		readonly id = ""
	) {}
	add(...kids: Box[]): this {
		for (const k of kids) (k.parentElement = this), this.children.push(k);
		return this;
	}
	margin(side: "top" | "bottom"): number {
		return this.props.has(`margin-${side}`) ? parseFloat(this.props.get(`margin-${side}`)!) : this.own;
	}
	get root(): Box {
		return this.parentElement?.root ?? this;
	}
	get leaves(): Box[] {
		return this.children.length === 0 ? [this] : this.children.flatMap((c) => c.leaves);
	}
	get rect(): { top: number; bottom: number } {
		if (!this.parentElement) return { top: 0, bottom: 1e4 };
		const all = this.root.leaves, mine = this.leaves, tops = new Map<Box, number>();
		let y = 0, over: Box | null = null;
		for (const leaf of all) {
			const up = (b: Box | null, stop: Box | null): Box[] => (!b || !b.parentElement || (stop && b.holds(stop)) ? [] : [b, ...up(b.parentElement, stop)]);
			y += Math.max(0, ...up(over, leaf).map((b) => b.margin("bottom")), ...up(leaf, over).map((b) => b.margin("top")));
			tops.set(leaf, y);
			y += leaf.height;
			over = leaf;
		}
		const last = mine[mine.length - 1]!;
		return { top: tops.get(mine[0]!)!, bottom: tops.get(last)! + last.height };
	}
	holds(b: Box): boolean {
		return b === this || (b.parentElement !== null && this.holds(b.parentElement));
	}
	contains(b: Box): boolean {
		return this.holds(b);
	}
	getBoundingClientRect() {
		const { top, bottom } = this.rect;
		return { left: 0, top, right: 600, bottom, width: 600, height: bottom - top };
	}
	get offsetTop(): number {
		return this.rect.top;
	}
	get offsetHeight(): number {
		return this.rect.bottom - this.rect.top;
	}
	get offsetParent(): Box | null {
		return this.parentElement ? this.root : null;
	}
	get firstElementChild(): Box | null {
		return this.children[0] ?? null;
	}
	private beside(by: number): Box | null {
		const all = this.parentElement?.children ?? [];
		return all[all.indexOf(this) + by] ?? null;
	}
	get nextElementSibling(): Box | null {
		return this.beside(1);
	}
	get previousElementSibling(): Box | null {
		return this.beside(-1);
	}
	get classList() {
		return { contains: (c: string) => this.cls === c };
	}
	querySelector(): null {
		return null;
	}
	getAttribute(name: string): string | null {
		return name === "data-handwriting-block" ? this.id : name === "style" && this.props.size > 0 ? "style" : null;
	}
	removeAttribute(): void {}
	readonly style = {
		getPropertyValue: (p: string) => this.props.get(p) ?? "",
		setProperty: (p: string, v: string) => void this.props.set(p, v),
		removeProperty: (p: string) => void this.props.delete(p),
	};
}

const asEl = (b: Box): HTMLElement => b as unknown as HTMLElement;

function render(kind: Kind, count: number, texts: readonly number[], at: readonly number[], tall = 100) {
	const lines = Array.from({ length: count }, (_, i) => (texts.includes(i) ? `Paragraph on line ${i}.` : ""));
	const root = new Box("DIV"), words = texts.map(() => new Box("P", "", LINE, MARGIN)), pictures = at.map((_, k) => new Box("DIV", "handwriting-block-picture", tall, 0, `b${k}`));
	const blocks = words.map((p) => (kind === "embed" ? p : new Box("DIV").add(p)));
	const under = at.map((line) => texts.findIndex((t) => t >= line));
	blocks.forEach((b, k) => {
		const mine = pictures.filter((_, n) => under[n] === k);
		if (kind === "embed") root.add(...mine);
		else if (kind === "print" && k > 0) blocks[k - 1]!.add(...mine);
		else if (mine.length > 0) {
			b.children.unshift(...mine);
			for (const m of mine) m.parentElement = b;
		}
		root.add(b);
	});
	const text = lines.join("\n"), sections = texts.map((t) => ({ type: "paragraph", lineStart: t, lineEnd: t }));
	if (kind === "reading") blocks.forEach((b, k) => recordLines(asEl(root), asEl(b), { section: () => ({ text, lineStart: texts[k]!, lineEnd: texts[k]! }), cached: () => null }));
	else recordLines(asEl(root), asEl(root), { section: () => null, cached: () => ({ sections, text }) });
	at.forEach((line, n) => {
		const el = kind === "reading" ? blocks[under[n]!]! : root;
		tellPlacedBlock(asEl(el), { pageId: `b${n}`, at: kind === "reading" ? line - texts[under[n]!]! : line, height: () => 240 });
	});
	const spans = measureSpans(asEl(root))!, first = Math.max(-1, ...texts.filter((t) => t < at[0]!)), last = texts.find((t) => t > first && t >= at[0]!)!;
	const run = { from: first + 1, to: last - 1, above: texts.indexOf(first), below: texts.indexOf(last) };
	return { root, words, pictures, spans, run, texts, place: () => (spans.kept = holdBlankRoom(asEl(root), spans, [run], true)) };
}

function off(v: ReturnType<typeof render>, at: readonly number[]): [number, number][] {
	const out: [number, number][] = [];
	for (let i = v.run.from; i <= v.run.to; i++) {
		const over = at.reduce((k, l, n) => (l <= i ? n : k), -1), under = at.findIndex((l) => l > i), top = lineTopIn(v.spans, i)!;
		const above = over >= 0 ? v.pictures[over]!.rect.bottom + (i - at[over]!) * LINE : v.run.above >= 0 ? v.words[v.run.above]!.rect.bottom + (i - v.run.from) * LINE : NaN;
		const below = under >= 0 ? v.pictures[under]!.rect.top - (at[under]! - i) * LINE : v.words[v.run.below]!.rect.top - (v.run.to + 1 - i) * LINE;
		out.push([Number.isNaN(above) ? 0 : top - above, top - below]);
	}
	return out;
}
const near = (all: [number, number][]): [number, number][] => all.map(([a, b]) => [Math.abs(a) < 0.6 ? 0 : a, Math.abs(b) < 0.6 ? 0 : b]);

describe.each(KINDS)("%s: a run of six blank lines with a block in it", (kind) => {
	it.each<[string, number[]]>([
		["right under the paragraph over the run", [1]],
		["in the middle of the run", [4]],
		["over the run's last line", [6]],
		["over the paragraph under the run", [7]],
		["two blocks, lines over, between and under them", [2, 5]],
		["two blocks, one right over the other", [3, 3]],
	])("%s: every line lies where the editor has it, over the block or under it", (_where, at) => {
		const v = render(kind, 10, [0, 7, 9], at);
		v.place();
		expect(near(off(v, at))).toEqual(Array.from({ length: 6 }, () => [0, 0]));
		const total = v.words[1]!.rect.top - v.words[0]!.rect.bottom - at.length * 100;
		expect(total).toBeGreaterThan(6 * LINE - 1);
		expect(total).toBeLessThan(6 * LINE + (at.length + 1) * MARGIN);
	});

	it("a run that starts the note, a block over its second line", () => {
		const v = render(kind, 7, [4, 6], [1]);
		v.place();
		expect(near(off(v, [1]))).toEqual(Array.from({ length: 4 }, () => [0, 0]));
	});

	it("placed again it writes nothing new, and gives every margin back", () => {
		const v = render(kind, 10, [0, 7, 9], [4]), styles = (): string[] => v.root.leaves.flatMap((l) => [l, l.parentElement!]).map((b) => [...b.props].join());
		const bare = styles();
		v.place();
		const once = styles();
		expect(once).not.toEqual(bare);
		v.place();
		expect(styles()).toEqual(once);
		releaseBlankRoom(asEl(v.root));
		expect(styles()).toEqual(bare);
	});
});

describe("control, the same before and after", () => {
	it.each(KINDS)("%s: a run with no block in it is laid between its two paragraphs", (kind) => {
		const v = render(kind, 10, [0, 7, 9], [9]);
		Object.assign(v.run, { from: 1, to: 6, above: 0, below: 1 });
		v.place();
		expect(v.words[1]!.rect.top - v.words[0]!.rect.bottom).toBeCloseTo(6 * LINE, 1);
		expect([1, 2, 3, 4, 5, 6].map((i) => Math.round(lineTopIn(v.spans, i)! - v.words[0]!.rect.bottom))).toEqual([0, 24, 48, 72, 96, 120]);
	});
});
