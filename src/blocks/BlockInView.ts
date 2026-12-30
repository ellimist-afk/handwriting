import type { EditorView } from "@codemirror/view";
import { heightScale, paneBox } from "../inline/InkHistory";
import { instances } from "../inline/InkOverlayRegistry";
import { drawnBlock } from "./BlockHits";

const PASSES = 6;

export function showNewBlock(view: EditorView, pageId: string, place: number): void {
	const s = view.scrollDOM;
	if (!s || s.clientHeight === 0) return;
	for (const o of instances) if (o.view === view) o.retirePanSettle("a scroll request the overlay did not issue");
	for (let pass = 0; pass < PASSES; pass++) {
		view.requestMeasure();
		view.coordsAtPos(place);
		const { box: pane, unit } = paneBox(view), block = drawnBlock(view, pageId)?.getBoundingClientRect();
		const top = block ? block.top : view.documentTop + view.lineBlockAt(place).top * heightScale(view), bottom = block ? block.bottom : top;
		if (block && pass === 0 && top >= pane.top - 0.5 && bottom <= pane.bottom + 0.5) return;
		const by = bottom - top > pane.bottom - pane.top ? top - pane.top : (top + bottom - pane.top - pane.bottom) / 2, was = s.scrollTop;
		if (Math.abs(by) >= 1) s.scrollTop = was + by / unit;
		if (block && s.scrollTop === was) return;
	}
}
