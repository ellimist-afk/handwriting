import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InkOverlayPlugin, closeInlineInkDocument } from "../inline/InkOverlay";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	const g = globalThis as Record<string, unknown>;
	if (typeof g.ResizeObserver !== "function") vi.stubGlobal("ResizeObserver", NoopObserver);
	if (typeof g.MutationObserver !== "function") vi.stubGlobal("MutationObserver", NoopObserver);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("an overlay destroyed when its popout closes is not mounted again by a late editor update", () => {
	const proto = InkOverlayPlugin.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
	let mounts = 0;
	let unmounts = 0;
	const realMount = InkOverlayPlugin.prototype.mount;
	vi.spyOn(InkOverlayPlugin.prototype, "mount").mockImplementation(function (this: InkOverlayPlugin) {
		const o = this as unknown as { container: unknown; retiring: boolean };
		o.retiring = true;
		realMount.call(this);
		if (o.retiring) return;
		mounts++;
		o.container = {};
	});
	vi.spyOn(InkOverlayPlugin.prototype, "unmount").mockImplementation(function (this: InkOverlayPlugin) {
		unmounts++;
		(this as unknown as { container: unknown }).container = null;
	});

	const popoutDoc = {} as Document;
	const view = { dom: { ownerDocument: popoutDoc }, state: { field: () => undefined } };
	const overlay = new InkOverlayPlugin(view as never);
	(overlay as unknown as { ownsMarkdownEditorRoot: () => boolean }).ownsMarkdownEditorRoot = () => true;
	expect(mounts, "precondition: the overlay mounted once in the popout").toBe(1);

	closeInlineInkDocument(popoutDoc);
	expect(unmounts, "precondition: the window close tore it down").toBe(1);

	proto.update!.call(overlay, { transactions: [], docChanged: false, geometryChanged: false, viewportChanged: false } as never);
	expect.soft(mounts, "the destroyed overlay mounted again").toBe(1);

	overlay.destroy();
	expect((overlay as unknown as { container: unknown }).container, "never released: still mounted after the editor's destroy").toBeNull();
});
