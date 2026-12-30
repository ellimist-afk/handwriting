import { CameraState } from "../camera/coordinates";
import { drawStroke } from "../ink/StrokeRenderer";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { InkPoint, InkStroke, InkTool, computeBBox } from "../ink/Stroke";
import { inkToSvg } from "../ink/SvgExport";

const CAM: CameraState = { x: 0, y: 0, zoom: 1 };

interface Tool {
	tool: InkTool;
	color: string;
	width: number;
}

const TOOLS = {
	violet: { tool: "pen", color: "#6d3fc4", width: 2.6 },
	ink: { tool: "pen", color: "#1b1a23", width: 2.6 },
	red: { tool: "pen", color: "#c0392f", width: 2.6 },
	highlighter: { tool: "highlighter", color: "#f2c14b", width: 16 },
} satisfies Record<string, Tool>;

type ToolName = keyof typeof TOOLS;

function toolByName(name: string): Tool {
	return name in TOOLS ? TOOLS[name as ToolName] : TOOLS.violet;
}

class InkDemo {
	private ctx: CanvasRenderingContext2D;
	private strokes: InkStroke[] = [];
	private builder: StrokeBuilder | null = null;
	private live: InkPoint[] = [];
	private liveDevice: "mouse" | undefined;
	private backingDpr = 0;
	private livePen = false;
	private activeId: number | null = null;
	private tool: Tool = TOOLS.violet;
	private frame = 0;

	constructor(
		private canvas: HTMLCanvasElement,
		private onFirstStroke: () => void
	) {
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("no 2d context");
		this.ctx = ctx;
		this.resize();
		new ResizeObserver(() => this.resize()).observe(canvas);
		canvas.addEventListener("pointerdown", (e) => this.down(e));
		canvas.addEventListener("pointermove", (e) => this.move(e));
		canvas.addEventListener("pointerup", (e) => this.up(e));
		canvas.addEventListener("pointercancel", (e) => this.up(e));
		canvas.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
	}

	setTool(name: string): void {
		this.tool = toolByName(name);
	}

	undo(): void {
		this.strokes.pop();
		this.paint();
	}

	clear(): void {
		this.strokes = [];
		this.paint();
	}

	get isEmpty(): boolean {
		return this.strokes.length === 0 && this.live.length === 0;
	}

	exportSvg(): string {
		return inkToSvg(this.strokes);
	}

	private resize(): void {
		const dpr = window.devicePixelRatio || 1;
		this.backingDpr = dpr;
		const rect = this.canvas.getBoundingClientRect();
		this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
		this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
		this.paint();
	}

	private point(e: PointerEvent): { x: number; y: number; p: number } {
		const rect = this.canvas.getBoundingClientRect();
		const raw = e.pressure > 0 ? e.pressure : 0.5;
		return { x: e.clientX - rect.left, y: e.clientY - rect.top, p: raw };
	}

	private down(e: PointerEvent): void {
		if (this.activeId !== null) return;
		if (e.pointerType === "mouse" && e.button !== 0) return;
		e.preventDefault();
		this.canvas.setPointerCapture(e.pointerId);
		this.activeId = e.pointerId;
		this.liveDevice = e.pointerType === "mouse" ? "mouse" : undefined;
		this.livePen = e.pointerType === "pen";
		this.builder = new StrokeBuilder(
			this.tool.tool,
			this.tool.color,
			this.tool.width,
			0.15,
			this.liveDevice
		);
		this.builder.start(e.timeStamp);
		this.live = [];
		this.add(e);
		this.onFirstStroke();
	}

	private move(e: PointerEvent): void {
		if (this.activeId !== e.pointerId || !this.builder) return;
		e.preventDefault();
		const batch = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
		if (batch.length > 0) {
			for (const c of batch) this.add(c);
		} else {
			this.add(e);
		}
		this.schedule();
	}

	private up(e: PointerEvent): void {
		if (this.activeId !== e.pointerId || !this.builder) return;
		if (this.livePen) {
			this.strokes.push(...this.builder.finishReleaseFiltered());
		} else {
			const done = this.builder.finish();
			if (done) this.strokes.push(done);
		}
		this.builder = null;
		this.live = [];
		this.activeId = null;
		this.paint();
	}

	private add(e: PointerEvent): void {
		if (!this.builder) return;
		const { x, y, p } = this.point(e);
		const accepted = this.builder.add(x, y, p, e.timeStamp);
		if (accepted) this.live.push(accepted);
	}

	private schedule(): void {
		if (this.frame) return;
		this.frame = window.requestAnimationFrame(() => {
			this.frame = 0;
			this.paint();
		});
	}

	private paint(): void {
		const dpr = window.devicePixelRatio || 1;
		if (dpr !== this.backingDpr) {
			this.resize();
			return;
		}
		const { ctx } = this;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
		ctx.scale(dpr, dpr);
		for (const s of this.strokes) drawStroke(ctx, CAM, s, undefined, true);
		if (this.live.length > 1) {
			const builder = this.builder;
			if (!builder) return;
			const wet: InkStroke = {
				id: "live",
				tool: this.tool.tool,
				color: this.tool.color,
				width: this.tool.width,
				points: this.live,
				bbox: computeBBox(this.live, this.tool.width),
				createdAt: 0,
				...(builder.resolvedPressureProfile
					? { pressureProfile: builder.resolvedPressureProfile }
					: {}),
			};
			if (this.liveDevice) wet.device = this.liveDevice;
			drawStroke(ctx, CAM, wet, undefined, true, false);
		}
	}
}

function boot(): void {
	const canvas = document.querySelector<HTMLCanvasElement>("#ink-demo");
	const hint = document.querySelector<HTMLElement>("#ink-hint");
	if (!canvas) return;
	const demo = new InkDemo(canvas, () => hint?.setAttribute("data-written", "yes"));

	for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-tool]"))) {
		btn.addEventListener("click", () => {
			for (const other of Array.from(document.querySelectorAll("[data-tool]"))) {
				other.setAttribute("aria-pressed", other === btn ? "true" : "false");
			}
			demo.setTool(btn.dataset.tool ?? "violet");
		});
	}
	document.querySelector("#ink-export")?.addEventListener("click", () => {
		const svg = demo.exportSvg();
		if (!svg) return;
		const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
		const a = document.createElement("a");
		a.href = url;
		a.download = "handwriting.svg";
		a.click();
		URL.revokeObjectURL(url);
	});
	document.querySelector("#ink-undo")?.addEventListener("click", () => demo.undo());
	document.querySelector("#ink-clear")?.addEventListener("click", () => {
		demo.clear();
		hint?.removeAttribute("data-written");
	});
	const note = document.querySelector<HTMLElement>("#ink-pointer-note");
	if (note && !window.matchMedia("(pointer: fine)").matches) {
		note.textContent = "No pen? Drag with a finger. There will be no pressure.";
	}
}

if (document.readyState === "loading") {
	document.addEventListener("DOMContentLoaded", boot);
} else {
	boot();
}
