import { describe, expect, it } from "vitest";
import { SNAP_CHIP_CLASS, SnapChip, type ChipEvent } from "./SnapChip";

type Handler = (ev: ChipEvent & { preventDefault?: () => void }) => void;

class Node {
	readonly listeners = new Map<string, Handler[]>();
	readonly attrs = new Map<string, string>();
	readonly children: Node[] = [];
	parent: Node | null = null;
	constructor(readonly cls = "") {}
	createDiv(opts: { cls: string; text?: string }): Node {
		const el = new Node(opts.cls);
		el.parent = this;
		this.children.push(el);
		return el;
	}
	setCssStyles(): void {}
	setAttribute(name: string, value: string): void {
		this.attrs.set(name, value);
	}
	addEventListener(type: string, fn: Handler): void {
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
	}
	removeEventListener(type: string, fn: Handler): void {
		this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
	}
	contains(node: unknown): boolean {
		return node === this || this.children.some((k) => k.contains(node));
	}
	remove(): void {
		if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
		this.parent = null;
	}
	dispatch(type: string, target: unknown): boolean {
		let prevented = false;
		const ev = { type, target, stopPropagation: () => {}, preventDefault: () => (prevented = true) };
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
		return prevented;
	}
}

describe("audit 171: the Snap chip keeps focus on the note", () => {
	it("after a full click on the chip the editor still holds keyboard focus", () => {
		const parent = new Node("overlay");
		const guardRoot = new Node("root");
		const scroller = new Node("scroller");
		const keyRoot = new Node("document");
		const editor = { name: "editor" };
		const body = { name: "body" };
		let focus: unknown = editor;
		let taken = 0;
		const clock = { setTimeout: () => 1, clearTimeout: () => {} };

		const chip = new SnapChip();
		chip.offer({ parent, guardRoot, scroller, keyRoot, pane: { width: 800, height: 600 }, clock }, 100, 100, () => {
			taken++;
		});
		const el = parent.children.find((k) => k.cls === SNAP_CHIP_CLASS);
		expect(el, "the offer put a chip in the overlay").toBeDefined();
		expect(el!.attrs.get("tabindex"), "the chip is focusable, which is the precondition of the bug").toBe("-1");

		guardRoot.dispatch("pointerdown", el);
		el!.dispatch("pointerdown", el);
		const cancelledOnRoot = guardRoot.dispatch("mousedown", el);
		const cancelledOnChip = el!.dispatch("mousedown", el);
		if (!cancelledOnRoot && !cancelledOnChip) focus = el;
		el!.dispatch("mouseup", el);
		el!.dispatch("click", el);
		if (focus === el) focus = body;

		expect(taken, "the click took the snap").toBe(1);
		expect(chip.showing, "the offer is gone after the click").toBe(false);
		expect(focus, "focus fell to the body, so Ctrl+Z reaches nothing").toBe(editor);
	});
});
