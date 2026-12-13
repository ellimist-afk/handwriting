// The recover command's palette name and its window's title: the palette shows the new name under the old id; the window keeps its title.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ opened: [] as unknown[] }));
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Modal: class {
		title = "";
		contentEl: unknown = null;
		constructor(readonly app: unknown) {}
		setTitle(text: string): this {
			this.title = text;
			return this;
		}
		open(): void {
			seen.opened.push(this);
		}
		close(): void {}
	},
}));
import { installFakeWindow } from "../../test/routerHarness";
import { HandwritingPlugin } from "../main";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { FindInkModal } from "./FindInkModal";

type Deps = Parameters<HandwritingPlugin["registerCommands"]>[0];
type BarePlugin = {
	addCommand(command: { id: string; name: string }): unknown;
	settings: { colorSizeCommands: boolean; devDiagnostics: boolean };
	gatedCommandDefs: Map<string, unknown>;
	registerCommands(deps: Deps): void;
};

/** Runs the real registerCommands on a bare plugin and gives each command's id and name, in order. */
function registered(): { id: string; name: string }[] {
	const plugin = Object.create(HandwritingPlugin.prototype) as BarePlugin;
	const out: { id: string; name: string }[] = [];
	plugin.addCommand = (command) => {
		out.push({ id: command.id, name: command.name });
		return command;
	};
	plugin.settings = { colorSizeCommands: false, devDiagnostics: false };
	plugin.gatedCommandDefs = new Map();
	const quiet = (): void => {};
	plugin.registerCommands({
		TRACE_UPLOAD_URL: "",
		loadedBuild: (version) => ({ version, sourceCommit: "", sourceTree: "", dirtyStatus: "", verified: false }),
		penInkCommandHost: {} as Deps["penInkCommandHost"],
		penToggleNoticeText: (on) => String(on),
		platformOs: () => "",
		showPenToggleNotice: quiet,
		showEraserToggleNotice: quiet,
		showLassoToggleNotice: quiet,
		showSpaceToggleNotice: quiet,
		showPanToggleNotice: quiet,
		showMouseInkToggleNotice: quiet,
	});
	return out;
}

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	seen.opened.length = 0;
});
afterEach(() => {
	undoWindow();
});

describe("the recover command's name and its window's title", () => {
	it("the palette lists Ink recovery window (recover lost ink) under the old id; the window it opens is titled Recover ink", () => {
		const recover = registered().filter((c) => c.id === "find-orphaned-ink");
		expect(recover, "one command under the old id, with the new name").toEqual([{ id: "find-orphaned-ink", name: "Ink recovery window (recover lost ink)" }]);
		const modal = new FindInkModal({} as never, { rows: [], unchecked: false } as never, { isDesktopApp: false, getFullPath: (p: string) => p, reveal: () => {}, show: () => {}, copy: () => Promise.resolve() }, () => Promise.resolve(true));
		(modal as unknown as { contentEl: FakeEl }).contentEl = new FakeEl("div", new FakeDoc());
		modal.onOpen();
		expect((modal as unknown as { title: string }).title, "the window keeps its title").toBe("Recover ink");
	});
});
