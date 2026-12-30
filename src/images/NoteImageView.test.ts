import { describe, expect, it } from "vitest";
import { EN } from "../i18n/en";

const a = { id: "a", x: 30.22, y: 18.95, width: 120, height: 76, z: -2 };

describe("the image plane", () => {
	it("uses the approved frame label once", () => {
		expect(EN.filter(word => word === "Missing image")).toHaveLength(1);
	});

	it("holds the furthest edge across a canvas change without changing top or left", async () => {
		const { imageFrontier } = await import("./NoteImage");
		expect(imageFrontier({ x: 5, y: 92 }, [a])).toEqual({ x: 150.22, y: 94.95 });
		expect(imageFrontier({ x: 300, y: 100 }, [a])).toEqual({ x: 300, y: 100 });
	});

	it("uses depth then id in both directions of a two-writer merge", async () => {
		const { orderedImages } = await import("./NoteImage");
		const b = { ...a, id: "b" }, c = { ...a, id: "c", z: -4 };
		for (const seq of [[a, c, b], [b, c, a]]) expect(orderedImages(seq)).toEqual([c, a, b]);
	});

	it("fits a 12 MP image to the displayed device pixels", async () => {
		const { decodeSize } = await import("./NoteImageDecode");
		expect(decodeSize({ width: 400, height: 300 }, 1.25, 2)).toEqual({ width: 1000, height: 750 });
		expect(decodeSize({ width: 121.12, height: 82.4 }, 1, 1)).toEqual({ width: 121, height: 82 });
	});

	it("projects all four corners at every scroll, zoom, pinch and reversal", async () => {
		const { imageBox } = await import("./NoteImage");
		const frames = [1, 1.23, 1.95, 2.5, 1.75, 1.125, 1];
		for (const [i, zoom] of frames.entries()) {
			const cam = { x: i * 3, y: i * 0.7, zoom };
			const box = imageBox(a, cam);
			for (const left of [0, 1]) for (const top of [0, 1]) {
				expect(box.x + left * box.width).toBeCloseTo((a.x + left * a.width - cam.x) * zoom, 10);
				expect(box.y + top * box.height).toBeCloseTo((a.y + top * a.height - cam.y) * zoom, 10);
			}
		}
	});
});
