/**
 * A hover pop-up of one section of an inked note gets an overlay of its own, which the plugin does not mount, so it sits in
 * the overlay set with no container. A theme or snippet switch, the Infinite Canvas toggle, or a line signature asked by any
 * other route must not take a stored stroke's line anchor from the pop-up's lines: the next save of the note would write them.
 * The overlay is the real class, built by its real constructor inside a pop-up's element tree, so the real mount refuses it.
 * Each measure it asks for runs as CodeMirror runs it (every read, then every write); its timers fire in order with the clock
 * moved by each one's delay.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { editorInfoField } from "obsidian";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { columnCssChangeAll, instances, scrollExpansionEnabled, setScrollExpansionEnabled } from "./InkOverlayRegistry";
import { emptyPage, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const NOTE = "popup-anchors-unowned.md";
const PAGE_ID = "popup-anchors-unowned-id";
const STORED_WIDTH = 700;
const POPUP_WIDTH = 450;
const LINE_PX = 24;
/** The section the pop-up shows: [[Note#Heading]], heading line dropped, three body lines. */
const SECTION = Text.of(["Section line one.", "Section line two.", "Section line three."]);
const noop = (): void => undefined;

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x: 10, y, pressure: 0.5, t: 0 }, { x: 20, y: y + 10, pressure: 0.5, t: 8 }],
		bbox: { x: 10, y, width: 10, height: 10 },
	};
}

/** A small element tree with a real ancestor walk and class list, so the ownership gate and the column hold decide for themselves. */
class Node {
	readonly classes: Set<string>;
	readonly children: Node[] = [];
	readonly vars = new Map<string, string>();
	readonly classList = {
		add: (...c: string[]) => c.forEach((x) => this.classes.add(x)),
		remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)),
		toggle: (c: string, on?: boolean): boolean => {
			if (on ?? !this.classes.has(c)) this.classes.add(c);
			else this.classes.delete(c);
			return this.classes.has(c);
		},
		contains: (c: string) => this.classes.has(c),
	};
	readonly style = {
		setProperty: (k: string, v: string) => void this.vars.set(k, v),
		removeProperty: (k: string) => void this.vars.delete(k),
	};
	constructor(readonly ownerDocument: Record<string, unknown>, cls: string, readonly parentElement: Node | null = null) {
		this.classes = new Set(cls.split(/\s+/).filter(Boolean));
		parentElement?.children.push(this);
	}
	private matches(sel: string): boolean {
		if (!sel.startsWith(".")) throw new Error(`Node: unsupported selector ${sel}`);
		return sel.slice(1).split(".").every((c) => this.classes.has(c));
	}
	closest(selector: string): Node | null {
		const alts = selector.split(",").map((s) => s.trim());
		for (let n: Node | null = this; n; n = n.parentElement) {
			const cur = n;
			if (alts.some((a) => cur.matches(a))) return cur;
		}
		return null;
	}
	querySelector(selector: string): Node | null {
		for (const c of this.children) {
			if (c.closest(selector) === c) return c;
			const deep = c.querySelector(selector);
			if (deep) return deep;
		}
		return null;
	}
	addEventListener = noop;
	removeEventListener = noop;
	setCssStyles = noop;
}

type Spec = { key?: unknown; read?: (v: unknown) => unknown; write?: (r: unknown, v: unknown) => void };

/**
 * The note's ink in the store (three strokes near its top, one far down, none anchored yet, as an older build's ink or ink its
 * tab never measured), its stored column width, and a hover pop-up of its section built as Obsidian 1.13.7 builds it:
 * body > .popover.hover-popover > .markdown-embed > .markdown-embed-content > .markdown-source-view > .cm-editor.
 */
async function popupRig() {
	inlineInk.attachHost({
		readPageId: (p: string) => (p === NOTE ? PAGE_ID : null),
		claimId: async () => ({ pageId: PAGE_ID }),
		loadSidecar: async (): Promise<ParseResult> => {
			const page = emptyPage(PAGE_ID);
			page.surface = "inline";
			page.columnRefPx = STORED_WIDTH;
			page.strokes.push(stroke("top-a", 4), stroke("top-b", 30), stroke("top-c", 52), stroke("far", 2000));
			return { data: page, recovered: false };
		},
		scheduleSidecar() {},
		scheduleSidecarNow: async () => {},
		notify() {},
	} as never);
	await inlineInk.ensureLoaded(NOTE);

	let clock = 1000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	const timers: Array<{ f: () => void; ms: number }> = [];
	const win = {
		setTimeout: (f: () => void, ms: number) => { timers.push({ f, ms }); return timers.length; },
		clearTimeout: noop,
		requestAnimationFrame: () => 1,
		cancelAnimationFrame: noop,
		getComputedStyle: () => ({ position: "relative", fontSize: "16px", paddingLeft: "0", paddingRight: "0", getPropertyValue: () => "" }),
		devicePixelRatio: 1,
		matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
		addEventListener: noop,
		removeEventListener: noop,
		navigator: {},
	};
	const doc: Record<string, unknown> = { defaultView: win, visibilityState: "visible" };
	const body = new Node(doc, "app-container-body");
	doc.body = body;
	const popover = new Node(doc, "popover hover-popover", body);
	const embed = new Node(doc, "markdown-embed is-loaded", popover);
	const embedContent = new Node(doc, "markdown-embed-content", embed);
	const pane = new Node(doc, "markdown-source-view cm-s-obsidian mod-cm6", embedContent);
	const dom = new Node(doc, "cm-editor", pane);
	const specs: Spec[] = [];
	const owner = { file: { path: NOTE }, editor: {} };
	// The content box: the pop-up's own width, or the held width once the plugin's held class is on its source view.
	const contentWidth = (): number => (pane.classes.has("handwriting-note-column-held") ? Number.parseFloat(pane.vars.get("--handwriting-note-column-hold") ?? "0") : POPUP_WIDTH);
	const view = {
		dom,
		contentDOM: { get clientWidth() { return Math.round(contentWidth()); }, getBoundingClientRect: () => ({ left: 0, top: 0, width: contentWidth(), height: SECTION.lines * LINE_PX }) },
		scrollDOM: { clientWidth: POPUP_WIDTH, clientHeight: 300, scrollLeft: 0, scrollTop: 0, addEventListener: noop, removeEventListener: noop },
		state: { doc: SECTION, field: (f: unknown) => (f === editorInfoField ? owner : undefined) },
		viewport: { from: 0, to: SECTION.length },
		viewState: { mustMeasureContent: false },
		lineBlockAt: (pos: number) => {
			const n = SECTION.lineAt(pos).number;
			return { top: (n - 1) * LINE_PX, bottom: n * LINE_PX, from: SECTION.line(n).from, to: SECTION.line(n).to, height: LINE_PX };
		},
		defaultCharacterWidth: 8,
		defaultLineHeight: LINE_PX,
		documentTop: 0,
		scaleX: 1,
		scaleY: 1,
		inView: true,
		hasFocus: false,
		requestMeasure: (spec?: Spec) => { if (spec) specs.push(spec); },
	};
	const ov = new InkOverlayPlugin(view as never) as unknown as InkOverlayPlugin & Record<string, unknown>;
	const anchorsNow = () => Object.fromEntries(inlineInk.strokes(NOTE).map((s) => [s.id, s.lineAnchor === undefined ? null : JSON.stringify(s.lineAnchor)]));
	/** CodeMirror's next measure: every read, then every write, of what was asked since the last. */
	const measure = (): number => {
		const run = specs.splice(0);
		const reads = run.map((s) => (s.read ? s.read(view) : undefined));
		run.forEach((s, i) => s.write?.(reads[i], view));
		return run.length;
	};
	/** The overlay's timers in the order set, the clock moved by each one's delay. */
	const fireTimers = (rounds: number): number[] => {
		const fired: number[] = [];
		for (let i = 0; i < rounds && timers.length > 0; i++) {
			const t = timers.shift()!;
			clock += t.ms;
			fired.push(t.ms);
			t.f();
		}
		return fired;
	};
	const premises = (before: Record<string, string | null>): void => {
		expect(ov.container, "premise: the real mount refused the pop-up").toBeNull();
		expect(instances.has(ov), "premise: the refused overlay stays in the overlay set").toBe(true);
		expect((ov as unknown as { filePath(): string | null }).filePath(), "premise: the pop-up's overlay names the whole note").toBe(NOTE);
		expect(inlineInk.columnRefPx(NOTE), "premise: the note's stored column width is loaded").toBe(STORED_WIDTH);
		expect(Object.values(before).every((a) => a === null), "premise: no stroke carries an anchor before").toBe(true);
	};
	return { ov, pane, anchorsNow, measure, fireTimers, premises };
}

describe("a section pop-up the plugin does not own: no stored stroke takes a line anchor from its lines", () => {
	afterEach(() => {
		for (const p of [...instances]) if ((p as unknown as { filePath(): string | null }).filePath?.() === NOTE) instances.delete(p);
		setScrollExpansionEnabled(false);
		inlineInk.handleDelete(NOTE);
		vi.restoreAllMocks();
	});

	it("control: with nothing switched, the pop-up's overlay asks no measure and sets no timer, and no stroke's anchor changes", async () => {
		setScrollExpansionEnabled(true);
		const r = await popupRig();
		const before = r.anchorsNow();
		r.premises(before);
		const measures = r.measure();
		const fired = r.fireTimers(6);
		console.log(`popup control: measures run ${measures}, timers fired ${JSON.stringify(fired)}`);
		expect(r.anchorsNow(), "control, nothing switched: every stored stroke's anchor as before").toEqual(before);
	});

	it("a light/dark, theme or snippet switch with the pop-up open: every stored stroke's anchor as before", async () => {
		setScrollExpansionEnabled(true);
		const r = await popupRig();
		const before = r.anchorsNow();
		r.premises(before);
		columnCssChangeAll();
		const measures = r.measure();
		const fired = r.fireTimers(6);
		const after = r.anchorsNow();
		console.log(`popup css-change: held class on pop-up pane ${r.pane.classes.has("handwriting-note-column-held")}, measures run ${measures}, timers fired ${JSON.stringify(fired)}, anchors after ${JSON.stringify(after)}`);
		expect(after, "after the switch, the pop-up's measure and its timers: every stored stroke's anchor as before").toEqual(before);
	});

	it("Infinite Canvas turned on with the pop-up open: every stored stroke's anchor as before", async () => {
		const r = await popupRig();
		const before = r.anchorsNow();
		r.premises(before);
		expect(scrollExpansionEnabled, "premise: the canvas starts off").toBe(false);
		setScrollExpansionEnabled(true);
		const measures = r.measure();
		const fired = r.fireTimers(6);
		const after = r.anchorsNow();
		console.log(`popup canvas toggle: held class on pop-up pane ${r.pane.classes.has("handwriting-note-column-held")}, measures run ${measures}, timers fired ${JSON.stringify(fired)}, anchors after ${JSON.stringify(after)}`);
		expect(after, "after the toggle, the pop-up's measure and its timers: every stored stroke's anchor as before").toEqual(before);
	});

	it("a line signature the pop-up's overlay reads by any other route: every stored stroke's anchor as before", async () => {
		setScrollExpansionEnabled(true);
		const r = await popupRig();
		const before = r.anchorsNow();
		r.premises(before);
		(r.ov as unknown as { requestLineSignature(): void }).requestLineSignature();
		const measures = r.measure();
		const fired = r.fireTimers(6);
		const after = r.anchorsNow();
		console.log(`popup signature read: measures run ${measures}, timers fired ${JSON.stringify(fired)}, anchors after ${JSON.stringify(after)}`);
		expect(measures, "premise: the signature's measure ran").toBe(1);
		expect(after, "after the signature's measure and the overlay's timers: every stored stroke's anchor as before").toEqual(before);
	});
});
