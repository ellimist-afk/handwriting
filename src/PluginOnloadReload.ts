import { MarkdownRenderChild } from "obsidian";
import { reloadSlidesExternal, slidesReloadCandidate } from "./slides/SlidesInkSurface";
import { captureInlineReloadAdmission, inkExternallyReloaded, inlineInk, inlineReloadCandidates, overlayForPath } from "./inline/InkOverlay";
import { isMarkdownPath } from "./util/MarkdownPath";
import { attachEmbedInkOnceReady, embedInkChanged, embedInkDiagLine, embedInkIsLiveEditorBlock, embedInkLinesMoved, embedInkLinesReplace, initEmbedInkDiagnostics, onEmbedInkLinesMoved } from "./inline/EmbedInk";
import { mobileExportWait } from "./inline/EmbedInkMobileExport";
import { initEmbedInkCards } from "./inline/EmbedInkRoot";
import { notifyInkChanged } from "./inline/InkEvents";
import { PdfInkController } from "./pdf/PdfInkController";
import { runDetached } from "./util/Detached";
import { installMethods } from "./inline/InstallMethods";
import type { HandwritingPlugin } from "./main";

declare module "./main" {
	interface HandwritingPlugin {
		onloadEmbeds(): void;
		onloadLiveReload(): void;
	}
}

function reloadStride(quietTicks: number): number {
	return Math.min(5, 1 + Math.floor(quietTicks / 5));
}

	function onloadEmbeds(this: HandwritingPlugin): void {
		initEmbedInkDiagnostics((via, path, waitedMs) => {
			if (!this.settings.devDiagnostics) return;
			console.debug(embedInkDiagLine(via, path, waitedMs));
		});
		type Board = { canvas?: { nodes?: Map<string, { nodeEl?: Node; getData?(): { subpath?: string } }> } };
		initEmbedInkCards((el) => {
			const card = this.app.workspace.getLeavesOfType("canvas")
				.flatMap((leaf) => [...((leaf.view as unknown as Board).canvas?.nodes?.values() ?? [])]).find((node) => node.nodeEl?.contains(el))?.getData?.();
			return card ? card.subpath ?? "" : null;
		});
		const readNoteText = async (notePath: string): Promise<string | null> => {
			const file = this.app.vault.getFileByPath(notePath);
			return file ? this.app.vault.cachedRead(file) : null;
		};
		const noteSections = (notePath: string) => {
			const file = this.app.vault.getFileByPath(notePath);
			return file ? this.app.metadataCache.getFileCache(file)?.sections : undefined;
		};
		const hoverWholeNote = new WeakMap<
			object,
			{ rendered: string; verdict: Promise<boolean>; fresh: boolean }
		>();
		this.registerEvent(this.app.metadataCache.on("changed", (file) => {
			if (embedInkLinesMoved(file.path)) embedInkChanged(file.path);
			else embedInkLinesReplace(file.path);
		}));
		this.registerMarkdownPostProcessor((el, ctx) => {
			const path = ctx.sourcePath;
			if (!path || !isMarkdownPath(path)) return;
			const containerEl = (ctx as { containerEl?: unknown }).containerEl;
			const container =
				containerEl && typeof (containerEl as HTMLElement).closest === "function"
					? (containerEl as HTMLElement)
					: null;
			if (embedInkIsLiveEditorBlock(el, container)) return;
			const child = new MarkdownRenderChild(el);
			let cancelRetry: (() => void) | null = null;
			let childUnloaded = false;
			let noteText: string | null = null;
			let readingText = false;
			let textDrop = 0;
			let stopDrop: (() => void) | null = null;
			let loading: Promise<void> | null = null;
			const dropText = () => {
				noteText = null;
				readingText = false;
				textDrop++;
			};
			const lines = {
				section: () => ctx.getSectionInfo(el),
				cached: (wake: () => void) => {
					const sections = noteSections(path);
					if (!sections) return null;
					if (noteText === null) {
						if (!readingText) {
							readingText = true;
							const asked = textDrop;
							runDetached(
								readNoteText(path).then((text) => {
									if (text === null || childUnloaded || asked !== textDrop) return;
									noteText = text;
									wake();
								}),
								"read a rendered note's text for its ink"
							);
						}
						return null;
					}
					return {
						sections: sections.map((s) => ({ type: s.type, lineStart: s.position.start.line, lineEnd: s.position.end.line })),
						text: noteText,
					};
				},
			};
			const attach = () => {
				if (childUnloaded) return;
				cancelRetry = attachEmbedInkOnceReady(el, container, path, () =>
					inlineInk.strokes(path),
					() => {
						const known = container ? hoverWholeNote.get(container) : undefined;
						if (known && known.fresh) return known.verdict;
						const rendered = ctx.getSectionInfo(el)?.text;
						if (rendered === undefined) return known ? known.verdict : Promise.resolve(false);
						const markFresh = (entry: { fresh: boolean }) => {
							entry.fresh = true;
							queueMicrotask(() => {
								entry.fresh = false;
							});
						};
						if (known && known.rendered === rendered) {
							markFresh(known);
							return known.verdict;
						}
						const entry = {
							rendered,
							fresh: false,
							verdict: readNoteText(path).then((file) => {
								if (file === null) return false;
								if (file === rendered) return true;
								const norm = (t: string) => t.replace(/\r\n/g, "\n").trimEnd();
								return norm(rendered) === norm(file);
							}),
						};
						markFresh(entry);
						if (container) hoverWholeNote.set(container, entry);
						return entry.verdict;
					},
					false,
					lines
				);
			};
			child.onload = () => {
				stopDrop = onEmbedInkLinesMoved(path, dropText);
				if (inlineInk.isLoaded(path)) {
					attach();
					if (!overlayForPath(path)) {
						runDetached(
							inlineInk.ensureLoaded(path).then((changed) => {
								if (!changed) return;
								inkExternallyReloaded(path);
							}),
							"refresh ink for an embed"
						);
					}
					return;
				}
				loading = inlineInk.ensureLoaded(path).then(attach);
				runDetached(loading, "render ink into an embed");
			};
			child.onunload = () => {
				childUnloaded = true;
				cancelRetry?.();
				stopDrop?.();
			};
			ctx.addChild(child);
			return loading || inlineInk.images(path).length ? mobileExportWait(el, loading, path) : undefined;
		});
	}

	function onloadLiveReload(this: HandwritingPlugin): void {
		let reloadTickBusy = false;
		const pendingPdfRefreshes = new Map<HTMLElement, { id: string; controller: PdfInkController }>();
		const currentPdfPanes = (id: string) => [...this.pdfInk].filter(
			([root]) => root.isConnected && this.pdfIds.get(root) === id
		);
		const refreshPendingPdfPanes = (failed: Map<PdfInkController, "eligibility" | "refresh">) => {
			for (const [root, binding] of pendingPdfRefreshes) {
				const { id, controller } = binding;
				let phase: "eligibility" | "refresh" = "eligibility";
				try {
					if (!root.isConnected || this.pdfInk.get(root) !== controller || this.pdfIds.get(root) !== id) {
						pendingPdfRefreshes.delete(root);
						continue;
					}
					if (failed.has(controller) || !controller.idle) continue;
					phase = "refresh";
					controller.refresh();
					pendingPdfRefreshes.delete(root);
				} catch (err) {
					failed.set(controller, phase);
					console.error(`[handwriting] live-reload poll failed for PDF ${id}`, err);
				}
			}
		};
		let quietTicks = 0;
		let ticks = 0;
		let wasHidden = false;
		let boardsListedAt = -10;
		this.registerInterval(
			window.setInterval(() => {
				if (reloadTickBusy) return;
				this.pollStats.ticks++;
				if (this.reloadPanesHidden(document)) {
					wasHidden = true;
					this.pollStats.hidden++;
					return;
				}
				if (wasHidden) {
					wasHidden = false;
					quietTicks = 0;
				}
				const failedPdfRefreshes = new Map<PdfInkController, "eligibility" | "refresh">();
				refreshPendingPdfPanes(failedPdfRefreshes);
				ticks++;
				if (ticks % reloadStride(quietTicks) !== 0) {
					this.pollStats.spaced++;
					return;
				}
				this.pollStats.checks++;
				reloadTickBusy = true;
				runDetached(
					(async () => {
						let changed = false;
						const pdfIds = new Set([...this.pdfInk.keys()].map(root => this.pdfIds.get(root)));
						for (const id of pdfIds) {
							if (!id) continue;
							try {
								let panes = currentPdfPanes(id);
								if (!panes.length || panes.some(([, controller]) =>
									failedPdfRefreshes.get(controller) === "eligibility" || !controller.idle
								)) continue;
								const sidecarChanged = await this.store.externallyChanged(id);
								const observation = sidecarChanged
									? "changed"
									: (this.store.externalChangeObservation?.(id) ?? "unchanged");
								if (observation === "unchanged") continue;
								panes = currentPdfPanes(id);
								if (!panes.length || panes.some(([, controller]) =>
									failedPdfRefreshes.get(controller) === "eligibility" || !controller.idle
								)) continue;
								if (this.store.hasQueuedWrite(id)) continue;
								if (this.pdfStore.inkReady?.(id) === false) {
									if (await this.pdfStore.reloadExternal?.(id)) {
										changed = true;
										for (const [root, controller] of currentPdfPanes(id)) {
											pendingPdfRefreshes.set(root, { id, controller });
										}
										refreshPendingPdfPanes(failedPdfRefreshes);
									}
									continue;
								}
								const expectedPanes = panes;
								const adoption = await this.pdfStore.adoptExternal?.(id, () => {
									const current = currentPdfPanes(id);
									if (current.length !== expectedPanes.length) return false;
									if (current.some(([, controller]) => !controller.idle)) return false;
									if (this.store.hasQueuedWrite(id)) return false;
									return expectedPanes.every(([root, controller], i) => {
										const binding = current[i];
										return binding?.[0] === root && binding[1] === controller;
									});
								});
								if (adoption?.outcome !== "adopted") continue;
								if (adoption.changed) {
									changed = true;
									for (const [root, controller] of currentPdfPanes(id)) {
										pendingPdfRefreshes.set(root, { id, controller });
									}
									refreshPendingPdfPanes(failedPdfRefreshes);
								}
							} catch (err) {
								console.error(`[handwriting] live-reload poll failed for PDF ${id}`, err);
							}
						}
						const shown = (id: string) => [...this.pdfIds.values()].includes(id);
						for (const id of this.pdfStore?.lockedWithUnsavedInk?.() ?? []) {
							try {
								if (shown(id)) continue;
								if (!(await this.store.externallyChanged(id))) continue;
								if (shown(id) || this.store.hasQueuedWrite(id) || this.pdfStore.inkReady(id)) continue;
								if (await this.pdfStore.reloadExternal(id)) {
									changed = true;
									for (const [root, controller] of currentPdfPanes(id)) {
										pendingPdfRefreshes.set(root, { id, controller });
									}
									refreshPendingPdfPanes(failedPdfRefreshes);
								}
								if (this.pdfStore.inkReady(id) && !shown(id)) this.releasePdfId(id);
							} catch (err) {
								console.error(`[handwriting] live-reload poll failed for PDF ${id}`, err);
							}
						}
						for (const path of inlineReloadCandidates()) {
							try {
								const id = inlineInk.pageIdOf(path);
								if (!id) {
									if (inlineInk.gainedPageId?.(path) && (await inlineInk.ensureLoaded(path))) {
										inkExternallyReloaded(path);
										notifyInkChanged(path);
										changed = true;
									}
									continue;
								}
								const sidecarChanged = await this.store.externallyChanged(id);
								const observation = sidecarChanged
									? "changed"
									: (this.store.externalChangeObservation?.(id) ?? "unchanged");
								if (observation === "unchanged") continue;
								const panesCurrent = captureInlineReloadAdmission(path);
								if (!panesCurrent) continue;
								if (this.store.hasQueuedWrite(id)) continue;
								const adoption = await inlineInk.adoptExternal?.(path, () => panesCurrent() &&
									inlineInk.pageIdOf(path) === id && !this.store.hasQueuedWrite(id));
								if (adoption?.outcome !== "adopted") continue;
								inkExternallyReloaded(path, adoption.changed);
								if (adoption.changed) {
									notifyInkChanged(path);
									changed = true;
								}
							} catch (err) {
								console.error(`[handwriting] live-reload poll failed for ${path}`, err);
							}
						}
						try {
							const list = ticks - boardsListedAt >= 10;
							if (list) boardsListedAt = ticks;
							if (await this.boardStore?.reloadOpen(this.store, list)) changed = true;
						} catch (err) {
							console.error("[handwriting] live-reload poll failed for the boards", err);
						}
						try {
							const slidesId = slidesReloadCandidate();
							if (slidesId && (await this.store.externallyChanged(slidesId))) {
								if (
									slidesReloadCandidate() === slidesId &&
									!this.store.hasQueuedWrite(slidesId) &&
									(await reloadSlidesExternal(slidesId))
								) {
									changed = true;
								}
							}
						} catch (err) {
							console.error("[handwriting] live-reload poll failed for the presentation", err);
						}
						quietTicks = changed ? 0 : quietTicks + 1;
					})().finally(() => {
						reloadTickBusy = false;
					}),
					"live-reload poll"
				);
			}, 1000)
		);
	}

export function installPluginOnloadReload(proto: HandwritingPlugin): void {
	installMethods(proto, {
		onloadEmbeds,
		onloadLiveReload,
	});
}
