import { Notice, TFile, type Tasks, type WorkspaceLeaf } from "obsidian";
import { BoardControllers, type BoardControllerHost } from "./board/BoardController";
import { newBoardInkId } from "./board/BoardId";
import type { BoardLike } from "./board/BoardProbe";
import { BoardStore, boardTrashHolds, boardTrashPaths } from "./board/BoardStore";
import { boardHead, boardNib, boardStyle, boardWet, mountBoardTools } from "./board/BoardTools";
import { PalmGate } from "./input/PalmGate";
import { HANDWRITING_DIAGNOSTICS_VIEW_TYPE } from "./input/PenDiagnosticsView";
import { finishSlidesGesture, setSlidesInk, settleSlidesInk, slidesParkedInk, SlidesInkHost } from "./slides/SlidesInkSurface";
import { keepHeldSlidesInk } from "./slides/SlidesPersistence";
import { slideRecovery } from "./slides/SlidesRecovery";
import { mountSlidesTools } from "./slides/SlidesTools";
import { getEraserRadiusPx, getEraserWholeStrokes, getInkSizeMult, getInlineTool, inlineInk, penReticleEnabled } from "./inline/InkOverlay";
import { closeCopySaves, copySavePending, hasOwedRead, keepHeldInkAtHide, keepUnwritableInkAtHide, type HideKeep } from "./inline/InlineInkStorePersist";
import { keepMovedLines } from "./inline/MovedLines";
import { destroyProbeMarkers } from "./inline/PenProbe";
import { captureInlinePenTrace, finishLiveStrokesOnHide } from "./inline/InlinePenRouter";
import { setHitProbeEnabled } from "./inline/PenHitProbe";
import { unmountAllPenOnlyGates } from "./inline/PenOnlyTouch";
import { stopMainThreadProbe } from "./inline/ScrollProbe";
import { stopLongFrameWatch } from "./ink/StrokeMetrics";
import { noteCameras } from "./inline/NoteCamera";
import { instances } from "./inline/InkOverlayRegistry";
import { DEFAULT_PEN, HIGHLIGHTER_PEN } from "./ink/PenStyle";
import { getInkColorHex } from "./ink/InkColor";
import { diagnosticsEnabled } from "./diag/DiagSwitch";
import { isMarkdownPath } from "./util/MarkdownPath";
import { traceGuardVerdict } from "./diag/TraceGuard";
import { stopTraceAtUnload } from "./diag/InkTrace";
import { disarmPrintSwaps, teardownEmbedInk } from "./inline/EmbedInk";
import { newPageId, serializePage, type PageData } from "./model/PageData";
import { blocksUnderCopy, copyUnderRepair } from "./persistence/PageIdentity";
import { ADOPTED_BY_KEY, contentStamp, EXACT_OUTGOING_KEY, newPageWriter, stripJson, type PageStore } from "./persistence/PageStore";
import { runDetached } from "./util/Detached";
import { decideWhatsNew, whatsNewDurationMs, whatsNewFragment, whatsNewStaysUntilTapped } from "./update/WhatsNew";
import { blockNotice } from "./view/Notices";
import { blockEditWaiting, keepWaitingBlockEdits } from "./blocks/BlockInkSession";
import { endCopying } from "./blocks/CopiedBlocks";
import { RECYCLE_GRACE_MS } from "./ink/RecycleOnDelete";
import { installMethods } from "./inline/InstallMethods";
import { hideOwnedNotices, type HandwritingPlugin } from "./main";
import { ownedNoticeHiders } from "./OwnedNotices";
import { landPastesAsAppGoes } from "./pdf/PdfInkSelection";
import { tl } from "./i18n/tl";
import type { AutoSvgCopy } from "./export/AutoSvgCopy";

declare module "./main" {
	interface HandwritingPlugin {
		onunload(): void;
		showWhatsNewIfDue(): void;
		syncRecordingBadge(): void;
		guardEmptyTrace(): boolean;
		flushOnHide(): void;
		flushOnWindowHide(win: Window): void;
		flushOnQuit(tasks: Tasks): void;
		finishPersistence(): Promise<void>;
		openPenDiagnostics(): Promise<void>;
		startSlidesInk(): void;
		startBoardInk(): void;
		keptAtHideLanded(): Promise<void>;
	}
}

	let whatsNewUntilTapped: Notice | null = null;
	ownedNoticeHiders.push(() => {
		if (whatsNewUntilTapped?.messageEl?.isConnected) whatsNewUntilTapped.hide();
		whatsNewUntilTapped = null;
	});

	function onunload(this: HandwritingPlugin): void {
		this.unloaded = true;
		unmountAllPenOnlyGates();
		this.store?.dropLiveMoveRetries();
		void stopTraceAtUnload(this.inkTrace, this.settings?.devDiagnostics === true);
		stopMainThreadProbe();
		stopLongFrameWatch();
		this.pdfPathById?.clear();
		for (const pane of instances) {
			if (pane.noteCameraRestTimer != null) pane.saveNoteCamera("rest");
		}
		noteCameras.flush();
		noteCameras.clear();
		this.notePaper?.destroy();
		this.canvasOverride?.destroy();
		for (const pending of this.pendingRecycle.values()) window.clearTimeout(pending.timer);
		this.pendingRecycle.clear();
		this.pdfStore.cancelPendingDeletes();
		this.boardStore?.cancelPendingDeletes();
		this.boards?.unmountAll();
		try {
			this.boardStore?.keepEarlyAtTurnOff?.();
		} catch (err) {
			console.error("[handwriting] ink drawn while a board was read could not be kept on unload", err);
		}
		for (const timer of this.declaimTimers.values()) window.clearTimeout(timer);
		this.declaimTimers.clear();
		this.applyPaper("none", false);
		document.body.classList.remove("handwriting-active-page");
		document.body.classList.remove("handwriting-boox");
		document.body.classList.remove("handwriting-android");
		destroyProbeMarkers();
		hideOwnedNotices();
		disarmPrintSwaps();
		teardownEmbedInk();
		setHitProbeEnabled(false);
		runDetached(this.finishPersistence(), "finish persistence during unload");
	}

	function showWhatsNewIfDue(this: HandwritingPlugin): void {
		const d = decideWhatsNew(
			this.manifest.version,
			this.settings.lastSeenVersion,
			this.freshInstall
		);
		if (this.legacyPressureNoticeDue === true) {
			try {
				new Notice(
					tl("Handwriting: ink too wide? Settings, pen, pressure sensitivity, off."),
					20000
				);
			} catch (err) {
				console.error("[handwriting] the pressure notice failed to open", err);
			}
		}

		const record = (): void => {
			if (this.unloaded) return;
			if (d.record === this.settings.lastSeenVersion) return;
			this.settings.lastSeenVersion = d.record;
			runDetached(this.persistSettings(), "remember the version whose notes were shown");
		};
		if (d.show) {
			try {
				const untilTapped = whatsNewStaysUntilTapped(d.version);
				const notice = new Notice(
					whatsNewFragment(d.version, d.notes, d.groups),
					untilTapped ? 0 : whatsNewDurationMs(d.notes.length)
				);
				if (untilTapped) {
					whatsNewUntilTapped = notice;
					notice.containerEl.addEventListener("click", () => {
						notice.hide();
						record();
					});
					return;
				}
			} catch (err) {
				console.error("[handwriting] the what's new notice failed to open", err);
				return;
			}
		}
		record();
	}

	function syncRecordingBadge(this: HandwritingPlugin): void {
		if (!this.recordingBadge) {
			this.recordingBadge = this.addStatusBarItem();
			this.recordingBadge.addClass("handwriting-recording-badge");
		}
		this.recordingBadge.setText(diagnosticsEnabled() ? tl("● recording pen") : "");
		this.recordingBadge.toggleClass("is-recording", diagnosticsEnabled());
	}

	function guardEmptyTrace(this: HandwritingPlugin): boolean {
		const verdict = traceGuardVerdict(captureInlinePenTrace({}).events.length, diagnosticsEnabled());
		if (verdict === "proceed") return false;
		new Notice(
			verdict === "reproduce"
				? tl("Handwriting: recording is on - reproduce the bug with the pen, then send")
				: tl("Handwriting: nothing recorded - run Bug report: record first")
		);
		return true;
	}

	function flushOnHide(this: HandwritingPlugin): void {
		finishLiveStrokesOnHide(window);
		finishSlidesGesture((window as { document?: Document }).document);
		this.boards?.finishStrokes(window);
		const keep: HideKeep = (id, page, queue) => keepPageNow(this.store, id, page, queue);
		try {
			keepHeldInkAtHide(inlineInk, (path, id) => copyUnderRepair(this, path, id) && !blocksUnderCopy(this, path, id), keep);
		} catch (err) {
			console.error("[handwriting] held ink at hide failed", err);
		}
		try {
			keepUnwritableInkAtHide(inlineInk, keep);
		} catch (err) {
			console.error("[handwriting] unwritable ink at hide failed", err);
		}
		const slidesFailed = (err: unknown): void => console.error("[handwriting] held slides ink at hide failed", err);
		try {
			void keepHeldSlidesInk(keep)?.catch(slidesFailed);
		} catch (err) {
			slidesFailed(err);
		}
		try {
			this.boardStore?.keepDrawnOnLeaving();
		} catch (err) {
			console.error("[handwriting] board ink at hide failed", err);
		}
		keepMovedLines();
		landPastesAsAppGoes(this.pdfInk?.values() ?? [], true);
		this.store.flushDispatch();
		try {
			const store = this.store;
			void keepWaitingBlockEdits((id, page, base) => keepBlockPairNow(store, id, page, base), true);
		} catch (err) {
			console.error("[handwriting] block keep at hide failed", err);
		}
		runDetached(this.flushSettings(true), "flush settings on hide");
		runDetached(settleParkedThenDispatch(this), "flush parked ink on hide");
	}

	const newestKeptSend = new WeakMap<PageStore, Map<string, object>>();

	const hideSends = new WeakMap<PageStore, Set<Promise<void>>>();

	function trackHideSend(store: PageStore, work: Promise<unknown>): void {
		const out = hideSends.get(store) ?? new Set<Promise<void>>();
		hideSends.set(store, out);
		const settled = work.then(() => undefined, () => undefined);
		out.add(settled);
		void settled.then(() => out.delete(settled));
	}

	const hideSendsOut = (store: PageStore): boolean => (hideSends.get(store)?.size ?? 0) > 0;

	async function keptAtHideLanded(this: HandwritingPlugin): Promise<void> {
		const out = this.store ? hideSends.get(this.store) : undefined;
		while (out && out.size > 0) await Promise.all([...out]);
	}

	function keepPageNow(store: PageStore, pageId: string, page: PageData, queue: () => void): void {
		const asAtClose = (err: unknown): void => {
			console.error("[handwriting] a page kept at hide could not be written", pageId, err);
			queue();
		};
		const newest = newestKeptSend.get(store) ?? new Map<string, object>();
		newestKeptSend.set(store, newest);
		const send = {};
		newest.set(pageId, send);
		if (store.movingFolder) {
			queue();
			return;
		}
		const folder = store.folder;
		const moved = (): boolean => store.movingFolder || store.folder !== folder;
		try {
			const path = store.pinnedPath(pageId);
			const text = serializePage(page);
			const adapter = store.app.vault.adapter;
			const sent = adapter.write(path, text);
			trackHideSend(store, sent);
			void sent.catch(() => undefined);
			if (store.latestUnlanded(pageId) !== null) queue();
			const checked = store.chain(pageId, async () => {
				await sent;
				if (newest.get(pageId) !== send) return;
				if (moved()) {
					queue();
					return;
				}
				await store.writeVerified(pageId, path, text);
				store.resolved.set(pageId, path);
				const st = await adapter.stat(path).catch(() => null);
				if (st) store.knownMtime.set(pageId, st.mtime);
				store.knownHash.set(pageId, contentStamp(text));
				await store.flushToDisk(path);
				if (moved() && newest.get(pageId) === send) queue();
			}).catch(asAtClose);
			trackHideSend(store, checked);
		} catch (err) {
			asAtClose(err);
		}
	}

	function keepBlockPairNow(store: PageStore, pageId: string, page: PageData, base: PageData): Promise<boolean> {
		const folder = store.folder;
		const moved = (): boolean => store.movingFolder || store.folder !== folder;
		const missed = (): boolean => {
			runDetached(keepBlocksAfterMove(store), "keep block ink again after a folder move");
			return false;
		};
		const notSent = (err: unknown): void => console.error("[handwriting] a waiting block edit could not be sent at hide", pageId, err);
		const asAtQuit = async (err: unknown): Promise<boolean> => {
			notSent(err);
			if (moved()) return missed();
			const kept = await store.keepWaitingBlock(pageId, page, base);
			if (!moved()) return kept;
			store.preservedAdoptions.delete(pageId);
			return missed();
		};
		try {
			const token = pairToken();
			if (token === null) return store.keepWaitingBlock(pageId, page, base);
			const name = `${stripJson(store.pinnedPath(pageId))}.conflict-external-${token}`;
			const outgoingPath = `${name}-outgoing.json`;
			const incomingPath = `${name}-incoming.json`;
			const outgoingText = exactOutgoingText(page, store.deviceId);
			const incomingText = serializePage(base);
			const adapter = store.app.vault.adapter;
			const sent = [adapter.write(outgoingPath, outgoingText), adapter.write(incomingPath, incomingText)];
			for (const write of sent) trackHideSend(store, write);
			if (store.movingFolder) {
				void Promise.all(sent).catch(notSent);
				return Promise.resolve(missed());
			}
			const check = async (): Promise<boolean> => {
				await Promise.all(sent);
				if (moved()) return missed();
				await store.writeVerified(pageId, outgoingPath, outgoingText, page);
				await store.writeVerified(pageId, incomingPath, incomingText);
				if (moved()) return missed();
				store.preservedAdoptions.set(pageId, { key: `${contentStamp(outgoingText)}|${contentStamp(incomingText)}`, outgoingPath, incomingPath });
				await store.flushToDisk(outgoingPath);
				await store.flushToDisk(incomingPath);
				return true;
			};
			return store.chain(pageId, () => {
				const checked = check();
				trackHideSend(store, checked);
				return checked;
			}).catch(asAtQuit);
		} catch (err) {
			return asAtQuit(err);
		}
	}

	const keepsAfterMove = new WeakMap<PageStore, boolean>();

	async function keepBlocksAfterMove(store: PageStore): Promise<void> {
		if (keepsAfterMove.get(store) === true) return;
		keepsAfterMove.set(store, true);
		await afterFolderMove(store, Infinity);
		keepsAfterMove.set(store, false);
		await keepWaitingBlockEdits((id, page, base) => keepBlockPairNow(store, id, page, base));
	}

	function exactOutgoingText(page: PageData, adoptedBy: string | null): string {
		return serializePage({
			...page,
			unknownTop: {
				...page.unknownTop,
				[EXACT_OUTGOING_KEY]: page,
				...(adoptedBy ? { [ADOPTED_BY_KEY]: adoptedBy } : {}),
			},
		});
	}

	function pairToken(): string | null {
		const source = typeof crypto === "undefined" ? undefined : crypto;
		if (!source || typeof source.getRandomValues !== "function") return null;
		const bytes = new Uint8Array(8);
		source.getRandomValues(bytes);
		return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
	}

	function flushOnWindowHide(this: HandwritingPlugin, win: Window): void {
		finishLiveStrokesOnHide(win);
		finishSlidesGesture(win.document);
		this.boards?.finishStrokes(win);
		keepMovedLines();
		this.store.flushDispatch();
	}

	const QUIT_CAP_MS = 3000;

	function flushOnQuit(this: HandwritingPlugin, tasks: Tasks): void {
		try {
			finishLiveStrokesOnHide();
			finishSlidesGesture();
			this.boards?.finishStrokes();
			this.boardStore?.keepDrawnOnLeaving();
			keepMovedLines();
			landPastesAsAppGoes(this.pdfInk?.values() ?? [], false);
			this.store.flushDispatch();
		} catch (err) {
			console.error("[handwriting] dispatch at quit failed", err);
		}
		const pending =
			inlineInk.parkedInk() ||
			hasOwedRead(inlineInk) ||
			copySavePending(inlineInk) ||
			slidesParkedInk(true) ||
			this.pdfStore.parkedInk() ||
			this.store.hasAnyQueuedWrite() ||
			hideSendsOut(this.store) ||
			pdfOwed(this) ||
			blockEditWaiting() ||
			this.boardStore?.showsLent?.() === true ||
			this.blockDraftsOwed?.() === true;
		let saved: Promise<void> = Promise.resolve();
		if (pending) {
			let settled = (): void => undefined;
			saved = new Promise<void>((resolve) => {
				settled = resolve;
			});
			tasks.add(() => {
				const ends = Date.now() + QUIT_CAP_MS;
				let timer = 0;
				const cap = new Promise<void>((resolve) => {
					timer = window.setTimeout(resolve, QUIT_CAP_MS);
				});
				const cut: Promise<void>[] = [];
				const work = saveAtQuit(this, ends - QUIT_LAST_SAVES_MS, cut)
					.catch((err) => console.error("[handwriting] save at quit failed", err))
					.then(() => settingsAtQuit(this, ends))
					.then(async () => {
						await Promise.all(cut);
					});
				return Promise.race([work, cap]).finally(() => {
					window.clearTimeout(timer);
					settled();
				});
			});
		}
		const copier = this.svgCopy;
		if (copier?.hasOwed()) tasks.add(() => copiesAtQuit(copier, saved));
		const dropped = this.boardStore?.dropTakenClaims();
		if (dropped) this.settingsDirty = true;
		if ((!pending || dropped) && !this.settingsReadFailed && (this.settingsDirty || this.settingsWriting)) tasks.add(() => settingsAtQuit(this, Date.now() + QUIT_CAP_MS));
	}

	async function settingsAtQuit(plugin: HandwritingPlugin, ends: number): Promise<void> {
		const failed = (err: unknown): void => console.error("[handwriting] settings save at quit failed", err);
		const send = async (): Promise<void> => {
			for (let tries = 0; tries === 0 || (tries < 2 && plugin.settingsDirty); tries++) {
				await plugin.settingsWriting?.catch(failed);
				if (ends - Date.now() < QUIT_LAST_SAVES_MS / 2) return;
				await plugin.flushSettings().catch(failed);
			}
		};
		await capped(send(), ends - Date.now());
	}

	const QUIT_COPY_CAP_MS = 2000;

	function capped(work: Promise<unknown>, ms: number): Promise<void> {
		let timer = 0;
		const cap = new Promise<void>((resolve) => {
			timer = window.setTimeout(resolve, ms);
		});
		const settled = work.then(
			() => undefined,
			(err: unknown) => console.error("[handwriting] svg copies at quit failed", err)
		);
		return Promise.race([settled, cap]).finally(() => window.clearTimeout(timer));
	}

	async function copiesAtQuit(copier: AutoSvgCopy, saved: Promise<void>): Promise<void> {
		await capped(saved, QUIT_CAP_MS);
		await capped(copier.quit(), QUIT_COPY_CAP_MS);
	}

	function pdfOwed(plugin: HandwritingPlugin): boolean {
		return plugin.pdfStore?.owedAtExit?.() ?? false;
	}

	function rereadOwedPdfInk(plugin: HandwritingPlugin): void {
		const store = plugin.pdfStore;
		for (const id of store?.lockedWithUnsavedInk?.() ?? []) {
			runDetached(store.reloadExternal(id, true), `read owed pdf ink again at exit ${id}`);
		}
	}

	const QUIT_SAVE_ROUNDS = 4;

	const QUIT_DRAFTS_MS = 1000;

	async function saveAtQuit(plugin: HandwritingPlugin, moveWaitEnds: number, cut: Promise<void>[]): Promise<void> {
		try {
			rereadOwedPdfInk(plugin);
		} catch (err) {
			console.error("[handwriting] pdf reread at quit failed", err);
		}
		try {
			inlineInk.claimAgainAtClose();
		} catch (err) {
			console.error("[handwriting] page id try at quit failed", err);
		}
		const drafts = plugin.blockDraftsAtQuit;
		if (drafts) {
			await capped(
				Promise.resolve()
					.then(() => drafts())
					.catch((err: unknown) => console.error("[handwriting] block first save at quit failed", err)),
				QUIT_DRAFTS_MS
			);
		}
		const store = plugin.store;
		const missed = new Set<string>();
		const keepPair: NonNullable<Parameters<typeof keepWaitingBlockEdits>[0]> = async (id, page, base, own) => {
			const folder = store.folder;
			const kept = await own(id, page, base);
			if (store.movingFolder !== true && store.folder === folder) return kept === true;
			missed.add(id);
			store.preservedAdoptions.delete(id);
			return false;
		};
		let blocks: Promise<void> = Promise.resolve();
		try {
			blocks = keepWaitingBlockEdits(keepPair);
		} catch (err) {
			console.error("[handwriting] block keep at quit failed", err);
		}
		await Promise.allSettled([inlineInk.settle(), settleSlidesInk(undefined, true), plugin.pdfStore.settle(), blocks, boardInkAtExit(plugin), endCopying(plugin)]);
		if (store.movingFolder === true) await afterFolderMove(store, moveWaitEnds - Date.now());
		if (missed.size > 0 && store.movingFolder !== true) {
			try {
				await keepWaitingBlockEdits(keepPair);
			} catch (err) {
				console.error("[handwriting] block keep after a folder move at quit failed", err);
			}
		}
		try {
			const kept = keepHeldSlidesInk();
			if (kept) await kept;
		} catch (err) {
			console.error("[handwriting] held slides ink at quit failed", err);
		}
		let round = 0;
		do {
			await endCopying(plugin);
			if (copySavePending(inlineInk)) await closeCopySaves(inlineInk, plugin.store);
			if (store.movingFolder === true) {
				try {
					store.flushDispatch();
				} catch (err) {
					console.error("[handwriting] dispatch at quit during a folder move failed", err);
				}
			}
			await flushAtQuit(store, moveWaitEnds, cut);
		} while (++round < QUIT_SAVE_ROUNDS && copySavePending(inlineInk));
	}

	async function flushAtQuit(store: PageStore, ends: number, cut: Promise<void>[]): Promise<void> {
		const flush = async (): Promise<void> => {
			try {
				await store.flush();
			} catch (err) {
				console.error("[handwriting] flush at quit failed", err);
			}
		};
		if (!hideSendsOut(store)) return flush();
		const all = flush().then(() => (store.hasAnyQueuedWrite() ? flush() : undefined));
		cut.push(all);
		await capped(all, ends - Date.now());
	}

	const MOVE_LOOK_MS = 50;

	const QUIT_LAST_SAVES_MS = 500;

	async function afterFolderMove(store: PageStore, ms: number): Promise<void> {
		const until = Date.now() + ms;
		while (store.movingFolder === true && Date.now() < until) {
			await new Promise<void>((resolve) => window.setTimeout(resolve, MOVE_LOOK_MS));
		}
	}

	function boardInkAtExit(plugin: HandwritingPlugin): Promise<void> {
		const failed = (err: unknown): void => console.error("[handwriting] a board's ink from another file could not be looked for", err);
		try {
			const boards = plugin.boardStore;
			return boards?.showsLent?.() === true ? boards.takeBackAtExit().catch(failed) : Promise.resolve();
		} catch (err) {
			failed(err);
			return Promise.resolve();
		}
	}

	async function settleParkedThenDispatch(plugin: HandwritingPlugin): Promise<void> {
		await Promise.allSettled([inlineInk.settle(), settleSlidesInk(), plugin.pdfStore.settle(), boardInkAtExit(plugin)]);
		try {
			const kept = keepHeldSlidesInk();
			if (kept) await kept;
		} catch (err) {
			console.error("[handwriting] held slides ink after hide failed", err);
		}
		if (copySavePending(inlineInk)) {
			await closeCopySaves(inlineInk, plugin.store, {
				underRepair: (path, id) => copyUnderRepair(plugin, path, id) && !blocksUnderCopy(plugin, path, id),
				keep: (id, page, queue) => keepPageNow(plugin.store, id, page, queue),
			});
		}
		plugin.store.flushDispatch();
	}

	async function finishPersistence(this: HandwritingPlugin): Promise<void> {
		let gaveUp = false;
		keepMovedLines();
		try {
			rereadOwedPdfInk(this);
		} catch (err) {
			console.error("[handwriting] pdf reread on unload failed", err);
		}
		try {
			inlineInk.claimAgainAtClose();
			const [settled] = await Promise.all([inlineInk.settle(), endCopying(this)]);
			await endCopying(this);
			if (copySavePending(inlineInk)) await closeCopySaves(inlineInk, this.store);
			if ((await this.blockDraftsAtClose?.()) === true || (settled === false && inlineInk.parkedInk()) || inlineInk.claimOwed() || hasOwedRead(inlineInk) || copySavePending(inlineInk)) gaveUp = true;
		} catch (err) {
			console.error("[handwriting] settle on unload failed", err);
		}
		try {
			if ((await settleSlidesInk()) === false && slidesParkedInk()) gaveUp = true;
		} catch (err) {
			console.error("[handwriting] slides settle on unload failed", err);
		}
		try {
			if ((await this.pdfStore.settle()) === false && this.pdfStore.parkedInk()) gaveUp = true;
		} catch (err) {
			console.error("[handwriting] pdf settle on unload failed", err);
		}
		try {
			await this.store.flush();
		} catch (err) {
			console.error("[handwriting] flush on unload failed", err);
		}
		if (gaveUp || this.store.hasAnyQueuedWrite() || pdfOwed(this)) {
			new Notice(
				tl("Handwriting: the newest ink may not have been saved. Open the note and check it before you close Obsidian.")
			);
		}
		try {
			await this.flushSettings();
		} catch (err) {
			console.error("[handwriting] settings flush on unload failed", err);
		}
	}

	async function openPenDiagnostics(this: HandwritingPlugin): Promise<void> {
		const leaf = this.app.workspace.getLeaf(true);
		await leaf.setViewState({
			type: HANDWRITING_DIAGNOSTICS_VIEW_TYPE,
			active: true,
		});
	}

	function startSlidesInk(this: HandwritingPlugin): void {
		const writer = newPageWriter("slides");
		this.slidesWriter = writer;
		const host: SlidesInkHost = {
			recovery: slideRecovery(this.app, this.store.deviceId),
			mountTools: (parent, actions) => mountSlidesTools(parent, actions, this.app, id => {
				const registry = this.app as unknown as { commands?: { executeCommandById(id: string): void } };
				registry.commands?.executeCommandById(id);
			}, message => blockNotice(message)),
			candidatePaths: () => {
				const ordered: string[] = [];
				const recent = (this as HandwritingPlugin & { slidesMenuFile?: { path: string; at: number } }).slidesMenuFile;
				if (recent && Date.now() - recent.at >= 0 && Date.now() - recent.at <= RECYCLE_GRACE_MS) {
					ordered.push(recent.path);
				}
				const active = this.app.workspace.getActiveFile();
				if (active && (active.extension === "md" || isMarkdownPath(active.path))) ordered.push(active.path);
				for (const leaf of this.app.workspace.getLeavesOfType?.("markdown") ?? []) {
					const file = (leaf.view as unknown as { file?: TFile }).file;
					if (file && (file.extension === "md" || isMarkdownPath(file.path))) ordered.push(file.path);
				}
				return [...new Set(ordered)];
			},
			documents: () => {
				const docs = new Set<Document>([document]);
				this.app.workspace.iterateAllLeaves?.(leaf => docs.add(leaf.view.containerEl.ownerDocument));
				return [...docs];
			},
			onDocumentChange: cb => {
				const events = this.app.workspace as unknown as {
					on(name: string, callback: () => void): unknown;
					offref(ref: unknown): void;
				};
				if (typeof events.on !== "function") return () => {};
				const ref = events.on("handwriting-slides-documents-change", cb);
				return () => events.offref(ref);
			},
			readSource: async (path) => {
				const file = this.app.vault.getFileByPath(path);
				if (!file) return null;
				return this.app.vault.cachedRead(file);
			},
			sourceFile: path => this.app.vault.getFileByPath(path),
			readPageId: (path) => this.notePageId(path),
			duplicateLockedWith: (path) => {
				if (!inlineInk.isDuplicateLocked(path)) return null;
				const id = this.notePageId(path);
				return (id ? this.findOtherCarrier(id, path) : null) ?? tl("another note");
			},
			claimId: (path, proposedId) => this.claimNotePageId(path, proposedId),
			newPageId: () => newPageId(),
			loadSidecar: (sidecarId, options) => this.store.load(sidecarId, options),
			scheduleSidecar: (sidecarId, page) => this.store.schedule(sidecarId, page, writer),
			hasQueuedSidecar: (sidecarId) => this.store.hasQueuedWrite(sidecarId),
			sidecarThere: async (sidecarId) => (await this.store.resolveFor(sidecarId)).found,
			prepareExternalAdoption: (sidecarId, outgoing, again) => this.store.prepareExternalAdoption(sidecarId, outgoing, "slides", again),
			acceptExternalAdoption: (prepared) => this.store.acceptExternalAdoption(prepared),
			saveSidecarNow: (sidecarId, page) => this.store.saveNow(sidecarId, page, writer),
			nib: () => {
				const tool = getInlineTool();
				const base = tool === "highlighter" ? HIGHLIGHTER_PEN : DEFAULT_PEN;
				return {
					tool,
					color: getInkColorHex(tool),
					width: base.baseWidth * getInkSizeMult(tool),
				};
			},
			eraserRadiusPx: () => getEraserRadiusPx(),
			eraseWholeStrokes: () => getEraserWholeStrokes(),
			penReticle: () => penReticleEnabled(),
			notify: (message) => blockNotice(message),
			buildId: this.manifest.version,
		};
		setSlidesInk(true, host);
	}

	type BandLayer = ReturnType<BoardControllerHost["makeLayer"]>;

	function startBoardInk(this: HandwritingPlugin): void {
		if (this.boards) return;
		const writer = newPageWriter("board");
		const store = new BoardStore({
			settingsReadFailed: () => this.settingsReadFailed,
			owners: () => this.settings.boardOwners,
			released: () => this.settings.boardReleased,
			deleted: () => this.settings.boardDeleted,
			fileTime: (path) => (this.app.vault.getAbstractFileByPath(path) as { stat?: { mtime?: number } } | null)?.stat?.mtime ?? null,
			fileStat: (path) => {
				const stat = (this.app.vault.getAbstractFileByPath(path) as { stat?: { mtime?: number; size?: number } } | null)?.stat;
				return typeof stat?.mtime === "number" && typeof stat.size === "number" ? { mtime: stat.mtime, size: stat.size } : null;
			},
			trashHolds: (ids) => boardTrashHolds(this.app.vault.adapter, this.store.searchFolders().map((folder) => this.store.trashDirIn(folder)), ids),
			inTrash: {
				paths: (id) => boardTrashPaths(this.app.vault.adapter, this.store.searchFolders().map((folder) => this.store.trashDirIn(folder)), id),
				read: (path) => this.app.vault.adapter.read(path),
			},
			saveOwners: () => this.saveSettingsNow(),
			newId: () => newBoardInkId(),
			load: (id) => this.store.load(id),
			schedule: (id, page) => this.store.schedule(id, page, writer),
			saveNow: (id, page) => this.store.saveNow(id, page, writer),
			landed: (page) => this.store.hasLanded(page),
			listIds: (cut) => this.store.listIds("", cut),
			remove: (id) => this.store.remove(id),
			exists: (path) => this.app.vault.getAbstractFileByPath(path) !== null,
			setTimer: (fn, ms) => window.setTimeout(fn, ms),
			clearTimer: (handle) => window.clearTimeout(handle),
			notice: (text) => void new Notice(text),
		});
		this.boardStore = store;
		const winOf = (board: BoardLike): typeof window => (board.canvasEl as unknown as HTMLElement).ownerDocument.win as typeof window;
		const winFor = (board?: BoardLike): typeof window => (board ? winOf(board) : null) ?? window;
		const frames = new Map<number, () => void>();
		let lastFrame = 0;
		const boards = new BoardControllers({
			store,
			dpr: (board) => winFor(board).devicePixelRatio || 1,
			makeLayer: (board) => winOf(board).createDiv() as unknown as BandLayer,
			makeCanvas: (board) => winOf(board).createEl("canvas"),
			wet: boardWet,
			head: boardHead,
			nib: boardNib,
			style: boardStyle,
			eraserRadiusPx: () => getEraserRadiusPx(),
			eraseWholeStrokes: () => getEraserWholeStrokes(),
			palm: () => new PalmGate(),
			keys: (leaf) => ({
				activateBoard: () => this.app.workspace.setActiveLeaf(leaf as WorkspaceLeaf, { focus: true }),
				focusedEditor: () => {
					const view = leaf.view as { containerEl?: HTMLElement } | null;
					const el = view?.containerEl?.ownerDocument.activeElement as HTMLElement | null | undefined;
					return el && typeof el.closest === "function" && el.closest(".cm-editor") ? el : null;
				},
			}),
			frame: (fn, board) => {
				const win = winFor(board);
				const id = ++lastFrame;
				const handle = win.requestAnimationFrame(() => {
					frames.delete(id);
					fn();
				});
				frames.set(id, () => win.cancelAnimationFrame(handle));
				return id;
			},
			cancelFrame: (id) => {
				frames.get(id)?.();
				frames.delete(id);
			},
			now: () => performance.now(),
			tools: (view, target) => {
				const contentEl = (view as { contentEl?: HTMLElement } | null)?.contentEl;
				if (!contentEl) return null;
				return mountBoardTools(contentEl, target, id => {
					const registry = this.app as unknown as { commands?: { executeCommandById(id: string): void } };
					registry.commands?.executeCommandById(id);
				}, message => blockNotice(message));
			},
		});
		this.boards = boards;
		const sync = (): void => {
			if (!this.unloaded) boards.sync(this.app.workspace.getLeavesOfType("canvas"));
		};
		this.registerEvent(this.app.workspace.on("layout-change", sync));
		this.registerEvent(this.app.workspace.on("file-open", sync));
		this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => boards.leafActive(leaf)));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onBoardRenamed(file, oldPath)));
		this.registerEvent(this.app.vault.on("create", file => this.onBoardCreated(file)));
		this.app.workspace.onLayoutReady(sync);
	}

export function installPluginLifecycle(proto: HandwritingPlugin): void {
	installMethods(proto, {
		onunload,
		showWhatsNewIfDue,
		syncRecordingBadge,
		guardEmptyTrace,
		flushOnHide,
		flushOnWindowHide,
		flushOnQuit,
		finishPersistence,
		openPenDiagnostics,
		startSlidesInk,
		startBoardInk,
		keptAtHideLanded,
	});
}
