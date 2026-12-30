import { setIcon } from "obsidian";
import { onPenToolsChanged } from "./PenToolsMode";
import { DEFAULT_PEN, HIGHLIGHTER_PEN } from "../ink/PenStyle";
import { PEN_MIN_MULT } from "../ink/InkSize";
import { installMethods } from "./InstallMethods";
import { collapsedSession, liveStrips, type MobileToolsHost, type MobileToolsOptions, multToPx, paintValue, pxToMult, type SliderParts, type MobileTools } from "./MobileTools";
import { tl } from "../i18n/tl";
import { currentUpdate, onUpdateChange, openUpdateRow, sayUpdate, updateWords } from "../update/UpdateNotice";

declare module "./MobileTools" {
	interface MobileTools {
		buildChrome(parent: HTMLElement, host: MobileToolsHost, opts: MobileToolsOptions): void;
		buildPops(): void;
		finishBuild(parent: HTMLElement, host: MobileToolsHost, preview: boolean): void;
	}
}


	function watchUpdate(strip: MobileTools): void {
		const dot = strip.recordingDot;
		const recording = dot.dataset.tipLabel ?? "";
		const sync = (): void => {
			const show = !strip.recordingShown && currentUpdate() !== null;
			if (dot.classList.contains("is-update") === show) return;
			strip.cancelRecordingHold();
			dot.toggleClass("is-update", show);
			const words = show ? updateWords() : recording;
			dot.dataset.tipLabel = words;
			dot.querySelector<HTMLElement>(".handwriting-sr-only")?.setText(words);
		};
		let later: number | null = null;
		const settle = (): void => {
			if (later !== null) window.clearTimeout(later);
			later = null;
		};
		const show = (): void => {
			settle();
			if (strip.inking) later = window.setTimeout(show, 1000);
			else strip.layoutOverflow();
		};
		const stop = onUpdateChange(show);
		strip.syncUpdateDot = sync;
		strip.stopUpdateWatch = () => {
			settle();
			stop();
		};
		sync();
	}

	function buildChrome(this: MobileTools, parent: HTMLElement, host: MobileToolsHost, opts: MobileToolsOptions): void {
		this.pill = parent.createEl("button", {
			cls: "handwriting-pen-pill",
			attr: { "aria-label": tl("Pen tools"), type: "button" },
		});
		this.pill.dataset.ignoreSwipe = "true";
		setIcon(this.pill, "pen");
		if (!this.pill.querySelector("svg")) this.pill.setText("P");
		const noFocus = (el: HTMLElement) => {
			el.addEventListener("pointerdown", (ev) => {
				ev.preventDefault();
				el.classList.add("is-pressed");
				this.sliderFromHover = false;
				this.eraserPopFromHover = false;
			});
			const release = () => el.classList.remove("is-pressed");
			el.addEventListener("pointerup", release);
			el.addEventListener("pointerleave", release);
			el.addEventListener("pointercancel", release);
		};
		noFocus(this.pill);
		this.pillTip = parent.createDiv({ cls: "handwriting-pill-tip" });
		this.attachTip(this.pill, () => this.pillTip);
		this.pill.addEventListener("click", (ev) => {
			ev.preventDefault();
			const dropClick = this.consumeDragClick();
			if (dropClick && ev.detail !== 0) return;
			this.setCollapsed(false);
		});
		if (opts.preview !== true) this.armDrag(this.pill);
		this.listenOn(parent.ownerDocument);
		this.el = parent.createDiv({ cls: "handwriting-mobile-tools" });
		this.el.dataset.ignoreSwipe = "true";
		this.watchWindowMoves();
		this.face = this.el.createDiv({ cls: "handwriting-mobile-tools-face" });
		this.grip = this.face.createDiv({
			cls: "handwriting-tools-grip",
			attr: { "aria-hidden": "true" },
		});
		this.grip.dataset.ignoreSwipe = "true";
		this.grip.createDiv({ cls: "handwriting-tools-grip-dots" });
		if (opts.preview !== true) this.armDrag(this.grip);
		this.recordingDot = this.face.createSpan({
			cls: "handwriting-recording-dot",
			attr: {
				"aria-label":
					tl("from Alan: records how your pen behaves - nothing from your notes 🙈 press and hold to stop"),
			},
		});
		this.tip = this.face.createDiv({ cls: "handwriting-strip-tip" });
		this.recordingDot.setText("●");
		this.attachTip(this.recordingDot);
		if (opts.preview !== true) watchUpdate(this);
		this.attachTip(this.grip);
		const cancelHold = (): void => this.cancelRecordingHold();
		this.recordingDot.addEventListener("pointerdown", (ev) => {
			ev.preventDefault();
			cancelHold();
			const update = this.recordingDot.classList.contains("is-update");
			this.recordingHoldTimer = window.setTimeout(() => {
				this.recordingHoldTimer = null;
				if (update) openUpdateRow();
				else this.host.exec("handwriting:toggle-diagnostics");
			}, 600);
		});
		this.recordingDot.addEventListener("pointerup", () => {
			const tapped = this.recordingHoldTimer !== null && this.recordingDot.classList.contains("is-update");
			cancelHold();
			if (tapped) sayUpdate();
		});
		this.recordingDot.addEventListener("pointerleave", cancelHold);
		this.recordingDot.addEventListener("pointercancel", cancelHold);
		const collapse = this.face.createEl("button", {
			cls: "handwriting-mobile-tool handwriting-tools-collapse",
			attr: { "aria-label": tl("Collapse pen tools"), type: "button" },
		});
		this.collapseBtn = collapse;
		setIcon(collapse, "chevron-right");
		if (!collapse.querySelector("svg")) collapse.setText(">");
		noFocus(collapse);
		this.attachTip(collapse);
		collapse.addEventListener("click", (ev) => {
			ev.preventDefault();
			this.setCollapsed(true);
		});
		this.buildButtons(host, opts, noFocus);
		this.moreBtn = this.face.createEl("button", {
			cls: "handwriting-mobile-tool handwriting-tools-more",
			attr: { "aria-label": tl("More tools"), type: "button" },
		});
		setIcon(this.moreBtn, "chevron-down");
		if (!this.moreBtn.querySelector("svg")) this.moreBtn.setText("v");
		noFocus(this.moreBtn);
		this.attachTip(this.moreBtn);
		this.moreBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			this.setMoreOpen(!this.moreOpen);
		});
		this.moreRow = this.face.createDiv({ cls: "handwriting-mobile-tools-more" });
	}

	function buildPops(this: MobileTools): void {
		const dropSlider = (
			aria: string,
			min: string,
			max: string,
			step: string,
			onValue: (v: number, commit: boolean) => void,
			tool: "pen" | "highlighter" | null = null
		): SliderParts => {
			const pop = this.el.createDiv({ cls: "handwriting-slider-pop" });
			const input = pop.createEl("input", {
				cls: "handwriting-eraser-slider",
				attr: { type: "range", min, max, step, "aria-label": aria },
			});
			input.dataset.ignoreSwipe = "true";
			const num = pop.createDiv({ cls: "handwriting-slider-num" });
			const rule = (): HTMLElement | null =>
				tool === null ? null : pop.createDiv({ cls: "handwriting-pop-rule" });
			rule();
			const presets = tool === null ? null : pop.createDiv({ cls: "handwriting-pop-presets" });
			rule();
			const colors = tool === null ? null : pop.createDiv({ cls: "handwriting-pop-colors" });
			const decimals = Number(step) < 1 ? 1 : 0;
			const parts: SliderParts = { pop, input, tool, colors, presets, num, decimals };
			input.addEventListener("pointerdown", () => {
				this.heldSlider = input;
			});
			input.addEventListener("input", () => {
				paintValue(parts);
				onValue(Number(input.value), false);
			});
			input.addEventListener("change", () => onValue(Number(input.value), true));
			return parts;
		};
		this.slider = dropSlider(tl("Eraser size"), "3", "64", "1", (v, c) =>
			this.host.setEraserRadiusPx(v, c)
		);
		{
			const chips = this.slider.pop.createDiv({ cls: "handwriting-mode-chips" });
			this.slider.pop.insertBefore(chips, this.slider.pop.firstChild);
			const chip = (label: string, whole: boolean): HTMLElement => {
				const el = chips.createEl("button", {
					cls: "handwriting-mode-chip",
					text: label,
					attr: { type: "button" },
				});
				el.addEventListener("pointerdown", (ev) => ev.preventDefault());
				el.addEventListener("click", (ev) => {
					ev.preventDefault();
					this.host.setEraserWholeStroke(whole);
					this.refresh();
				});
				return el;
			};
			this.strokeChip = chip(tl("Stroke"), true);
			this.reticleChip = chip(tl("Reticle"), false);
		}
		this.penSlider = dropSlider(
			tl("Pen size"),
			String(multToPx(PEN_MIN_MULT, DEFAULT_PEN.baseWidth)),
			String(multToPx(3, DEFAULT_PEN.baseWidth)),
			"0.005",
			(v, c) => this.host.setInkSizeMult("pen", pxToMult(v, DEFAULT_PEN.baseWidth), c),
			"pen"
		);
		this.hlSlider = dropSlider(
			tl("Highlighter size"),
			String(multToPx(0.25, HIGHLIGHTER_PEN.baseWidth)),
			String(Math.ceil(multToPx(1.8, HIGHLIGHTER_PEN.baseWidth))),
			"1",
			(v, c) => this.host.setInkSizeMult("highlighter", pxToMult(v, HIGHLIGHTER_PEN.baseWidth), c),
			"highlighter"
		);
		for (const pop of [this.slider.pop, this.penSlider.pop, this.hlSlider.pop]) {
			pop.addEventListener("pointerenter", (ev: PointerEvent) => {
				if (ev.pointerType !== "touch") this.cancelSliderClose();
			});
			pop.addEventListener("pointerleave", (ev: PointerEvent) => {
				if (ev.pointerType !== "touch") this.scheduleSliderClose();
			});
			pop.addEventListener("pointerdown", (ev: PointerEvent) => {
				if (ev.pointerType !== "touch") {
					this.sliderFromHover = false;
					this.eraserPopFromHover = false;
				}
			});
		}
	}

	function finishBuild(this: MobileTools, parent: HTMLElement, host: MobileToolsHost, preview: boolean): void {
		this.wasEraserOn = host.eraserOn();
		this.eraserPopClosed = this.wasEraserOn;
		this.refreshNow();
		if (!preview) this.setCollapsed(collapsedSession);
		liveStrips.add(this);
		if (!preview) this.stopModeWatch = onPenToolsChanged(() => this.setInking(this.inking));
		this.layoutOverflow();
		if (!preview) this.applyHeaderClearance();
		const win = this.el.ownerDocument.defaultView;
		const Observer = (win as { ResizeObserver?: new (cb: () => void) => { observe(el: Element): void; disconnect(): void } } | null)
			?.ResizeObserver;
		if (Observer) {
			try {
				const watch = new Observer(() => {
					this.layoutOverflow();
					if (!preview) this.applyHeaderClearance();
				});
				watch.observe(parent);
				watch.observe(this.collapseBtn);
				this.resizeWatch = watch;
			} catch (err) {
				console.error("[handwriting] strip overflow observer failed", err);
			}
		}
	}

export function installMobileToolsBuildRest(proto: MobileTools): void {
	installMethods(proto, {
		buildChrome,
		buildPops,
		finishBuild,
	});
}
