import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ChangeSet, EditorState } from "@codemirror/state";

const notices = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	const { StateField } = await import("@codemirror/state");
	const editorInfoField = StateField.define<unknown>({ create: () => null, update: (value) => value });
	return { ...actual, editorInfoField, Notice: class { constructor(message: string) { notices.push(message); } } };
});

import { editorInfoField } from "obsidian";
import { blockLayout } from "../blocks/BlockEmbed";
import { blockAt, listBlock } from "../blocks/BlockHits";
import * as session from "../blocks/BlockInkSession";
import { emptyPage, type PageData } from "../model/PageData";
import { setAutoAttach } from "./AutoAttach";
import { mapTarget, NOTE_LINK, targetAt, type AttachmentRecord } from "./InkAttachments";
import * as focus from "./InlineFocus";
import { setPenInk } from "./PenInk";
import { setTipMode } from "./TipMode";
import type { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { record, strokeOf, tapRig, type RigOpts } from "./attachTapRig.test.util";

type ModuleGlob = { glob(pattern: string, options: { eager: true }): Record<string, unknown> };
const load = <T>(all: Record<string, unknown>) => (Object.values(all)[0] ?? null) as T | null;
const links = load<{ lastNoteLink(text: string): string | null }>((import.meta as unknown as ModuleGlob).glob("./NoteLinkTap.ts", { eager: true }));
const mouse = load<{ hearChromeMouse(o: InkOverlayPlugin): () => void }>((import.meta as unknown as ModuleGlob).glob("./ChromeMouse.ts", { eager: true }));

const G1 = ["c1", "c2"], G2 = ["d1", "d2"];
const NOTES = ["Target", "Other", "Folder/My Note.md", "Third"];

const noteWith = (line3: string) => Array.from({ length: 40 }, (_, i) => (i === 2 ? line3 : `line ${i + 1} words`)).join("\n");

function linkRecord(doc: string, line3: string, end = line3.length): AttachmentRecord {
	const from = doc.indexOf(line3);
	return { ...record("g1", G1, "line 3 words"), target: targetAt(doc, from, from + end, "paragraph"), [NOTE_LINK]: 1 };
}

function linkRig(path: string, line3 = "line 3 words [[Target]]", opts: RigOpts & { g1?: (doc: string) => AttachmentRecord } = {}) {
	const text = noteWith(line3);
	const r = tapRig(path, { attachments: [opts.g1?.(text) ?? linkRecord(text, line3), record("g2", G2, "line 10 words")], ...opts });
	const openLinkText = vi.fn();
	const app = {
		workspace: { openLinkText },
		metadataCache: { getFirstLinkpathDest: (link: string) => (NOTES.includes(link) || link === "" ? { path: link } : null) },
	};
	const state = EditorState.create({ doc: text, extensions: [editorInfoField.init(() => ({ app, file: { path }, editor: {} }) as never)] });
	Object.assign((r.overlay as unknown as { view: object }).view, { state });
	r.redraw();
	r.paint("all");
	const icon = (ids: string[]) => {
		const b = r.shownBox(ids);
		return { x: b.x - 9, y: b.y - 9 };
	};
	return { ...r, openLinkText, icon, state };
}

beforeEach(() => {
	notices.splice(0);
	vi.stubGlobal("MouseEvent", class { constructor(readonly type: string) {} });
});
afterEach(() => {
	vi.unstubAllGlobals();
	setAutoAttach(false);
	setTipMode("nib");
	setPenInk(true);
});

describe("a finger tap", () => {
	it("on the icon opens the linked note, and the ink stays unselected", () => {
		const r = linkRig("tap-icon.md"), p = r.icon(G1);
		const answer = r.tapAt(p.x, p.y);
		expect(r.openLinkText.mock.calls, "the note opened, in this pane").toEqual([["Target", "tap-icon.md", false]]);
		expect(answer, "the overlay took the tap: the cursor does not move").toBe(true);
		expect(r.selected(), "no ink selected").toEqual([]);
		expect(r.sent, "nothing written to the note").toEqual([]);
	});

	it("just beside the icon, inside the finger's 8 px, opens it too", () => {
		const r = linkRig("tap-pad.md"), p = r.icon(G1);
		r.tapAt(p.x - 12, p.y);
		expect(r.openLinkText.mock.calls).toEqual([["Target", "tap-pad.md", false]]);
	});

	it("on the icon with other ink selected opens the note and leaves that selection as it is", () => {
		const r = linkRig("tap-other-selected.md"), p = r.icon(G1);
		r.selection.selectExactly(["free"]);
		r.redraw();
		r.tapAt(p.x, p.y);
		expect([r.openLinkText.mock.calls.length, r.selected()], "[opened, selected]").toEqual([1, ["free"]]);
	});

	it("CONTROL: on the ink itself takes the whole group, as today", () => {
		const r = linkRig("tap-ink.md");
		r.tapAt(96, 82);
		expect([r.openLinkText.mock.calls.length, r.selected()], "[opened, selected]").toEqual([0, G1]);
	});

	it("CONTROL: on the icon of ordinary attached ink takes the group, as today", () => {
		const r = linkRig("tap-ordinary.md"), p = r.icon(G2);
		r.tapAt(p.x, p.y);
		expect([r.openLinkText.mock.calls.length, r.selected()], "[opened, selected]").toEqual([0, G2]);
	});
});

describe("which note opens", () => {
	const opened = (path: string, line3: string, g1?: (doc: string) => AttachmentRecord) => {
		const r = linkRig(path, line3, { g1 }), p = r.icon(G1);
		r.tapAt(p.x, p.y);
		return r.openLinkText.mock.calls.map((c) => c[0] as string);
	};

	it("the last link of the line: another link typed before it is not the Link's own", () => {
		expect(opened("which-last.md", "line [[Other]] words [[Target]]")).toEqual(["Target"]);
	});

	it("two inks linked on one line: the first one's icon opens the first one's note", () => {
		const line = "line 3 words [[Target]] [[Other]]", first = "line 3 words [[Target]]";
		const before = noteWith(first), end = before.indexOf(first) + first.length;
		const target = mapTarget(targetAt(before, end - first.length, end, "paragraph"), ChangeSet.of({ from: end, insert: " [[Other]]" }, before.length));
		expect(noteWith(line).slice(target.from, target.to), "premise: the first ink's own words end at its own link").toBe(first);
		expect(opened("which-two.md", line, () => ({ ...linkRecord(before, first), target }))).toEqual(["Target"]);
	});

	it("the text of now is the truth: after a rename the new name opens", () => {
		expect(opened("which-renamed.md", "line 3 words [[Third]]", (doc) => {
			const a = linkRecord(doc, "line 3 words [[Third]]");
			return { ...a, target: { ...a.target, text: "line 3 words [[Target]]" } };
		})).toEqual(["Third"]);
	});

	it("a heading, a block and an alias: the words Obsidian opens a link with", () => {
		expect(opened("which-heading.md", "line 3 words [[Target#A heading|shown]]")).toEqual(["Target#A heading"]);
		expect(opened("which-block.md", "line 3 words [[Target#^abc123]]")).toEqual(["Target#^abc123"]);
	});

	it("a link in a table cell, its bar written with a backslash, opens its note", () => {
		expect(opened("which-table.md", "| words [[Target\\|shown]] | more |")).toEqual(["Target"]);
		expect(opened("which-table-heading.md", "| words [[Target#A heading\\|shown]] | more |")).toEqual(["Target#A heading"]);
	});

	it("a record tied to a link alone opens that link, not the line's last", () => {
		expect(opened("which-range.md", "see [[Target]] and [[Other]]", (doc) => {
			const from = doc.indexOf("[[Target]]");
			return { ...record("g1", G1, "line 3 words"), target: targetAt(doc, from, from + "[[Target]]".length, "range") };
		})).toEqual(["Target"]);
	});

	it("a link put back by hand after the ink's own words is found on the line", () => {
		expect(opened("which-retyped.md", "line 3 words [[Third]]", (doc) => linkRecord(doc, "line 3 words [[Third]]", 12))).toEqual(["Third"]);
	});

	it.each([
		["words [[A]]", "A"],
		["words [[A|b]] and ![[C.png]]", "A"],
		["| [[Note\\|word]] | cell |", "Note"],
		["words [A](Folder/My%20Note.md)", "Folder/My Note.md"],
		["words [A](<Folder/My Note.md>)", "Folder/My Note.md"],
		["words [A](Plan%20(old).md#Head%20line \"title\")", "Plan (old).md#Head line"],
		["[[A]] then [site](https://example.org/x)", "A"],
		["[[A]] then [mail](mailto:a@b.c) and ![pic](B.png)", "A"],
		["[A](100%.md)", "100%.md"],
		["[Plan [old]](Plan%20[old].md)", "Plan [old].md"],
		["see [Other](Other.md) [Plan [old]](Plan%20[old].md)", "Plan [old].md"],
		["[a [b](B.md)", "B.md"],
		["no link, only [brackets] and (these)", null],
		["", null],
	])("lastNoteLink(%j) is %j", (text, want) => {
		expect(links, "the module exists").not.toBeNull();
		expect(links!.lastNoteLink(text)).toBe(want);
	});
});

describe("nothing to open", () => {
	it("the linked note is gone: a notice says so, no note is made and no ink is taken", () => {
		const r = linkRig("gone-note.md", "line 3 words [[Deleted]]"), p = r.icon(G1);
		const answer = r.tapAt(p.x, p.y);
		expect([r.openLinkText.mock.calls.length, notices, r.selected(), answer === true], "[opened, notices, selected, taken]").toEqual([0, ["Handwriting: the linked note is gone"], [], true]);
	});

	it("CONTROL: no link left in the line: the tap takes the ink, as today", () => {
		const r = linkRig("gone-link.md", "line 3 words and no link"), p = r.icon(G1);
		r.tapAt(p.x, p.y);
		expect([r.openLinkText.mock.calls.length, notices, r.selected()], "[opened, notices, selected]").toEqual([0, [], G1]);
	});
});

describe("automatic attach on", () => {
	const iconsIn = (ops: string[]): string[] => {
		const out: string[] = [];
		let at = "";
		for (const op of ops) {
			if (op.startsWith("translate ")) at = op.slice(10);
			else if (op.startsWith("arc ") && op.split(",")[2] === "2.44" && out[out.length - 1] !== at) out.push(at);
		}
		return out;
	};

	it("the icon of a note link hides with the others and a tap there opens nothing; the lasso on, it shows and a tap opens the note", () => {
		const r = linkRig("auto-attach.md"), p = r.icon(G1), both = [G1, G2].map((ids) => r.shownBox(ids)).map((b) => `${b.x},${b.y}`);
		setAutoAttach(true);
		r.redraw();
		expect(iconsIn(r.paint("all")), "no icon while writing").toEqual([]);
		r.tapAt(p.x, p.y);
		expect(r.openLinkText.mock.calls, "hidden, it opens nothing").toEqual([]);
		r.selection.clear();
		setTipMode("lasso");
		r.redraw();
		expect(iconsIn(r.paint("all")), "both icons with the lasso on").toEqual(both);
		r.tapAt(p.x, p.y);
		expect(r.openLinkText.mock.calls).toEqual([["Target", "auto-attach.md", false]]);
	});
});

describe("the lasso on: a pen or an armed mouse", () => {
	type Lasso = { lassoDown(s: object, input: string): void; lassoMove(s: object[]): void; lassoUp(cancelled?: boolean, ev?: object): void };
	const sample = (x: number, y: number) => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
	const lift = { type: "pointerup", button: 0, ctrlKey: false, metaKey: false };
	const lassoOn = (r: ReturnType<typeof linkRig>) => {
		setTipMode("lasso");
		return r.overlay as unknown as Lasso;
	};

	it("a tap on the icon opens the note and selects nothing", () => {
		const r = linkRig("lasso-tap.md"), p = r.icon(G1), o = lassoOn(r);
		o.lassoDown(sample(p.x, p.y), "pen");
		o.lassoMove([sample(p.x + 2, p.y + 1)]);
		o.lassoUp(false, lift);
		expect([r.openLinkText.mock.calls, r.selected()], "[opened, selected]").toEqual([[["Target", "lasso-tap.md", false]], []]);
	});

	it("with Ctrl held it opens in a new tab", () => {
		const r = linkRig("lasso-ctrl.md"), p = r.icon(G1), o = lassoOn(r);
		o.lassoDown(sample(p.x, p.y), "mouse");
		o.lassoUp(false, { ...lift, ctrlKey: true });
		expect(r.openLinkText.mock.calls).toEqual([["Target", "lasso-ctrl.md", "tab"]]);
	});

	it("a loop that starts on the icon takes the ink and opens nothing", () => {
		const r = linkRig("lasso-loop.md"), p = r.icon(G1), b = r.shownBox(G1), o = lassoOn(r);
		o.lassoDown(sample(p.x, p.y), "pen");
		o.lassoMove([sample(b.x + b.width + 20, p.y), sample(b.x + b.width + 20, b.y + b.height + 20), sample(p.x, b.y + b.height + 20)]);
		o.lassoUp(false, lift);
		expect([r.openLinkText.mock.calls.length, r.selected()], "[opened, selected]").toEqual([0, G1]);
	});

	it("a contact taken away opens nothing", () => {
		const r = linkRig("lasso-cancel.md"), p = r.icon(G1), o = lassoOn(r);
		o.lassoDown(sample(p.x, p.y), "pen");
		o.lassoUp(true);
		expect(r.openLinkText.mock.calls).toEqual([]);
	});

	describe("the ink stands right under a handwriting block, so its icon lies over the block's lower edge", () => {
		function underBlock(path: string) {
			const r = linkRig(path), p = r.icon(G1), pageId = `${path}.block1`;
			const layout = blockLayout({ width: 300, height: 72 }, 600, 24, 2)!;
			const left = p.x - 20, top = p.y + 3 - layout.cssHeight;
			const page: PageData = { ...emptyPage(pageId), surface: "block", blockBox: { width: 300, height: 72 }, strokes: [strokeOf("in-block", [{ x: 60, y: 20 }, { x: 90, y: 30 }])] };
			const wrap = { isConnected: true, getBoundingClientRect: () => ({ left, top, right: left + layout.cssWidth, bottom: top + layout.cssHeight }) } as unknown as HTMLElement;
			const view = (r.overlay as unknown as { view: Parameters<typeof listBlock>[0] }).view;
			session.bindBlockPermission(() => true);
			onTestFinished(listBlock(view, { wrap, pageId, layout: () => layout, pen: { page: () => page, fontZoom: () => 2, dpr: () => 1, wet: () => null } }));
			const focused = vi.spyOn(focus, "focusClaimedPenEditor").mockImplementation(() => {});
			onTestFinished(() => focused.mockRestore());
			const noop = () => {};
			Object.assign(r.overlay, {
				mode: "ink", canvasMode: true, viewportGeneration: 0, frame: { begin: noop, end: noop, cancel: noop }, clearSnapPreview: noop, concealPenCursor: noop,
				syncCamera: noop, recordPenDownState: noop, hideLassoCursor: noop, updateExtent: noop, retryCanvasOffReset: noop, releaseHeldFontRef: noop,
				replayDeferredResize: noop, resumeStrandedPan: noop,
			});
			lassoOn(r);
			const contact = ([first, ...rest]: Array<[number, number]>, end = "pointerup") => {
				const o = r.overlay, [x, y] = first!;
				o.penDown(sample(x, y), { pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: x, clientY: y } as PointerEvent);
				for (const [mx, my] of rest) o.penRaw([sample(mx, my)], { shiftKey: false } as PointerEvent);
				o.penUp({ ...lift, type: end, pointerType: "pen", pointerId: 7, buttons: 0 } as PointerEvent);
			};
			expect(blockAt(view, p.x, p.y)?.pageId, "premise: the block is under the icon").toBe(pageId);
			const round = (dx: number): Array<[number, number]> => [[p.x + dx, p.y], [p.x + 20, top + 10], [left + 260, top + 10], [left + 260, p.y], [p.x + dx + 2, p.y]];
			const got = () => [r.openLinkText.mock.calls.length, r.selected()];
			return { ...r, p, contact, round, got };
		}

		it("a pen tap on the icon opens the note and selects nothing", () => {
			const { contact, p, openLinkText, selected } = underBlock("lasso-block-tap.md");
			contact([[p.x, p.y], [p.x + 2, p.y + 1]]);
			expect([openLinkText.mock.calls, selected()], "[opened, selected]").toEqual([[["Target", "lasso-block-tap.md", false]], []]);
		});

		it("a pen tap on the icon leaves the block's ink selected, as it was", () => {
			const { contact, p, round, got } = underBlock("lasso-block-kept.md");
			contact(round(20));
			expect(got(), "premise: the loop beside the icon took the block's ink").toEqual([0, ["in-block"]]);
			contact([[p.x, p.y], [p.x + 2, p.y + 1]]);
			expect(got(), "[opened, selected]").toEqual([1, ["in-block"]]);
		});

		it.each([["on", 0], ["beside", 20]])("a loop that starts %s the icon takes the block's ink and opens nothing", (_where, dx) => {
			const { contact, round, got } = underBlock(`lasso-block-loop${dx}.md`);
			contact(round(dx));
			expect(got(), "[opened, selected]").toEqual([0, ["in-block"]]);
		});

		it("12 px along from the icon is no tap", () => {
			const { contact, p, got } = underBlock("lasso-block-drag.md");
			contact([[p.x, p.y], [p.x + 6, p.y], [p.x + 12, p.y]]);
			expect(got(), "[opened, selected]").toEqual([0, []]);
		});

		it("a tap the system takes away opens nothing", () => {
			const { contact, p, got } = underBlock("lasso-block-cancel.md");
			contact([[p.x, p.y], [p.x + 2, p.y + 1]], "pointercancel");
			expect(got(), "[opened, selected]").toEqual([0, []]);
		});

		it("a loop from the icon in a block that takes none just now opens nothing", () => {
			const { contact, round, got } = underBlock("lasso-block-closed.md");
			const closed = vi.spyOn(session, "blockPenClosed").mockReturnValue(true);
			onTestFinished(() => closed.mockRestore());
			contact(round(0));
			expect(closed, "premise: the block was asked").toHaveBeenCalled();
			expect(got(), "[opened, selected]").toEqual([0, []]);
		});
	});
});

describe("the mouse, and a pen that does not draw", () => {
	type Press = { x: number; y: number; type?: string; button?: number; ctrlKey?: boolean; onScroller?: number };
	function heard(path: string, draws = false, line3?: string) {
		const r = linkRig(path, line3), listeners = new Map<string, ((e: unknown) => void)[]>();
		const o = r.overlay as unknown as InkOverlayPlugin;
		const scroller = {
			clientWidth: 800, clientHeight: 600, clientLeft: 0,
			addEventListener: (type: string, h: (e: unknown) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), h]),
			removeEventListener: (type: string, h: (e: unknown) => void) => void listeners.set(type, (listeners.get(type) ?? []).filter((x) => x !== h)),
		};
		Object.defineProperty(o.view, "scrollDOM", { configurable: true, value: scroller });
		Object.assign(o, {
			container: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), contains: () => false },
			router: { mouseMayStartOrHover: () => draws }, inkInputPanX: () => 0, inkInputPanY: () => 0,
		});
		const window: string[] = [];
		Object.assign(o.view, { hasFocus: true, dom: { dispatchEvent: (e: Event) => void window.push(e.type) } });
		const off = mouse?.hearChromeMouse(o);
		const fire = (event: string, at: Press): string => {
			let prevented = false, stopped = false;
			const e = { type: event, clientX: at.x, clientY: at.y, button: at.button ?? 0, ctrlKey: at.ctrlKey ?? false, metaKey: false, pointerType: at.type ?? "mouse",
				target: at.onScroller === undefined ? {} : scroller, offsetX: at.onScroller ?? 0, offsetY: 0,
				preventDefault: () => void (prevented = true), stopPropagation: () => void (stopped = true) };
			for (const h of listeners.get(event) ?? []) h(e);
			return prevented && stopped ? "kept" : stopped ? "stopped" : prevented ? "prevented" : "free";
		};
		const click = (from: Press, to: Press = from) => [fire("pointerdown", from), fire("mousedown", from), fire(from.button ? "auxclick" : "click", { ...from, x: to.x, y: to.y })];
		return { ...r, fire, click, off, window, scroller, listening: () => [...listeners.values()].flat().length };
	}

	it("a click on the icon opens the note; what is under the icon hears neither press nor click, and the window hears the press", () => {
		const r = heard("mouse-click.md");
		expect(r.click(r.icon(G1)), "[pointerdown, mousedown, click]").toEqual(["stopped", "kept", "kept"]);
		expect(r.window, "sent on from above the scroller").toEqual(["mousedown"]);
		expect([r.openLinkText.mock.calls, r.selected()], "[opened, selected]").toEqual([[["Target", "mouse-click.md", false]], []]);
	});

	it("on an icon over a picture the click opens the note, and the picture is not picked", () => {
		const r = heard("mouse-picture.md"), p = r.icon(G1);
		inlineInk.record("mouse-picture.md").images = [{ id: "pic", x: p.x - 50, y: p.y - 50, width: 100, height: 100, z: 0 }];
		r.click(p);
		expect([r.openLinkText.mock.calls.length, [...r.selection.imageIds]], "[opened, pictures picked]").toEqual([1, []]);
		r.click({ x: p.x - 30, y: p.y });
		expect([...r.selection.imageIds], "beside the icon the picture is picked").toEqual(["pic"]);
	});

	it("a middle click and a Ctrl click open it in a new tab", () => {
		const r = heard("mouse-tab.md"), p = r.icon(G1);
		r.click({ ...p, button: 1 });
		r.click({ ...p, ctrlKey: true });
		expect(r.openLinkText.mock.calls).toEqual([["Target", "mouse-tab.md", "tab"], ["Target", "mouse-tab.md", "tab"]]);
	});

	it("where the mouse draws, a press on the icon is the drawing's; a middle click, which never draws, still opens", () => {
		const r = heard("mouse-draws.md", true), p = r.icon(G1);
		expect(r.click(p), "left button").toEqual(["free", "free", "free"]);
		expect(r.openLinkText.mock.calls).toEqual([]);
		r.click({ ...p, button: 1 });
		expect(r.openLinkText.mock.calls).toEqual([["Target", "mouse-draws.md", "tab"]]);
	});

	it("a pen with Pen on draws; with Pen off it is a plain pointer and opens", () => {
		const r = heard("pen-click.md"), p = { ...r.icon(G1), type: "pen" };
		expect(r.click(p), "Pen on").toEqual(["free", "free", "free"]);
		expect(r.openLinkText.mock.calls).toEqual([]);
		setPenInk(false);
		r.click(p);
		expect(r.openLinkText.mock.calls, "Pen off").toEqual([["Target", "pen-click.md", false]]);
	});

	it("a finger's own press and click are left to the finger's tap", () => {
		const r = heard("touch-click.md");
		expect(r.click({ ...r.icon(G1), type: "touch" })).toEqual(["free", "free", "free"]);
		expect(r.openLinkText.mock.calls).toEqual([]);
	});

	it("words selected with a drag that ends on the icon open nothing; nor does a press on the icon lifted elsewhere", () => {
		const r = heard("mouse-drag.md"), p = r.icon(G1), away = { x: 400, y: 300 };
		expect(r.click(away, p), "from the text onto the icon").toEqual(["free", "free", "free"]);
		r.click(p, away);
		expect(r.openLinkText.mock.calls).toEqual([]);
	});

	it.each(["on the text", "outside the pane"])("after a press on the icon lifted %s the next click on the text is the text's", (where) => {
		const r = heard(`mouse-lift-${where.length}.md`), p = r.icon(G1), text = { x: 400, y: 300 };
		if (where === "on the text") r.click(p, text);
		else for (const event of ["pointerdown", "mousedown"]) r.fire(event, p);
		expect(r.click(text)).toEqual(["free", "free", "free"]);
		expect(r.openLinkText.mock.calls).toEqual([]);
		r.click(p);
		expect(r.openLinkText.mock.calls.length, "the icon still opens").toBe(1);
	});

	it("a press anywhere else is not touched: beside the icon, on the ink, on an ordinary group's icon, with the right button", () => {
		const r = heard("mouse-else.md"), p = r.icon(G1);
		const got = [{ x: p.x - 8, y: p.y }, { x: 96, y: 82 }, r.icon(G2), { x: 500, y: 300 }, { ...p, button: 2 }].map((at) => r.click(at));
		expect(got).toEqual(Array.from({ length: 5 }, () => ["free", "free", "free"]));
		expect([r.openLinkText.mock.calls.length, r.selected()], "[opened, selected]").toEqual([0, []]);
	});

	it.each([["right", 0, 805], ["left", 15, 7]])("a press on the scrollbar, on the %s, is the bar's, also where an icon lies under it", (side, clientLeft, onScroller) => {
		const r = heard(`mouse-bar-${side}.md`), p = r.icon(G1);
		r.scroller.clientLeft = clientLeft;
		expect(r.click({ ...p, onScroller })).toEqual(["free", "free", "free"]);
		expect(r.openLinkText.mock.calls).toEqual([]);
		r.click({ ...p, onScroller: 40 });
		expect(r.openLinkText.mock.calls.length, "beside the bar the icon opens").toBe(1);
	});

	it("an icon that automatic attach hides is not there: the press goes to the text", () => {
		const r = heard("mouse-hidden.md");
		setAutoAttach(true);
		r.redraw();
		r.paint("all");
		expect(r.click(r.icon(G1))).toEqual(["free", "free", "free"]);
		expect(r.openLinkText.mock.calls).toEqual([]);
	});

	it("no link left in the line: the press goes to the text, as today", () => {
		const r = heard("mouse-no-link.md", false, "line 3 words and no link");
		expect(r.click(r.icon(G1))).toEqual(["free", "free", "free"]);
	});

	it("the listener goes with the overlay", () => {
		const r = heard("mouse-off.md");
		expect(r.listening(), "premise: it listens").toBeGreaterThan(0);
		r.off!();
		expect(r.listening()).toBe(0);
	});
});
