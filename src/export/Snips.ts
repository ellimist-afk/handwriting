import { normalizePath, Notice, TFile } from "obsidian";
import { InkOverlayPlugin } from "../inline/InkOverlay";
import { stripMarkdownExtension } from "../util/MarkdownPath";
import { appendInkToPdf, flattenedPdfPath } from "../ink/InkPdfAppend";
import { ENCRYPTED_REASON, XFA_REASON } from "../pdf/PdfSyntax";
import { createFreshFile } from "./CreateFreshFile";
import { PdfInkController } from "../pdf/PdfInkController";
import { installMethods } from "../inline/InstallMethods";
import type { HandwritingPlugin } from "../main";
import { tl } from "../i18n/tl";

declare module "../main" {
	interface HandwritingPlugin {
		firstFreePath(candidate: (n: number) => string): Promise<string>;
		snipBacklink(file: TFile, subpath?: string, alias?: string): string;
		snipNote(file: TFile, overlay: InkOverlayPlugin): Promise<void>;
		snipPdf(file: TFile, controller: PdfInkController): Promise<void>;
		flattenPdf(file: TFile, id: string): Promise<void>;
	}
}

	async function firstFreePath(this: HandwritingPlugin, candidate: (n: number) => string): Promise<string> {
		for (let n = 1; ; n++) {
			const path = normalizePath(candidate(n));
			if (!(await this.app.vault.adapter.exists(path))) return path;
		}
	}

	function snipBacklink(this: HandwritingPlugin, file: TFile, subpath?: string, alias?: string): string {
		return this.app.fileManager.generateMarkdownLink(file, "", subpath, alias);
	}

	async function snipNote(this: HandwritingPlugin, file: TFile, overlay: InkOverlayPlugin): Promise<void> {
		const snip = await overlay.snipSelection();
		if (!snip.ok) {
			new Notice(tl("Handwriting: {reason}", { reason: snip.reason }));
			return;
		}
		const base = stripMarkdownExtension(file.path);
		let copied = false;
		try {
			const { path: out } = await createFreshFile(
				() => this.firstFreePath((n) => `${base}.snip-${n}.png`),
				async (path) => {
					const name = path.split("/").pop() ?? path;
					const taken = this.app.metadataCache.getFirstLinkpathDest(name, file.path) !== null;
					const md = `![[${taken ? path : name}]]
${this.snipBacklink(file)}`;
					try {
						await (typeof activeWindow === "undefined" ? navigator : activeWindow.navigator).clipboard.writeText(md);
						copied = true;
					} catch {
						copied = false;
					}
					return this.app.vault.createBinary(path, snip.bytes.buffer as ArrayBuffer);
				},
				1
			);
			const name = out.split("/").pop() ?? out;
			new Notice(
				copied
					? tl("Handwriting: snipped to {name}; the embed is on your clipboard", { name })
					: tl("Handwriting: snipped to {name}; the clipboard refused the embed", { name })
			);
		} catch (e) {
			console.error("[handwriting] snip the selection", e);
			new Notice(
				copied
					? tl("Handwriting: the snip could not be written; the embed on your clipboard has nowhere to point")
					: tl("Handwriting: the snip could not be written")
			);
		}
	}

	async function snipPdf(this: HandwritingPlugin, file: TFile, controller: PdfInkController): Promise<void> {
		const snip = await controller.snipSelection();
		if (!snip.ok) {
			new Notice(tl("Handwriting: {reason}", { reason: snip.reason }));
			return;
		}
		const base = file.path.replace(/\.pdf$/i, "");
		let copied = false;
		try {
			const { path: out } = await createFreshFile(
				() => this.firstFreePath((n) => `${base}.snip-${n}.png`),
				async (path) => {
					const name = path.split("/").pop() ?? path;
					const taken = this.app.metadataCache.getFirstLinkpathDest(name, file.path) !== null;
					const md = `![[${taken ? path : name}]]
${this.snipBacklink(file, `#page=${snip.pageNumber}`, `${file.basename} p.${snip.pageNumber}`)}`;
					try {
						await (typeof activeWindow === "undefined" ? navigator : activeWindow.navigator).clipboard.writeText(md);
						copied = true;
					} catch {
						copied = false;
					}
					return this.app.vault.createBinary(path, snip.bytes.buffer as ArrayBuffer);
				},
				1
			);
			const name = out.split("/").pop() ?? out;
			new Notice(
				copied
					? tl("Handwriting: snipped to {name}; the embed is on your clipboard", { name })
					: tl("Handwriting: snipped to {name}; the clipboard refused the embed", { name })
			);
		} catch (e) {
			console.error("[handwriting] snip the selection", e);
			new Notice(
				copied
					? tl("Handwriting: the snip could not be written; the embed on your clipboard has nowhere to point")
					: tl("Handwriting: the snip could not be written")
			);
		}
	}

	async function flattenPdf(this: HandwritingPlugin, file: TFile, id: string): Promise<void> {
		const strokes = [...this.pdfStore.strokes(id)];
		const bytes = new Uint8Array(await this.app.vault.readBinary(file));
		const result = appendInkToPdf(bytes, strokes, this.settings.inkPdfColorMode);
		if (!result.ok) {
			const why = result.reason === ENCRYPTED_REASON || result.reason === XFA_REASON ? "because" : "-";
			new Notice(tl("Handwriting: this PDF cannot be flattened {why} {reason}", { why, reason: result.reason }));
			return;
		}
		const base = flattenedPdfPath(file.path).replace(/\.pdf$/, "");
		const { path: out } = await createFreshFile(
			() => this.firstFreePath((n) => (n === 1 ? `${base}.pdf` : `${base}-${n}.pdf`)),
			(path) => this.app.vault.createBinary(path, result.bytes.buffer as ArrayBuffer)
		);
		const left = result.leftOut;
		const leftOut =
			left === 0
				? ""
				: left === 1
					? tl(". 1 stroke on a page this PDF no longer has was left out.")
					: tl(". {left} strokes on pages this PDF no longer has were left out.", { left });
		new Notice(tl("Handwriting: exported {out}{leftOut}", { out, leftOut }));
	}

export function installSnips(proto: HandwritingPlugin): void {
	installMethods(proto, {
		firstFreePath,
		snipBacklink,
		snipNote,
		snipPdf,
		flattenPdf,
	});
}
