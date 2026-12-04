// A double click on Restore or New note in the Recover ink list starts its work once while the first click's work runs.
import { describe, expect, it, vi } from "vitest";
vi.mock("obsidian", () => ({
	Modal: class {
		constructor(_app: unknown) {}
		setTitle(): this {
			return this;
		}
	},
	Notice: class {
		constructor(_text: string) {}
	},
	Platform: { isDesktopApp: false },
}));
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import type { FindInkResult, FoundRow, ShowFileHost } from "./FindInk";
import { FindInkModal } from "./FindInkModal";

const PHONE: ShowFileHost = { isDesktopApp: false, getFullPath: (p) => p, reveal: () => {}, show: () => {}, copy: () => Promise.resolve() };

const NOTE: FoundRow = {
	path: ".handwriting/trash/X-5000.json",
	where: "trash",
	kind: "trash",
	pageId: "X",
	presentation: false,
	pdf: false,
	notes: ["Lecture notes.md"],
	pdfPaths: [],
	olderPdfVersion: false,
	pdfGone: false,
	readStamp: "ab",
	canPutBack: true,
	strokes: 2,
	textBoxes: 0,
	images: 0,
	readable: true,
	date: new Date(2026, 11, 1, 11, 12, 5).getTime(),
};

const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((c) => [c, ...all(c)]);

/** Opens the list on one note row; Restore and New note each wait until `finish` is called, as a slow disk would. */
function open() {
	const calls = { restore: 0, newNote: 0 };
	const waiting: ((made: boolean) => void)[] = [];
	const slow = (key: keyof typeof calls) => (): Promise<boolean> => {
		calls[key]++;
		return new Promise<boolean>((resolve) => waiting.push(resolve));
	};
	const result: FindInkResult = { ready: true, rows: [NOTE], unchecked: false };
	const modal = new FindInkModal({} as never, result, PHONE, () => Promise.resolve(true), slow("restore"), slow("newNote"));
	let closes = 0;
	Object.assign(modal, { close: () => void closes++ });
	const content = new FakeEl("div", new FakeDoc());
	(modal as unknown as { contentEl: FakeEl }).contentEl = content;
	modal.onOpen();
	/** A click the way the browser sends it: a disabled button gets none. */
	const click = (text: string): void => {
		const button = all(content).find((e) => e.tagName === "button" && e.textContent === text);
		expect(button, text).toBeDefined();
		if (button!.disabled || button!.hasAttribute("disabled")) return;
		button!.fire("click");
	};
	const finish = async (made: boolean): Promise<void> => {
		for (const resolve of waiting.splice(0)) resolve(made);
		for (let i = 0; i < 5; i++) await Promise.resolve();
	};
	return { calls, click, finish, closed: () => closes };
}

describe("Recover ink: a double click runs the button's work once", () => {
	it.each(["New note", "Restore"] as const)("%s: two clicks before the first finishes start one run", async (text) => {
		const list = open();
		list.click(text);
		list.click(text);
		const key = text === "Restore" ? "restore" : "newNote";
		expect(list.calls[key], "runs started by a double click").toBe(1);
		await list.finish(true);
		expect(list.closed(), "the list closes once").toBe(1);
	});
});
