import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as Ink from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField, Platform } from "./iphoneObsidianStub";

/* eslint-disable @typescript-eslint/no-explicit-any */
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
Ink.inlineInk.attachHost({ readPageId: () => "grid", claimId: async () => ({ pageId: "grid" }), loadSidecar: async () => null, scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} } as any);

export type Place = { line: number; x: number; y: number };
export type State = { k: number; live: boolean; busy: boolean; pan: { x: number; y: number }; text: Place; pane: { x: number; y: number; w: number; h: number }; written: string[] };

const PATH = "grid.md", SPREAD = 300, AHEAD_MS = 60_000;
let view: EditorView, host: HTMLElement;
const O = (): any => Ink.overlayForPath(PATH);
const frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>(r => requestAnimationFrame(() => r())); };
const event = (type: string) => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });

const drawn = (): HTMLElement[] => Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line"));
function place(line: HTMLElement): Place {
	const p = view.scrollDOM.getBoundingClientRect(), row = line.getBoundingClientRect();
	return { line: view.state.doc.lineAt(view.posAtDOM(line)).number, x: row.left - p.left, y: (row.top + row.bottom) / 2 - line.offsetHeight * O().cssScale / 2 - p.top };
}
function state(): State {
	const o = O(), s = view.scrollDOM, p = s.getBoundingClientRect();
	return { k: o.pinchScaleNow, live: !!o.pinchPreview, busy: !!o.bounceState || !!o.pinchGive, pan: { x: o.panX(), y: o.panY() }, text: place(drawn().find(l => l.getBoundingClientRect().top > p.top)!),
		pane: { x: p.left, y: p.top, w: s.clientWidth * p.width / s.offsetWidth, h: s.clientHeight * p.height / s.offsetHeight }, written: ["x", "y"].map(a => s.style.getPropertyValue(`--handwriting-paper-pan-${a}`)) };
}

(window as any).grid = {
	state,
	lineAt: (n: number): Place | null => { const line = drawn().find(l => view.state.doc.lineAt(view.posAtDOM(l)).number === n); return line ? place(line) : null; },
	async mount() {
		setPenInk(true); Ink.setScrollExpansionEnabled(true); Ink.setInlineTool("pen");
		host = document.body.appendChild(document.createElement("div")); host.className = "markdown-source-view mod-cm6 grid-host";
		view = new EditorView({ parent: host, state: EditorState.create({ doc: Array.from({ length: 400 }, () => "HHHHHHHH").join("\n"), extensions: [EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} }) as any), Ink.inkOverlayExtension(),
			EditorView.theme({ ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
		const sizer = document.createElement("div"), container = document.createElement("div");
		sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
		view.scrollDOM.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		await frames(12);
		view.scrollDOM.scrollTop = 4000;
		await frames(30);
		return state();
	},
	async zoom(k: number, dx: number, dy: number) {
		const o = O(), p = view.scrollDOM.getBoundingClientRect(), x = p.left + 200 + dx, y = p.top + 200 + dy, from = o.pinchScaleNow as number, t = o.router.touchPos;
		const fingers = (spread: number) => { t.set(911, { x: x - spread / 2, y }); t.set(912, { x: x + spread / 2, y }); };
		fingers(SPREAD); o.router.beginPinch(event("pointerdown")); await frames(2);
		for (let i = 1; i <= 4; i++) { fingers(SPREAD * (1 + (k / from - 1) * i / 4)); o.router.updatePinch(event("pointermove")); await frames(3); o.pinchScrollAt = performance.now() + AHEAD_MS; }
		this.at = { x, y };
		return state();
	},
	at: { x: 0, y: 0 },
	async lift() {
		const o = O();
		o.pinchScrollAt = performance.now() - 1000;
		o.router.endPinch(event("pointerup"), this.at); o.router.touchPos.clear();
		await frames(90);
		return state();
	},
	async width(w: number) { host.style.flex = "none"; host.style.width = `${w}px`; await frames(60); return state(); },
	rest: async () => { await frames(60); return state(); },
};
