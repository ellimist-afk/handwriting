/**
 * Tracked cell CANVAS-CARD-MOUNT-01 (1.5.5): a Canvas file card's editor never owns the notes ink surface.
 *
 * Obsidian 1.15.1 makes a file card's embed editable with useIframe: the edit mode detaches the editor's
 * `.markdown-source-view`, adds `mod-inside-iframe` and moves it into the iframe body. The owner names the card's
 * note, but `closest(".markdown-embed")` cannot cross the frame. The card's DOM and owner are modelled (same tree as
 * R5-L-hosts-2's text card, owner with a file); the gate and the constructor's mount() are the real code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { editorInfoField } from "obsidian";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

/** What the real mount() handed the router. */
const captured = vi.hoisted(() => ({ scrollEl: null as unknown, built: 0 }));

vi.mock("../inline/InlinePenRouter", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../inline/InlinePenRouter")>();
	class CapturingRouter {
		isStroking = false;
		constructor(scrollEl: unknown) {
			captured.scrollEl = scrollEl;
			captured.built++;
		}
		dispose(): void {}
		refreshRect(): void {}
		setCanvasMomentumDisabled(): void {}
		cameraTransformChanged(): void {}
		predictedSamples(): unknown[] {
			return [];
		}
	}
	return { ...actual, InlinePenRouter: CapturingRouter };
});

import { InkOverlayPlugin, releaseTipModes } from "../inline/InkOverlay";
import { penInkEnabled, resetPenInkForTest } from "../inline/PenInk";

const CARD_NOTE = "Cards/card note.md";
const CARD_TEXT = "# Card note\nFirst line of the card note.";
const LINE_PX = 20;

const noop = (): void => undefined;

/** The file card's embed: editable, useIframe, and its file is the card's note. */
const fileCardOwner = { file: { path: CARD_NOTE }, editor: {}, editable: true, useIframe: true };

function fileCardState(): { doc: EditorState["doc"]; field(f: unknown, req?: boolean): unknown } {
	const real = EditorState.create({ doc: CARD_TEXT });
	return {
		doc: real.doc,
		field: (f: unknown) => (f === editorInfoField ? fileCardOwner : undefined),
	};
}

/** A small element tree with a REAL ancestor walk, so the gate decides for itself (copied from R5-L-hosts-2). */
class Node {
	readonly classes: Set<string>;
	readonly children: Node[] = [];
	readonly style = { removeProperty: noop };
	offsetWidth = 400;
	offsetHeight = 2 * LINE_PX;
	clientWidth = 400;
	clientHeight = 2 * LINE_PX;
	width = 0;
	height = 0;
	readonly classList = { add: noop, remove: noop, toggle: noop, contains: () => false };
	constructor(
		readonly ownerDocument: Record<string, unknown>,
		cls: string,
		readonly parentElement: Node | null = null
	) {
		this.classes = new Set(cls.split(/\s+/).filter(Boolean));
		parentElement?.children.push(this);
	}
	private matches(sel: string): boolean {
		if (!sel.startsWith(".")) throw new Error(`Node: unsupported selector ${sel}`);
		return sel
			.slice(1)
			.split(".")
			.every((c) => this.classes.has(c));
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
	querySelectorAll(): Node[] {
		return [];
	}
	createDiv(opts?: { cls?: string } | string): Node {
		const cls = typeof opts === "string" ? opts : (opts?.cls ?? "");
		return new Node(this.ownerDocument, `probe-child ${cls}`, this);
	}
	createEl(_tag: string, opts?: { cls?: string }): Node {
		return this.createDiv(opts);
	}
	get firstElementChild(): Node | null {
		return this.children[0] ?? null;
	}
	appendChild(child: Node): Node {
		this.children.push(child);
		return child;
	}
	insertBefore(child: Node): Node {
		return this.appendChild(child);
	}
	remove = noop;
	setCssStyles = noop;
	setAttribute = noop;
	addEventListener = noop;
	removeEventListener = noop;
	getContext(): unknown {
		return new Proxy({} as Record<string, unknown>, {
			get: (t, k: string) => (k in t ? t[k] : () => undefined),
			set: (t, k: string, v) => {
				t[k] = v;
				return true;
			},
		});
	}
	getBoundingClientRect(): DOMRect {
		return { left: 0, top: 0, width: 400, height: 2 * LINE_PX, right: 400, bottom: 2 * LINE_PX } as DOMRect;
	}
}

function win(): Record<string, unknown> {
	return {
		setTimeout: () => 1,
		clearTimeout: noop,
		getComputedStyle: () => ({ position: "relative", fontSize: "16px" }),
		cancelAnimationFrame: noop,
		requestAnimationFrame: () => 1,
		devicePixelRatio: 1,
		matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
		addEventListener: noop,
		removeEventListener: noop,
		navigator: {},
	};
}

/**
 * The Canvas file card editor in edit mode: the iframe's body holds the editorEl (`markdown-source-view cm-s-obsidian
 * mod-cm6 mod-inside-iframe`), whose child is the CodeMirror view. attached=false: detached, before reparent.
 */
function fileCardEditor(attached: boolean): { dom: Node; scroller: Node } {
	const doc: Record<string, unknown> = { defaultView: win() };
	const body = new Node(doc, "");
	doc.body = body;
	const editorEl = new Node(doc, "markdown-source-view cm-s-obsidian mod-cm6 mod-inside-iframe", attached ? body : null);
	const dom = new Node(doc, "cm-editor", editorEl);
	const scroller = new Node(doc, "cm-scroller", dom);
	return { dom, scroller };
}

/** An ordinary note editor in a workspace leaf; `bodyCls` names the window's body (a pop-out's carries is-popout-window). */
function noteEditor(bodyCls = "app-container-body"): { dom: Node; scroller: Node; win: unknown } {
	const doc: Record<string, unknown> = { defaultView: win() };
	const body = new Node(doc, bodyCls);
	doc.body = body;
	const leaf = new Node(doc, "workspace-leaf-content", body);
	const source = new Node(doc, "markdown-source-view cm-s-obsidian mod-cm6", leaf);
	const dom = new Node(doc, "cm-editor", source);
	const scroller = new Node(doc, "cm-scroller", dom);
	return { dom, scroller, win: doc.defaultView };
}

interface Proto {
	ownsMarkdownEditorRoot(this: unknown): boolean;
	filePath(this: unknown): string | null;
}
const proto = InkOverlayPlugin.prototype as unknown as Proto;

interface Built {
	container: unknown;
	winRef: unknown;
}

function viewOf(dom: Node, scroller: Node): Record<string, unknown> {
	return { state: fileCardState(), dom, scrollDOM: scroller, contentDOM: scroller, scaleX: 1, scaleY: 1, documentTop: 0 };
}

describe("CANVAS-CARD-MOUNT-01: a Canvas file card's editor does not own the notes ink surface", () => {
	beforeEach(() => {
		releaseTipModes();
		captured.scrollEl = null;
		captured.built = 0;
		// Obsidian's global DOM helper; the document anchor builds its wrapper with it during mount().
		vi.stubGlobal("createDiv", (opts?: { cls?: string }) => new Node({ defaultView: win() }, opts?.cls ?? ""));
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		releaseTipModes();
		resetPenInkForTest();
	});

	for (const [label, attached] of [["(a) inside the iframe", true], ["(b) detached, before reparent", false]] as const) {
		it(`${label}: no overlay and no router on a Canvas file card's editor`, () => {
			const { dom, scroller } = fileCardEditor(attached);
			const view = viewOf(dom, scroller);

			// Preconditions: the owner is defined and HAS a file; pen ink at its default (on).
			expect(proto.filePath.call({ view }), "precondition: real filePath() names the card's note").toBe(CARD_NOTE);
			expect(penInkEnabled(), "precondition: pen ink default on").toBe(true);

			const gate = proto.ownsMarkdownEditorRoot.call({ view });
			const overlay = new InkOverlayPlugin(view as never) as unknown as Built;
			console.log(`CELL ${label}: gate=${gate} built=${captured.built} container=${overlay.container !== null}`);
			expect(gate, "gate took a Canvas file card's editor").toBe(false);
			expect(captured.built, "router built on a Canvas file card's editor").toBe(0);
			expect(overlay.container, "overlay mounted on a Canvas file card's editor").toBeNull();
		});
	}

	for (const [label, bodyCls] of [["(c) control, main window", "app-container-body"], ["(d) pop-out window", "is-popout-window"]] as const) {
		it(`${label}: a note editor passes the gate and mount() builds its overlay and router`, () => {
			const ed = noteEditor(bodyCls);
			const view = viewOf(ed.dom, ed.scroller);
			const gate = proto.ownsMarkdownEditorRoot.call({ view });
			const overlay = new InkOverlayPlugin(view as never) as unknown as Built;
			console.log(`CELL ${label}: gate=${gate} built=${captured.built} container=${overlay.container !== null}`);
			expect(gate).toBe(true);
			expect(captured.built).toBe(1);
			expect(captured.scrollEl).toBe(ed.scroller);
			expect(overlay.container).not.toBeNull();
			expect(overlay.winRef, "the overlay runs on its editor's own window").toBe(ed.win);
		});
	}
});
