// The question before Restore on screen: which button has the keyboard when it opens, and what each button answers.
import { afterEach, describe, expect, it, vi } from "vitest";
const opened = vi.hoisted(() => [] as { contentEl: unknown }[]);
vi.mock("obsidian", async (importOriginal) => {
	const { FakeDoc, FakeEl } = await import("../testUtils/fakeDom");
	class Modal {
		contentEl = new FakeEl("div", new FakeDoc());
		constructor(_app: unknown) {
			opened.push(this);
		}
		open(): void {
			this.onOpen();
		}
		close(): void {
			this.onClose();
		}
		onOpen(): void {}
		onClose(): void {}
	}
	return { ...(await importOriginal<Record<string, unknown>>()), Modal };
});
import { FakeEl } from "../testUtils/fakeDom";
import { replaceHostFor } from "./ReplaceInkHost";

afterEach(() => {
	vi.restoreAllMocks();
	opened.length = 0;
});

const PLUGIN = { app: { vault: { adapter: {} } }, store: {} } as never;

/** Opens the question and gives back its buttons, the elements focused while it opened, and its answer. */
function ask(): { buttons: FakeEl[]; focused: unknown[]; answer: Promise<boolean> } {
	const focused: unknown[] = [];
	// A fake button takes no focus by itself (tabIndex -1), so each call is recorded instead.
	vi.spyOn(Object.getPrototypeOf(FakeEl.prototype) as { focus(): void }, "focus").mockImplementation(function (this: unknown) {
		focused.push(this);
	});
	const answer = replaceHostFor(PLUGIN, {} as never).confirm("You deleted this ink on Dec 1 at 11:16:42 AM. Restore it to Lecture notes?");
	const content = opened[opened.length - 1]?.contentEl as FakeEl;
	const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((c) => [c, ...all(c)]);
	return { buttons: all(content).filter((e) => e.tagName === "button"), focused, answer };
}

describe("the question before Restore", () => {
	it("opens with the keyboard on Cancel, as Delete all's question does; Cancel answers no and Restore answers yes", async () => {
		const no = ask();
		expect(no.buttons.map((b) => b.textContent), "precondition: the two buttons").toEqual(["Restore", "Cancel"]);
		expect(no.focused.map((e) => (e as FakeEl).textContent), "Cancel, and only Cancel, takes the keyboard").toEqual(["Cancel"]);
		expect(no.focused[0] === no.buttons[1], "the question's own Cancel button").toBe(true);
		no.buttons[1]?.fire("click");
		await expect(no.answer).resolves.toBe(false);
		const yes = ask();
		yes.buttons[0]?.fire("click");
		await expect(yes.answer, "control: Restore").resolves.toBe(true);
	});
});
