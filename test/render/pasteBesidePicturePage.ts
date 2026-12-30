import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { noteInput, noteWriting } from "../../src/images/NoteImageInput";
import { inkOverlayExtension, inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { editorInfoField } from "./iphoneObsidianStub";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
inlineInk.attachHost({ readPageId: () => null, claimId: async (_path, pageId) => ({ pageId }), loadSidecar: async () => null,
	scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} });

const file = { path: "paste-beside-picture.md", extension: "" };
const host = document.body.appendChild(document.createElement("div"));
host.className = "markdown-source-view";
let reached = 0;
const view = new EditorView({ parent: host, state: EditorState.create({ doc: "word", extensions: [
	editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file, editor: {} })),
	inkOverlayExtension(),
	EditorView.domEventHandlers({ paste: () => { reached++; return true; } }),
] }) });
view.dispatch({});

export interface PasteReport { clipboard: { text: string; html: string; pictures: number }; before: string; goesTo: "Obsidian" | "page"; after: string }

(window as unknown as { pasteBesidePicture(text: string, html: string): PasteReport }).pasteBesidePicture = (text, html) => {
	const o = overlayForPath(file.path);
	if (!o) throw new Error("the overlay did not mount");
	noteWriting(o.container);
	const before = noteInput(o.container), data = new DataTransfer();
	if (text) data.setData("text/plain", text);
	if (html) data.setData("text/html", html);
	data.items.add(new File([new Uint8Array([1])], "image.png", { type: "image/png" }));
	reached = 0;
	view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
	return { clipboard: { text: data.getData("text/plain"), html: data.getData("text/html"), pictures: data.files.length }, before,
		goesTo: reached ? "Obsidian" : "page", after: noteInput(o.container) };
};
