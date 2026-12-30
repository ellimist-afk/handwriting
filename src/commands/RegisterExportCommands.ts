import { installMethods } from "../inline/InstallMethods";
import { Notice } from "obsidian";
import { copySelectionNotice, copySelectionNoticeIsRoutine, cutSelectionNotice, cutSelectionNoticeIsRoutine, inlineInk, overlayForActiveEditor } from "../inline/InkOverlay";
import { lassoDeleteNotice } from "../inline/InlineSelectionDelete";
import { ATTACH_STRINGS, selectionChips } from "../inline/AttachDecoration";
import { canLinkSelection } from "../inline/LassoLink";
import { stripMarkdownExtension } from "../util/MarkdownPath";
import { routineNoticesVisible } from "../diag/RoutineNotices";
import { inkToSvg } from "../ink/SvgExport";
import { storedRides } from "../images/NoteImagePrint";
import { keptShownStrokes } from "../inline/AttachFollow";
import { readRowsFirst } from "../inline/ReadRowsFirst";
import { EXPORT_PAGE_DARK, exportPageNow, inkToExportPdf, PDF_PAGE_WHITE } from "../ink/InkPdf";
import { setSnipPageSetting } from "../inline/InkOverlayClipboard";
import { noticeUnseenInk, setPrintPageSetting } from "../inline/EmbedInkPrint";
import { pdfInkNotReady } from "../pdf/PdfInkNotReady";
import { bytesOf } from "../pdf/PdfSyntax";
import { createFreshFile } from "../export/CreateFreshFile";
import { clipboardSize } from "../inline/InkClipboard";
import { runDetached } from "../util/Detached";
import { ConfirmDeleteInkModal, PDF_INK_NOT_READY, pdfDeleteAllStrokes } from "../ink/DeleteAllInk";
import type { HandwritingPlugin } from "../main";
import type { InkStroke } from "../ink/Stroke";
import { tl } from "../i18n/tl";

declare module "../main" {
	interface HandwritingPlugin {
		registerExportSelectionCommands(): void;
		exportedStrokes(path: string, rowsFirst?: boolean): readonly InkStroke[];
	}
}

	function registerExportSelectionCommands(this: HandwritingPlugin): void {
		setSnipPageSetting(() => this.settings.exportPage);
		setPrintPageSetting(() => this.settings.exportPage);
		this.addCommand({
			id: "export-ink-svg",
			name: tl("Export ink as an SVG (handwriting only)"),
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const stored = file ? inlineInk.strokes(file.path) : undefined;
				if (!file || file.extension !== "md" || !stored?.some((stroke) => stroke.points.length > 0)) {
					return false;
				}
				if (!checking) {
					const svg = inkToSvg(this.exportedStrokes(file.path, true));
					if (!svg) {
						new Notice(tl("Handwriting: no ink to export on this note"));
						return true;
					}
					const svgBase = stripMarkdownExtension(file.path) + ".ink";
					runDetached(
						createFreshFile(
							() => this.firstFreePath((n) => (n === 1 ? `${svgBase}.svg` : `${svgBase}-${n}.svg`)),
							(path) => this.app.vault.create(path, svg)
						).then(({ path: out }) => {
							new Notice(tl("Handwriting: exported {out}", { out }));
						}),
						"export ink as svg",
						() => new Notice(tl("Handwriting: the SVG export could not be written"))
					);
				}
				return true;
			},
		});
		this.addCommand({
			id: "export-ink-pdf",
			name: tl("Export ink as a PDF (handwriting only)"),
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const stored = file ? inlineInk.strokes(file.path) : undefined;
				if (!file || file.extension !== "md" || !stored?.some((stroke) => stroke.points.length > 0)) {
					return false;
				}
				if (!checking) {
					const strokes = this.exportedStrokes(file.path, true);
					const page = exportPageNow(this.settings.exportPage);
					const pdf = inkToExportPdf(strokes, page);
					if (!pdf) {
						new Notice(tl("Handwriting: no ink to export on this note"));
						return true;
					}
					const pdfBase = stripMarkdownExtension(file.path) + ".ink";
					runDetached(
						createFreshFile(
							() => this.firstFreePath((n) => (n === 1 ? `${pdfBase}.pdf` : `${pdfBase}-${n}.pdf`)),
							(path) => this.app.vault.createBinary(path, bytesOf(pdf).buffer as ArrayBuffer)
						).then(({ path: out }) => {
							new Notice(tl("Handwriting: exported {out}", { out }));
							noticeUnseenInk(strokes, page === "dark" ? EXPORT_PAGE_DARK : PDF_PAGE_WHITE, "export");
						}),
						"export ink as pdf",
						() => new Notice(tl("Handwriting: the PDF export could not be written"))
					);
				}
				return true;
			},
		});
		this.addCommand({
			id: "flatten-pdf-ink",
			name: tl("Flatten ink into a copy of this PDF"),
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension.toLowerCase() !== "pdf") return false;
				if (!checking) {
					const id = this.pdfIdForPath(file.path);
					if (!id) {
						new Notice(tl("Handwriting: still identifying this PDF - try again in a moment"));
						return true;
					}
					if (!this.pdfStore.inkReady(id)) {
						new Notice(pdfInkNotReady());
						return true;
					}
					if (this.pdfStore.strokes(id).length === 0) {
						new Notice(tl("Handwriting: no ink on this PDF to flatten"));
						return true;
					}
					runDetached(
						this.flattenPdf(file, id),
						"flatten pdf ink",
						() => new Notice(tl("Handwriting: the flattened PDF could not be written"))
					);
				}
				return true;
			},
		});
		this.addCommand({
			id: "snip-pdf-selection",
			name: tl("Snip the selection to an image"),
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (file.extension.toLowerCase() === "pdf") {
					const controller = this.pdfControllerWithSelection(file.path);
					if (!checking && !controller) {
						new Notice(tl("Handwriting: lasso the ink to snip first"));
						return true;
					}
					if (!checking && controller) {
						runDetached(
							this.snipPdf(file, controller),
							"snip the selection",
							() => new Notice(tl("Handwriting: the snip could not be written"))
						);
					}
					return true;
				}
				if (file.extension === "md") {
					const surface = this.activeInkSurface();
					const overlay = surface?.kind === "inline" ? surface.overlay : null;
					if (!overlay) return false;
					if (!checking && !overlay.hasSelection) {
						new Notice(tl("Handwriting: lasso the ink to snip first"));
						return true;
					}
					if (!checking && overlay.hasSelection) {
						runDetached(
							this.snipNote(file, overlay),
							"snip the selection",
							() => new Notice(tl("Handwriting: the snip could not be written"))
						);
					}
					return true;
				}
				return false;
			},
		});
		this.addCommand({
			id: "delete-all-pdf-ink",
			name: tl("Delete all ink on this PDF"),
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension.toLowerCase() !== "pdf") return false;
				if (!checking) {
					const id = this.pdfIdForPath(file.path);
					if (!id) {
						new Notice(tl("Handwriting: still identifying this PDF - try again in a moment"));
					} else if (!this.pdfStore.inkReady(id)) {
						new Notice(PDF_INK_NOT_READY);
					} else {
						const ask = (count: number): void => {
							if (count === 0) new Notice(tl("Handwriting: no ink on this PDF"));
							else {
								new ConfirmDeleteInkModal(this.app, count, "PDF", () => {
									const moved = [...this.pdfFiles].some(([root, at]) => at === file.path && this.pdfIds.get(root) !== id);
									if (moved || this.pdfIdForPath(file.path) !== id) {
										new Notice(tl("Handwriting: still identifying this PDF - try again in a moment"));
										return;
									}
									runDetached(this.deleteAllPdfInk(id, file.path), `delete all ink on ${file.path}`);
								}, () => this.store.trashFolderFor(id)).open();
							}
						};
						const others = this.pdfInkOwedWith(file.path, id);
						if (others.length === 0) ask(this.pdfStore.strokes(id).length);
						else {
							runDetached(
								pdfDeleteAllStrokes(this, id, others).then((count) => {
									if (count === null) new Notice(PDF_INK_NOT_READY);
									else ask(count);
								}),
								`count the ink on ${file.path}`
							);
						}
					}
				}
				return true;
			},
		});
		this.addCommand({
			id: "highlight-pdf-text-selection",
			name: tl("Highlight selected PDF text"),
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension.toLowerCase() !== "pdf") return false;
				if (!checking) {
					const controller = [...this.pdfFiles]
						.map(([root, at]) => (at === file.path ? this.pdfInk.get(root) : undefined))
						.find((c) => c?.hasTextPick());
					if (!controller) new Notice(tl("Handwriting: select PDF text to highlight first"));
					else runDetached(controller.highlightTextSelection(), "highlight the PDF text");
				}
				return true;
			},
		});
		this.addCommand({
			id: "delete-selected-ink",
			name: tl("Lasso: delete selection"),
			checkCallback: (checking) => {
				const surface = this.activeInkSurface();
				if (!surface) return false;
				if (!checking) {
					if (surface.kind === "inline") {
						const said = lassoDeleteNotice(surface.overlay.deleteSelectedInk());
						if (said) new Notice(said);
					} else {
						surface.controller.deleteSelectionCommand();
					}
				}
				return true;
			},
		});
		this.addCommand({
			id: "copy-selected-ink",
			name: tl("Lasso: copy selection"),
			checkCallback: (checking) => {
				const surface = this.activeInkSurface();
				if (!surface) return false;
				if (surface.kind === "inline" && surface.overlay.selection?.imageIds?.length) return false;
				if (!checking) {
					if (surface.kind === "inline") {
						const copied = surface.overlay.copySelectedInk();
						if (routineNoticesVisible() || !copySelectionNoticeIsRoutine(copied))
							new Notice(copySelectionNotice(copied));
					} else {
						surface.controller.copySelection();
					}
				}
				return true;
			},
		});
		this.addCommand({
			id: "cut-selected-ink",
			name: tl("Lasso: cut selection"),
			checkCallback: (checking) => {
				const surface = this.activeInkSurface();
				if (!surface) return false;
				if (surface.kind === "inline" && surface.overlay.selection?.imageIds?.length) return false;
				if (!checking) {
					if (surface.kind === "inline") {
						const outcome = surface.overlay.cutSelectedInk();
						if (routineNoticesVisible() || !cutSelectionNoticeIsRoutine(outcome))
							new Notice(cutSelectionNotice(outcome));
					} else {
						surface.controller.cutSelectionCommand();
					}
				}
				return true;
			},
		});
		this.addCommand({
			id: "paste-ink",
			name: tl("Lasso: paste"),
			checkCallback: (checking) => {
				const surface = this.activeInkSurface();
				if (!surface) return false;
				if (surface.kind === "pdf" && !surface.controller.identified) return false;
				if (!checking) {
					if (clipboardSize() === 0) {
						new Notice(tl("Handwriting: the ink clipboard is empty, copy selected ink first"));
					} else if (surface.kind === "inline") {
						const n = surface.overlay.pasteInkHere();
						if (n > 0 && routineNoticesVisible()) new Notice(`Handwriting: pasted ${n} stroke(s)`);
					} else {
						surface.controller.pasteFromClipboard();
					}
				}
				return true;
			},
		});
		this.addCommand({
			id: "attach-ink-to-text",
			name: tl("Lasso: attach ink to text"),
			checkCallback: (checking) => {
				const surface = this.activeInkSurface();
				if (surface?.kind !== "inline") return false;
				const path = surface.overlay.filePath();
				if (!path || !selectionChips(surface.overlay, inlineInk.attachments(path)).attach) return false;
				if (!checking && !surface.overlay.attachSelected()) new Notice(ATTACH_STRINGS.noText);
				return true;
			},
		});
		this.addCommand({
			id: "detach-ink",
			name: tl("Lasso: detach ink from text"),
			checkCallback: (checking) => {
				const surface = this.activeInkSurface();
				if (surface?.kind !== "inline") return false;
				const path = surface.overlay.filePath();
				if (!path || !selectionChips(surface.overlay, inlineInk.attachments(path)).detach) return false;
				if (!checking) surface.overlay.detachSelected();
				return true;
			},
		});
		this.addCommand({
			id: "lasso-link-to-note",
			name: tl("Lasso: link to a note"),
			checkCallback: (checking) => {
				const surface = this.activeInkSurface();
				if (surface?.kind === "pdf") {
					const c = surface.controller;
					if (!c.identified || !c.hasSelection || !c.inkReady() || c.openingCarries()) return false;
					if (!checking) void c.linkSelected();
					return true;
				}
				if (surface?.kind !== "inline") return false;
				const sel = surface.overlay.selection, path = surface.overlay.filePath();
				if (!path || sel.strokeIds.length === 0 || sel.boxIds.length > 0 || sel.imageIds.length > 0) return false;
				if (!canLinkSelection(selectionChips(surface.overlay, inlineInk.attachments(path)))) return false;
				if (!checking) void surface.overlay.linkSelected();
				return true;
			},
		});
		this.addCommand({
			id: "delete-all-ink",
			name: tl("Delete all ink on this note"),
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md") return false;
				if (!checking) {
					const surface = this.activeInkSurface();
					this.deleteAllInkOrSaySo(file.path, surface?.kind === "inline" ? surface.overlay : null);
				}
				return true;
			},
		});
		if (this.settings?.devDiagnostics === true)
			this.addCommand({
				id: "check-split-ink",
				name: "Diagnostics: check for ink split across folders",
				callback: () => {
					void this.reportSplitInk();
				},
			});
	}

	function exportedStrokes(this: HandwritingPlugin, path: string, rowsFirst = false): readonly InkStroke[] {
		const active = this.app.workspace?.activeEditor, file = active?.file;
		const overlay = active?.editor && file && file.path === path ? overlayForActiveEditor(active.editor, file) : null;
		if (overlay) {
			const strokes = overlay.exportStrokes(path);
			return rowsFirst ? readRowsFirst(overlay, path, strokes) : strokes;
		}
		const records = inlineInk.attachments(path);
		return storedRides(keptShownStrokes(inlineInk.strokes(path), records), records);
	}

export function installRegisterExportCommands(proto: HandwritingPlugin): void {
	installMethods(proto, {
		registerExportSelectionCommands,
		exportedStrokes,
	});
}
