import { describe, expect, it } from "vitest";
import { Direction, type EditorView } from "@codemirror/view";
import { listIndentsAtZoom, releaseListIndents } from "./ListIndentInZoom";
import type { InkOverlayPlugin } from "./InkOverlay";

class Plugin {
	indentCache = new Map<number, { dirty: boolean }>([[1, { dirty: false }], [2, { dirty: false }]]);
	seen: number[] = [];
	guess: number[] = [];
	asked = 0;
	constructor(readonly view: EditorView) {}
	buildDeco(view: EditorView) { this.guess.push(view.defaultCharacterWidth); }
	updateDomInternal() { const at = this.view.coordsAtPos(2, 1); this.seen.push(Math.floor(at!.right - 100)); this.buildDeco(this.view); }
	requestUpdateDom() { this.asked++; }
}
function rig(scale = 1, value?: (view: EditorView) => unknown) {
	const line = { getBoundingClientRect: () => ({ left: 100, right: 100 + 700 * at.scale }) }, at = { scale, wide: 26 };
	const proto = {
		coordsAtPos: (pos: number) => { if (pos < 0) throw new Error("no such place"); return { left: 100, right: Math.fround(100 + at.wide * at.scale), top: 0, bottom: 20 }; },
		domAtPos: () => ({ node: { nodeType: 3, parentElement: { closest: () => line } }, offset: 0 }),
		textDirectionAt: () => Direction.LTR,
		get defaultCharacterWidth() { return 8 * at.scale; },
	};
	const view = Object.create(proto) as EditorView;
	const plugin = (value ?? (v => new Plugin(v)))(view) as Plugin;
	Object.assign(view, { plugins: [{ value: null }, { value: { update() {} } }, { value: plugin }] });
	const pane = { view, pinchPreview: false } as unknown as InkOverlayPlugin & { pinchPreview: boolean };
	return { at, view, plugin, pane, zoom: (k: number) => { at.scale = k; listIndentsAtZoom(pane, k); }, own: () => Object.keys(plugin).filter(k => typeof (plugin as unknown as Record<string, unknown>)[k] === "function") };
}

describe("on Obsidian's plugin while the note is zoomed", () => {
	it("a place and a letter's width come in px of the note, and the editor is as it was after each pass", () => {
		const r = rig();
		for (const k of [2, 0.5, 1.3, 3, 3.7, 0.1]) { r.zoom(k); r.plugin.updateDomInternal(); }
		expect(r.plugin.seen).toEqual([26, 26, 26, 26, 26, 26]);
		for (const w of r.plugin.guess) expect(w).toBeCloseTo(8, 9);
		expect(Object.keys(r.view)).toEqual(["plugins"]);
	});
	it("a marker that ends just under a whole px is no wider than at 100 percent, on a dense screen too", () => {
		for (const k of [2, 3, 8]) for (const under of [64, 128, 192, 512]) {
			const r = rig();
			r.at.wide = 26 - 1 / under;
			r.zoom(k); r.plugin.updateDomInternal();
			expect.soft(r.plugin.seen, `1/${under} px under 26, at ${k * 100} percent`).toEqual([25]);
		}
	});
	it("two panes on one note, each at its own zoom", () => {
		const a = rig(), b = rig();
		a.zoom(2); b.zoom(0.5);
		a.plugin.updateDomInternal(); b.plugin.updateDomInternal();
		a.zoom(1); b.plugin.updateDomInternal();
		expect([a.plugin.seen, b.plugin.seen, a.own(), b.own().sort()]).toEqual([[26], [26, 26], [], ["buildDeco", "updateDomInternal"]]);
	});
	it("the editor is as it was after a pass that throws", () => {
		const r = rig(1, v => Object.assign(new Plugin(v), { indentCache: new Map() }));
		r.zoom(2);
		(r.view as unknown as { domAtPos: unknown }).domAtPos = () => { throw new Error("gone"); };
		expect(() => r.plugin.updateDomInternal()).toThrow("gone");
		expect(Object.hasOwn(r.view, "coordsAtPos")).toBe(false);
	});
	it("nothing at 100 percent, never zoomed or back again", () => {
		const r = rig();
		r.zoom(1);
		expect(r.own()).toEqual([]);
		r.zoom(2);
		expect(r.own().sort()).toEqual(["buildDeco", "updateDomInternal"]);
		r.zoom(1);
		expect(r.own()).toEqual([]);
	});
	it("under two fingers at 100 percent it hands everything through, and goes at the lift", () => {
		const r = rig();
		r.zoom(0.5); r.plugin.updateDomInternal();
		r.pane.pinchPreview = true; r.zoom(1); r.plugin.updateDomInternal();
		expect([r.plugin.seen, r.plugin.asked]).toEqual([[26, 26], 0]);
		r.pane.pinchPreview = false; r.zoom(1);
		expect([r.own(), r.plugin.asked]).toEqual([[], 1]);
	});
	it("taken off with the plugin", () => {
		const r = rig();
		r.zoom(2); releaseListIndents(r.pane);
		expect(r.own()).toEqual([]);
		releaseListIndents(r.pane);
	});
	it("somebody else's wrapper over it stays and gets Obsidian's own numbers", () => {
		const r = rig();
		r.zoom(2);
		const ours = r.plugin.updateDomInternal;
		let theirs = 0;
		r.plugin.updateDomInternal = () => { theirs++; ours.call(r.plugin); };
		releaseListIndents(r.pane);
		r.plugin.updateDomInternal();
		expect([theirs, r.plugin.seen]).toEqual([1, [52]]);
	});
	it("somebody else's wrapper under it is put back", () => {
		const r = rig(), theirs = () => {};
		r.plugin.updateDomInternal = theirs;
		r.zoom(2); r.zoom(1);
		expect(r.plugin.updateDomInternal).toBe(theirs);
	});
	it("a file opened in the same editor has a new plugin: that one is held, the old one is free", () => {
		const r = rig(), next = new Plugin(r.view);
		r.zoom(2);
		Object.assign(r.view, { plugins: [{ value: next }] });
		r.zoom(2); next.updateDomInternal();
		expect([r.own(), next.seen]).toEqual([[], [26]]);
	});
});

describe("measured again at 100 percent", () => {
	it("once, after a measure below 100 percent", () => {
		const r = rig();
		r.zoom(0.5); r.plugin.updateDomInternal(); r.zoom(1); r.zoom(1);
		expect([r.plugin.asked, [...r.plugin.indentCache.values()].every(l => l.dirty)]).toEqual([1, true]);
	});
	it("on the way to a zoom above 100 percent too", () => {
		const r = rig();
		r.zoom(0.5); r.plugin.updateDomInternal(); r.zoom(2);
		expect(r.plugin.asked).toBe(1);
		r.zoom(1);
		expect(r.plugin.asked).toBe(1);
	});
	it("not after a zoom in, and not where no line was measured", () => {
		const r = rig();
		r.zoom(2); r.plugin.updateDomInternal(); r.zoom(0.5); r.zoom(1);
		expect([r.plugin.asked, [...r.plugin.indentCache.values()].some(l => l.dirty)]).toEqual([0, false]);
	});
});

describe("left alone", () => {
	for (const name of ["indentCache", "buildDeco", "updateDomInternal", "requestUpdateDom"]) it(`an Obsidian without ${name}`, () => {
		const r = rig(1, v => Object.assign(new Plugin(v), { [name]: undefined }));
		const before = { ...r.plugin };
		for (const k of [2, 0.5, 1]) r.zoom(k);
		expect({ ...r.plugin }).toEqual(before);
	});
	it("an editor without a list of plugins", () => {
		const r = rig();
		Object.assign(r.view, { plugins: undefined });
		expect(() => { r.zoom(2); r.zoom(1); }).not.toThrow();
		expect(r.own()).toEqual([]);
	});
	it("an Obsidian that takes the zoom into account by itself", () => {
		class Mended extends Plugin { override updateDomInternal() { this.seen.push(Math.floor((this.view.coordsAtPos(2, 1)!.right - 100) / (this.view as unknown as { scaleX: number }).scaleX)); } }
		const r = rig(1, v => new Mended(v));
		r.zoom(2);
		expect(r.own()).toEqual([]);
	});
});
