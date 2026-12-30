import { StateField } from "@codemirror/state";

export * from "../obsidian-stub";

export const editorInfoField = StateField.define<{ file: { path: string } }>({
	create: () => ({ file: { path: "note.md" } }),
	update: (info) => info,
});

export const editorLivePreviewField = StateField.define<boolean>({
	create: () => true,
	update: (on) => on,
});
