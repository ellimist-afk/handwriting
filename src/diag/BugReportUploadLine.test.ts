import { afterEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({ platform: { isMobileApp: true } }));

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class FEl {
		children: FEl[] = [];
		text = "";
		cls: string[] = [];
		value = "";
		readOnly = false;
		constructor(
			readonly tag: string,
			opts: { text?: string; cls?: string } = {}
		) {
			if (opts.text !== undefined) this.text = opts.text;
			if (opts.cls) this.cls.push(...opts.cls.split(" ").filter(Boolean));
		}
		createEl(tag: string, opts: { text?: string; cls?: string } = {}): FEl {
			const e = new FEl(tag, opts);
			this.children.push(e);
			return e;
		}
		createDiv(opts: { text?: string; cls?: string } = {}): FEl {
			return this.createEl("div", opts);
		}
		createSpan(opts: { text?: string; cls?: string } = {}): FEl {
			return this.createEl("span", opts);
		}
		setText(t: string): void {
			this.text = t;
		}
		addClass(c: string): void {
			this.cls.push(c);
		}
		empty(): void {
			this.children = [];
			this.text = "";
		}
		addEventListener(): void {}
		all(): FEl[] {
			return this.children.flatMap((c) => [c, ...c.all()]);
		}
	}
	class Modal {
		contentEl = new FEl("div");
		constructor(public app: unknown) {}
		open(): void {
			(this as unknown as { onOpen?: () => void }).onOpen?.();
		}
	}
	return {
		...actual,
		Modal,
		Platform: new Proxy(actual.Platform as object, {
			get: (t, k) => (k === "isMobileApp" ? ui.platform.isMobileApp : Reflect.get(t, k)),
		}),
	};
});

import { DiagnosticTextModal } from "./DiagnosticTextModal";

type El = { tag: string; text: string; cls: string[]; all(): El[] };

const REPORT = '{"events":[{"cs":[1,2,3]},{"cs":[4]}]}';

function uploadWindow(): { rows: string[]; els: El[] } {
	const modal = new DiagnosticTextModal({} as never, "Bug report", REPORT, async () => "abcd1234", undefined, true);
	modal.open();
	const els = (modal as unknown as { contentEl: El }).contentEl.all();
	return { rows: els.map((e) => `${e.tag}: ${e.text}`), els };
}

afterEach(() => {
	ui.platform.isMobileApp = true;
});

describe("bug report window with Upload: no line about what Upload sends", () => {
	const cases = [
		{
			name: "phone",
			mobile: true,
			intro: "Tap Copy to paste it into a message, Upload to send it straight to the developer, or Save to vault for a note instead.",
		},
		{
			name: "desktop",
			mobile: false,
			intro: "Press Copy, or select the text and Ctrl+C. Upload sends it straight to the developer.",
		},
	];
	for (const c of cases) {
		it(`${c.name}: the window is the heading, the line above, the count, the data and the five buttons, nothing more`, () => {
			ui.platform.isMobileApp = c.mobile;
			const { rows, els } = uploadWindow();
			expect(rows).toEqual([
				"h2: Bug report",
				`p: ${c.intro}`,
				"p: 2 events captured, 4 pen samples",
				"textarea: ",
				"div: ",
				"button: Upload to developer",
				"button: Copy",
				"button: Save to vault",
				"button: Show data",
				"button: Close",
			]);
			expect(els.some((e) => e.text.includes("never your note text")), "the upload line is gone").toBe(false);
			expect(els.some((e) => e.cls.includes("handwriting-diagnostic-upload-note")), "no element keeps its class").toBe(false);
		});
	}
});
