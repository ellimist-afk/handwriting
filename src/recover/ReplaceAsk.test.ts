import { afterEach, describe, expect, it, vi } from "vitest";
const opened = vi.hoisted(() => [] as { contentEl: unknown; close(): void }[]);
const how = vi.hoisted(() => ({ asObsidian: false }));
vi.mock("obsidian", async (importOriginal) => {
	const { FakeDoc, FakeEl } = await import("../testUtils/fakeDom");
	const { openAsObsidianDoes } = await import("../testUtils/obsidianModalOpen");
	const firstButton = (el: InstanceType<typeof FakeEl>): InstanceType<typeof FakeEl> | undefined => {
		for (const c of el.children) {
			if (c.tagName === "button") return c;
			const inner = firstButton(c);
			if (inner) return inner;
		}
		return undefined;
	};
	class Modal {
		contentEl = new FakeEl("div", new FakeDoc());
		constructor(_app: unknown) {
			opened.push(this);
		}
		open(): void {
			if (how.asObsidian) openAsObsidianDoes(this, () => firstButton(this.contentEl));
			else this.onOpen();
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

function ask(): { buttons: FakeEl[]; focused: unknown[]; answer: Promise<boolean> } {
	const focused: unknown[] = [];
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

describe("the question before Restore, opened as Obsidian opens a box: the first button takes the keyboard when onOpen returns", () => {
	afterEach(() => {
		how.asObsidian = false;
		vi.useRealTimers();
	});

	it("Cancel holds the keyboard once open() has returned, when its task ends and 300 ms on, so Enter or Space answers no", async () => {
		how.asObsidian = true;
		vi.useFakeTimers();
		const q = ask();
		const last = (): FakeEl | undefined => q.focused[q.focused.length - 1] as FakeEl | undefined;
		expect(q.buttons.map((b) => b.textContent), "precondition: the two buttons, Restore first").toEqual(["Restore", "Cancel"]);
		expect(q.focused.map((e) => (e as FakeEl).textContent), "precondition: Obsidian's open put the keyboard on Restore").toContain("Restore");
		expect(last()?.textContent, "once open() has returned").toBe("Cancel");
		vi.advanceTimersByTime(0);
		expect(last()?.textContent, "when open()'s task has ended").toBe("Cancel");
		vi.advanceTimersByTime(300);
		expect(last()?.textContent, "300 ms on").toBe("Cancel");
		expect(last() === q.buttons[1], "the question's own Cancel button").toBe(true);
		last()?.fire("click");
		await expect(q.answer, "Enter or Space").resolves.toBe(false);
	});

	it("control: a click on Restore still answers yes, and closing it (Esc, a click outside) still answers no", async () => {
		how.asObsidian = true;
		const yes = ask();
		yes.buttons[0]?.fire("click");
		await expect(yes.answer, "Restore clicked").resolves.toBe(true);
		const closed = ask();
		opened[opened.length - 1]?.close();
		await expect(closed.answer, "closed without a button").resolves.toBe(false);
	});
});
