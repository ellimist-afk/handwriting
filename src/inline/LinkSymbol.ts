import { getIcon } from "obsidian";

let link: Path2D | undefined;

export function drawNoteLink(ctx: Pick<CanvasRenderingContext2D, "translate" | "scale" | "lineWidth" | "lineCap" | "lineJoin" | "stroke">, x: number, y: number, size: number, lineWidth = 2): boolean {
	if (typeof Path2D === "undefined") return false;
	if (!link) {
		const paths = getIcon("link")?.querySelectorAll("path");
		if (!paths?.length) return false;
		const d = Array.from(paths, (path) => path.getAttribute("d"));
		if (d.some((part) => !part)) return false;
		link = new Path2D(d.join(" "));
	}
	ctx.translate(x - size / 2, y - size / 2);
	ctx.scale(size / 24, size / 24);
	ctx.lineWidth = lineWidth;
	ctx.lineCap = ctx.lineJoin = "round";
	ctx.stroke(link);
	return true;
}
