import { afterEach, describe, expect, it } from "vitest";
import { ATTACH_STRINGS } from "./AttachDecoration";
import type { InkOverlayPlugin } from "./InkOverlay";
import { instances } from "./InkOverlayRegistry";
import { setInlineLassoMode } from "./InkOverlayToolState";
import { setTipMode } from "./TipMode";
import { tapRig } from "./attachTapRig.test.util";

type ModuleGlob = { glob(pattern: string, options: { eager: true }): Record<string, unknown> };
const api = (Object.values((import.meta as unknown as ModuleGlob).glob("./AutoAttach.ts", { eager: true }))[0] ?? null) as {
	setAutoAttach(on: boolean): void;
} | null;

const G1 = ["c1", "c2"], G2 = ["d1", "d2"];

function iconsIn(ops: string[]): string[] {
	const out: string[] = [];
	let at = "";
	for (const op of ops) {
		if (op.startsWith("translate ")) at = op.slice(10);
		else if (op.startsWith("arc ") && op.split(",")[2] === "2.44" && out[out.length - 1] !== at) out.push(at);
	}
	return out;
}
const corner = (b: { x: number; y: number }) => `${Math.round(b.x * 100) / 100},${Math.round(b.y * 100) / 100}`;

afterEach(() => {
	api?.setAutoAttach(false);
	setTipMode("nib");
});

describe("A9 (icons)", () => {
	it("setting off (CONTROL): every following group shows its icon, as today", () => {
		const r = tapRig("auto-icons-off.md");
		api?.setAutoAttach(false);
		r.redraw();
		expect(iconsIn(r.paint("all")), "both icons").toEqual([corner(r.shownBox(G1)), corner(r.shownBox(G2))]);
	});

	it("setting on, writing: no link icon; a group that needs reattachment keeps its tag", () => {
		const r = tapRig("auto-icons-on.md", { held: ["g2"] });
		api?.setAutoAttach(true);
		r.redraw();
		const ops = r.paint("all");
		expect(api, "the setting exists").not.toBeNull();
		expect(iconsIn(ops), "no icon while writing").toEqual([]);
		expect(ops.filter((op) => op.startsWith(`fillText ${ATTACH_STRINGS.needs},`)), "the held group's tag still drawn").toHaveLength(1);
	});

	it("setting on, lasso on: every icon shows; lasso off again: they hide", () => {
		const r = tapRig("auto-icons-lasso.md");
		api?.setAutoAttach(true);
		setTipMode("lasso");
		r.redraw();
		expect(iconsIn(r.paint("all")), "both icons with the lasso on").toEqual([corner(r.shownBox(G1)), corner(r.shownBox(G2))]);
		setTipMode("nib");
		r.redraw();
		expect(api, "the setting exists").not.toBeNull();
		expect(iconsIn(r.paint("all")), "hidden again").toEqual([]);
	});

	it("setting on, lasso on and off through the tip listener, no redraw by hand: the next frame shows the icons, then hides them", () => {
		const r = tapRig("auto-icons-live.md");
		api?.setAutoAttach(true);
		r.redraw();
		let shown = iconsIn(r.paint("all"));
		expect(api, "the setting exists").not.toBeNull();
		expect(shown, "precondition: no icon while writing").toEqual([]);
		let asked = r.repaints();
		const frame = () => {
			if (r.repaints() === asked) return;
			asked = r.repaints();
			shown = iconsIn(r.paint("all"));
		};
		const o = r.overlay as unknown as InkOverlayPlugin;
		instances.add(o);
		try {
			const strips = r.refreshes();
			setInlineLassoMode(true);
			expect(r.refreshes(), "precondition: the tip listener reached this overlay").toBeGreaterThan(strips);
			frame();
			expect(shown, "both icons at the next frame with the lasso on").toEqual([corner(r.shownBox(G1)), corner(r.shownBox(G2))]);
			setInlineLassoMode(false);
			frame();
			expect(shown, "hidden again at the next frame with the lasso off").toEqual([]);
		} finally {
			instances.delete(o);
		}
	});

	it("setting on, lasso on through the tip listener, no redraw by hand: a tap on a group's icon selects the group", () => {
		const r = tapRig("auto-icons-live-tap.md");
		api?.setAutoAttach(true);
		r.redraw();
		r.paint("all");
		expect(api, "the setting exists").not.toBeNull();
		const asked = r.repaints();
		const o = r.overlay as unknown as InkOverlayPlugin;
		instances.add(o);
		try {
			setInlineLassoMode(true);
			if (r.repaints() !== asked) r.paint("all");
			const b = r.shownBox(G1);
			r.tapAt(b.x - 9, b.y - 9);
			expect(r.selected(), "the tap on g1's icon selected its group").toEqual(G1);
		} finally {
			instances.delete(o);
		}
	});
});
