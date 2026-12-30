import { StateField } from "@codemirror/state";

export * from "./iphoneObsidianStub";

export const editorLivePreviewField = StateField.define<boolean>({ create: () => true, update: (on) => on });
