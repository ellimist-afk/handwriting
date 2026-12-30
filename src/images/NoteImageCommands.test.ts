import { expect, it, vi } from "vitest";
import { installRegisterExportCommands } from "../commands/RegisterExportCommands";
import { BUTTONS } from "../inline/MobileToolsButtons";
import { SelectionModel } from "../objects/SelectionModel";
import { noteSelectionColour } from "../inline/InkOverlayLifecycle";
import { InkOverlayPlugin } from "../inline/InkOverlay";
import type { HandwritingPlugin } from "../main";
import type { MobileToolsHost } from "../inline/MobileToolsHost";
import type { InkStroke } from "../ink/Stroke";

const image = { id: "a", x: 20, y: 20, width: 15, height: 15, z: 0 };
const stroke = { id: "s", createdAt: 1, width: 1, tool: "pen", color: "#111",
	points: [{ x: 7, y: 7, pressure: 1, t: 0 }, { x: 12, y: 12, pressure: 1, t: 5 }],
	bbox: { x: 6, y: 6, width: 7, height: 7 } } as InkStroke;

function setup(mode: string) {
	const selection = new SelectionModel();
	selection.selectByLasso([{x:0,y:0},{x:70,y:0},{x:70,y:70},{x:0,y:70}],
		mode === "image" ? [] : [stroke], [], () => null, mode === "ink" ? [] : [image], () => image);
	const commands = new Map<string, (checking: boolean) => boolean>();
	const clipboard = { value: "prior" };
	const overlay: InkOverlayPlugin = Object.assign(Object.create(InkOverlayPlugin.prototype), {
		selection, selectionDeleteKeys: { keydown: () => false }, retirePanSettle: vi.fn(), view: { state: { selection: { main: { empty: true } } } },
		copySelectedInk: () => { clipboard.value = "copied"; return 0; },
		cutSelectedInk: () => { clipboard.value = "cut"; return { kind: "empty" }; },
	});
	const host = { hasInkSelection: () => !selection.isEmpty, ...noteSelectionColour(overlay) } as MobileToolsHost;
	const plugin = { settings: {}, addCommand(cmd: {id: string; checkCallback: (check: boolean) => boolean}) {
		commands.set(cmd.id, cmd.checkCallback);
	}, activeInkSurface: () => ({kind:"inline",overlay}) } as unknown as HandwritingPlugin;
	installRegisterExportCommands(plugin);
	plugin.registerExportSelectionCommands();
	return { overlay, clipboard, host, commands };
}

for (const mode of ["ink", "image", "mixed"]) {
	it(mode + " selected members", () => {
		const { selection } = setup(mode).overlay;
		expect(selection.imageIds).toEqual(mode === "ink" ? [] : ["a"]);
		expect(selection.strokeIds).toEqual(mode === "image" ? [] : ["s"]);
	});
	for (const id of ["copy-selected-ink","cut-selected-ink","delete-selected-ink"]) {
		it(mode + " command " + id, () => {
			const { commands } = setup(mode);
			expect(commands.get(id)!(true)).toBe(id === "delete-selected-ink" || mode === "ink");
		});
		it(mode + " toolbar " + id, () => {
			const { host } = setup(mode);
			const button = BUTTONS.find(b => b.commandId === "handwriting:" + id);
			if (id === "cut-selected-ink") expect(button).toBeUndefined();
			else expect(button!.isEnabled!(host)).toBe(id === "delete-selected-ink" || mode === "ink");
		});
	}
	if (mode === "ink") continue;
	for (const action of ["copy", "cut"]) {
		it(mode + " refuses an assigned key for " + action, () => {
			const { commands, clipboard } = setup(mode);
			expect(commands.get(action + "-selected-ink")!(false)).toBe(false);
			expect(clipboard.value).toBe("prior");
		});
		for (const modifier of ["ctrlKey", "metaKey"]) it(mode + " consumes " + modifier + " " + action, () => {
			const { overlay, clipboard } = setup(mode);
			const preventDefault = vi.fn();
			const key = action === "copy" ? "c" : "x";
			expect(overlay.handleKeyDown({ key, [modifier]: true, preventDefault } as unknown as KeyboardEvent)).toBe(true);
			expect(preventDefault).toHaveBeenCalledOnce();
			expect(clipboard.value).toBe(mode === "mixed" && action === "copy" ? "copied" : "prior");
		});
	}
}
