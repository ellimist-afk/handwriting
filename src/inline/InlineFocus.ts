import { Platform } from "obsidian";

import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { caretNote, type CaretView } from "../diag/NoteTraceRows";
import type { InlinePenRouter } from "./InlinePenRouter";
import { liveRouters, tr } from "./InlinePenRouterTrace";
import { describeEl } from "./PenHitProbe";

export function focusClaimedPenEditor(
	view: {
		readonly hasFocus: boolean;
		focus(): void;
		readonly contentDOM?: HTMLElement;
		readonly dom?: HTMLElement;
		readonly scrollDOM?: { scrollLeft: number; scrollTop: number };
	},
	suppress = false
): void {
	if (view.dom) claimedPenDowns.get(view.dom)?.();
	if (suppress || view.hasFocus) return;
	if (view.contentDOM) quietKeyboardForPen(view.contentDOM, view.dom ?? view.contentDOM);
	const keys = view.contentDOM?.ownerDocument?.activeElement;
	if (keys?.matches?.(".table-cell-wrapper .cm-content") && keys.closest(".table-cell-wrapper")?.closest(".cm-content") === view.contentDOM) return;
	const at = view.scrollDOM, left = at?.scrollLeft, top = at?.scrollTop;
	view.focus();
	if (at && (at.scrollLeft !== left || at.scrollTop !== top)) { at.scrollLeft = left!; at.scrollTop = top!; }
}

export function holdKeyboardForEveryPen(
	view: { readonly hasFocus: boolean; readonly contentDOM?: HTMLElement; readonly dom?: HTMLElement; readonly scrollDOM?: HTMLElement } & CaretView,
	skip: (atPenDown: boolean) => string | null,
	whilePenOn = false,
	penMode: () => boolean = () => true
): () => void {
	if (typeof view.dom?.addEventListener !== "function" || !view.contentDOM) return () => {};
	const root = view.dom;
	const content = view.contentDOM;
	let passed = false;
	const onPenDown = (ev: PointerEvent) => {
		passed = false;
		if (ev.pointerType !== "pen") return;
		const before = content.getAttribute("inputmode");
		const policyBefore = content.getAttribute(KEYBOARD_POLICY);
		const focused = view.hasFocus;
		const why = skip(true);
		passed = why !== null;
		const held = penQuietKeyboard.has(content);
		if (why === null) holdKeyboardAs(content, root, whilePenOn && penMode());
		if (diagnosticsEnabled()) {
			const shown = (v: string | null) => (v === null ? "(unset)" : `"${v}"`);
			const policy = Platform.isAndroidApp ? `, policy before=${shown(policyBefore)} after=${shown(content.getAttribute(KEYBOARD_POLICY))}` : "";
			tr(
				"guard",
				ev,
				`keyboard at pen-down: editor focused=${focused ? "yes" : "no"}, inputmode before=${shown(before)} after=${shown(content.getAttribute("inputmode"))}, ` +
					`hold=${why !== null ? `no (${why})` : held ? "already" : "placed"}${policy}`
			);
			armFocusinRow(content, view.scrollDOM ?? null, ev, caretNote(view, view.scrollDOM ?? null));
		}
	};
	root.addEventListener("pointerdown", onPenDown, true);
	if (!whilePenOn) return () => root.removeEventListener("pointerdown", onPenDown, true);
	const sync = () => {
		if (skip(false) !== null) {
			releasePenKeyboardQuiet(content);
			return;
		}
		const kind = penMode();
		if (kind || penQuietKeyboard.has(content)) holdKeyboardAs(content, root, kind);
	};
	const claimed = () => {
		if (!passed) return;
		passed = false;
		if (skip(true) === null) holdKeyboardAs(content, root, penMode());
	};
	penModeHolds.set(content, sync);
	claimedPenDowns.set(root, claimed);
	return () => {
		root.removeEventListener("pointerdown", onPenDown, true);
		if (penModeHolds.get(content) !== sync) return;
		penModeHolds.delete(content);
		claimedPenDowns.delete(root);
		releasePenKeyboardQuiet(content);
	};
}

export function syncPenKeyboardHold(content: object): void {
	penModeHolds.get(content)?.();
}

const FOCUSIN_ROW_MS = 1000;
const FOCUSIN_LATE_MS = 500;
const focusinRows = new WeakMap<HTMLElement, () => void>();

function armFocusinRow(content: HTMLElement, scroller: HTMLElement | null, ev: PointerEvent, caret: string): void {
	focusinRows.get(content)?.();
	const doc = content.ownerDocument;
	const win = doc.defaultView;
	const activeBefore = describeEl(doc.activeElement);
	const topAtDown = scroller ? scroller.scrollTop : null;
	const onFocusin = () => {
		disarm();
		const topAtFocusin = scroller ? scroller.scrollTop : null;
		const activeNow = describeEl(doc.activeElement);
		const stack = focusStackNote(new Error().stack ?? "");
		const read = () => (scroller ? scroller.scrollTop : null);
		let nextFrame: number | null = null;
		let thirdFrame: number | null | "pending" | "none" = "pending";
		let late: number | null | "none" = "none";
		const write = () =>
			tr(
				"guard",
				ev,
				`focusin after pen-down: active before=${activeBefore} now=${activeNow}, ` +
					`scrollTop at down=${topAtDown} at focusin=${topAtFocusin} next frame=${nextFrame}, ` +
					`stack: ${stack || "(none)"}; caret at pen-down ${caret}, ` +
					`scrollTop after focusin at 3 frames=${thirdFrame} at ${FOCUSIN_LATE_MS}ms=${late}` +
					(win ? `, row time is the ${FOCUSIN_LATE_MS}ms read` : "")
			);
		if (!win) {
			nextFrame = read();
			thirdFrame = "none";
			write();
			return;
		}
		win.requestAnimationFrame(() => {
			nextFrame = read();
			win.requestAnimationFrame(() => win.requestAnimationFrame(() => (thirdFrame = read())));
		});
		win.setTimeout(() => {
			late = read();
			write();
		}, FOCUSIN_LATE_MS);
	};
	const timer = win?.setTimeout(() => disarm(), FOCUSIN_ROW_MS);
	const disarm = () => {
		if (timer !== undefined) win?.clearTimeout(timer);
		content.removeEventListener("focusin", onFocusin);
		focusinRows.delete(content);
	};
	content.addEventListener("focusin", onFocusin);
	focusinRows.set(content, disarm);
}

export function focusStackNote(stack: string): string {
	return stack
		.split("\n")
		.slice(2, 5)
		.filter((frame) => frame.trim() !== "")
		.map(reduceStackFrame)
		.join(" | ");
}

function reduceStackFrame(frame: string): string {
	const trimmed = frame.trim();
	const v8 = trimmed.startsWith("at ");
	const text = v8 ? trimmed.slice(3).trimStart() : trimmed;
	const paren = /^(.*?)\s+\((.*)\)$/.exec(text);
	const named = paren ?? (!v8 ? /^([^@/\\:]*)@(.*)$/.exec(text) : null);
	const name = (named?.[1] ?? "").trim();
	const location = named ? (named[2] ?? "") : text;
	const where = location.replace(/:\d+(?::\d+)?$/, "");
	const plugin = /^plugin:[^:/?#\s]+/.exec(where);
	const app = /^app:\/\/obsidian\.md(?=[/?#:]|$)/.exec(where);
	const origin = plugin?.[0] ?? app?.[0] ?? "(script)";
	return name ? `${name} ${origin}` : origin;
}

type PenKeyboardHold = { readonly release: () => void; readonly setPenMode: (on: boolean) => void };

const penQuietKeyboard = new WeakMap<object, PenKeyboardHold>();

const KEYBOARD_POLICY = "virtualkeyboardpolicy";

const penModeHolds = new WeakMap<object, () => void>();

const claimedPenDowns = new WeakMap<object, () => void>();

function rootGateBlocksNewTouch(root: HTMLElement, now: number): boolean {
	const [r] = liveRouters;
	return r !== undefined ? (r.constructor as typeof InlinePenRouter).rootGateBlocksNewTouch(root, now) : false;
}

function quietKeyboardForPen(content: HTMLElement, root: HTMLElement, whilePenOn = false): void {
	if (penQuietKeyboard.has(content)) return;
	const prior = content.getAttribute("inputmode");
	content.setAttribute("inputmode", "none");
	const android = Platform.isAndroidApp;
	const priorPolicy = android ? content.getAttribute(KEYBOARD_POLICY) : null;
	if (android) content.setAttribute(KEYBOARD_POLICY, "manual");
	const onDown = (e: Event) => {
		const type = (e as PointerEvent).pointerType;
		if (type === "pen") return;
		if (type === "touch" && rootGateBlocksNewTouch(root, performance.now())) return;
		release();
	};
	let lifts = false;
	const liftOnTouch = (on: boolean) => {
		if (on === lifts) return;
		lifts = on;
		if (on) {
			content.addEventListener("blur", release);
			root.addEventListener("pointerdown", onDown, { capture: true });
		} else {
			content.removeEventListener("blur", release);
			root.removeEventListener("pointerdown", onDown, { capture: true });
		}
	};
	const release = () => {
		penQuietKeyboard.delete(content);
		liftOnTouch(false);
		putBack(content, "inputmode", "none", prior);
		if (android) putBack(content, KEYBOARD_POLICY, "manual", priorPolicy);
	};
	penQuietKeyboard.set(content, { release, setPenMode: (on) => liftOnTouch(!on) });
	liftOnTouch(!whilePenOn);
}

function putBack(el: HTMLElement, name: string, ours: string, prior: string | null): void {
	if (el.getAttribute(name) !== ours) return;
	if (prior === null) el.removeAttribute(name);
	else el.setAttribute(name, prior);
}

function holdKeyboardAs(content: HTMLElement, root: HTMLElement, penMode: boolean): void {
	const held = penQuietKeyboard.get(content);
	if (held) held.setPenMode(penMode);
	else quietKeyboardForPen(content, root, penMode);
}

function releasePenKeyboardQuiet(content: object): void {
	penQuietKeyboard.get(content)?.release();
}

export function setKeyboardFocus(
	view: { focus(): void; readonly contentDOM: { blur(): void } },
	wanted: boolean
): void {
	if (wanted) {
		releasePenKeyboardQuiet(view.contentDOM);
		view.focus();
	} else {
		view.contentDOM.blur();
		syncPenKeyboardHold(view.contentDOM);
	}
}
