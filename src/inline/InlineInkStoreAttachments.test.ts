import { describe, expect, it } from "vitest";
import { InlineInkStore, type InlineInkHost } from "./InlineInkStore";
import { emptyPage } from "../model/PageData";
import { targetAt, type AttachmentRecord } from "./InkAttachments";

const DOC = "One line.\nThe word benzene here.\n";
const PATH = "attach-store.md";
const record = (id: string, y: number): AttachmentRecord => {
	const from = DOC.indexOf("benzene");
	return { v: 1, id, strokeIds: ["s1"], target: targetAt(DOC, from, from + 7, "range"), ref: { x: 0, y }, layout: { width: 600, font: 16 }, probe: { id: "s1", x: 1, y: 2 } };
};

function setup() {
	const store = new InlineInkStore();
	const writes: number[] = [];
	Object.defineProperty(store, "persist", { value: () => writes.push(1) });
	const rec = store.record(PATH);
	rec.pageId = "page-1";
	rec.basePage = { ...emptyPage("page-1"), attachments: [record("att-file", 20)] };
	return { store, rec, writes };
}

describe("attached groups in the store", () => {
	it("the file's list until the session changes it, then the session's, the same object each read", () => {
		const { store, rec } = setup();
		expect(store.attachments(PATH)).toBe(rec.basePage!.attachments);
		const mine = [record("att-1", 40)];
		store.setAttachments(PATH, mine, true);
		expect(store.attachments(PATH)).toBe(mine);
		expect(store.attachments(PATH)).toBe(store.attachments(PATH));
	});

	it("a target mapped through typing writes nothing; a real edit writes the page once", () => {
		const { store, rec, writes } = setup();
		const gen = rec.mutationGeneration;
		store.setAttachments(PATH, [record("att-file", 20)], false);
		expect(writes).toHaveLength(0);
		expect(rec.mutationGeneration).toBe(gen);
		store.setAttachments(PATH, [record("att-file", 60)], true);
		expect(writes).toHaveLength(1);
		expect(rec.mutationGeneration).toBe(gen + 1);
	});

	it("the page written carries the session's list over the file's, and the file's when the session has none", () => {
		const { store, rec } = setup();
		store.host = {} as InlineInkHost;
		expect(store.snapshot(rec)!.attachments).toEqual([record("att-file", 20)]);
		const mine = [record("att-1", 40)];
		store.setAttachments(PATH, mine, true);
		expect(store.snapshot(rec)!.attachments).toEqual(mine);
	});
});
