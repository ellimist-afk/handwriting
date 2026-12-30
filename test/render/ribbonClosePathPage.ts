import { fillRibbon } from "../../src/ink/RibbonRenderer";
import type { RibbonPt } from "../../src/ink/Ribbon";
import type { CameraState } from "../../src/camera/coordinates";

type Call =
	| { op: "moveTo"; a: number[] }
	| { op: "lineTo"; a: number[] }
	| { op: "closePath" }
	| { op: "arc"; a: number[] }
	| { op: "fill" };

function recorder(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
	const calls: Call[] = [];
	const ctx = {
		fillStyle: "",
		beginPath() { },
		moveTo(x: number, y: number) { calls.push({ op: "moveTo", a: [x, y] }); },
		lineTo(x: number, y: number) { calls.push({ op: "lineTo", a: [x, y] }); },
		closePath() { calls.push({ op: "closePath" }); },
		arc(x: number, y: number, r: number, s: number, e: number, ccw?: boolean) { calls.push({ op: "arc", a: [x, y, r, s, e, ccw ? 1 : 0] }); },
		fill() { calls.push({ op: "fill" }); },
	} as unknown as CanvasRenderingContext2D;
	return { ctx, calls };
}

function replay(calls: readonly Call[], closes: "every" | "none", plantAt: number | null): Uint8ClampedArray {
	const canvas = document.createElement("canvas");
	canvas.width = 480; canvas.height = 360;
	const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
	ctx.clearRect(0, 0, canvas.width, canvas.height);
	ctx.fillStyle = "#1040c0";
	let lineTos = 0;
	ctx.beginPath();
	for (let i = 0; i < calls.length; i++) {
		const call = calls[i]!;
		if (call.op === "closePath") continue;
		if (call.op === "moveTo") {
			if (closes === "every" && i > 0) ctx.closePath();
			ctx.moveTo(call.a[0]!, call.a[1]!);
		} else if (call.op === "lineTo") {
			const plant = plantAt !== null && lineTos === plantAt;
			lineTos++;
			ctx.lineTo(call.a[0]! + (plant ? 1 : 0), call.a[1]!);
		} else if (call.op === "arc") {
			ctx.arc(call.a[0]!, call.a[1]!, call.a[2]!, call.a[3]!, call.a[4]!, call.a[5] === 1);
		} else if (call.op === "fill") {
			if (closes === "every") ctx.closePath();
			ctx.fill();
		}
	}
	return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

function hash(bytes: Uint8ClampedArray): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < bytes.length; i++) {
		h ^= bytes[i]!;
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16).padStart(8, "0");
}

function differingBytes(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
	let n = 0;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
	return n;
}

function wavyStroke(samples: number): RibbonPt[] {
	const pts: RibbonPt[] = [];
	for (let i = 0; i < samples; i++) {
		const u = i / (samples - 1);
		pts.push({
			x: 30 + u * 420,
			y: 180 + Math.sin(u * Math.PI * 6) * 110,
			hw: 3 + Math.sin(u * Math.PI * 13) * 2,
		});
	}
	return pts;
}

const CAM: CameraState = { x: 0, y: 0, zoom: 1 };

function run(samples: number, perSegment: boolean) {
	const rec = recorder();
	fillRibbon(rec.ctx, CAM, wavyStroke(samples), "#1040c0", perSegment);
	const counts = rec.calls.reduce((acc, c) => { acc[c.op] = (acc[c.op] ?? 0) + 1; return acc; }, {} as Record<string, number>);
	const closed = replay(rec.calls, "every", null);
	const open = replay(rec.calls, "none", null);
	const planted = replay(rec.calls, "none", Math.floor((counts.lineTo ?? 3) / 2));
	return {
		samples, perSegment, counts,
		closedHash: hash(closed), openHash: hash(open), plantedHash: hash(planted),
		openVsClosedBytes: differingBytes(open, closed),
		plantedVsClosedBytes: differingBytes(planted, closed),
		inkedPixels: (() => { let n = 0; for (let i = 3; i < closed.length; i += 4) if (closed[i]! > 0) n++; return n; })(),
	};
}

function cost(samples: number, perSegment: boolean, reps: number) {
	const rec = recorder();
	fillRibbon(rec.ctx, CAM, wavyStroke(samples), "#1040c0", perSegment);
	const counts = rec.calls.reduce((acc, c) => { acc[c.op] = (acc[c.op] ?? 0) + 1; return acc; }, {} as Record<string, number>);
	const time = (closes: "every" | "none") => {
		replay(rec.calls, closes, null);
		const t = performance.now();
		for (let i = 0; i < reps; i++) replay(rec.calls, closes, null);
		return Math.round((performance.now() - t) / reps * 100) / 100;
	};
	const closedMs = time("every");
	const openMs = time("none");
	const closes = counts.moveTo ?? 0;
	return {
		samples, perSegment, reps, counts, closedMs, openMs,
		deltaMs: Math.round((closedMs - openMs) * 100) / 100,
		usPerClose: closes ? Math.round((closedMs - openMs) * 1000 / closes * 1000) / 1000 : null,
	};
}

(window as any).ribbonClosePath = { run, cost };
