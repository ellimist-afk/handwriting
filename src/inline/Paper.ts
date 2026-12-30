export type PaperStyle = "none" | "lines" | "grid" | "dots";

export const PAPER_STYLES: readonly PaperStyle[] = ["none", "lines", "grid", "dots"];

export function nextPaperStyle(cur: PaperStyle): PaperStyle {
	const i = PAPER_STYLES.indexOf(cur);
	return PAPER_STYLES[(i + 1) % PAPER_STYLES.length] ?? "none";
}

export function paperClass(style: PaperStyle): string | null {
	if (style === "lines") return "handwriting-paper-lines";
	if (style === "grid") return "handwriting-paper-grid";
	if (style === "dots") return "handwriting-paper-dots";
	return null;
}

export function normalizePaperStyle(raw: unknown): PaperStyle {
	return raw === "lines" || raw === "grid" || raw === "dots" ? raw : "none";
}
