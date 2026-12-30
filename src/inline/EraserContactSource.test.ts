import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: string) {
				notices.messages.push(message);
			}
		},
	};
});

import { codeOnly } from "../CodeOnly";
import type { InkStroke } from "../ink/Stroke";
import { inlineInk } from "./InkOverlay";
import { mountOverlay } from "./mountRig.test.util";
import { resetTipModeForTest } from "./TipMode";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

function code(file: string): string {
	const text = ALL_TS[file];
	if (text === undefined) throw new Error(`not in the source scan: ${file}`);
	return codeOnly(text);
}

const EMPTY_ERASE = "Handwriting: no ink on the page to erase";

type Modifiers = { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean };
const MODIFIER_SETS: ReadonlyArray<readonly [string, Modifiers]> = [
	["no modifier", {}],
	["ctrl", { ctrlKey: true }],
	["meta", { metaKey: true }],
	["alt", { altKey: true }],
	["shift", { shiftKey: true }],
	["every modifier", { ctrlKey: true, metaKey: true, altKey: true, shiftKey: true }],
];

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 10, y: 10, pressure: 0.5, t: 0 },
			{ x: 20, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: 10, y: 10, width: 10, height: 10 },
		createdAt: 0,
	} as InkStroke;
}

function contactRig(path: string) {
	const executeCommandById = vi.fn();
	const app = { commands: { executeCommandById } };
	const g = globalThis as { app?: unknown };
	const hadApp = "app" in g;
	const oldApp = g.app;
	g.app = app;
	let m: ReturnType<typeof mountOverlay>;
	try {
		m = mountOverlay(path, { app });
	} catch (e) {
		if (hadApp) g.app = oldApp;
		else delete g.app;
		throw e;
	}
	const o = m.o as Record<string, unknown> & {
		penDown(sample: unknown, ev: unknown): void;
		penUp(ev?: unknown): void;
		mode: string;
	};
	const sample = { x: 60, y: 60, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
	return {
		executeCommandById,
		contact(end: "eraser" | "nib", mods: Modifiers = {}): string {
			const ev = {
				pointerType: "pen",
				buttons: end === "eraser" ? 32 : 1,
				button: end === "eraser" ? 5 : 0,
				clientX: sample.x,
				clientY: sample.y,
				ctrlKey: false,
				metaKey: false,
				altKey: false,
				shiftKey: false,
				...mods,
			};
			o.penDown(sample, ev);
			const mode = o.mode;
			o.penUp({ ...ev, buttons: 0 });
			return mode;
		},
		done() {
			try {
				m.destroy();
			} finally {
				if (hadApp) g.app = oldApp;
				else delete g.app;
			}
		},
	};
}

describe("the eraser contact path", () => {
	beforeEach(() => {
		resetTipModeForTest();
		notices.messages = [];
	});
	afterEach(() => resetTipModeForTest());

	it("reaches no palette command, however many contacts a scrub makes", () => {
		for (const [path, ink] of [["eraser-scrub-empty.md", false], ["eraser-scrub-inked.md", true]] as const) {
			if (ink) inlineInk.commitGesture(path, [stroke(`${path}-1`)]);
			const rig = contactRig(path);
			try {
				for (let i = 0; i < 5; i++) {
					expect(rig.contact("eraser", { ctrlKey: true }), "precondition: the eraser end erased").toBe("erase");
				}
				expect(rig.executeCommandById, `an eraser scrub on ${path} ran a palette command`).not.toHaveBeenCalled();
			} finally {
				rig.done();
			}
		}
	});

	it("says its one thing through the gate, so a scrub cannot repeat it", () => {
		const rig = contactRig("eraser-says-once.md");
		try {
			for (let i = 0; i < 5; i++) rig.contact("eraser", { ctrlKey: true });
		} finally {
			rig.done();
		}
		expect(notices.messages, "a five-contact scrub on an empty note did not say its sentence exactly once").toEqual([EMPTY_ERASE]);
	});

	it("still decides erase-vs-ink from the pen alone, never from a modifier", () => {
		const rig = contactRig("eraser-modifiers.md");
		try {
			for (const [name, mods] of MODIFIER_SETS) {
				expect(rig.contact("eraser", mods), `the eraser end with ${name} did not erase`).toBe("erase");
				expect(rig.contact("nib", mods), `the nib with ${name} did not ink`).toBe("ink");
			}
		} finally {
			rig.done();
		}
	});
});

describe("handwriting:delete-all-ink", () => {
	const files = Object.keys(ALL_TS).filter((f) => !f.endsWith(".test.ts"));

	it("is declared in exactly one place and dispatched from none", () => {
		const declaring: string[] = [];
		const dispatching: string[] = [];
		for (const file of files) {
			const text = code(file);
			if (file !== "/src/CommandPaletteSplit.ts" && text.includes('id: "delete-all-ink"'))
				declaring.push(file);
			if (text.includes("handwriting:delete-all-ink")) dispatching.push(file);
		}
		expect(declaring).toEqual(["/src/commands/RegisterExportCommands.ts"]);
		expect(dispatching).toEqual([]);
	});

	it("is not on any pen-tools strip button", () => {
		const stripFiles = files.filter((f) => /^\/src\/inline\/(MobileTools|NoteZoomControls)/.test(f));
		expect(stripFiles, "the strip's button table is not among the files read").toContain("/src/inline/MobileToolsButtons.ts");
		for (const file of stripFiles) {
			expect(code(file), `${file} names the delete-all command`).not.toContain("delete-all-ink");
		}
	});

	it("declares no default hotkey anywhere, so nothing binds it by accident", () => {
		for (const file of files) {
			expect(code(file), `${file} declares a default hotkey`).not.toContain("hotkeys:");
		}
	});
});
