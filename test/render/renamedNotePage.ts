import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { embedInkRenamed } from "../../src/inline/EmbedInk";
import { inlineInk, instances } from "../../src/inline/InkOverlay";
import { renameOpenNote } from "../../src/inline/InkOverlayReload";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { editorInfoField } from "./iphoneObsidianStub";
import { adapter, note, type Disk } from "./rowsAbovePage";
import "./rowsAboveHandsPage";

const frames = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r())); };
const pane = () => [...instances].at(-1)!;
Object.assign((window as any).ra, {
	async renames(to: string) {
		const o = pane(), from = note.file.path, had = inlineInk.strokes(from).length;
		note.file.path = to;
		inlineInk.handleRename(from, to);
		embedInkRenamed(from, to);
		surfaceExtents.handleRename(from, to);
		renameOpenNote(from, to);
		await frames(1);
		return { stands: pane() === o && instances.size === 1, path: o.filePath(), strokes: [had, inlineInk.strokes(from).length, inlineInk.strokes(to).length] };
	},
	async leads(path: string, pageId: string, text: string, disk: Disk) {
		const { view } = pane(), { state } = view, info = state.field(editorInfoField) as unknown as { file: { path: string } }, host = (inlineInk as any).host, before = host.readPageId, idOf = (p: string): string => (p === path ? pageId : before(p));
		for (const [k, page] of Object.entries(disk)) adapter.externalWrite(k, page);
		Object.assign(host, { readPageId: idOf, claimId: async (p: string) => ({ pageId: idOf(p) }), noteText: async () => text });
		info.file = note.file = { path };
		view.dispatch({}); await frames(2);
		view.setState(EditorState.create({ doc: text, extensions: (state as any).config.base }));
		view.dispatch({ effects: EditorView.scrollIntoView(0) }); view.scrollDOM.scrollTop = 0; view.dispatch({});
		const want = Object.values(disk).reduce((n, page) => n + (JSON.parse(page) as { strokes: object[] }).strokes.length, 0);
		for (let i = 0; i < 300 && inlineInk.strokes(path).length < want; i++) await frames(1);
		return { path: pane().filePath(), strokes: inlineInk.strokes(path).length };
	},
});
