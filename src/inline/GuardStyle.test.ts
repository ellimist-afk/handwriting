import { describe, expect, it } from "vitest";
import css from "../../styles.css?raw";
import { codeOnly } from "../CodeOnly";
import { GUARD_SUBTREE_CLASS, armGuardStyle, disarmGuardStyle } from "./GuardStyle";

const cssCode = codeOnly(css);

function subtreeRuleBody(sheet: string): string | null {
	const rule = new RegExp(`\\.cm-scroller\\.${GUARD_SUBTREE_CLASS}\\s+\\*\\s*\\{([^}]*)\\}`);
	return codeOnly(sheet).match(rule)?.[1] ?? null;
}

function pdfSubtreeRuleBodies(sheet: string): string[] {
	const selectors = [".pdf-viewer-container", ".pdfViewer", "#viewerContainer", ".pdf-content-container"];
	const code = codeOnly(sheet);
	return selectors.map((sel) => {
		const escaped = sel.replace(/[.#]/, (m) => `\\${m}`);
		const rule = new RegExp(`${escaped}\\.${GUARD_SUBTREE_CLASS}[\\s,][^{]*\\{([^}]*)\\}`);
		return code.match(rule)?.[1] ?? "";
	});
}

function unguardedEditorTouchActionSelectors(sheet: string): string[] {
	const blocks = codeOnly(sheet).match(/[^{}]+\{[^}]*touch-action[^}]*\}/g) ?? [];
	return blocks
		.map((block) => block.slice(0, block.indexOf("{")))
		.filter((selector) => !selector.includes(GUARD_SUBTREE_CLASS))
		.filter((selector) => /cm-/.test(selector));
}

function fakeScroller(initialTouchAction = "") {
	const classes = new Set<string>();
	const style = { touchAction: initialTouchAction };
	return {
		style,
		setCssStyles: (styles: { touchAction: string }) => {
			style.touchAction = styles.touchAction;
		},
		classList: {
			add: (c: string) => void classes.add(c),
			remove: (c: string) => void classes.delete(c),
		},
		classes,
	};
}

describe("guard style — inline touch-action and subtree class move together", () => {
	it("arming writes none on the scroller AND marks its subtree", () => {
		const el = fakeScroller();
		armGuardStyle(el);
		expect(el.style.touchAction).toBe("none");
		expect(el.classes.has(GUARD_SUBTREE_CLASS)).toBe(true);
	});

	it("writes whatever value the surface asked for", () => {
		const el = fakeScroller();
		armGuardStyle(el, "pinch-zoom");
		expect(el.style.touchAction).toBe("pinch-zoom");
		expect(el.classes.has(GUARD_SUBTREE_CLASS)).toBe(true);
	});

	it("disarming restores the saved inline value AND drops the mark", () => {
		const el = fakeScroller("pan-y");
		armGuardStyle(el);
		disarmGuardStyle(el, "pan-y");
		expect(el.style.touchAction).toBe("pan-y");
		expect(el.classes.has(GUARD_SUBTREE_CLASS)).toBe(false);
	});

	it("a scroller that carried no inline value comes back empty", () => {
		const el = fakeScroller();
		armGuardStyle(el);
		disarmGuardStyle(el, "");
		expect(el.style.touchAction).toBe("");
		expect(el.classes.size).toBe(0);
	});

	it("repeated arm / disarm is idempotent", () => {
		const el = fakeScroller();
		armGuardStyle(el);
		armGuardStyle(el);
		expect(el.classes.size).toBe(1);
		disarmGuardStyle(el, "");
		disarmGuardStyle(el, "");
		expect(el.classes.size).toBe(0);
		expect(el.style.touchAction).toBe("");
	});
});

describe("styles.css — the subtree half of the standing guard", () => {
	it("applies touch-action: none to EVERY descendant of a guarded scroller", () => {
		const body = subtreeRuleBody(css);
		expect(body, "subtree rule present in the cascade, not merely in the file").not.toBeNull();
		expect(body!).toMatch(/touch-action:\s*none\s*!important/);
	});

	it("is the only touch-action rule Handwriting puts on editor descendants", () => {
		expect(unguardedEditorTouchActionSelectors(css)).toEqual([]);
	});

	it("also reaches every descendant of a guarded pdf scroller, whichever selector matched it", () => {
		const bodies = pdfSubtreeRuleBodies(css);
		for (const body of bodies) {
			expect(body, "pdf subtree rule present in the cascade, not merely in the file").not.toBe("");
			expect(body).toMatch(/touch-action:\s*pinch-zoom\s*!important/);
		}
	});
});

describe("the stylesheet reader matches the cascade, not the document", () => {
	const RULE = `.cm-scroller.${GUARD_SUBTREE_CLASS} * {\n\ttouch-action: none !important;\n}\n`;

	it("finds the rule when it is really there", () => {
		expect(subtreeRuleBody(RULE)).toMatch(/touch-action:\s*none\s*!important/);
	});

	it("does NOT accept a commented-out copy of the rule", () => {
		expect(subtreeRuleBody(`/*\n${RULE}*/\n`)).toBeNull();
	});

	it("does NOT accept the rule spelled out inside prose that explains it", () => {
		const prose =
			`/*\n * The router toggles this class in lock-step with the inline style, and\n` +
			` * the sheet turns it into\n * .cm-scroller.${GUARD_SUBTREE_CLASS} * { touch-action: none !important; }\n * on every descendant.\n */\n`;
		expect(subtreeRuleBody(prose)).toBeNull();
	});

	it("does not report a commented-out unguarded rule as a live one", () => {
		expect(unguardedEditorTouchActionSelectors(`/*\n.cm-scroller { touch-action: pan-y; }\n*/\n`)).toEqual(
			[]
		);
	});

	it("still reports a real unguarded rule on an editor descendant", () => {
		expect(unguardedEditorTouchActionSelectors(`.cm-content { touch-action: pan-y; }\n`)).toEqual([
			".cm-content ",
		]);
	});
});
