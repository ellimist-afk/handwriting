import { describe, expect, it } from "vitest";
import {
	EmptyPageNoticeGate,
	emptyPageNoticeText,
	inkChangeRearmsNotice,
} from "./EmptyPageNotice";
import { inlineInk } from "./InkOverlay";
import { notifyInkChanged } from "./InkEvents";
import { mountOverlay } from "./mountRig.test.util";

describe("emptyPageNoticeText", () => {
	it("names the tool that refused", () => {
		expect(emptyPageNoticeText("none", "erase")).toBe(
			"Handwriting: no ink on the page to erase"
		);
		expect(emptyPageNoticeText("none", "select")).toBe(
			"Handwriting: no ink on the page to select"
		);
	});

	it("says nothing about a page that has ink", () => {
		expect(emptyPageNoticeText("ink", "erase")).toBeNull();
		expect(emptyPageNoticeText("ink", "select")).toBeNull();
	});

	it("says nothing about a page the store has not read yet", () => {
		expect(emptyPageNoticeText("unknown", "erase")).toBeNull();
		expect(emptyPageNoticeText("unknown", "select")).toBeNull();
	});
});

describe("EmptyPageNoticeGate", () => {
	it("speaks once, then stays quiet however long the scrub lasts", () => {
		const gate = new EmptyPageNoticeGate();
		expect(gate.claim("note.md", "erase")).toBe(true);
		for (let i = 0; i < 20; i++) expect(gate.claim("note.md", "erase")).toBe(false);
	});

	it("the eraser's refusal and the lasso's are two pieces of news", () => {
		const gate = new EmptyPageNoticeGate();
		expect(gate.claim("note.md", "erase")).toBe(true);
		expect(gate.claim("note.md", "select")).toBe(true);
		expect(gate.claim("note.md", "erase")).toBe(false);
		expect(gate.claim("note.md", "select")).toBe(false);
	});

	it("a different note has heard nothing", () => {
		const gate = new EmptyPageNoticeGate();
		expect(gate.claim("a.md", "erase")).toBe(true);
		expect(gate.claim("b.md", "erase")).toBe(true);
		expect(gate.claim("a.md", "erase")).toBe(false);
	});

	it("ink changing on a note makes both its refusals news again", () => {
		const gate = new EmptyPageNoticeGate();
		gate.claim("a.md", "erase");
		gate.claim("a.md", "select");
		gate.claim("b.md", "erase");

		gate.forget("a.md");

		expect(gate.claim("a.md", "erase")).toBe(true);
		expect(gate.claim("a.md", "select")).toBe(true);
		expect(gate.claim("b.md", "erase")).toBe(false);
	});

	it("ink arriving re-arms the refusal; the page being emptied does not", () => {
		expect(inkChangeRearmsNotice("ink"), "ink arrived and the gate stayed shut").toBe(true);
		expect(
			inkChangeRearmsNotice("none"),
			"the page was emptied and the gate re-armed, so the next landing speaks"
		).toBe(false);
		expect(
			inkChangeRearmsNotice("unknown"),
			"an unread sidecar re-armed the gate; nothing is known about that note yet"
		).toBe(false);
	});

	it("the overlay re-arms through this rule, not on any ink change", () => {
		const path = "empty-page-notice-rearm.md";
		const m = mountOverlay(path);
		try {
			const gate = m.o.emptyNotice as EmptyPageNoticeGate;
			expect(gate.claim(path, "erase"), "precondition: the first refusal speaks").toBe(true);
			expect(gate.claim(path, "erase"), "precondition: the next one on the same note is quiet").toBe(false);

			notifyInkChanged(path);
			expect(
				gate.claim(path, "erase"),
				"the ink-change subscription forgets the notice without asking whether ink arrived"
			).toBe(false);

			inlineInk.commitGesture(path, [
				{
					id: "rearm-1",
					tool: "pen",
					color: "#000000",
					width: 2,
					points: [
						{ x: 10, y: 10, pressure: 0.5, t: 0 },
						{ x: 20, y: 20, pressure: 0.5, t: 8 },
					],
					bbox: { x: 10, y: 10, width: 10, height: 10 },
					createdAt: 1,
				},
			]);
			expect(gate.claim(path, "erase"), "ink arrived and the notice was never re-armed").toBe(true);
		} finally {
			m.destroy();
		}
	});

	it("forgetAll clears every note, for a switch or a teardown", () => {
		const gate = new EmptyPageNoticeGate();
		gate.claim("a.md", "erase");
		gate.claim("b.md", "select");

		gate.forgetAll();

		expect(gate.claim("a.md", "erase")).toBe(true);
		expect(gate.claim("b.md", "select")).toBe(true);
	});

	it("a surface with no file behind it never speaks and never remembers", () => {
		const gate = new EmptyPageNoticeGate();
		expect(gate.claim(null, "erase")).toBe(false);
		expect(gate.claim(null, "erase")).toBe(false);
		expect(gate.claim("note.md", "erase")).toBe(true);
	});
});
