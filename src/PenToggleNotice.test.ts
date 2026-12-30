import { describe, expect, it } from "vitest";
import { penToggleNoticeText } from "./main";
import mainSrc from "./main.ts?raw";
import commandsSrc from "./commands/RegisterCommands.ts?raw";
import lifecycleSrc from "./PluginLifecycle.ts?raw";
import { codeOnly } from "./CodeOnly";

const mainCode = codeOnly([mainSrc, commandsSrc, lifecycleSrc].join("\n"));

function occurrences(src: string, needle: string): number {
	return src.split(needle).length - 1;
}

const NEXT_REGISTRATION = /(?:this\.)?add(?:Gated)?Command\(\{/;

function commandBlock(src: string, id: string): string {
	const marker = `id: "${id}"`;
	const start = src.indexOf(marker);
	if (start === -1) throw new Error(`command not in main.ts: ${id}`);
	const after = start + marker.length;
	const next = src.slice(after).search(NEXT_REGISTRATION);
	return next === -1 ? src.slice(start) : src.slice(start, after + next);
}

function bodyOf(src: string, signature: string, indent: string): string {
	const lf = src.split("\r\n").join("\n");
	const start = lf.indexOf(signature);
	if (start === -1) throw new Error(`main.ts has no ${signature}`);
	const end = lf.indexOf(`\n${indent}}`, start);
	if (end === -1) throw new Error(`no closing brace found for ${signature}`);
	return lf.slice(start, end);
}

describe("penToggleNoticeText: state -> message, nothing else", () => {
	it("on", () => {
		expect(penToggleNoticeText(true)).toBe("Handwriting: pen ink active");
	});

	it("off", () => {
		expect(penToggleNoticeText(false)).toBe(
			"Handwriting: keyboard mode - pen ink paused, tap to type"
		);
	});
});

describe("Pen on / off: one owned Notice, never a direct construction", () => {
	const block = commandBlock(mainCode, "inline-tool-pen");

	it("never constructs a Notice itself", () => {
		expect(occurrences(block, "new Notice(")).toBe(0);
	});

	it("shows it through showPenToggleNotice exactly once", () => {
		expect(occurrences(block, "showPenToggleNotice(")).toBe(1);
	});

	it("builds the message with the pure helper, not an inline string", () => {
		expect(occurrences(block, "penToggleNoticeText(")).toBe(1);
	});
});

describe("the strip's keyboard button shares that one slot", () => {
	const at = mainCode.indexOf("setRetiredCommandAction(");
	const filed = mainCode.slice(at, mainCode.indexOf("});", at));

	it("main.ts files an action for it at all - a dead button is the failure", () => {
		expect(at, "main.ts no longer files the keyboard button's action").toBeGreaterThan(-1);
	});

	it("routes through the same shower, and constructs no Notice of its own", () => {
		expect(occurrences(filed, "new Notice(")).toBe(0);
		expect(occurrences(filed, "showPenToggleNotice(")).toBe(1);
		expect(occurrences(filed, "penToggleNoticeText(")).toBe(1);
	});
});

describe("the same rewrite-or-recreate rule, applied to the strip's other rapid-fire toggles", () => {
	const cases: ReadonlyArray<readonly [id: string, shower: string]> = [
		["inline-tool-eraser", "showEraserToggleNotice"],
		["inline-tool-lasso", "showLassoToggleNotice"],
		["inline-tool-space", "showSpaceToggleNotice"],
		["inline-tool-pan", "showPanToggleNotice"],
	];

	for (const [id, shower] of cases) {
		it(`${id} routes through ${shower}, never a direct new Notice(`, () => {
			const block = commandBlock(mainCode, id);
			expect(occurrences(block, "new Notice(")).toBe(0);
			expect(occurrences(block, `${shower}(`)).toBe(1);
		});
	}
});

describe("mouse-ink-toggle: same defect shape as the pen toggle, its own owned Notice slot", () => {
	const block = commandBlock(mainCode, "mouse-ink-toggle");

	it("never constructs a Notice itself", () => {
		expect(occurrences(block, "new Notice(")).toBe(0);
	});

	it("shows it through showMouseInkToggleNotice exactly once", () => {
		expect(occurrences(block, "showMouseInkToggleNotice(")).toBe(1);
	});

	it("keeps its own slot rather than reusing the pen toggle's", () => {
		expect(occurrences(block, "showPenToggleNotice(")).toBe(0);
	});

	it("says the state on the way in and the way out", () => {
		expect(block).toContain('"Handwriting: ink"');
		expect(block).toContain('"Handwriting: cursor"');
	});

	it("names no device and no tool: nothing in the message is interpolated", () => {
		expect(block).not.toContain("${tip}");
		expect(block).not.toContain("Handwriting: ${");
	});
});

describe("ownedNotice: the only place any of the six toggles constructs a Notice", () => {
	const factory = mainCode.slice(
		mainCode.indexOf("function ownedNotice("),
		mainCode.indexOf("const showPenToggleNotice = ownedNotice();")
	);

	it("constructs a Notice exactly once in its whole body", () => {
		expect(occurrences(factory, "new Notice(")).toBe(1);
	});

	it("checks messageEl.isConnected before reusing one - a dead Notice is never rewritten", () => {
		expect(occurrences(factory, "notice?.messageEl?.isConnected")).toBe(1);
	});

	it("the isConnected probe is optional-chained - a missing messageEl must not throw inside a command callback", () => {
		expect(occurrences(factory, "notice && notice.messageEl.isConnected")).toBe(0);
	});

	it("does not call setMessage - not verifiable against this repo's Notice surfaces (see the doc comment above ownedNotice)", () => {
		expect(occurrences(factory, "setMessage")).toBe(0);
	});

	it("is instantiated exactly once per toggle - no slot shared between two toggles", () => {
		const names = [
			"showPenToggleNotice",
			"showEraserToggleNotice",
			"showLassoToggleNotice",
			"showSpaceToggleNotice",
			"showPanToggleNotice",
			"showMouseInkToggleNotice",
		];
		for (const name of names) {
			expect(occurrences(mainCode, `const ${name} = ownedNotice();`)).toBe(1);
		}
		expect(occurrences(mainCode, "= ownedNotice();")).toBe(names.length);
	});
});

describe("the owned Notices come down with the plugin", () => {
	const factory = mainCode.slice(
		mainCode.indexOf("function ownedNotice("),
		mainCode.indexOf("const showPenToggleNotice = ownedNotice();")
	);

	it("every slot registers its hider as it is created", () => {
		expect(occurrences(factory, "ownedNoticeHiders.push(")).toBe(1);
	});

	it("the rewrite and the unload hide are the same act, written once", () => {
		expect(occurrences(factory, "notice?.messageEl?.isConnected")).toBe(1);
		expect(occurrences(factory, "clear();")).toBe(1);
	});

	it("hideOwnedNotices puts down every registered slot, not one named toggle", () => {
		const body = bodyOf(mainCode, "function hideOwnedNotices(): void {", "");
		expect(occurrences(body, "for (const hide of ownedNoticeHiders) hide();")).toBe(1);
		for (const name of ["showPenToggleNotice", "showMouseInkToggleNotice"]) {
			expect(occurrences(body, name)).toBe(0);
		}
	});

	it("onunload calls it, so a disabled plugin leaves no toast behind", () => {
		const body = bodyOf(mainCode, "function onunload(this: HandwritingPlugin): void {", "\t");
		expect(occurrences(body, "hideOwnedNotices();")).toBe(1);
	});
});
