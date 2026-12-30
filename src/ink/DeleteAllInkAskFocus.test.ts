import { afterEach, describe, expect, it, vi } from "vitest";
const opened = vi.hoisted(() => [] as { contentEl: unknown; opening: Promise<unknown> }[]);
vi.mock("obsidian", async (importOriginal) => {
	const { FakeDoc, FakeEl } = await import("../testUtils/fakeDom");
	const { openAsObsidianDoes } = await import("../testUtils/obsidianModalOpen");
	const doc = new FakeDoc();
	const firstButton = (el: InstanceType<typeof FakeEl>): InstanceType<typeof FakeEl> | undefined => {
		for (const c of el.children) {
			if (c.tagName === "button") return c;
			const inner = firstButton(c);
			if (inner) return inner;
		}
		return undefined;
	};
	class Modal {
		titleEl = new FakeEl("div", doc);
		contentEl = new FakeEl("div", doc);
		opening: Promise<unknown> = Promise.resolve();
		constructor(_app: unknown) {
			opened.push(this);
		}
		open(): void {
			this.opening = Promise.resolve(openAsObsidianDoes(this as { onOpen(): unknown }, () => firstButton(this.contentEl)));
		}
		close(): void {
			this.onClose();
		}
		onOpen(): unknown {
			return undefined;
		}
		onClose(): void {}
	}
	return { ...(await importOriginal<Record<string, unknown>>()), Modal };
});
import { FakeEl } from "../testUtils/fakeDom";
import { ConfirmDeleteInkModal } from "./DeleteAllInk";

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	opened.length = 0;
});

async function openQuestion(onConfirm: () => void): Promise<{ buttons: FakeEl[]; focused: FakeEl[] }> {
	const focused: FakeEl[] = [];
	vi.spyOn(Object.getPrototypeOf(FakeEl.prototype) as { focus(): void }, "focus").mockImplementation(function (this: FakeEl) {
		focused.push(this);
	});
	new ConfirmDeleteInkModal({} as never, 3, "note", onConfirm, async () => ".handwriting/trash").open();
	const box = opened[opened.length - 1]!;
	await box.opening;
	const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((c) => [c, ...all(c)]);
	return { buttons: all(box.contentEl as FakeEl).filter((e) => e.tagName === "button"), focused };
}

describe("the question before Delete all ink, opened as Obsidian opens a box: the first button takes the keyboard when onOpen returns", () => {
	it("Cancel holds the keyboard once the question is built, when that task ends and 300 ms on, so Enter or Space deletes nothing", async () => {
		vi.useFakeTimers();
		const deleted = vi.fn();
		const q = await openQuestion(deleted);
		const last = (): FakeEl | undefined => q.focused[q.focused.length - 1];
		expect(q.buttons.map((b) => b.textContent), "precondition: the two buttons, Delete all ink first").toEqual(["Delete all ink", "Cancel"]);
		expect(last()?.textContent, "once the question is built").toBe("Cancel");
		vi.advanceTimersByTime(0);
		expect(last()?.textContent, "when that task has ended").toBe("Cancel");
		vi.advanceTimersByTime(300);
		expect(last()?.textContent, "300 ms on").toBe("Cancel");
		expect(last() === q.buttons[1], "the question's own Cancel button").toBe(true);
		last()?.fire("click");
		expect(deleted, "Enter or Space").not.toHaveBeenCalled();
	});

	it("control: a click on Delete all ink still deletes", async () => {
		const deleted = vi.fn();
		const q = await openQuestion(deleted);
		q.buttons[0]?.fire("click");
		expect(deleted, "Delete all ink clicked").toHaveBeenCalledTimes(1);
	});
});
