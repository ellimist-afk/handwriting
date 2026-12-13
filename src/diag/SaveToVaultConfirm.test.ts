// Save to vault in the bug report window names the new note in a box first; only Create writes it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({ notices: [] as string[], opened: [] as unknown[], closed: [] as unknown[] }));

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	/** A stand-in element: keeps children, text, classes and click listeners. Nothing is drawn. */
	class FEl {
		children: FEl[] = [];
		text = "";
		cls: string[] = [];
		value = "";
		readOnly = false;
		disabled = false;
		private listeners: Array<(ev: unknown) => void> = [];
		constructor(
			readonly tag: string,
			opts: { text?: string; cls?: string } = {}
		) {
			if (opts.text !== undefined) this.text = opts.text;
			if (opts.cls) this.cls.push(...opts.cls.split(" ").filter(Boolean));
		}
		classList = {
			toggle: (c: string): boolean => {
				const i = this.cls.indexOf(c);
				if (i >= 0) this.cls.splice(i, 1);
				else this.cls.push(c);
				return i < 0;
			},
		};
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
		addEventListener(type: string, fn: (ev: unknown) => void): void {
			if (type === "click") this.listeners.push(fn);
		}
		click(): void {
			for (const fn of this.listeners) fn({ target: this });
		}
		focus(): void {}
		select(): void {}
		blur(): void {}
		all(): FEl[] {
			return this.children.flatMap((c) => [c, ...c.all()]);
		}
	}
	class Modal {
		titleEl = new FEl("div");
		contentEl = new FEl("div");
		constructor(public app: unknown) {}
		open(): void {
			ui.opened.push(this);
			(this as unknown as { onOpen?: () => void }).onOpen?.();
		}
		close(): void {
			ui.closed.push(this);
			(this as unknown as { onClose?: () => void }).onClose?.();
		}
	}
	return {
		...actual,
		Modal,
		Notice: class {
			constructor(message: string) {
				ui.notices.push(message);
			}
		},
		// The phone layout: no select-on-open timer, so the window opens without a DOM.
		Platform: { ...(actual.Platform as object), isMobileApp: true, isDesktopApp: false, isMobile: true, isDesktop: false },
	};
});

import { DiagnosticTextModal } from "./DiagnosticTextModal";

type El = { tag: string; text: string; children: El[]; click(): void; all(): El[] };
type ModalLike = { titleEl: El; contentEl: El; close(): void };

const REPORT = '{"events":[],"note":"report body"}';
const NAME = "handwriting-diagnostics-20261204-171530.md";

function vaultOf(files: Record<string, string>) {
	const map = new Map(Object.entries(files));
	const writes: string[] = [];
	return {
		map,
		writes,
		vault: {
			getAbstractFileByPath: (p: string) => (map.has(p) ? { path: p } : null),
			create: async (p: string, data: string) => {
				writes.push(p);
				map.set(p, data);
				return { path: p };
			},
		},
	};
}

/** Lets the save's queued turn and its awaits finish: all promise steps, no timer. */
async function settle(): Promise<void> {
	for (let i = 0; i < 50; i++) await Promise.resolve();
}

function openReport(files: Record<string, string> = {}) {
	const host = vaultOf(files);
	let delivered = 0;
	const report = new DiagnosticTextModal({ vault: host.vault } as never, "Bug report", REPORT, undefined, () => void delivered++, true);
	report.open();
	const r = report as unknown as ModalLike;
	const button = (label: string): El => {
		const b = r.contentEl.all().find((e) => e.tag === "button" && e.text === label);
		if (!b) throw new Error(`no ${label} button in the report window`);
		return b;
	};
	/** The modals opened after the report window. */
	const boxes = () => ui.opened.filter((m) => m !== report) as ModalLike[];
	return { host, report: r, button, boxes, delivered: () => delivered };
}

function boxButtons(box: ModalLike): El[] {
	return box.contentEl.all().filter((e) => e.tag === "button");
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(2026, 11, 4, 17, 15, 30));
});

afterEach(() => {
	vi.useRealTimers();
	ui.notices.length = 0;
	ui.opened.length = 0;
	ui.closed.length = 0;
});

describe("Save to vault asks before it makes a note", () => {
	it("pressing Save to vault opens a box naming the note, and nothing is written yet", async () => {
		const s = openReport();
		s.button("Save to vault").click();
		await settle();
		expect(s.host.writes).toEqual([]);
		expect(s.boxes()).toHaveLength(1);
		const box = s.boxes()[0]!;
		expect(box.titleEl.text).toBe(`Create a new note: ${NAME}?`);
		expect(boxButtons(box).map((b) => b.text)).toEqual(["Create", "Cancel"]);
		// Title only: no body line, nothing in the box but the two buttons and their row.
		expect(box.contentEl.all().filter((e) => e.tag !== "button" && e.text !== "")).toEqual([]);
		expect(ui.notices).toEqual([]);
	});

	it("Cancel writes nothing and leaves the report window open", async () => {
		const s = openReport();
		s.button("Save to vault").click();
		const box = s.boxes()[0];
		expect(box, "a box opens").toBeDefined();
		boxButtons(box!).find((b) => b.text === "Cancel")!.click();
		await settle();
		expect(s.host.writes).toEqual([]);
		expect(s.host.map.size).toBe(0);
		expect(ui.notices).toEqual([]);
		expect(s.delivered()).toBe(0);
		expect(ui.closed).toContain(box);
		expect(ui.closed).not.toContain(s.report);
	});

	it("closing the box any other way (Escape, a click outside) writes nothing", async () => {
		const s = openReport();
		s.button("Save to vault").click();
		const box = s.boxes()[0];
		expect(box, "a box opens").toBeDefined();
		box!.close();
		await settle();
		expect(s.host.writes).toEqual([]);
		expect(ui.notices).toEqual([]);
		expect(s.delivered()).toBe(0);
	});

	it("Create writes exactly one note, the one the box named, and the saved notice shows", async () => {
		const s = openReport();
		s.button("Save to vault").click();
		const box = s.boxes()[0];
		expect(box, "a box opens").toBeDefined();
		// The clock moves on while the box is up; the note made is still the one it named.
		vi.setSystemTime(new Date(2026, 11, 4, 17, 15, 52));
		boxButtons(box!).find((b) => b.text === "Create")!.click();
		await settle();
		expect(s.host.writes).toEqual([NAME]);
		expect(s.host.map.get(NAME)).toBe(REPORT);
		expect(ui.notices).toEqual([`Handwriting: saved to ${NAME}`]);
		expect(s.delivered()).toBe(1);
		expect(ui.closed).not.toContain(s.report);
	});

	it("a name already taken: the box names the next free one and Create writes that", async () => {
		const taken = NAME;
		const next = "handwriting-diagnostics-20261204-171530-2.md";
		const s = openReport({ [taken]: "OLDER REPORT" });
		s.button("Save to vault").click();
		const box = s.boxes()[0];
		expect(box, "a box opens").toBeDefined();
		expect(box!.titleEl.text).toBe(`Create a new note: ${next}?`);
		boxButtons(box!).find((b) => b.text === "Create")!.click();
		await settle();
		expect(s.host.writes).toEqual([next]);
		expect(s.host.map.get(taken)).toBe("OLDER REPORT");
		expect(s.host.map.get(next)).toBe(REPORT);
	});
});

describe("every way into the write goes through the box", () => {
	const strip = (s: string) => s.replace(/\r\n/g, "\n");
	const modal = strip(readFileSync("src/diag/DiagnosticTextModal.ts", "utf8"));

	function sources(dir: string, out: string[] = []): string[] {
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, e.name);
			if (e.isDirectory()) sources(path, out);
			else if (/\.ts$/.test(e.name) && !/\.(test|d|fixture|testutil)\.ts$/.test(e.name)) out.push(path.split("\\").join("/"));
		}
		return out;
	}

	it("the write is called from one place, the box's Create, and the button only opens the box", () => {
		const calls = [...modal.matchAll(/this\.saveToVault\(/g)];
		expect(calls).toHaveLength(1);
		// The one call is the Create callback handed to the box.
		expect(modal).toMatch(/new ConfirmNewNoteModal\([^;]*\(\) => void this\.saveToVault\(base, text\)\)/);
		const button = /createEl\("button", \{ text: tl\("Save to vault"\) \}\);\n\t\tsave\.addEventListener\("click", \(\) => \{\n([^}]*)\}\);/.exec(modal);
		expect(button, "the Save to vault button and its click").not.toBeNull();
		expect(button![1]!.trim()).toBe("this.confirmSaveToVault();");
	});

	it("only the write touches the vault, and no other file saves a report", () => {
		expect([...modal.matchAll(/vault\.create\(/g)]).toHaveLength(1);
		const write = modal.slice(modal.indexOf("private async saveToVault("));
		expect(write.indexOf("vault.create(")).toBeGreaterThan(0);
		const others = sources("src").filter(
			(f) => f !== "src/diag/DiagnosticTextModal.ts" && /saveToVault\(|handwriting-diagnostics-/.test(readFileSync(f, "utf8"))
		);
		expect(others).toEqual([]);
	});
});
