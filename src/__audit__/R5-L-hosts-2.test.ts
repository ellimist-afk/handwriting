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

const captured = vi.hoisted(() => ({
	scrollEl: null as unknown,
	built: 0,
	cb: null as null | { penOff?: () => boolean },
}));

vi.mock("../inline/InlinePenRouter", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../inline/InlinePenRouter")>();
	class CapturingRouter {
		isStroking = false;
		constructor(scrollEl: unknown, _container: unknown, cb: { penOff?: () => boolean }) {
			captured.scrollEl = scrollEl;
			captured.cb = cb;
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

import { InkOverlayPlugin, inlineInk, releaseTipModes } from "../inline/InkOverlay";
import { penInkEnabled, setPenInk, resetPenInkForTest } from "../inline/PenInk";
import type { PenSample } from "../input/PointerRouter";

const CARD_TEXT = "A canvas text card.\nSecond line of the card.";
const LINE_PX = 20;

const noop = (): void => undefined;

const cardOwner = { file: null, editor: {}, editable: true, useIframe: true };

function cardState(): { doc: EditorState["doc"]; field(f: unknown, req?: boolean): unknown } {
	const real = EditorState.create({ doc: CARD_TEXT });
	return {
		doc: real.doc,
		field: (f: unknown) => (f === editorInfoField ? cardOwner : undefined),
	};
}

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
		return fakeRect(0, 0, 400, 2 * LINE_PX);
	}
}

function fakeRect(left: number, top: number, width: number, height: number): DOMRect {
	return { left, top, width, height, right: left + width, bottom: top + height } as DOMRect;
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

function cardEditor(attached: boolean): { dom: Node; scroller: Node; doc: Record<string, unknown> } {
	const doc: Record<string, unknown> = { defaultView: win() };
	const body = new Node(doc, "");
	doc.body = body;
	const editorEl = new Node(
		doc,
		"markdown-source-view cm-s-obsidian mod-cm6 mod-inside-iframe",
		attached ? body : null
	);
	const dom = new Node(doc, "cm-editor", editorEl);
	const scroller = new Node(doc, "cm-scroller", dom);
	return { dom, scroller, doc };
}

function tableCellEditor(): Node {
	const doc: Record<string, unknown> = { defaultView: win() };
	const source = new Node(doc, "markdown-source-view mod-cm6");
	const outer = new Node(doc, "cm-editor", source);
	const widget = new Node(doc, "cm-embed-block cm-table-widget", outer);
	const cellWrap = new Node(doc, "table-cell-wrapper", widget);
	return new Node(doc, "cm-editor", cellWrap);
}

interface Proto {
	ownsMarkdownEditorRoot(this: unknown): boolean;
	filePath(this: unknown): string | null;
	penDown(this: unknown, s: PenSample, ev: PointerEvent): void;
	penRaw(this: unknown, s: PenSample[], ev: PointerEvent): void;
	penUp(this: unknown, ev?: PointerEvent): void;
}
const proto = InkOverlayPlugin.prototype as unknown as Proto;

function sample(x: number, y: number, t = 0): PenSample {
	return { x, y, pressure: 0.5, timestamp: t, tiltX: 0, tiltY: 0 };
}

function contact(x: number, y: number): PointerEvent {
	return {
		clientX: x,
		clientY: y,
		buttons: 1,
		button: 0,
		pointerType: "pen",
		pointerId: 7,
		timeStamp: 0,
	} as unknown as PointerEvent;
}

function paintStub(log: string[], answers: Record<string, unknown> = {}): Record<string, unknown> {
	const store: Record<string, unknown> = { ...answers };
	return new Proxy(store, {
		get: (t, k: string) => {
			if (k in t) {
				const v = t[k];
				return typeof v === "function"
					? (...a: unknown[]) => {
							log.push(k);
							return (v as (...x: unknown[]) => unknown)(...a);
						}
					: v;
			}
			return () => {
				log.push(k);
				return undefined;
			};
		},
		set: (t, k: string, v) => {
			t[k] = v;
			return true;
		},
	});
}

function cardOverlay(): { overlay: Record<string, unknown>; view: Record<string, unknown> } {
	const view: Record<string, unknown> = {
		dom: {
			parentElement: { setCssStyles: noop },
			ownerDocument: { defaultView: win() },
			style: { removeProperty: noop },
			setCssStyles: noop,
		},
		hasFocus: true,
		focus: noop,
		dispatch: noop,
		documentTop: 0,
		scaleX: 1,
		scaleY: 1,
		contentDOM: {
			getBoundingClientRect: () => fakeRect(0, 0, 400, 2 * LINE_PX),
			querySelector: () => null,
			querySelectorAll: () => [],
			children: [],
			firstElementChild: null,
		},
		scrollDOM: {
			addEventListener: noop,
			removeEventListener: noop,
			classList: { add: noop, remove: noop },
			setCssStyles: noop,
			style: { removeProperty: noop },
			scrollLeft: 0,
			scrollTop: 0,
			scrollWidth: 400,
			scrollHeight: 2 * LINE_PX,
			clientWidth: 400,
			clientHeight: 2 * LINE_PX,
		},
		state: { field: () => undefined },
	};
	const overlay = new InkOverlayPlugin(view as never) as unknown as Record<string, unknown>;
	view.state = cardState();
	overlay.container = {
		getBoundingClientRect: () => fakeRect(0, 0, 400, 2 * LINE_PX),
		offsetWidth: 400,
		offsetHeight: 2 * LINE_PX,
		isConnected: true,
		find: () => null,
		remove: noop,
	};
	overlay.eraserEl = { setAttribute: noop, setCssStyles: noop };
	overlay.penCursorEl = null;
	return { overlay, view };
}

describe("R5-L-hosts-2: a Canvas text card editor (owner with no file) takes the pen and drops every stroke", () => {
	beforeEach(() => {
		releaseTipModes();
		captured.scrollEl = null;
		captured.built = 0;
		captured.cb = null;
	});
	afterEach(() => {
		releaseTipModes();
		resetPenInkForTest();
	});

	for (const attached of [false, true]) {
		it(`an editor whose owner has no file must not claim the pen (${attached ? "inside the iframe" : "detached, before reparent"})`, () => {
			const { dom, scroller } = cardEditor(attached);
			const view = { state: cardState(), dom, scrollDOM: scroller, contentDOM: scroller, scaleX: 1, scaleY: 1, documentTop: 0 };

			expect(view.state.field(editorInfoField)).toBe(cardOwner);
			expect(proto.filePath.call({ view }), "precondition: real filePath() is null for the card").toBeNull();
			expect(penInkEnabled(), "precondition: pen ink default on").toBe(true);

			new InkOverlayPlugin(view as never);
			expect(
				captured.built,
				`overlay mounted on a file-less card editor: router built on ${captured.scrollEl === scroller ? "the card's scroller" : "?"}`
			).toBe(0);
		});
	}

});
