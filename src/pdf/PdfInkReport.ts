import { App, apiVersion } from "obsidian";
import { findScroller, probeInternalPath, probeViewer } from "./PdfViewerProbe";

function invariantLine(widthPx: number, heightPx: number, scale: number | null): string {
	if (scale === null || scale === 0) return "    base: (no scale factor to divide by)";
	const w = widthPx / scale;
	const h = heightPx / scale;
	return `    base: ${w.toFixed(2)} x ${h.toFixed(2)}  (clientWidth/scale, must not move with zoom)`;
}

export function pdfInkReport(app: App): string {
	const lines: string[] = [];
	lines.push(`obsidian api ${apiVersion || "(unknown)"}`);

	const leaves = app.workspace.getLeavesOfType("pdf");
	lines.push(`pdf leaves open: ${leaves.length}`);
	if (leaves.length === 0) {
		lines.push("");
		lines.push("Open a PDF and run this again. For V2, run it once at the");
		lines.push("current zoom and once after zooming, then compare the base lines.");
		return lines.join("\n");
	}

	leaves.forEach((leaf, i) => {
		const view = leaf.view as unknown as { containerEl?: HTMLElement; getViewType?: () => string };
		const root = view?.containerEl;
		lines.push("");
		lines.push(`--- leaf ${i + 1} ---`);
		lines.push(`view type: ${typeof view?.getViewType === "function" ? view.getViewType() : "?"}`);
		if (!root) {
			lines.push("no containerEl; nothing observable");
			return;
		}
		const win = root.ownerDocument.defaultView ?? window;
		const { matched } = findScroller(root);
		lines.push(`scroller selector matched: ${matched}`);

		const probed = probeViewer(root, win);
		if (!probed) {
			lines.push("probeViewer: null (markup not recognized - this is the disable path)");
			const kids = Array.from(root.children) as HTMLElement[];
			lines.push(`root children: ${kids.map((k) => k.className || k.tagName).join(" | ")}`);
			return;
		}
		lines.push(
			`scroller: ${probed.scroller.className || "(no class)"}` +
				`  client ${probed.scroller.clientWidth}x${probed.scroller.clientHeight}` +
				`  scroll ${probed.scroller.scrollWidth}x${probed.scroller.scrollHeight}`
		);
		lines.push(`--scale-factor: ${probed.scaleFactor ?? "(absent)"}  from ${probed.scaleSource}`);
		const pages = probed.pages;
		const withCanvas = pages.filter((p) => p.hasCanvas);
		lines.push(`page divs: ${pages.length}  with a rendered canvas: ${withCanvas.length}`);
		if (withCanvas.length > 0 && withCanvas.length < pages.length) {
			const nums = withCanvas.map((p) => p.pageNumber);
			lines.push(`  live pages: ${nums.join(", ")}  <- the viewer's own window`);
		}
		const strides = pages.slice(1).map((p, i) => p.topPx - pages[i]!.topPx);
		const uniform = strides.length > 0 && strides.every((s) => s === strides[0]);
		lines.push(
			`stride: ${uniform ? `${strides[0]} px, uniform` : `VARIES (${[...new Set(strides)].join(", ")})`}`
		);
		for (const p of pages.length <= 6 ? pages : [pages[0]!, pages[1]!, pages[pages.length - 1]!]) {
			lines.push(
				`  page ${p.pageNumber}: box ${p.widthPx}x${p.heightPx}` +
					`  at ${p.leftPx},${p.topPx}  canvas ${p.hasCanvas ? "yes" : "no"}`
			);
			lines.push(invariantLine(p.widthPx, p.heightPx, probed.scaleFactor));
			const cb = p.canvasBox;
			lines.push(
				cb
					? `    viewer canvas: ${cb.widthPx}x${cb.heightPx} at ${cb.leftPx},${cb.topPx}` +
							`  <- our overlay must match THIS, not the div`
					: p.hasCanvas
						? "    viewer canvas: present, but not positioned against the page div -" +
							" its offset cannot be read here; please report this line"
						: "    viewer canvas: (none on this page)"
			);
			if (cb && (cb.leftPx !== 0 || cb.topPx !== 0)) {
				lines.push(
					`    *** CANVAS OFFSET ${cb.leftPx},${cb.topPx}: ink on this platform will ` +
						`miss by this much - please report this line ***`
				);
			}
			if (cb && probed.scaleFactor) {
				lines.push(
					`    canvas base: ${(cb.widthPx / probed.scaleFactor).toFixed(2)} x ` +
						`${(cb.heightPx / probed.scaleFactor).toFixed(2)}`
				);
			}
		}
		lines.push(`internal path: ${probeInternalPath(leaf.view)}`);
	});

	lines.push("");
	lines.push("V2: run again at a different zoom. Every `base` line must be");
	lines.push("unchanged. If it moves, the scale source is wrong and the page");
	lines.push("coordinate base has to come from somewhere else.");
	return lines.join("\n");
}
