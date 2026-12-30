import "./regularNoteZoomBarPage";
import { setToolbarCorner } from "../../src/inline/InkOverlayToolState";
import { TOOLBAR_COLUMNS, TOOLBAR_CORNERS, type ToolbarCorner } from "../../src/inline/ToolbarCorner";

export type Box = { x: number; y: number; w: number; h: number };
const boxOf = (el: Element): Box => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
const add = (parent: Element, tag: string, cls: string): HTMLElement => { const e = parent.appendChild(document.createElement(tag)); e.className = cls; return e; };

let bar: HTMLElement | null = null, presses: Record<string, number> = {};
function button(parent: Element, tag: string, cls: string, name: string): void {
	const b = add(parent, tag, `clickable-icon ${cls}`), icon = b.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
	icon.setAttribute("class", "svg-icon");
	b.dataset.name = name;
	b.addEventListener("click", () => { presses[name] = (presses[name] ?? 0) + 1; });
}
function input(parent: Element, cls: string): void { (add(parent, "input", cls) as HTMLInputElement).type = "text"; }

(window as any).search = {
	places: (): ToolbarCorner[] => [...TOOLBAR_CORNERS, ...TOOLBAR_COLUMNS],
	place(corner: ToolbarCorner): void { setToolbarCorner(corner); },
	toolbar: (): Box | null => Array.from(document.querySelectorAll(".handwriting-mobile-tools, .handwriting-pen-pill"), boxOf).find(b => b.w > 0 && b.h > 0) ?? null,
	open(replace: boolean): void {
		presses = {};
		bar = document.createElement("div");
		bar.className = `document-search-container${replace ? " mod-replace-mode" : ""}`;
		const find = add(bar, "div", "document-search");
		input(add(find, "div", "search-input-container document-search-input"), "");
		const arrows = add(find, "div", "document-search-buttons");
		button(arrows, "button", "document-search-button", "previous");
		button(arrows, "button", "document-search-button", "next");
		button(find, "div", "document-search-close-button", "X");
		button(arrows, "button", "document-search-button", "find all");
		const second = add(bar, "div", "document-replace");
		input(second, "document-replace-input");
		const both = add(second, "div", "document-replace-buttons");
		button(both, "button", "document-search-button", "Replace");
		button(both, "button", "document-search-button", "Replace all");
		document.querySelector(".markdown-source-view.mod-cm6")!.prepend(bar);
	},
	close(): void { bar!.remove(); bar = null; },
	buttons: (): { name: string; box: Box }[] => Array.from(bar!.querySelectorAll<HTMLElement>("[data-name]"), b => ({ name: b.dataset.name!, box: boxOf(b) })).filter(b => b.box.w > 0),
	presses: () => presses,
	zoomBar(): { box: Box; buttons: Box[]; says: string } {
		const el = document.querySelector(".handwriting-note-viewport-controls")!, buttons = Array.from(el.querySelectorAll("button"));
		return { box: boxOf(el), buttons: buttons.map(boxOf), says: buttons[1]!.textContent! };
	},
	flood(): void {
		for (const c of Array.from(document.querySelectorAll<HTMLCanvasElement>(".cm-editor canvas"))) {
			const g = c.getContext("2d")!;
			g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = "source-over"; g.fillStyle = "#f00"; g.fillRect(0, 0, c.width, c.height); g.restore();
		}
	},
	async red(png: string): Promise<number> {
		const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
		const c = document.createElement("canvas"); c.width = image.width; c.height = image.height;
		const g = c.getContext("2d")!; g.drawImage(image, 0, 0);
		const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0;
		for (let i = 0; i < d.length; i += 4) if (d[i]! > 200 && d[i + 1]! < 60 && d[i + 2]! < 60) n++;
		return n / (d.length / 4);
	},
};
