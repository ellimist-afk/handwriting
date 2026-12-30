import { expect, it, vi } from "vitest";
import { installPluginOnloadReload } from "../PluginOnloadReload";
import { initEmbedImages, teardownEmbedInk } from "../inline/EmbedInk";
import { inlineInk } from "../inline/InkOverlay";
import type { HandwritingPlugin } from "../main";
import { PageStore } from "../persistence/PageStore";
import { loadImages } from "./NoteImageExport";

vi.mock("../inline/EmbedInk", async (original) => ({
	...await original<typeof import("../inline/EmbedInk")>(),
	attachEmbedInkOnceReady: () => () => {},
}));

it("a loaded note with a pending image holds the registered export callback until decode", async () => {
	const path = "loaded-export.md";
	const rec = inlineInk.record(path);
	rec.pageId = "loaded";
	rec.images = [{ id: "photo", x: 3, y: 2, width: 20, height: 10, z: 0 }];
	vi.useFakeTimers();
	try {
		vi.spyOn(inlineInk, "isLoaded").mockReturnValue(true);
		vi.spyOn(inlineInk, "ensureLoaded").mockResolvedValue(false);
		const adapter = { exists: async () => true, readBinary: async () => new Uint8Array([8]).buffer };
		const store = new PageStore({ vault: { adapter } } as unknown as ConstructorParameters<typeof PageStore>[0]);
		vi.spyOn(store, "resolvePath").mockResolvedValue(".handwriting/loaded.json");
		const registerMarkdownPostProcessor = vi.fn();
		const plugin = {
			registerMarkdownPostProcessor, registerEvent: vi.fn(), settings: {},
			app: Object.assign(store.app, { metadataCache: { on: vi.fn() } }),
		} as unknown as HandwritingPlugin;
		initEmbedImages(plugin, inlineInk);
		installPluginOnloadReload(plugin);
		plugin.onloadEmbeds();
		expect(registerMarkdownPostProcessor).toHaveBeenCalledOnce();
		const body = {}, ownerDocument = { body, defaultView: { setTimeout, clearTimeout } };
		const div = { tagName: "DIV", parentElement: body, classList: { contains: (s: string) => s === "print" } };
		const el = { ownerDocument, parentElement: div, closest: (s: string) => s === ".print" ? div : null };
		const close = vi.fn(), drawImage = vi.fn();
		vi.stubGlobal("activeWindow", { devicePixelRatio: 1 });
		vi.stubGlobal("createEl", () => ({ getContext: () => ({ drawImage }) }));
		let release!: () => void;
		const decode = vi.fn(() => new Promise(done => { release = () => done({ width: 20, height: 10, close }); }));
		vi.stubGlobal("createImageBitmap", decode);
		const pending = loadImages(path);
		await vi.advanceTimersByTimeAsync(0);
		expect(decode).toHaveBeenCalledOnce();
		const section = registerMarkdownPostProcessor.mock.calls[0]![0];
		const wait = section(el, {
			sourcePath: path, getSectionInfo: () => null,
			addChild(child: { onload(): void }) { child.onload(); },
		}) as Promise<void> | undefined;
		expect(wait).toBeDefined();
		let settled = false;
		void wait!.then(() => { settled = true; });
		await vi.advanceTimersByTimeAsync(300);
		expect(settled).toBe(false);
		release();
		await pending;
		await vi.advanceTimersByTimeAsync(0);
		expect(drawImage).toHaveBeenCalledOnce();
		expect(close).toHaveBeenCalledOnce();
		expect(settled).toBe(true);
	} finally {
		teardownEmbedInk();
		inlineInk.byPath.delete(path);
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	}
});
