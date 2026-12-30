import { afterEach, beforeEach, vi } from "vitest";
import { NOW, bound7Road } from "../test/pdfTakeBackLeftoverRig";

const shown = vi.hoisted(() => ((globalThis as typeof globalThis & { pdfTakeBackShown?: string[] }).pdfTakeBackShown ??= []));
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: unknown) {
			shown.push(typeof message === "string" ? message : "(a fragment)");
		}
		hide() {}
		setMessage() {
			return this;
		}
	},
}));

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(NOW)); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

bound7Road("nothing");
