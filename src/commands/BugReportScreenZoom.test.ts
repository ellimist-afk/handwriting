/** The bug report carries the device's screen size and each open note's scale and zoom, at send and on each pen trace row. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ captured: [] as Record<string, unknown>[] }));

vi.mock("../inline/InlinePenRouter", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	captureInlinePenTrace: vi.fn((context: Record<string, unknown>) => {
		mocks.captured.push(context);
		throw new Error("capture recorded");
	}),
}));
vi.mock("../inline/InkOverlay", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	refreshAllStrips: vi.fn(),
}));

import { HandwritingPlugin } from "../main";
import { instances } from "../inline/InkOverlayRegistry";
import { captureInlinePenTrace, clearInlinePenTrace, tr } from "../inline/InlinePenRouterTrace";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import type { InkOverlayPlugin } from "../inline/InkOverlay";

type Command = { id: string; name: string; callback?: () => unknown };

const inNote = { nodeType: 1 };
const offNote = { nodeType: 1 };
const note = {
	scale: 1.5,
	cssScale: 1.25,
	fontZoom: 1.2,
	view: { scaleX: 1.25, scaleY: 1.25, dom: { contains: (n: unknown) => n === inNote } },
	camera: { zoom: 2 },
} as unknown as InkOverlayPlugin;

function pen(target: unknown): PointerEvent {
	return { pointerId: 1, pointerType: "pen", buttons: 1, button: 0, pressure: 0.5, clientX: 10, clientY: 20, tiltX: 0, tiltY: 0, timeStamp: 5, target } as unknown as PointerEvent;
}

/** The plugin with its diagnostics commands registered, as main.ts registers them. */
function registered(): Map<string, Command> {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown> & {
		registerDiagCommands(deps: unknown): void;
	};
	const commands = new Map<string, Command>();
	Object.assign(plugin, {
		addCommand: (command: Command) => {
			commands.set(command.name, command);
			return command;
		},
		settings: { devDiagnostics: false },
		manifest: { version: "0.0.0-test" },
		guardEmptyTrace: () => false,
		syncRecordingBadge: () => {},
	});
	plugin.registerDiagCommands({
		TRACE_UPLOAD_URL: "",
		loadedBuild: (version: string) => ({ version, sourceCommit: "", sourceTree: "", dirtyStatus: "", verified: false }),
		platformOs: () => "",
	});
	return commands;
}

beforeEach(() => {
	mocks.captured.length = 0;
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("screen", { width: 2880, height: 1920 });
});
afterEach(() => {
	instances.delete(note);
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.unstubAllGlobals();
});

describe("the bug report carries the screen size and the note's scale and zoom", () => {
	it("Bug report: send hands the capture the device's screen size and, for each open note, its scale and zoom", () => {
		const send = registered().get("Bug report: send");
		expect(send?.callback, "premise: Bug report: send is registered").toBeTypeOf("function");
		expect(instances.size, "premise: no note open before the stand-in").toBe(0);
		instances.add(note);

		expect(() => send!.callback!(), "premise: the report reached the capture").toThrow("capture recorded");

		expect(mocks.captured, "premise: one capture").toHaveLength(1);
		expect(mocks.captured[0]!.screen, "the bug report does not carry the screen size").toEqual({ w: 2880, h: 1920 });
		expect(mocks.captured[0]!.notes, "the bug report does not carry the note's scale and zoom").toEqual([
			{ scale: 1.5, cssScale: 1.25, fontZoom: 1.2, scaleX: 1.25, scaleY: 1.25, cameraZoom: 2 },
		]);
	});

	it("each pen trace row on a note carries that note's scale and zoom; a row off every note carries none", () => {
		registered();
		expect(instances.size, "premise: no note open before the stand-in").toBe(0);
		instances.add(note);
		clearInlinePenTrace();
		setDiagnosticsEnabled(true);

		tr("pointerdown", pen(inNote));
		tr("window-pointerdown", pen(offNote));

		const rows = captureInlinePenTrace({}).events;
		expect(rows.map((r) => r.type), "premise: both rows recorded").toEqual(["pointerdown", "window-pointerdown"]);
		expect([rows[0]!.scale, rows[0]!.zoom], "the row on the note does not carry its scale and zoom").toEqual([1.5, 2]);
		expect("scale" in rows[1]! || "zoom" in rows[1]!, "the row off every note carries a scale").toBe(false);
	});
});
