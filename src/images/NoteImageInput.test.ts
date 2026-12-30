import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { deleteGroupBackward, history, undo } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { editorInfoField } from "obsidian";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const strips = vi.hoisted(() => ({ built: [] as Array<{ setEditorFocus(focused: boolean): void }> }));
vi.mock("../inline/MobileTools", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class MobileTools {
		constructor(_host: unknown, opts: { setEditorFocus(focused: boolean): void }) {
			strips.built.push(opts);
		}
		setCorner(): void {}
		refresh(): void {}
		setInking(): void {}
		closeInkSliders(): void {}
		setCollapsed(): void {}
		destroy(): void {}
	}
	return { ...actual, MobileTools };
});

import { InkOverlayPlugin, inlineEditorHandlers, instances } from "../inline/InkOverlay";
import { InlinePenRouter } from "../inline/InlinePenRouter";
import { mountOverlay, type MountedOverlay } from "../inline/mountRig.test.util";
import { setMouseInk } from "../inline/MouseInk";
import { resetPenInkForTest, setPenInk } from "../inline/PenInk";
import { resetPenOnlyForTest, setPenOnly } from "../inline/PenOnlyTouch";
import { resetPenToolsForTest, setPenToolsMode } from "../inline/PenToolsMode";
import { fakeEl, installFakeWindow, penEvent } from "../../test/routerHarness";
import { carriesImage, headKeyTurnsTyping, keyTurnsTyping, NOTE_INPUT_ATTR, noteInput, typingEverywhere } from "./NoteImageInput";

const SAMPLE = { x: 40, y: 40, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };

type Overlay = Record<string, unknown> & {
	router: { cb: { onPenDown(s: unknown, ev: unknown): void; onViewportInput?(): void } } | null;
	selection: { selectExactly(ids: string[]): void; isEmpty: boolean };
	container: unknown;
};

type Mods = { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean };

function keyEvent(key: string, mods: Mods = {}) {
	let prevented = false;
	const ev = {
		type: "keydown", key, code: "", repeat: false, isComposing: false,
		ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods,
		get defaultPrevented() { return prevented; },
		preventDefault: () => { prevented = true; },
		stopPropagation: () => {},
		target: null,
	};
	return ev as unknown as KeyboardEvent;
}

type Item = { kind: "string" | "file"; type: string };

function pasteEvent(text: string, items: Item[] = []) {
	let prevented = false, stopped = false;
	const list = items.map((i) => ({ ...i, getAsFile: () => null }));
	const files = items.filter((i) => i.kind === "file").map((i) => ({ type: i.type, name: "f" }));
	const ev = {
		type: "paste",
		clipboardData: {
			getData: (t: string) => (t === "text/plain" ? text : ""),
			items: Object.assign(list, { length: list.length }),
			files: Object.assign(files, { length: files.length }),
			types: items.map((i) => i.type),
		},
		get defaultPrevented() { return prevented; },
		preventDefault: () => { prevented = true; },
		stopPropagation: () => { stopped = true; },
	};
	return { ev: ev as unknown as ClipboardEvent, prevented: () => prevented, stopped: () => stopped };
}

function pressEvents(pointerType: "mouse" | "pen" | "touch", button: number) {
	let prevented = false;
	const buttons = button === 2 ? 2 : button === 1 ? 4 : 1;
	const pointer = { type: "pointerdown", pointerType, pointerId: 1, button, buttons, clientX: 50, clientY: 50, detail: 1,
		preventDefault: () => { prevented = true; } } as unknown as PointerEvent;
	const mouse = { type: "mousedown", button, buttons, clientX: 50, clientY: 50, detail: 1,
		preventDefault: () => { prevented = true; } } as unknown as MouseEvent;
	return { pointer, mouse, prevented: () => prevented };
}

const mounted: MountedOverlay[] = [];

function note(path: string, opts: { app?: unknown } = {}) {
	const m = mountOverlay(path, opts);
	mounted.push(m);
	const o = m.o as Overlay;
	const state = (o.view as unknown as { state: { field(f?: unknown): unknown } }).state;
	const info = state.field(editorInfoField);
	state.field = (f?: unknown) => (f === editorInfoField ? info : undefined);
	o.penDown = () => {};
	o.deleteSelectedInk = () => {};
	o.redrawSelectionUI = () => {};
	o.dissolveSelection = () => {};
	expect(o.router, "premise: the mount made the real router").not.toBeNull();
	const view = { plugin: () => o } as never;
	return {
		m,
		o,
		input: () => noteInput(o.container as Element),
		attr: () => (o.container as Element).getAttribute(NOTE_INPUT_ATTR),
		stroke: (pointerType: "pen" | "mouse" | "touch" = "pen") => {
			o.router!.cb.onPenDown(SAMPLE, { type: "pointerdown", pointerType, button: 0, buttons: 1, clientX: 40, clientY: 40 });
			expect(noteInput(o.container as Element), "premise: a claimed contact says writing").toBe("writing");
		},
		key: (key: string, mods: Mods = {}) => {
			const ev = keyEvent(key, mods);
			const taken = inlineEditorHandlers.keydown!(ev, view) === true;
			return { taken, prevented: ev.defaultPrevented };
		},
		paste: (text: string, items: Item[] = []) => {
			const p = pasteEvent(text, items);
			const taken = inlineEditorHandlers.paste!(p.ev, view) === true;
			return { taken, prevented: p.prevented(), stopped: p.stopped() };
		},
		press: (pointerType: "mouse" | "pen" | "touch", button = 0) => {
			const p = pressEvents(pointerType, button);
			inlineEditorHandlers.pointerdown!(p.pointer, view);
			const taken = inlineEditorHandlers.mousedown!(p.mouse, view) === true;
			return { taken, prevented: p.prevented() };
		},
	};
}

let restoreWindow: () => void;
beforeAll(() => {
	restoreWindow = installFakeWindow();
});
afterAll(() => restoreWindow());
afterEach(() => {
	while (mounted.length > 0) mounted.pop()!.destroy();
	setMouseInk(false);
	resetPenInkForTest();
	resetPenOnlyForTest();
	resetPenToolsForTest();
	strips.built = [];
});

describe("a note switch in the same pane", () => {
	it("a reused editor starts the next note typing and passes an image paste to the editor", () => {
		const n = note("switch-a.md");
		const o = n.o as unknown as InkOverlayPlugin;
		const holder = o.container;
		const image: Item[] = [{kind: "file", type: "image/png"}];
		expect(n.input()).toBe("typing");
		expect(n.paste("", image).taken).toBe(false);
		n.stroke();
		expect(o.lastPath).toBe("switch-a.md");
		const info = o.view.state.field(editorInfoField) as unknown as {file: {path: string; extension: string}};
		info.file = {path: "switch-b.md", extension: "md"};
		o.update({transactions: [], docChanged: true, geometryChanged: false, viewportChanged: true} as never);
		expect(o.lastPath).toBe("switch-b.md");
		expect(o.lastFile).toBe(info.file);
		expect(o.container).toBe(holder);
		const actual = {input: n.input(), paste: n.paste("", image)};
		n.key("a");
		expect(n.input()).toBe("typing");
		expect(n.paste("", image).taken).toBe(false);
		expect(actual).toEqual({input: "typing", paste: {taken: false, prevented: false, stopped: false}});
	});

	it("control: a rename of the open note is the same note, so it keeps writing", () => {
		const n = note("rename-a.md");
		const o = n.o as unknown as InkOverlayPlugin;
		const holder = o.container;
		n.stroke();
		const info = o.view.state.field(editorInfoField) as unknown as {file: {path: string; extension: string}};
		expect(o.lastFile, "premise: the pane holds the note's own file object").toBe(info.file);
		(o as unknown as { updateLineAnchors(): void }).updateLineAnchors = () => undefined;
		info.file.path = "rename-b.md";
		o.update({transactions: [], docChanged: false, geometryChanged: false, viewportChanged: false} as never);
		expect(o.lastPath, "the rename was followed").toBe("rename-b.md");
		expect(o.container).toBe(holder);
		expect(n.input(), "renamed, still writing").toBe("writing");
		expect(n.attr()).toBe("writing");
	});

	it("control: a note opened fresh in another pane starts typing while the note written in stays writing", () => {
		const a = note("fresh-a.md");
		a.stroke();
		const b = note("fresh-b.md");
		expect(b.input(), "opened fresh").toBe("typing");
		expect(b.attr()).toBeNull();
		expect(a.input(), "the note written in").toBe("writing");
	});
});

describe("text typed with a modified key", () => {
	const IMAGE: Item[] = [{ kind: "file", type: "image/png" }];

	function edit(n: ReturnType<typeof note>, tr: Transaction) {
		Object.assign(n.o, { updateLineAnchors() {}, clearSpaceFeedback() {} });
		const o = n.o as unknown as InkOverlayPlugin;
		o.update({
			view: o.view, state: tr.state, startState: tr.startState, transactions: [tr], changes: tr.changes,
			docChanged: tr.docChanged, selectionSet: tr.selection !== undefined, viewportChanged: false,
			geometryChanged: false, focusChanged: false, heightChanged: false,
		} as never);
	}

	function typed(insert: string, userEvent: string, annotations: ReturnType<typeof Transaction.remote.of>[] = []) {
		const from = EditorState.create({ doc: "word", selection: { anchor: 4 } });
		return from.update({ changes: { from: 4, insert }, selection: { anchor: 4 + insert.length }, userEvent, annotations });
	}

	function run(command: (target: { state: EditorState; dispatch(tr: Transaction): void }) => boolean, state: EditorState) {
		let out: Transaction | undefined;
		expect(command({ state, dispatch: (tr) => { out = tr; } }), "premise: the command ran").toBe(true);
		return out!;
	}

	it.each([
		["Option-ø typed while writing", "ø", { altKey: true }, () => typed("ø", "input.type")],
		["Ctrl+Alt-@ typed while writing", "@", { ctrlKey: true, altKey: true }, () => typed("@", "input.type")],
		["a composition that commits (Option+e, then é)", "Dead", { altKey: true }, () => typed("é", "input.type.compose")],
		["Option+Backspace delete", "Backspace", { altKey: true },
			() => run(deleteGroupBackward, EditorState.create({ doc: "one word", selection: { anchor: 8 } }))],
	] as const)("%s turns it to typing and sends the next picture paste to Obsidian", (_name, key, mods, make) => {
		const n = note(`modified-${key}.md`);
		n.stroke();
		const k = n.key(key, mods);
		expect([k.taken, k.prevented], "premise: the key goes on to the editor").toEqual([false, false]);
		expect(n.input(), "premise: the key alone leaves it writing").toBe("writing");
		const tr = make();
		expect(tr.docChanged, "premise: the text changed").toBe(true);
		edit(n, tr);
		const actual = { input: n.input(), paste: n.paste("", IMAGE) };
		expect(actual).toEqual({ input: "typing", paste: { taken: false, prevented: false, stopped: false } });
	});

	it("control: a modified shortcut that changes no text (Alt+k) keeps writing, even when its command moves the cursor", () => {
		const n = note("modified-shortcut.md");
		n.stroke();
		n.key("k", { altKey: true });
		const from = EditorState.create({ doc: "one word", selection: { anchor: 8 } });
		edit(n, from.update({ selection: { anchor: 4 }, userEvent: "select" }));
		expect(n.input()).toBe("writing");
		expect(n.attr()).toBe("writing");
	});

	it("control: a remote edit, and a text change from another pane or a sync, keep writing", () => {
		const n = note("modified-remote.md");
		n.stroke();
		const remote = typed("x", "input.type", [Transaction.remote.of(true)]);
		expect(remote.isUserEvent("input.type"), "premise: the remote edit carries a typing event").toBe(true);
		edit(n, remote);
		expect(n.input(), "remote").toBe("writing");
		const from = EditorState.create({ doc: "word" });
		edit(n, from.update({ changes: { from: 4, insert: "x" } }));
		expect(n.input(), "no user event").toBe("writing");
		expect(n.attr()).toBe("writing");
	});

	it("control: an Undo while writing keeps writing", () => {
		const n = note("modified-undo.md");
		const typedIn = EditorState.create({ doc: "word", extensions: [history()] })
			.update({ changes: { from: 4, insert: "s" }, userEvent: "input.type" }).state;
		n.stroke();
		n.key("z", { ctrlKey: true });
		const tr = run(undo, typedIn);
		expect([tr.docChanged, tr.isUserEvent("undo")], "premise: Undo changes the text").toEqual([true, true]);
		edit(n, tr);
		expect(n.input()).toBe("writing");
		expect(n.attr()).toBe("writing");
	});
});

describe("the last input: writing after a claimed contact, typing at open", () => {
	it("a note opens typing; a pen stroke turns it to writing; the same note opened again is typing", () => {
		const n = note("open-a.md");
		expect(n.input(), "at open").toBe("typing");
		n.stroke();
		expect(n.input(), "after a stroke").toBe("writing");
		expect(n.attr(), "the caret rule reads the overlay's own element").toBe("writing");
		const o = n.o as unknown as { unmount(): void; mount(): void; container: unknown };
		o.unmount();
		o.mount();
		expect(noteInput(o.container as Element), "opened again").toBe("typing");
	});

	it("unmount leaves the caret shown: the overlay element that held writing goes with it", () => {
		const n = note("unmount.md");
		n.stroke();
		(n.o as unknown as { unmount(): void }).unmount();
		expect(n.o.container, "the overlay let go of its element").toBeNull();
		expect(n.m.scrollDOM.find("handwriting-ink-overlay"), "no overlay element is left in the scroller").toBeNull();
		expect([n.m.root.getAttribute(NOTE_INPUT_ATTR), n.m.scrollDOM.getAttribute(NOTE_INPUT_ATTR)], "nothing on the editor").toEqual([null, null]);
	});

	it("a finger pan, a two-finger pinch and a finger tap through a real router never set writing; a pen down does", () => {
		const n = note("router-pan.md");
		Object.assign(n.o, { penMove: () => {}, penUp: () => {}, penCancel: () => {} });
		const el = Object.assign(fakeEl(), { scrollWidth: 800, clientWidth: 800, scrollHeight: 3600, clientHeight: 600 });
		const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, {
			...n.o.router!.cb, fingerInk: () => false, penOff: () => false,
		} as never, () => 1);
		const send = (type: string, id: number, pointerType: "touch" | "pen", x: number, y: number, t: number) => {
			const h = el.handlers.get(type);
			if (!h) throw new Error(`missing handler ${type}`);
			h(penEvent(type, t, { pointerId: id, pointerType, x, y, pressure: pointerType === "pen" && type !== "pointerup" ? 0.5 : 0,
				buttons: type === "pointerup" ? 0 : 1 }));
		};
		try {
			send("pointerdown", 31, "touch", 400, 300, 10);
			for (let i = 1; i <= 6; i++) send("pointermove", 31, "touch", 400, 300 - i * 20, 10 + i * 16);
			send("pointerup", 31, "touch", 400, 180, 120);
			expect(n.input(), "a finger pan").toBe("typing");
			send("pointerdown", 41, "touch", 300, 300, 400);
			send("pointerdown", 42, "touch", 500, 300, 402);
			for (let i = 1; i <= 4; i++) { send("pointermove", 41, "touch", 300 - i * 10, 300, 402 + i * 16); send("pointermove", 42, "touch", 500 + i * 10, 300, 403 + i * 16); }
			send("pointerup", 41, "touch", 260, 300, 480);
			send("pointerup", 42, "touch", 540, 300, 481);
			expect(n.input(), "a pinch").toBe("typing");
			send("pointerdown", 51, "touch", 400, 300, 900);
			send("pointerup", 51, "touch", 400, 300, 960);
			expect(n.input(), "a finger tap").toBe("typing");
			send("pointerdown", 77, "pen", 400, 300, 1500);
			expect(n.input(), "CONTROL: the same router's pen down reaches the note's own callback").toBe("writing");
			send("pointerup", 77, "pen", 400, 300, 1560);
		} finally {
			router.dispose();
		}
	});

	it.each([
		["a mouse stroke with mouse ink armed", "mouse"],
		["a finger stroke the router claimed (finger ink)", "touch"],
	] as const)("%s turns it to writing too", (_name, pointerType) => {
		const n = note(`claim-${pointerType}.md`);
		n.stroke(pointerType);
		expect(n.input()).toBe("writing");
	});

	it("blur and return keep it: the editor keeps focus while the pen writes, and the value is never read from focus", () => {
		const n = note("blur.md");
		const doc = n.m.doc as unknown as { activeElement: unknown };
		const view = n.m.o.view as { hasFocus: boolean };
		doc.activeElement = n.m.contentDOM;
		view.hasFocus = true;
		n.stroke();
		expect(n.input(), "focused, after a stroke").toBe("writing");
		doc.activeElement = null;
		view.hasFocus = false;
		expect(n.input(), "blurred").toBe("writing");
		doc.activeElement = n.m.contentDOM;
		view.hasFocus = true;
		expect(n.input(), "focus back").toBe("writing");
	});

	it("two panes: each note has its own value", () => {
		const a = note("pane-a.md");
		const b = note("pane-b.md");
		a.stroke();
		expect([a.input(), b.input()], "a stroke in A").toEqual(["writing", "typing"]);
		b.stroke();
		b.key("k");
		expect([a.input(), b.input()], "a key in B").toEqual(["writing", "typing"]);
	});

	it("a scroll or pinch after a stroke leaves it writing", () => {
		const n = note("scroll.md");
		n.stroke();
		n.o.router!.cb.onViewportInput?.();
		expect(n.input()).toBe("writing");
	});
});

describe("keys", () => {
	it.each([
		["a letter", "k", {}],
		["a capital (Shift held)", "K", { shiftKey: true }],
		["ArrowLeft", "ArrowLeft", {}],
		["ArrowDown", "ArrowDown", {}],
		["Home", "Home", {}],
		["End", "End", {}],
		["Enter", "Enter", {}],
		["Backspace with no ink selected", "Backspace", {}],
		["Delete with no ink selected", "Delete", {}],
		["a soft keyboard's Unidentified key", "Unidentified", {}],
		["Escape with nothing selected", "Escape", {}],
	] as const)("%s after a stroke turns it to typing, and the key goes on to the editor", (_name, key, mods) => {
		const n = note(`key-typing-${key}.md`);
		n.stroke();
		const k = n.key(key, mods);
		expect(n.input()).toBe("typing");
		expect(k.taken, "not taken: the editor types it").toBe(false);
		expect(k.prevented, "default untouched").toBe(false);
	});

	it.each([
		["Ctrl+End", "End", { ctrlKey: true }],
		["Ctrl+Home", "Home", { ctrlKey: true }],
		["Ctrl+ArrowRight", "ArrowRight", { ctrlKey: true }],
		["Ctrl+Shift+ArrowLeft", "ArrowLeft", { ctrlKey: true, shiftKey: true }],
		["Option+ArrowLeft", "ArrowLeft", { altKey: true }],
		["Cmd+ArrowDown", "ArrowDown", { metaKey: true }],
		["Cmd+ArrowUp", "ArrowUp", { metaKey: true }],
		["Ctrl+PageDown", "PageDown", { ctrlKey: true }],
		["Ctrl+PageUp", "PageUp", { ctrlKey: true }],
	] as const)("%s after a stroke moves the cursor, so it turns the note to typing and the next picture paste is Obsidian's", (name, key, mods) => {
		const n = note(`key-cursor-${name}.md`);
		n.stroke();
		const k = n.key(key, mods);
		expect({ input: n.input(), paste: n.paste("", [{ kind: "file", type: "image/png" }]) })
			.toEqual({ input: "typing", paste: { taken: false, prevented: false, stopped: false } });
		expect([k.taken, k.prevented], "the key goes on to the editor").toEqual([false, false]);
	});

	it.each([
		["Shift alone", "Shift", { shiftKey: true }],
		["Control alone", "Control", { ctrlKey: true }],
		["Alt alone", "Alt", { altKey: true }],
		["Meta (Cmd) alone", "Meta", { metaKey: true }],
		["Ctrl+Z", "z", { ctrlKey: true }],
		["Ctrl+C", "c", { ctrlKey: true }],
		["Ctrl+V", "v", { ctrlKey: true }],
		["Cmd+Z", "z", { metaKey: true }],
		["Cmd+C", "c", { metaKey: true }],
		["Cmd+V", "v", { metaKey: true }],
		["Alt+k", "k", { altKey: true }],
	] as const)("%s after a stroke leaves it writing", (_name, key, mods) => {
		const n = note(`key-writing-${key}-${Object.keys(mods).join("")}.md`);
		n.stroke();
		n.key(key, mods);
		expect(n.input()).toBe("writing");
	});

	it.each([
		["Delete on selected ink", "Delete"],
		["Backspace on selected ink", "Backspace"],
		["Escape on a lasso", "Escape"],
	] as const)("%s is the tool's: it stays writing", (_name, key) => {
		const n = note(`key-tool-${key}.md`);
		n.stroke();
		n.o.selection.selectExactly(["s1"]);
		const k = n.key(key);
		expect(k.taken, "premise: the handwriting tool took the key").toBe(true);
		expect(n.input()).toBe("writing");
	});

	it("the key reader: a letter with Ctrl, Cmd or Alt held, or a modifier alone, changes nothing; anything else is typing", () => {
		const k = (key: string, mods: Mods = {}) => keyTurnsTyping({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods });
		expect(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"].map((key) => k(key))).toEqual([false, false, false, false, false, false]);
		expect([k("a", { ctrlKey: true }), k("a", { metaKey: true }), k("a", { altKey: true })]).toEqual([false, false, false]);
		expect(["a", "A", "1", " ", "Enter", "Tab", "ArrowUp", "Dead", "Process"].map((key) => k(key))).toEqual([true, true, true, true, true, true, true, true, true]);
	});
});

describe("the title and the properties", () => {
	const inside = (...classes: string[]) => ({
		closest: (sel: string) => classes.find((c) => sel.split(",").some((s) => s.trim() === `.${c}`)) ?? null,
	});
	const TITLE = inside("inline-title", "cm-sizer", "cm-scroller");
	const PLACES = [
		["the title in the note", TITLE],
		["the title in the tab's header", inside("view-header-title", "view-header")],
		["a property", inside("metadata-property-value", "metadata-property", "metadata-container", "cm-sizer")],
	] as const;

	function titled(path: string) {
		const n = note(path);
		const head = new EventTarget();
		const on = vi.spyOn(head, "addEventListener"), off = vi.spyOn(head, "removeEventListener");
		Object.assign((n.o.view as { state: { field(f: unknown): object } }).state.field(editorInfoField), { containerEl: head });
		const o = n.o as unknown as { unmount(): void; mount(): void };
		o.unmount();
		o.mount();
		const press = (target: unknown, key: string, extra: { isComposing?: boolean } = {}) => {
			const ev = Object.assign(new Event("keydown", { cancelable: true }), { key, isComposing: false, ...extra });
			Object.defineProperty(ev, "target", { value: target });
			head.dispatchEvent(ev);
			return ev.defaultPrevented;
		};
		return { ...n, on, off, press, unmount: () => o.unmount() };
	}

	it("write, then Enter in the title: the cursor is back and the next picture paste is Obsidian's", () => {
		const n = titled("title-enter.md");
		n.stroke();
		const prevented = n.press(TITLE, "Enter");
		expect({ attr: n.attr(), paste: n.paste("", [{ kind: "file", type: "image/png" }]) })
			.toEqual({ attr: null, paste: { taken: false, prevented: false, stopped: false } });
		expect(prevented, "the key stays Obsidian's").toBe(false);
	});

	it.each(PLACES.flatMap(([place, target]) => ["Enter", "Tab", "ArrowDown", "Escape"].map((key) => [key, place, target] as const)))(
		"%s in %s after a stroke turns the note to typing", (key, place, target) => {
			const n = titled(`title-${key}-${place}.md`);
			n.stroke();
			n.press(target, key);
			expect(n.input()).toBe("typing");
			n.stroke();
		});

	it.each(["a", "Shift", "Control", "ArrowLeft", "Backspace"])("%s in the title keeps writing: the cursor stays in the title", (key) => {
		const n = titled(`title-stays-${key}.md`);
		n.stroke();
		n.press(TITLE, key);
		expect(n.input()).toBe("writing");
	});

	it("Enter that ends a composition in the title keeps writing", () => {
		const n = titled("title-composing.md");
		n.stroke();
		n.press(TITLE, "Enter", { isComposing: true });
		expect(n.input()).toBe("writing");
	});

	it("only the note of that title: the other pane stays writing", () => {
		const a = titled("title-pane-a.md");
		const b = titled("title-pane-b.md");
		a.stroke();
		b.stroke();
		a.press(TITLE, "Enter");
		expect([a.input(), b.input()]).toEqual(["typing", "writing"]);
	});

	it.each([
		["an embedded note's title", inside("inline-title", "markdown-embed", "cm-content")],
		["an embedded note's property", inside("metadata-container", "markdown-embed", "cm-content")],
		["another place in the view", inside("cm-content", "cm-scroller")],
	] as const)("Enter in %s keeps writing", (_name, target) => {
		const n = titled("title-elsewhere.md");
		n.stroke();
		n.press(target, "Enter");
		expect(n.input()).toBe("writing");
	});

	it("a target with no `closest`, a text node or none, is no title and throws nothing", () => {
		for (const target of [{ nodeType: 3 }, null]) {
			expect(headKeyTurnsTyping({ key: "Enter", isComposing: false, target: target as unknown as EventTarget })).toBe(false);
		}
	});

	it("the listener is on the view while the note is mounted, once, and gone after", () => {
		const n = titled("title-unmount.md");
		expect(n.on.mock.calls, "mounted: one listener").toEqual([["keydown", expect.any(Function), { capture: true }]]);
		expect(n.off.mock.calls, "mounted: none taken off").toEqual([]);
		n.unmount();
		expect(n.off.mock.calls, "unmounted: that one, and nothing else").toEqual(n.on.mock.calls);
	});
});

describe("presses", () => {
	it.each([
		["a mouse click in the text (mouse ink off)", "mouse"],
		["a finger tap the router passed to the text", "touch"],
	] as const)("%s after a stroke turns it to typing, and the press goes on to the editor", (_name, pointerType) => {
		const n = note(`press-${pointerType}.md`);
		n.stroke();
		const p = n.press(pointerType);
		expect(n.input()).toBe("typing");
		expect([p.taken, p.prevented], "the caret lands as today").toEqual([false, false]);
	});

	it("a plain pen's tap in Keyboard mode (pen input off) turns it to typing", () => {
		const n = note("press-plain-pen.md");
		n.stroke();
		setPenInk(false);
		n.press("pen");
		expect(n.input()).toBe("typing");
	});

	it("a pen's compatibility mousedown after its claimed stroke leaves it writing", () => {
		const n = note("press-pen-compat.md");
		n.stroke();
		n.press("pen");
		expect(n.input()).toBe("writing");
	});

	it.each([
		["a mouse right-click", "mouse", 2],
		["a mouse middle-click", "mouse", 1],
		["a plain pen's barrel right-click", "pen", 2],
	] as const)("%s changes nothing: it opens the menu", (_name, pointerType, button) => {
		const n = note(`press-other-${pointerType}-${button}.md`);
		if (pointerType === "pen") setPenInk(false);
		n.stroke();
		n.press(pointerType, button);
		expect(n.input()).toBe("writing");
	});

	it("with mouse ink armed a click is the drawing tool's: claimed, it draws, and never turns it to typing", () => {
		const n = note("press-mouse-ink.md");
		setMouseInk(true);
		n.stroke("mouse");
		n.press("mouse");
		expect(n.input()).toBe("writing");
	});
});

describe("Keyboard mode and Pen only", () => {
	function stripNote(path: string) {
		setPenToolsMode("show");
		const n = note(path, { app: { commands: { executeCommandById: () => {} } } });
		Object.assign(n.m.contentDOM as object, { focus: () => {}, blur: () => {} });
		const before = strips.built.length;
		(InkOverlayPlugin.prototype as unknown as { ensurePenTools(this: unknown): void }).ensurePenTools.call(n.o);
		const host = strips.built[before];
		expect(host, "premise: the strip was built").toBeDefined();
		return { ...n, host: host! };
	}

	it("Keyboard mode from the strip turns it to typing", () => {
		const n = stripNote("keyboard-mode.md");
		n.stroke();
		n.host.setEditorFocus(true);
		expect(n.input()).toBe("typing");
	});

	it("the pen coming back from Keyboard mode is no contact: it changes nothing", () => {
		const n = stripNote("keyboard-mode-off.md");
		n.host.setEditorFocus(false);
		expect(n.input(), "typing stays typing").toBe("typing");
		n.stroke();
		n.host.setEditorFocus(false);
		expect(n.input(), "writing stays writing").toBe("writing");
	});

	it("Keyboard mode by the command or a hotkey: every open note turns typing (main.ts afterFlip)", () => {
		const a = note("kb-cmd-a.md");
		const b = note("kb-cmd-b.md");
		a.stroke();
		b.stroke();
		typingEverywhere(instances);
		expect([a.input(), b.input()]).toEqual(["typing", "typing"]);
		const main = readFileSync("src/main.ts", "utf8").replace(/\r\n/g, "\n");
		const flip = main.slice(main.indexOf("afterFlip: (on: boolean) => {"), main.indexOf("\n\t},\n};", main.indexOf("afterFlip: (on: boolean) => {")));
		expect(flip.match(/if \(!on\) typingEverywhere\(noteOverlays\);/g), "the afterFlip line").toHaveLength(1);
		expect(main).toMatch(/import \{ instances as noteOverlays \} from "\.\/inline\/InkOverlay";/);
	});

	it("Pen only: the caret comes back on a key", () => {
		setPenOnly(true);
		const n = note("pen-only.md");
		n.stroke();
		expect(n.input()).toBe("writing");
		n.key("k");
		expect(n.input()).toBe("typing");
	});
});

describe("paste", () => {
	it("a text paste after a stroke goes to the caret as today and turns it to typing", () => {
		const n = note("paste-text.md");
		n.stroke();
		const p = n.paste("hello", [{ kind: "string", type: "text/plain" }]);
		expect(n.input()).toBe("typing");
		expect([p.taken, p.prevented, p.stopped], "Obsidian's own paste, event untouched").toEqual([false, false, false]);
	});

	it("a text that links to pictures is still a text paste", () => {
		const n = note("paste-link.md");
		n.stroke();
		n.paste("![[cat.png]] https://example.com/cat.png", [{ kind: "string", type: "text/plain" }, { kind: "string", type: "text/html" }]);
		expect(n.input()).toBe("typing");
	});

	it.each([
		["a bitmap", "", [{ kind: "file", type: "image/png" }]],
		["an image file beside its name as text", "cat.png", [{ kind: "string", type: "text/plain" }, { kind: "file", type: "image/jpeg" }]],
	] as const)("a paste carrying an image item (%s) after a stroke leaves it writing", (_name, text, items) => {
		const n = note(`paste-image-${text || "bitmap"}.md`);
		n.stroke();
		n.paste(text, [...items]);
		expect(n.input()).toBe("writing");
	});

	it.each([
		["a screenshot", ""],
		["two picture files beside their names", "cat on a chair.png\ndog.HEIC\n"],
		["a picture file beside its path", "/home/me/my pictures/cat.jpeg"],
		["a picture file beside its name with no ending", "f"],
		["a picture beside an address with words after it", "https://example.com/cat.png is the cat"],
		["a picture from Notes on an iPad, beside the sign for a picture", "\uFFFC"],
	])("CONTROL: %s, with no html, after a stroke goes on the page", (name, text) => {
		const n = note(`paste-picture-${name.length}.md`);
		n.stroke();
		const p = n.paste(text, [{ kind: "string", type: "text/plain" }, { kind: "file", type: "image/png" }]);
		expect([p.taken, p.prevented, p.stopped], "ours").toEqual([true, true, true]);
		expect(n.input()).toBe("writing");
	});

	it.each([
		["text", "hello", [{ kind: "string", type: "text/plain" }]],
		["an image", "", [{ kind: "file", type: "image/png" }]],
	] as const)("CONTROL: while typing a paste of %s is Obsidian's own, event untouched", (_name, text, items) => {
		const n = note(`paste-typing-${text || "image"}.md`);
		const p = n.paste(text, [...items]);
		expect([p.taken, p.prevented, p.stopped]).toEqual([false, false, false]);
		expect(n.input()).toBe("typing");
	});

	it("an ink paste (our marker) is the handwriting tool's: it stays writing", () => {
		const n = note("paste-ink.md");
		n.stroke();
		const p = n.paste("handwriting-ink/v1 old-token (1 stroke)", [{ kind: "string", type: "text/plain" }]);
		expect(p.taken, "premise: the ink paste is ours").toBe(true);
		expect(n.input()).toBe("writing");
	});

	it("the image reader: a file or bitmap with an image type is an image item; text, html and other files are not", () => {
		const data = (items: Item[]) => pasteEvent("", items).ev.clipboardData;
		expect(carriesImage(data([{ kind: "file", type: "image/png" }])), "png").toBe(true);
		expect(carriesImage(data([{ kind: "file", type: "image/svg+xml" }])), "svg").toBe(true);
		expect(carriesImage(data([{ kind: "string", type: "text/html" }, { kind: "string", type: "text/plain" }])), "html and text").toBe(false);
		expect(carriesImage(data([{ kind: "file", type: "application/pdf" }])), "a pdf file").toBe(false);
		expect(carriesImage(null), "no data").toBe(false);
	});
});

describe("the caret rule and what it leaves alone", () => {
	const css = readFileSync("styles.css", "utf8").replace(/\r\n/g, "\n");

	it("two rules hide the two carets only while the note's overlay says writing, and touch nothing else", () => {
		const uses = css.split("\n").filter((l) => l.includes(NOTE_INPUT_ATTR));
		const writing = `.cm-scroller:has(> .handwriting-ink-overlay[${NOTE_INPUT_ATTR}="writing"]) >`;
		const body = (line: string) => {
			const at = css.indexOf(line);
			return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at)).trim();
		};
		expect(uses.map((l) => l.trim()), "two selectors name the value, both for writing").toEqual([
			`${writing} .cm-cursorLayer {`,
			`${writing} .cm-sizer > .cm-contentContainer > .cm-content {`,
		]);
		expect(body(uses[0]!), "CodeMirror's caret layer: display only").toBe("display: none;");
		expect(body(uses[1]!), "the browser's caret: its colour only, so focus, selection and pointer are untouched").toBe("caret-color: transparent;");
	});

	it("reading view and boards are untouched: only the note's overlay files write the value", () => {
		const writers: string[] = [];
		const walk = (dir: string) => {
			for (const name of readdirSync(dir)) {
				const p = join(dir, name);
				if (statSync(p).isDirectory()) walk(p);
				else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".test.util.ts")) {
					const text = readFileSync(p, "utf8");
					if (/\b(note(Writing|Typing)|typingEverywhere)\(/.test(text) && !p.endsWith("NoteImageInput.ts")) writers.push(p.replace(/\\/g, "/"));
				}
			}
		};
		walk("src");
		expect(writers.sort()).toEqual(["src/images/NoteImageCopy.ts", "src/images/NoteImageInsert.ts", "src/images/NoteImageMouse.ts", "src/inline/InkOverlay.ts", "src/inline/InkOverlayKeys.ts", "src/inline/InkOverlayLifecycle.ts", "src/inline/InkOverlayReload.ts", "src/main.ts"]);
	});
});
