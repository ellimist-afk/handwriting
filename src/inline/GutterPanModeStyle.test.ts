import { describe, expect, it } from "vitest";
import { gutterPanMode } from "./InkOverlay";

type Style = { position: string; transform?: string; paddingRight?: string; direction?: string };
type El = { parentElement: El | null; style: Style };

function chain(opts: {
	gutters?: Partial<Style>;
	between?: Style[];
	sizerStyle?: Partial<Style>;
	left?: string;
	right?: string;
	paddingRight?: string;
	direction?: string;
	top?: string;
	offsets?: { left: number; top: number; clientLeft?: number; clientTop?: number };
	typedOm?: boolean;
	reachesScroller?: boolean;
}) {
	const scroller: El = { parentElement: null, style: { position: opts.reachesScroller === false ? "static" : "relative", transform: "none", paddingRight: opts.paddingRight, direction: opts.direction ?? "ltr" } };
	let parent: El = scroller;
	for (const style of (opts.between ?? []).slice().reverse()) parent = { parentElement: parent, style };
	const sizerNode: El = { parentElement: parent, style: { position: "static", transform: "translate(5px,0px)", ...opts.sizerStyle } };
	const guttersNode: El = { parentElement: sizerNode, style: { position: "absolute", transform: "none", ...opts.gutters } };
	const styles = new Map<unknown, Style>();
	for (let n: El | null = guttersNode; n; n = n.parentElement) styles.set(n, n.style);
	const win = { getComputedStyle: (el: unknown) => styles.get(el) };
	const o = opts.offsets ?? { left: 0, top: 0 };
	const sizer = Object.assign(sizerNode, {
		contains: (el: unknown) => el === guttersNode,
		offsetLeft: o.left,
		offsetTop: o.top,
		clientLeft: o.clientLeft ?? 0,
		clientTop: o.clientTop ?? 0,
	}) as unknown as HTMLElement;
	const map = new Map<string, string>([["left", opts.left ?? "auto"], ["right", opts.right ?? "auto"], ["top", opts.top ?? "auto"]]);
	const gutters = Object.assign(guttersNode, {
		ownerDocument: { defaultView: win },
		...(opts.typedOm === false ? {} : { computedStyleMap: () => ({ get: (k: string) => map.get(k) }) }),
	}) as unknown as HTMLElement;
	const scrollerEl = (opts.reachesScroller === false ? ({} as HTMLElement) : (scroller as unknown as HTMLElement));
	return { sizer, gutters, scroller: scrollerEl };
}

describe("gutterPanMode: computed-style branches", () => {
	it("is none without the Typed OM", () => {
		const c = chain({ typedOm: false });
		expect(gutterPanMode(c.sizer, c.gutters, c.scroller)).toEqual({ kind: "none" });
	});

	it("is none when the gutters are in flow or sticky inside the sizer", () => {
		for (const position of ["static", "relative", "sticky"]) {
			const c = chain({ gutters: { position } });
			expect(gutterPanMode(c.sizer, c.gutters, c.scroller), position).toEqual({ kind: "none" });
		}
	});

	it("counters the sizer's offset when the gutters are absolute against the scroller", () => {
		for (const position of ["absolute", "fixed"]) {
			const c = chain({ gutters: { position }, left: "0px", top: "32px", offsets: { left: 48, top: 10, clientLeft: 1, clientTop: 2 } });
			expect(gutterPanMode(c.sizer, c.gutters, c.scroller), position).toEqual({ kind: "counter", translate: "translate(-49px,-12px)" });
		}
	});

	it("right to left, gives numbers that stand from the right the scroller's right padding back", () => {
		const at = (opts: Parameters<typeof chain>[0]) => { const c = chain({ top: "0px", offsets: { left: 48, top: 10 }, direction: "rtl", ...opts }); return gutterPanMode(c.sizer, c.gutters, c.scroller); };
		expect(at({ right: "0px", paddingRight: "32px" })).toEqual({ kind: "counter", translate: "translate(32px,-10px)" });
		expect(at({ right: "0px", paddingRight: "0px" }), "readable lines have no padding there").toEqual({ kind: "counter", translate: "translate(0px,-10px)" });
		expect(at({ paddingRight: "32px" }), "neither side is set: they stand where the flow has them").toEqual({ kind: "counter", translate: "translate(0px,-10px)" });
		expect(at({ left: "0px", right: "0px", paddingRight: "32px" }), "from the left as before").toEqual({ kind: "counter", translate: "translate(-48px,-10px)" });
		expect(at({ right: "0px", paddingRight: "32px", direction: "ltr" }), "a left to right note whose numbers a snippet puts on the right").toEqual({ kind: "counter", translate: "translate(0px,-10px)" });
	});

	it("counters only the axis whose offset is set", () => {
		const leftOnly = chain({ left: "0px", offsets: { left: 48, top: 10 } });
		expect(gutterPanMode(leftOnly.sizer, leftOnly.gutters, leftOnly.scroller)).toEqual({ kind: "counter", translate: "translate(-48px,0px)" });
		const topOnly = chain({ top: "0px", offsets: { left: 48, top: 10 } });
		expect(gutterPanMode(topOnly.sizer, topOnly.gutters, topOnly.scroller)).toEqual({ kind: "counter", translate: "translate(0px,-10px)" });
	});

	it("counters with an empty translate when the sizer has no offset or both sides are auto", () => {
		const zero = chain({ left: "0px", top: "0px", offsets: { left: 0, top: 0 } });
		expect(gutterPanMode(zero.sizer, zero.gutters, zero.scroller)).toEqual({ kind: "counter", translate: "" });
		const auto = chain({ offsets: { left: 48, top: 10 } });
		expect(gutterPanMode(auto.sizer, auto.gutters, auto.scroller)).toEqual({ kind: "counter", translate: "" });
	});

	it("ignores the sizer's own transform, which is the pan itself", () => {
		const c = chain({ left: "0px", top: "0px", offsets: { left: 4, top: 0 }, sizerStyle: { transform: "translate(120px,40px)" } });
		expect(gutterPanMode(c.sizer, c.gutters, c.scroller)).toEqual({ kind: "counter", translate: "translate(-4px,0px)" });
	});

	it("is none when an element between the sizer and the scroller is positioned", () => {
		const c = chain({ left: "0px", top: "0px", between: [{ position: "relative", transform: "none" }] });
		expect(gutterPanMode(c.sizer, c.gutters, c.scroller)).toEqual({ kind: "none" });
	});

	it("is none when an element between the sizer and the scroller is transformed", () => {
		const c = chain({ left: "0px", top: "0px", between: [{ position: "static", transform: "scale(1.5)" }] });
		expect(gutterPanMode(c.sizer, c.gutters, c.scroller)).toEqual({ kind: "none" });
	});

	it("still counters through static, untransformed elements between the sizer and the scroller", () => {
		const c = chain({ left: "0px", top: "0px", offsets: { left: 8, top: 0 }, between: [{ position: "static", transform: "none" }, { position: "static", transform: "none" }] });
		expect(gutterPanMode(c.sizer, c.gutters, c.scroller)).toEqual({ kind: "counter", translate: "translate(-8px,0px)" });
	});

	it("is none when the scroller is not an ancestor of the gutters", () => {
		const c = chain({ left: "0px", top: "0px", reachesScroller: false });
		expect(gutterPanMode(c.sizer, c.gutters, c.scroller)).toEqual({ kind: "none" });
	});
});
