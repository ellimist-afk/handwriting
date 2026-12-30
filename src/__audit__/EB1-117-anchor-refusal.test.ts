import { describe, expect, it } from "vitest";
import type { EditorView } from "@codemirror/view";
import { documentAnchorRefused, mountDocumentAnchor, refuseDocumentAnchor } from "../inline/DocumentAnchor";

function tab(path: string) {
	let note = path;
	let hostReads = 0;
	const view = {
		state: { field: () => ({ file: { path: note } }) },
		contentDOM: {
			get parentElement() {
				hostReads++;
				return null;
			},
		},
		scrollDOM: {},
	} as unknown as EditorView;
	return {
		view,
		open(next: string) {
			note = next;
		},
		hostReads: () => hostReads,
	};
}

const detail = { implied: 10, shipped: 12, bar: 0.5, reason: "theme shifted .cm-content" };

describe("audit 117 control: the refused note stays refused", () => {
	it("a mount on the same note stops at the refusal", () => {
		const t = tab("Themed.md");
		refuseDocumentAnchor(t.view, detail);
		expect(mountDocumentAnchor(t.view)).toBeNull();
		expect([documentAnchorRefused(t.view), t.hostReads()]).toEqual([true, 0]);
	});
});

describe("audit 117 probe: the refusal ends when the tab opens another note", () => {
	it("another note in the same tab is not refused, and its mount looks for a host again", () => {
		const t = tab("Themed.md");
		refuseDocumentAnchor(t.view, detail);
		t.open("Plain.md");
		mountDocumentAnchor(t.view);
		expect({ refused: documentAnchorRefused(t.view), mountTried: t.hostReads() > 0 }).toEqual({
			refused: false,
			mountTried: true,
		});
	});
});
