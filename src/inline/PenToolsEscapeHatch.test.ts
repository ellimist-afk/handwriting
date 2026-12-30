import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ isMobileApp: false }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Platform: {
			...(actual.Platform as Record<string, unknown>),
			get isMobileApp(): boolean {
				return platform.isMobileApp;
			},
		},
	};
});

const strips = vi.hoisted(() => ({ live: 0 }));
vi.mock("./MobileTools", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class MobileTools {
		constructor() {
			strips.live++;
		}
		setCorner(): void {}
		refresh(): void {}
		setInking(): void {}
		closeInkSliders(): void {}
		destroy(): void {
			strips.live--;
		}
	}
	return { ...actual, MobileTools };
});

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../pdf/PdfViewerProbe", () => ({ probeViewer: () => probe.current }));

import { InkOverlayPlugin, refreshPenToolsAll } from "./InkOverlay";
import { mouseInkEnabled, setMouseInk } from "./MouseInk";
import {
	getPenToolsMode,
	nextPenToolsMode,
	normalizePenToolsMode,
	penHardwareSeen,
	penSeenThisSession,
	resetPenToolsForTest,
	setPenToolsMode,
} from "./PenToolsMode";
import { PdfInkController } from "../pdf/PdfInkController";
import HandwritingPlugin from "../main";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;
g.document ??= {
	body: {
		classList: {
			add: (): void => {},
			toggle: (): void => {},
			contains: (): boolean => false,
		},
	},
};

const settingsProto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown): Promise<void>;
};

interface LoadedPenTools {
	settings: Record<string, unknown>;
	saved: Record<string, unknown> | null;
}

async function loadSavedPenTools(raw: "auto" | "show" | "hide"): Promise<LoadedPenTools> {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.loadData = (): Promise<unknown> => Promise.resolve({ penTools: raw });
	plugin.saved = null;
	plugin.saveData = (data: Record<string, unknown>): Promise<void> => {
		plugin.saved = data;
		return Promise.resolve();
	};
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.pdfStore = { attachHost: () => {} };
	plugin.app = { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } };
	plugin.applyPaperTo = (): void => {};
	plugin.applyBooxMode = (): void => {};
	await settingsProto.loadSettings.call(plugin);
	await settingsProto.persistSettings.call(plugin);
	return {
		settings: plugin.settings as Record<string, unknown>,
		saved: plugin.saved as Record<string, unknown> | null,
	};
}

function pressToolbarCommand(): void {
	setPenToolsMode(nextPenToolsMode(getPenToolsMode()));
	refreshPenToolsAll();
}

function pickPenToolbarSetting(raw: string): void {
	setPenToolsMode(normalizePenToolsMode(raw));
	refreshPenToolsAll();
}

type Overlay = { ensurePenTools(): void; destroy(): void };

function noteOverlay(): Overlay {
	let mounted = false;
	const noop = (): void => undefined;
	const zoomChrome = () => ({
		createEl: () => ({ addEventListener: noop, textContent: "", disabled: false }),
		toggleClass: noop,
		remove: noop,
	});
	const dom = {
		parentElement: { setCssStyles: noop, createDiv: zoomChrome },
		ownerDocument: {
			defaultView: { getComputedStyle: () => ({ position: "relative" }), cancelAnimationFrame: noop },
		},
		style: { removeProperty: noop },
		setCssStyles: noop,
	};
	const view = {
		dom,
		scrollDOM: {
			removeEventListener: noop,
			addEventListener: noop,
			classList: { add: noop, remove: noop },
			setCssStyles: noop,
			style: { removeProperty: noop },
		},
		state: {
			field: () =>
				mounted ? { app: { commands: { executeCommandById: noop } } } : undefined,
		},
	};
	const overlay = new InkOverlayPlugin(view as never) as unknown as Record<string, unknown>;
	mounted = true;
	overlay.container = { nodeType: 1, remove: noop };
	overlay.mobileTools = null;
	overlay.applyToolbarCorner = noop;
	return overlay as unknown as Overlay;
}

function fakeEl(): Record<string, unknown> {
	return {
		classList: { add: () => {}, remove: () => {}, toggle: () => {} },
		setAttribute: () => {},
		setCssStyles: () => {},
		remove: () => {},
		parentElement: null as unknown,
	};
}

function pdfController(): PdfInkController {
	const scroller: Record<string, unknown> = {
		scrollLeft: 0,
		scrollTop: 0,
		classList: { add: () => {}, remove: () => {} },
		querySelector: () => null,
		setCssStyles: () => {},
	};
	scroller.createDiv = (): Record<string, unknown> => {
		const el = fakeEl();
		el.parentElement = scroller;
		return el;
	};
	probe.current = {
		scroller,
		scaleFactor: 2,
		scaleSource: "test",
		pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
	};
	const root = {
		addEventListener: () => {},
		removeEventListener: () => {},
		setAttribute: () => {},
		hasAttribute: () => false,
	} as unknown as HTMLElement;
	const win = {
		devicePixelRatio: 1,
		clearTimeout: () => {},
		setTimeout: () => 0,
		requestAnimationFrame: () => 0,
		getComputedStyle: () => ({ position: "relative" }),
		navigator: { maxTouchPoints: 0, userAgent: "test" },
	};
	return new PdfInkController(
		root,
		win as unknown as Window,
		() => [],
		() => "doc-1",
		() => []
	);
}

describe("a mouse-only user reaches the pen toolbar, and only through the two ruled hatches", () => {
	let notes: Overlay[] = [];
	let pdfs: PdfInkController[] = [];

	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
		platform.isMobileApp = false;
		strips.live = 0;
		notes = [];
		pdfs = [];
	});

	afterEach(() => {
		for (const n of notes) n.destroy();
		for (const c of pdfs) c.unmount();
	});

	function openNote(): Overlay {
		const n = noteOverlay();
		notes.push(n);
		n.ensurePenTools();
		return n;
	}

	function openPdf(): PdfInkController {
		const c = pdfController();
		pdfs.push(c);
		c.mount();
		return c;
	}

	it("starts locked out on both surfaces, which is the state the hatches exist for", () => {
		openNote();
		openPdf();
		expect(penSeenThisSession()).toBe(false);
		expect(strips.live).toBe(0);
	});

	it.each([
		{ saved: "hide", mobile: true, afterNote: 0, afterPdf: 0 },
		{ saved: "show", mobile: false, afterNote: 1, afterPdf: 2 },
		{ saved: "auto", mobile: true, afterNote: 1, afterPdf: 2 },
	] as const)(
		"restores saved $saved before note and PDF toolbars mount",
		async ({ saved, mobile, afterNote, afterPdf }) => {
			platform.isMobileApp = mobile;
			const loaded = await loadSavedPenTools(saved);

			expect(loaded.settings.penTools).toBe(saved);
			expect(loaded.saved?.penTools).toBe(saved);
			expect(getPenToolsMode()).toBe(saved);
			openNote();
			expect(strips.live).toBe(afterNote);
			openPdf();
			expect(strips.live).toBe(afterPdf);
		}
	);

	it("one press of the toolbar command puts a strip on a note", () => {
		openNote();
		pressToolbarCommand();
		expect(getPenToolsMode()).toBe("show");
		expect(strips.live).toBe(1);
	});

	it("one press of the toolbar command puts a strip on a pdf too", () => {
		openPdf();
		pressToolbarCommand();
		expect(strips.live).toBe(1);
	});

	it("the toolbar command reaches a note and a pdf in the same press", () => {
		openNote();
		openPdf();
		pressToolbarCommand();
		expect(strips.live).toBe(2);
	});

	it("the settings menu reaches both surfaces the same way", () => {
		openNote();
		openPdf();
		pickPenToolbarSetting("show");
		expect(strips.live).toBe(2);
	});

	it("the settings menu rescues a user the cycle has left on hide", () => {
		openNote();
		openPdf();
		pickPenToolbarSetting("hide");
		expect(strips.live).toBe(0);
		pickPenToolbarSetting("show");
		expect(strips.live).toBe(2);
	});

	it("only one of the cycle's three positions shows this user a toolbar", () => {
		openNote();
		openPdf();
		const seen: string[] = [];
		for (let i = 0; i < 3; i++) {
			pressToolbarCommand();
			seen.push(`${getPenToolsMode()}:${strips.live}`);
		}
		expect(seen).toEqual(["show:2", "hide:0", "auto:0"]);
	});

	it("neither hatch claims a pen, and neither arms the mouse", () => {
		openNote();
		openPdf();
		pressToolbarCommand();
		pickPenToolbarSetting("show");
		expect(penSeenThisSession()).toBe(false);
		expect(penHardwareSeen()).toBe(false);
		expect(mouseInkEnabled()).toBe(false);
	});

	it("a hovering mouse with ink off still raises nothing, hatches or not", () => {
		const note = openNote();
		openPdf();
		pressToolbarCommand();
		pressToolbarCommand();
		pressToolbarCommand();
		note.ensurePenTools();
		expect(getPenToolsMode()).toBe("auto");
		expect(penSeenThisSession()).toBe(false);
		expect(strips.live).toBe(0);
	});
});
