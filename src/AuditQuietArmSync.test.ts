import { describe, expect, it } from "vitest";
import HandwritingPlugin from "./main";
import { PageIdIndex } from "./model/PageIdIndex";
import { armMouseInkQuietly, mouseInkEnabled, setMouseInk } from "./inline/MouseInk";
import { getInlineEraserMode, setInlineEraserMode } from "./inline/InkOverlay";

type Proto = {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown, onHide?: boolean): Promise<void>;
	onExternalSettingsChange(this: unknown): Promise<void>;
};
const proto = HandwritingPlugin.prototype as unknown as Proto;

function plugin(disk: Record<string, unknown>) {
	const g = globalThis as unknown as { document?: unknown; window?: unknown };
	g.document ??= { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } };
	g.window ??= { setTimeout, clearTimeout };
	const p = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	p.gatedCommandDefs = new Map();
	p.disk = { ...disk };
	p.loadData = () => Promise.resolve(JSON.parse(JSON.stringify(p.disk)));
	p.saveData = (d: unknown) => {
		p.disk = JSON.parse(JSON.stringify(d));
		return Promise.resolve();
	};
	p.settingsTimer = null;
	p.settingsDirty = false;
	p.settingsWriting = null;
	p.settingsWriteAgain = false;
	p.store = {
		useInkFolder: () => {},
		inkFolder: () => ".handwriting",
		holdWrites: () => {},
		releaseWrites: () => {},
		flushDispatch: () => {},
	};
	p.pdfStore = { attachHost: () => {} };
	p.pageIds = new PageIdIndex();
	p.app = {
		workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {} },
		vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } },
	};
	p.manifest = { version: "1.4.23", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = () => {};
	p.applyBooxMode = () => {};
	return p;
}

describe("a settings sync from another device", () => {
	it("leaves the mouse armed for this session", async () => {
		setMouseInk(false);
		const p = plugin({ mouseInk: false, pageOwners: {} });
		await proto.loadSettings.call(p);
		setInlineEraserMode(true);
		armMouseInkQuietly();
		expect(mouseInkEnabled(), "precondition: the mouse is armed").toBe(true);

		p.disk = { ...(p.disk as object), pageOwners: { abc: "phone note.md" } };
		await proto.onExternalSettingsChange.call(p);

		expect(getInlineEraserMode(), "precondition: the eraser is still lit").toBe(true);
		expect(mouseInkEnabled(), "the eraser is lit but the mouse no longer erases").toBe(true);
	});
});

describe("a settings save that takes in another device's mouse setting", () => {
	it("applies it to the mouse at once", async () => {
		setMouseInk(false);
		const p = plugin({ mouseInk: false, toolbarCorner: "top-right" });
		await proto.loadSettings.call(p);
		expect(mouseInkEnabled(), "precondition: the mouse does not draw").toBe(false);

		p.disk = { ...(p.disk as object), mouseInk: true };
		(p.settings as Record<string, unknown>).toolbarCorner = "top-left";
		await proto.persistSettings.call(p);

		expect((p.settings as Record<string, unknown>).mouseInk, "precondition: the save took the other device's setting in").toBe(true);
		expect(mouseInkEnabled(), "the settings say the mouse draws, but it does not").toBe(true);
	});
});

describe("the stored mouse setting at startup", () => {
	it("a device whose settings say the mouse draws starts with the mouse drawing", async () => {
		setMouseInk(false);
		const p = plugin({ mouseInk: true });
		await proto.loadSettings.call(p);
		expect(mouseInkEnabled(), "the stored mouse setting was not applied at load").toBe(true);
	});
});
