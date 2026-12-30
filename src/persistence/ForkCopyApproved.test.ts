import { describe, expect, it } from "vitest";
import { codeOnly } from "../CodeOnly";
import { FORK_COPY_DEFAULTS, FORK_COPY_PLACEHOLDER } from "./ForkResolution";
import { INK_FILE_MISSING } from "../inline/InlineInkStore";

const MARKER = "[COPY" + " TBD]";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

const SHIPPED = Object.entries(ALL_TS).filter(([path]) => !path.endsWith(".test.ts"));

const APPROVED: [key: keyof typeof FORK_COPY_PLACEHOLDER, text: string][] = [
	["commandName", "fix ink de-sync"],
	["empty", "no ink de-sync to fix"],
	["headline", "This note was edited on two devices and both versions were kept."],
	["mine", "This device"],
	["theirs", "The other device"],
	["unreadable", "cannot be read"],
	["keepMine", "Keep this device's ink"],
	["takeTheirs", "Take the other"],
	["keepBoth", "Do nothing"],
	["refused", "Could not keep this device's ink"],
];

describe("the fork screen ships Alan's approved words and nothing else", () => {
	it.each(APPROVED)("%s is his, verbatim", (key, text) => {
		expect(FORK_COPY_PLACEHOLDER[key]).toBe(text);
	});

	it("covers every key on the object, so a new string cannot be added unpinned", () => {
		expect(Object.keys(FORK_COPY_PLACEHOLDER).sort()).toEqual(APPROVED.map(([k]) => k).sort());
	});

	it("carries no marker on any of them", () => {
		for (const [key, value] of Object.entries(FORK_COPY_PLACEHOLDER)) {
			expect(value, `${key} still carries the unapproved-copy marker`).not.toContain(MARKER);
		}
	});
});

const DEFAULTS: [key: keyof typeof FORK_COPY_DEFAULTS, text: string][] = [
	["takeTheirsRefused", "Could not take the other device's ink"],
	["versionA", "Version A"],
	["versionB", "Version B"],
	["keepVersionA", "Keep Version A"],
	["keepVersionB", "Keep Version B"],
	["keepVersionARefused", "Could not keep Version A"],
	["keepVersionBRefused", "Could not keep Version B"],
];

describe("the fork screen's defaults, which are not his words", () => {
	it.each(DEFAULTS)("%s is the default picked for him, verbatim", (key, text) => {
		expect(FORK_COPY_DEFAULTS[key]).toBe(text);
	});

	it("covers every key on the defaults object", () => {
		expect(Object.keys(FORK_COPY_DEFAULTS).sort()).toEqual(DEFAULTS.map(([k]) => k).sort());
	});

	it("the missing-ink-file notice is the default picked for him, verbatim", () => {
		expect(INK_FILE_MISSING).toBe(
			"this note's ink file is missing.\n\nyour ink is still on screen. your next stroke saves it again."
		);
	});

	it("carries no marker on any of them", () => {
		for (const [key, value] of [...Object.entries(FORK_COPY_DEFAULTS), ["INK_FILE_MISSING", INK_FILE_MISSING]]) {
			expect(value, `${key} still carries the unapproved-copy marker`).not.toContain(MARKER);
		}
	});
});

describe("no shipped source file carries the unapproved-copy marker", () => {
	it("the sweep actually reads the tree", () => {
		expect(SHIPPED.length).toBeGreaterThan(50);
		const paths = SHIPPED.map(([p]) => p);
		expect(paths).toContain("/src/persistence/ForkResolution.ts");
		expect(paths).toContain("/src/main.ts");
		const fork = SHIPPED.find(([p]) => p === "/src/persistence/ForkResolution.ts")![1];
		expect(fork).toContain("FORK_COPY_PLACEHOLDER");
	});

	it("the needle matches a string that does contain it", () => {
		expect(`${MARKER} something`).toContain(MARKER);
	});

	it("finds it in none of them", () => {
		const offenders = SHIPPED.filter(([, src]) => codeOnly(src).includes(MARKER)).map(([p]) => p);
		expect(offenders, `unapproved copy would ship in: ${offenders.join(", ")}`).toEqual([]);
	});
});

describe("the fork headline carries its trailing period", () => {
	const PUNCTUATED = APPROVED.find(([key]) => key === "headline")![1];
	const BARE = PUNCTUATED.slice(0, -1);

	it("the table itself is the punctuated form", () => {
		expect(PUNCTUATED.endsWith(".")).toBe(true);
		expect(BARE.endsWith(".")).toBe(false);
	});

	it("the object carries it", () => {
		expect(FORK_COPY_PLACEHOLDER.headline.endsWith(".")).toBe(true);
	});

	it("the needles match text that contains them", () => {
		expect(`x ${PUNCTUATED} y`).toContain(PUNCTUATED);
		expect(`x ${BARE}" y`).toContain(`${BARE}"`);
	});

	it("ships punctuated, in a real file", () => {
		const carriers = SHIPPED.filter(([, src]) => codeOnly(src).includes(PUNCTUATED)).map(([p]) => p);
		expect(carriers, "the punctuated headline is in no shipped file").not.toEqual([]);
	});

	it("and the bare form ships nowhere", () => {
		const offenders = SHIPPED.filter(([, src]) => codeOnly(src).includes(`${BARE}"`)).map(([p]) => p);
		expect(offenders, `the trailing period is missing in: ${offenders.join(", ")}`).toEqual([]);
	});
});
