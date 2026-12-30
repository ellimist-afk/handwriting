import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { blockEmbedExtension } from "./BlockEmbedExtension";
import { drawn, noteLanguage } from "./blockEmbedDrawRig.test.util";
import { hostOn } from "./blockCopyHost.test.util";
import { A, B, SHARED, pastEveryTimer, setUpRig, tearDownRig } from "./blockDuplicateMoveRig.test.util";

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		editorInfoField: StateField.define({ create: () => ({ file: { path: "Original 1.md" } }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
const { editorInfoField, editorLivePreviewField } = await import("obsidian");
const unload: (() => void)[] = [];
beforeEach(setUpRig);
afterEach(() => {
	for (const stop of unload.splice(0)) stop();
	tearDownRig();
});

async function openEditor(host: ReturnType<typeof hostOn>["host"], doc: string) {
	const extension = blockEmbedExtension(host);
	type Reader = { update(u: ViewUpdate): void; destroy(): void };
	let reader: Reader;
	const view = {
		state: EditorState.create({ doc, extensions: [editorInfoField, editorLivePreviewField, noteLanguage(), extension] }),
		viewport: { from: 0, to: doc.length },
		dispatch(spec: TransactionSpec) {
			const tr = view.state.update(spec);
			view.state = tr.state;
			reader.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
		},
	};
	reader = (extension as unknown as { create(view: EditorView): Reader }).create(view as unknown as EditorView);
	unload.push(() => reader.destroy());
	await pastEveryTimer();
	return { view, reader };
}

it.each(["id clash", "lock lifted"])("refreshes both pictures without another edit (%s)", async (change) => {
	const { r, host } = hostOn([A, B], unload);
	if (change === "id clash") {
		r.texts.set(A, r.texts.get(A)!.replace(SHARED, "occupied-id"));
		r.plugin.pageIds.register(A, "occupied-id");
		r.plugin.pageIds.register(B, SHARED);
	} else {
		r.plugin.buildPageIdIndex();
	}
	r.plugin.app.vault.on = () => ({});
	r.plugin.app.vault.offref = () => {};
	r.plugin.app.metadataCache.getFirstLinkpathDest = (path: string) => ({ path, extension: "svg" });
	const doc = "Body\n\n![[Original.block1.svg]]\n\n![[Original.block2.svg]]\n";
	const { view } = await openEditor(host, doc);
	const blocks = ["the block ![[Original.block1.svg]]", "the block ![[Original.block2.svg]]"];
	if (change === "id clash") {
		expect(drawn(view.state)).toEqual(blocks);
		vi.spyOn(r.plugin, "resolveDuplicate").mockResolvedValue(undefined);
		r.texts.set(B, r.texts.get(B)!.replace(SHARED, "occupied-id"));
		r.plugin.checkPageIdentity(B);
		await vi.advanceTimersByTimeAsync(1);
		expect(r.plugin.pageIds.owner(SHARED)).toBe(B);
		expect(drawn(view.state)).toEqual([]);
	} else {
		expect(drawn(view.state)).toEqual([]);
		r.texts.delete(A);
		r.plugin.recheckCollision(SHARED);
		await pastEveryTimer();
		expect(drawn(view.state)).toEqual(blocks);
	}
});

it.each(["modify", "scroll"])("a foreign picture replaced in place becomes this note's block on %s", async (event) => {
	const { r, host } = hostOn([A, B], unload);
	const path = "Original.block1.svg";
	const own = "second-id";
	r.plugin.pageIds.register(A, SHARED);
	r.texts.set(B, r.texts.get(B)!.replace(SHARED, own));
	r.plugin.pageIds.register(B, own);
	const listeners = new Map<string, (file: { path: string }) => void>();
	r.plugin.app.vault.on = (name: string, run: (file: { path: string }) => void) => {
		listeners.set(name, run);
		return name;
	};
	r.plugin.app.vault.offref = (name: string) => listeners.delete(name);
	r.plugin.app.metadataCache.getFirstLinkpathDest = () => ({ path, extension: "svg" });
	const doc = "Body\n\n![[Original.block1.svg]]\n";
	const { view, reader } = await openEditor(host, doc);
	expect(drawn(view.state)).toEqual([]);
	const stamp = await r.fake.stat(path);
	const old = r.fake.files.get(path)!;
	r.fake.externalWrite(path, old.replace(SHARED, own));
	const page = ".handwriting/shared-id.block1.json";
	r.fake.externalWrite(page.replace(SHARED, own), r.fake.files.get(page)!.replace(SHARED, own));
	if (event === "modify") {
		r.fake.setMtime(path, stamp!.mtime);
		listeners.get("modify")?.({ path });
	} else {
		r.fake.setMtime(path, stamp!.mtime + 100);
		reader.update({ view, state: view.state, startState: view.state, transactions: [], viewportChanged: true } as unknown as ViewUpdate);
	}
	await pastEveryTimer();
	expect(drawn(view.state)).toEqual(["the block ![[Original.block1.svg]]"]);
	r.plugin.pageIds.release(B, own);
	await pastEveryTimer();
	expect(drawn(view.state)).toEqual([]);
});
