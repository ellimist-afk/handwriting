import { describe, expect, it } from "vitest";
import { codeOnly } from "../CodeOnly";
import { surfaceFiles } from "./surfaceFiles.testutil";
import { treeHasNotes } from "../treeNotes.testutil";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

function isScannedSource(path: string): boolean {
	return !path.endsWith(".test.ts") && !path.endsWith(".d.ts");
}

const SOURCES: ReadonlyArray<readonly [string, string]> = Object.entries(ALL_TS)
	.filter(([path]) => isScannedSource(path))
	.sort(([a], [b]) => a.localeCompare(b));

const SOURCE_TEXT = new Map(SOURCES);

const CODE_TEXT = new Map(SOURCES.map(([path, text]) => [path, codeOnly(text)] as const));

function raw(path: string): string {
	const text = SOURCE_TEXT.get(path);
	if (text === undefined) throw new Error(`not in the source scan: ${path}`);
	return text;
}

function code(path: string): string {
	const text = CODE_TEXT.get(path);
	if (text === undefined) throw new Error(`not in the source scan: ${path}`);
	return text;
}

function occurrences(text: string, needle: string): number {
	return text.split(needle).length - 1;
}

const NOTE_FILES = surfaceFiles("note");

function noteCount(needle: string): number {
	return NOTE_FILES.reduce((n, path) => n + occurrences(code(path), needle), 0);
}

const PDF_FILES = surfaceFiles("pdf");

function pdfCount(needle: string): number {
	return PDF_FILES.reduce((n, path) => n + occurrences(code(path), needle), 0);
}

function mountsAStrip(text: string): boolean {
	return occurrences(codeOnly(text), "new MobileTools(") > 0;
}

function asksTheVisibilityRule(text: string): boolean {
	return occurrences(codeOnly(text), "penToolsVisible(") > 0;
}

type Exemption = { readonly max: number; readonly why: string };
const ANY = Number.POSITIVE_INFINITY;

const SET_INKING_ALLOWED: Readonly<Record<string, Exemption>> = {
	"/src/inline/MobileTools.ts": {
		max: ANY,
		why: "declares setInking; the strip is the thing being driven, not a caller of it",
	},
	"/src/inline/MobileToolsBuildRest.ts": {
		max: 1,
		why: "the pen-toolbar mode watch re-applies the inking state once, at the end of the strip build; the build is the strip's own, moved out of MobileTools.ts, and a second call here still fails",
	},
	"/src/inline/NoteZoomControls.ts": {
		max: 3,
		why: "the note zoom bar, moved out of MobileTools.ts, declares setInking for itself and calls it twice: once from refresh to re-apply the state, once from penUp to clear it; the bar is the strip's own, and a fourth hit here still fails",
	},
	"/src/inline/StripPenChrome.ts": {
		max: ANY,
		why: "the one shared place, by definition - stripPenDown/stripPenUp are the wrappers this guard exists to funnel every surface through",
	},
};

const CLOSE_INK_SLIDERS_ALLOWED: Readonly<Record<string, Exemption>> = {
	"/src/inline/MobileTools.ts": {
		max: ANY,
		why: "declares closeInkSliders and closes its own pops from inside; WHICH pops close is this file's decision to make",
	},
	"/src/inline/MobileToolsDrag.ts": {
		max: 1,
		why: "armDrag closes the open ink sliders once as a drag arms; the drag is the strip's own, moved out of MobileTools.ts, and a second call here still fails",
	},
	"/src/inline/MobileToolsPaint.ts": {
		max: 1,
		why: "paintPresets closes the open ink sliders once when it paints the preset row; the paint is the strip's own, moved out of MobileTools.ts, and a second call here still fails",
	},
	"/src/inline/MobileToolsPops.ts": {
		max: 3,
		why: "declares closeInkSliders for the strip (the interface line and the function) and calls it once from setCollapsed, which closes the open ink sliders as the strip folds; the pops are the strip's own, moved out of MobileTools.ts, and a fourth hit here still fails",
	},
	"/src/inline/StripPenChrome.ts": {
		max: ANY,
		why: "the one shared place, as above",
	},
};

type SurfaceExemption = {
	readonly name: string;
	readonly files: readonly string[];
	readonly max: number;
	readonly why: string;
};

const CLOSE_INK_SLIDERS_SURFACE_ALLOWED: readonly SurfaceExemption[] = [
	{
		name: "the note surface",
		files: NOTE_FILES,
		max: 1,
		why: "the file-switch reset, and ONE of it: a fresh note starts reading, so the strip starts as the pill. A document switch is not pen-gesture chrome, and routing it through stripPenDown would wrongly mark a freshly opened note as mid-stroke. The comment stating that is pinned by its own test below, so deleting the reason fails as surely as adding a second call does",
	},
];

const FOCUS_ALLOWED: Readonly<Record<string, Exemption>> = {
	"/src/blocks/BlockInsertAsk.ts": {
		max: 1,
		why: "the handwriting block question window focusing its Cancel button on open, as AutoSvgCopyAsk's does. A question window's button, not an ink surface: no pen gesture, nothing stripped a native focus this restores",
	},
	"/src/blocks/BlockRemoveAsk.ts": {
		max: 1,
		why: "the handwriting block's Remove question window focusing its Cancel button on open, as BlockInsertAsk's does. A question window's button, not an ink surface: no pen gesture, nothing stripped a native focus this restores",
	},
	"/src/inline/NotePaper.ts": {
		max: 3,
		why: "the paper Modal moves keyboard focus between pattern buttons, focuses the current pattern on open, and restores its invoking element on close. These are dialog navigation, not an ink surface reclaiming focus after a pen gesture. PaperPicker.test.ts exercises arrow navigation, selection, cancellation, and focus return",
	},
	"/src/inline/StripPenChrome.ts": {
		max: ANY,
		why: "stripPenFocus, the shared keyboard claim for a non-editor ink surface - the pdf half of the pair the note gets from InlineFocus",
	},
	"/src/inline/InlineFocus.ts": {
		max: 2,
		why: "focusClaimedPenEditor, the note half of the same pair: one module, one call, both note paths route through it. This is a shared claim helper, not a hand-rolled one - the thing this assertion wants surfaces to call. The SECOND is setKeyboardFocus, the pen-off toggle's opposite request (PenInk.ts): turning the pen off focuses the editor inside the strip's click so the soft keyboard rises, which is the feature. Same module on purpose - the sweep exists so a surface cannot hand-roll a focus rule, and InkOverlay.ts calling contentDOM.focus() itself is exactly the shape it forbids",
	},
	"/src/diag/DiagnosticTextModal.ts": {
		max: 1,
		why: "an Obsidian Modal focusing its own text field on open (desktop only, deliberately not on iOS). A modal is not an ink surface: no pen gesture, no PointerRouter, nothing suppressed the native focus this restores",
	},
	"/src/ink/DeleteAllInk.ts": {
		max: 1,
		why: "the delete-all-ink confirm dialog focusing its Cancel button so Enter takes the safe branch. A dialog button, not a surface reclaiming the keyboard after a gesture",
	},
	"/src/recover/ReplaceInkHost.ts": {
		max: 1,
		why: "the Replace question window focusing its Cancel button on open, as Delete all's does. A question window's button, not an ink surface: no pen gesture, nothing stripped a native focus this restores",
	},
	"/src/settings/AutoSvgCopyAsk.ts": {
		max: 1,
		why: "the svg copy question window focusing its Cancel button on open, as Delete all's and Replace's do. A question window's button, not an ink surface: no pen gesture, nothing stripped a native focus this restores",
	},
	"/src/testUtils/obsidianModalOpen.ts": {
		max: 1,
		why: "the question windows' test helper copying Obsidian's own Modal open(), which puts the keyboard on the window's first button once onOpen returns, so those tests read the focus a user gets. Test code only, never in the built plugin, not an ink surface: no pen gesture, nothing stripped a native focus this restores",
	},
	"/src/slides/SlidesPenGuards.ts": {
		max: 1,
		why: "the slides surface focusing REVEAL'S OWN DECK WRAPPER before it claims a pen contact, never an ink surface and never the editor. Reveal is embedded with keyboardCondition:\"focused\" and focuses itself off the same pointerdown (S4); doing it first, in the capture phase, is what keeps the focus/blur cycle from straddling the start of a stroke. Nothing here strips a native focus, so there is nothing for stripPenFocus to restore",
	},
	"/src/inline/FoldOrderControl.ts": {
		max: 2,
		why: "a settings list keeping focus on the drag handle the user is holding. One after ArrowUp/ArrowDown moved that row and took its grip with it, without which the second arrow press goes nowhere; one on pointerdown, because the drag preventDefaults the gesture (a finger would scroll the pane, a mouse would select the row's text) and that is what stops the grip taking focus by itself, leaving drag-then-arrow dead. A settings tab, not an ink surface: no pen gesture, no PointerRouter, nothing stripped a native focus these could be restoring",
	},
	"/src/settings/SettingsPictures.ts": {
		max: 1,
		why: "a settings picture's radio group (Paper background's tiles, Toolbar placement's spots) moving focus to the button an arrow, Home or End key just picked, inside that one group, so the next key press starts from the new pick. Radio-group keyboard navigation in a settings tab, as NotePaper.ts's pattern buttons and FoldOrderControl.ts's handle: not an ink surface, no pen gesture, no PointerRouter, nothing stripped a native focus this could be restoring",
	},
};

type StripMount = { readonly why: string };
const PEN_TOOLS_RULE_ALLOWED: Readonly<Record<string, StripMount>> = {
	"/src/inline/FoldOrderControl.ts": {
		why: "the settings tab's fold-order PREVIEW, built with `preview: true` (MobileToolsOptions). It is the one strip in the tree that is not chrome over a document: it lives inside a settings row, it is inert - `previewStripHost` runs no command and the stylesheet refuses it pointer events - and it can never become the toolbar. `penToolsVisible` answers whether the TOOLBAR exists over a note, and asking it here would empty the preview exactly when the setting is Hide, which is precisely when somebody is looking at this control to decide whether to turn the toolbar on. The rule is not being dodged; it is being asked of the wrong thing",
	},
};

function stripMounters(): string[] {
	return SOURCES.filter(([, text]) => mountsAStrip(text)).map(([path]) => path);
}

function mountsWithoutTheRule(): string[] {
	const missing: string[] = [];
	for (const path of stripMounters()) {
		if (asksTheVisibilityRule(SOURCE_TEXT.get(path) ?? "")) continue;
		if (PEN_TOOLS_RULE_ALLOWED[path]) continue;
		missing.push(`${path}: new MobileTools( with no penToolsVisible( anywhere in the file`);
	}
	return missing;
}

function overAllowance(
	needle: string,
	allowed: Readonly<Record<string, Exemption>>,
	surfaces: readonly SurfaceExemption[] = []
): string[] {
	const over: string[] = [];
	for (const surface of surfaces) {
		const count = surface.files.reduce((n, path) => n + occurrences(code(path), needle), 0);
		if (count > surface.max) {
			over.push(`${surface.name}: ${count}x ${needle} (allowed ${surface.max} across ${surface.files.join(", ")})`);
		}
	}
	const grouped = new Set(surfaces.flatMap((surface) => surface.files));
	for (const [path] of SOURCES) {
		if (grouped.has(path)) continue;
		const count = occurrences(code(path), needle);
		if (count === 0) continue;
		const max = allowed[path]?.max ?? 0;
		if (count > max) over.push(`${path}: ${count}x ${needle} (allowed ${max})`);
	}
	return over;
}

describe("strip pen chrome — one shared place, not two", () => {
	it("the scan actually reads the source tree", () => {
		expect(SOURCES.length).toBeGreaterThan(100);
		const paths = SOURCES.map(([path]) => path);
		expect(NOTE_FILES.length, "precondition: the ledger names the note surface's files").toBeGreaterThan(0);
		for (const path of NOTE_FILES) expect(paths, `the scan does not read the note surface's ${path}`).toContain(path);
		expect(paths).toContain("/src/pdf/PdfInkController.ts");
		expect(paths).toContain("/src/view/PenLabView.ts");
		expect(paths.filter((p) => p.endsWith(".test.ts"))).toEqual([]);
		expect(Object.keys(ALL_TS).length).toBeGreaterThan(SOURCES.length);
	});

	it("every allowlist entry names a file that is still in the tree", () => {
		const stale: string[] = [];
		for (const list of [
			SET_INKING_ALLOWED,
			CLOSE_INK_SLIDERS_ALLOWED,
			FOCUS_ALLOWED,
			PEN_TOOLS_RULE_ALLOWED,
		]) {
			for (const path of Object.keys(list)) {
				if (!SOURCE_TEXT.has(path)) stale.push(path);
			}
		}
		for (const surface of CLOSE_INK_SLIDERS_SURFACE_ALLOWED) {
			for (const path of surface.files) {
				if (!SOURCE_TEXT.has(path)) stale.push(path);
			}
		}
		expect(stale).toEqual([]);
	});

	it("no file in the tree calls setInking outside the shared place", () => {
		expect(overAllowance("setInking(", SET_INKING_ALLOWED)).toEqual([]);
	});

	it("no file in the tree calls closeInkSliders outside the shared place and the named exception", () => {
		expect(overAllowance("closeInkSliders(", CLOSE_INK_SLIDERS_ALLOWED, CLOSE_INK_SLIDERS_SURFACE_ALLOWED)).toEqual([]);
	});

	it("no file in the tree reclaims the keyboard by hand", () => {
		expect(overAllowance(".focus(", FOCUS_ALLOWED)).toEqual([]);
	});

	it("no file in the tree mounts a strip without consulting the visibility rule", () => {
		expect(mountsWithoutTheRule()).toEqual([]);
	});

	it("the strip-mounting trigger actually matches the surfaces that mount one", () => {
		const mounters = stripMounters();
		expect(
			mounters.some((path) => NOTE_FILES.includes(path)),
			"no file of the note surface mounts a strip"
		).toBe(true);
		expect(mounters).toContain("/src/pdf/PdfInkTools.ts");
	});

	it("both strip-mounting surfaces ask the same rule, once each", () => {
		expect(noteCount("penToolsVisible("), "the note surface asks the strip rule other than once").toBe(1);
		expect(occurrences(code("/src/pdf/PdfInkTools.ts"), "penToolsVisible(")).toBe(1);
		expect(code("/src/pdf/PdfInkTools.ts")).toContain('from "../inline/PenToolsMode"');
	});

	it("the pdf surface never calls setInking or closeInkSliders directly", () => {
		expect(pdfCount("setInking(")).toBe(0);
		expect(pdfCount("closeInkSliders(")).toBe(0);
	});

	it("the note surface never calls setInking directly", () => {
		expect(noteCount("setInking("), "the note surface calls setInking directly").toBe(0);
	});

	it("the note surface's only direct closeInkSliders call is the named file-switch exception", () => {
		expect(noteCount("closeInkSliders("), "the note surface's direct closeInkSliders calls are not exactly one").toBe(1);
		const fileSwitch =
			/this\.updateHandwritingPageClass\(\);\s*this\.mobileTools\?\.closeInkSliders\(\);\s*this\.mobileTools\?\.setCollapsed\(true\);/;
		expect(
			NOTE_FILES.some((path) => fileSwitch.test(code(path))),
			"the note surface's one direct closeInkSliders call is not in the file switch"
		).toBe(true);
	});

	it("no pen-claimed surface reclaims the keyboard by hand", () => {
		expect(noteCount(".focus("), "the note surface reclaims the keyboard by hand").toBe(0);
		expect(pdfCount(".focus(")).toBe(0);
	});

	it("both strip-driving surfaces import the shared pair", () => {
		expect(
			NOTE_FILES.some((path) => /from "(?:\.\/|\.\.\/inline\/)StripPenChrome"/.test(code(path))),
			"no file of the note surface imports the shared pair"
		).toBe(true);
		expect(
			PDF_FILES.some((path) => code(path).includes('from "../inline/StripPenChrome"')),
			"no file of the pdf surface imports the shared pair"
		).toBe(true);
	});

	it("the pdf surface takes its focus claim from the shared file", () => {
		expect(
			PDF_FILES.some((path) => code(path).includes("stripPenFocus(scroller)")),
			"no file of the pdf surface claims focus through the shared file"
		).toBe(true);
		expect(
			PDF_FILES.some((path) => code(path).includes("armStripPenFocus(scroller)")),
			"no file of the pdf surface arms the focus claim through the shared file"
		).toBe(true);
	});
});

describe("strip pen chrome — a comment is not an implementation", () => {
	it("the blanking is actually happening on the real tree", () => {
		const fixture = [
			"keepFirst(true); // inkNoteA",
			"/* inkNoteB",
			"   inkNoteC */ keepSecond();",
			"// inkNoteD",
		].join("\n");
		const blanked = codeOnly(fixture);
		for (const gone of ["inkNoteA", "inkNoteB", "inkNoteC", "inkNoteD"]) {
			expect(blanked).not.toContain(gone);
		}
		expect(occurrences(blanked, "keepFirst(")).toBe(1);
		expect(occurrences(blanked, "keepSecond(")).toBe(1);
		expect(blanked).toHaveLength(fixture.length);
		expect(blanked.split("\n")).toHaveLength(fixture.split("\n").length);
		const witness = NOTE_FILES[0]!;
		const rawText = raw(witness);
		const codeText = code(witness);
		expect(codeText).toHaveLength(rawText.length);
		expect(codeText.split("\n")).toHaveLength(rawText.split("\n").length);
		if (treeHasNotes) {
			expect(codeText).not.toEqual(rawText);
			expect(codeText.replace(/ /g, "").length).toBeLessThan(rawText.replace(/ /g, "").length);
		} else {
			expect(codeText).toEqual(rawText);
		}
	});

	it("a comment mentioning the visibility rule does not satisfy the pairing", () => {
		const prose = [
			"const tools = new MobileTools(this.host);",
			"// whether it should exist at all is penToolsVisible( in PenToolsMode.ts",
		].join("\n");
		expect(mountsAStrip(prose)).toBe(true);
		expect(asksTheVisibilityRule(prose)).toBe(false);

		const blockComment = [
			"const tools = new MobileTools(this.host);",
			"/** the rule is penToolsVisible(mode, mobile, seen) - asked elsewhere */",
		].join("\n");
		expect(asksTheVisibilityRule(blockComment)).toBe(false);
	});

	it("a real call still satisfies it", () => {
		const real = [
			"const tools = new MobileTools(this.host);",
			"if (!penToolsVisible(getPenToolsMode(), mobile, seen)) return;",
		].join("\n");
		expect(mountsAStrip(real)).toBe(true);
		expect(asksTheVisibilityRule(real)).toBe(true);
	});

	it("a comment spelling a strip construction does not make a file a mounter", () => {
		const registryProse = "/** derived from the new MobileTools( construction site */";
		expect(mountsAStrip(registryProse)).toBe(false);
		expect(mountsAStrip("// see new MobileTools( in InkOverlay")).toBe(false);
	});

	it("a needle inside a comment does not count against an allowance", () => {
		const explained = [
			"// routed through stripPenDown rather than calling setInking( here",
			"/* and closeInkSliders( is the strip's own business */",
			"this.el.querySelector('x')?.scrollIntoView();",
		].join("\n");
		expect(occurrences(codeOnly(explained), "setInking(")).toBe(0);
		expect(occurrences(codeOnly(explained), "closeInkSliders(")).toBe(0);
		expect(occurrences(codeOnly("this.tools?.setInking(true);"), "setInking(")).toBe(1);
	});
});
