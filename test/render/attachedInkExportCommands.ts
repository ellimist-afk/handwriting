import { installRegisterExportCommands } from "../../src/commands/RegisterExportCommands";
import { svgCopyHost } from "../../src/export/AutoSvgCopyHost";
import type { InkStroke } from "../../src/ink/Stroke";
import type { HandwritingPlugin } from "../../src/main";

type Command = { id: string; checkCallback?: (checking: boolean) => boolean };

export function registerExports(path: string, active: () => object): { run: (what: "svg" | "pdf") => Promise<string>; copied: () => readonly InkStroke[] } {
	const commands = new Map<string, Command>();
	let wrote: (text: string) => void = () => {};
	const plugin = {
		addCommand: (c: Command) => { commands.set(c.id, c); return c; },
		settings: { exportPage: "white" },
		firstFreePath: async (candidate: (n: number) => string) => candidate(1),
		app: {
			workspace: { getActiveFile: () => ({ path, extension: "md" }), get activeEditor() { return active(); } },
			vault: { create: async (_path: string, text: string) => { wrote(text); return {}; }, createBinary: async (_path: string, data: ArrayBuffer) => { wrote(new TextDecoder("latin1").decode(data)); return {}; } },
		},
	};
	installRegisterExportCommands(plugin as unknown as HandwritingPlugin);
	(plugin as unknown as HandwritingPlugin).registerExportSelectionCommands();
	const run = (what: "svg" | "pdf") => {
		const written = new Promise<string>((resolve) => { wrote = resolve; });
		if (!commands.get(`export-ink-${what}`)?.checkCallback?.(false)) throw new Error("the export was not offered");
		return written;
	};
	return { run, copied: () => svgCopyHost(plugin as unknown as HandwritingPlugin, () => true).strokes(path)! };
}
