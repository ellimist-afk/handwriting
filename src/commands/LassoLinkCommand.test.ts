import { beforeEach, describe, expect, it, vi } from "vitest";

const notices: string[] = [];
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return { ...actual, Notice: class { constructor(message: string) { notices.push(message); } } };
});

import { HandwritingPlugin } from "../main";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { attachmentMembership, targetAt, type AttachmentRecord } from "../inline/InkAttachments";
import { ALWAYS_COMMANDS } from "../CommandPaletteSplit";

type Command = { id: string; name: string; checkCallback(checking: boolean): boolean };
type Answer = "linked" | "refused" | "cancelled";
const ID = "lasso-link-to-note";
const PATH = "lasso-link-command.md";
const DOC = "first line words";
const group: AttachmentRecord = { v: 1, id: "g1", strokeIds: ["a", "b"], target: targetAt(DOC, 0, 10, "paragraph"), ref: { x: 0, y: 0 }, layout: { width: 900, font: 16 }, probe: { id: "a", x: 0, y: 0 } };
const two: AttachmentRecord[] = [group, { ...group, id: "g2", strokeIds: ["c"], probe: { id: "c", x: 0, y: 0 } }];
let revision = 0;

function rig(
	sel: { strokes?: string[]; boxes?: string[]; images?: string[] },
	surfaceKind: "inline" | "pdf" | null = "inline",
	pdf: { identified?: boolean; ready?: boolean; carrying?: boolean } = {},
	list: AttachmentRecord[] = [group],
) {
	const rec = inlineInk.record(PATH);
	rec.attachments = list;
	const calls: string[] = [];
	const strokeIds = sel.strokes ?? [], boxIds = sel.boxes ?? [], imageIds = sel.images ?? [];
	const size = strokeIds.length + boxIds.length + imageIds.length;
	const selection = { strokeIds, boxIds, imageIds, size, revision: ++revision, isEmpty: size === 0 };
	const linkSelected = (): Promise<Answer> | null => (calls.push("link"), Promise.resolve("linked"));
	const overlay = {
		filePath: () => PATH,
		lineAnchors: { follow: { setList: () => {}, memberMap: attachmentMembership(list) } },
		selection,
		attachSelected: () => (calls.push("attach"), true),
		detachSelected: () => (calls.push("detach"), true),
		openAttachPick: () => void calls.push("pick"),
		linkSelected,
	};
	const controller = {
		identified: pdf.identified ?? true,
		inkReady: () => pdf.ready ?? true,
		openingCarries: () => pdf.carrying ?? false,
		hasSelection: strokeIds.length > 0,
		selection,
		linkSelected,
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as { addCommand(c: Command): Command; registerExportSelectionCommands(): void; activeInkSurface(): unknown };
	const commands = new Map<string, Command>();
	plugin.addCommand = (c) => (commands.set(c.id, c), c);
	plugin.activeInkSurface = () => (surfaceKind === "inline" ? { kind: "inline", overlay } : surfaceKind === "pdf" ? { kind: "pdf", controller } : null);
	plugin.registerExportSelectionCommands();
	const link = commands.get(ID);
	expect(link, "the link command is registered").toBeDefined();
	return { link: link!, calls };
}

describe("Lasso: link to a note", () => {
	beforeEach(() => void (notices.length = 0));

	it("L5: on a note, listed with strokes selected; not with none, not with a text box or a picture in it, not over two groups", () => {
		const r = rig({});
		expect(r.link.name, "the command's name").toBe("Lasso: link to a note");
		const at = ALWAYS_COMMANDS.findIndex((c) => c.id === ID);
		expect(ALWAYS_COMMANDS[at]?.name, "in the always-listed table under its name").toBe("Lasso: link to a note");
		expect(ALWAYS_COMMANDS[at - 1]?.id, "in the always-listed table, just after detach-ink").toBe("detach-ink");
		const listed = (sel: Parameters<typeof rig>[0], list?: AttachmentRecord[]) => rig(sel, "inline", {}, list).link.checkCallback(true);
		expect(listed({ strokes: ["free"] }), "free ink").toBe(true);
		expect(listed({ strokes: ["a", "b"] }), "one whole group").toBe(true);
		expect(listed({ strokes: ["a", "free"] }), "a group and free ink").toBe(true);
		expect(listed({}), "nothing selected").toBe(false);
		expect(listed({ strokes: ["free"], boxes: ["box1"] }), "ink and a text box").toBe(false);
		expect(listed({ boxes: ["box1"] }), "a text box alone").toBe(false);
		expect(listed({ strokes: ["free"], images: ["img1"] }), "ink and a picture").toBe(false);
		expect(listed({ strokes: ["a", "c"] }, two), "two groups: no Attach, so no link").toBe(false);
		expect(rig({ strokes: ["free"] }, null).link.checkCallback(true), "no ink surface").toBe(false);
	});

	it("L5: on a note, running it calls the overlay's link once; checking calls nothing", () => {
		const r = rig({ strokes: ["free"] });
		expect(r.link.checkCallback(true), "listed").toBe(true);
		expect(r.calls, "checking runs nothing").toEqual([]);
		r.link.checkCallback(false);
		expect(r.calls, "running it calls the overlay's link, and nothing else").toEqual(["link"]);
	});

	describe("PDF", () => {
		it("L5: on a PDF, listed with strokes selected, not with none; running it calls the controller's link", () => {
			const r = rig({ strokes: ["p1"] }, "pdf");
			expect(r.link.checkCallback(true), "strokes selected on a PDF").toBe(true);
			expect(r.calls, "checking runs nothing").toEqual([]);
			r.link.checkCallback(false);
			expect(r.calls, "running it calls the controller's link").toEqual(["link"]);
			expect(rig({}, "pdf").link.checkCallback(true), "nothing selected on a PDF").toBe(false);
		});

		it("N8: a PDF not identified yet: not listed, and running it links nothing", () => {
			const r = rig({ strokes: ["p1"] }, "pdf", { identified: false });
			expect(r.link.checkCallback(true), "not listed before the document has an id").toBe(false);
			r.link.checkCallback(false);
			expect(r.calls, "no link made").toEqual([]);
		});

		it("N8: a PDF whose ink is not ready, or still carrying: not listed, or refused with a notice and no link", () => {
			const gates: [string, { ready?: boolean; carrying?: boolean }][] = [["ink not ready", { ready: false }], ["carrying older ink", { carrying: true }]];
			for (const [name, gate] of gates) {
				notices.length = 0;
				const r = rig({ strokes: ["p1"] }, "pdf", gate);
				const listed = r.link.checkCallback(true);
				r.link.checkCallback(false);
				expect(r.calls, `${name}: no link made`).toEqual([]);
				if (listed) expect(notices.length, `${name}: listed, so running it says why it refused`).toBeGreaterThan(0);
			}
		});
	});
});
