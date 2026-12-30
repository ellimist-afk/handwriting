import { describe, expect, it } from "vitest";

import { installSlidesPointerPath } from "./SlidesPointerPath";
import { SlidesDeck } from "./SlidesInkSurface";
import surfaceRaw from "./SlidesInkSurface.ts?raw";
import pathRaw from "./SlidesPointerPath.ts?raw";

const MOVED = [
	"onPointerDown",
	"beginInkAt",
	"eraserRadiusPx",
	"eraseAt",
	"markErased",
	"flushErase",
	"capture",
	"promoteToStroke",
	"startRestedContact",
	"liftAfterRest",
	"onPointerMove",
	"onPointerMoveBody",
	"onPointerEnd",
	"onHoldExpired",
	"syncHoldTimer",
	"endSilentLift",
	"armQuietTimer",
	"clearQuietTimer",
	"onQuietExpired",
	"logStrokeEndFocus",
	"commitStroke",
	"totalStrokes",
	"redrawLiveStroke",
] as const;

const FROM_SURFACE = [
	"contactBecameStroke",
	"describe",
	"eraserHitsInSlide",
	"eraserIntent",
	"insideRect",
	"isPenHoverEvent",
	"Layers",
	"log",
	"mapScreenToSlide",
	"now",
	"partialEraseInSlide",
	"RestedContact",
	"slideEraseCircle",
	"slideScale",
	"SlideNib",
	"SlidesDeck",
];

const surfaceSrc = surfaceRaw.replace(/\r\n/g, "\n");
const pathSrc = pathRaw.replace(/\r\n/g, "\n");

function bareDeck(): SlidesDeck {
	return Object.create(SlidesDeck.prototype) as SlidesDeck;
}

describe("pointer path on the slides deck prototype", () => {
	it("load with the pointer path file imported first, and a moved method runs on a bare deck", () => {
		expect(typeof installSlidesPointerPath).toBe("function");
		const deck = bareDeck();
		Object.defineProperty(deck, "strokes", {
			value: new Map([
				[0, [{}, {}]],
				[1, [{}]],
			]),
		});
		expect(deck.totalStrokes()).toBe(3);
	});

	it("every moved name is a prototype method with a class method's descriptor", () => {
		for (const name of MOVED) {
			const d = Object.getOwnPropertyDescriptor(SlidesDeck.prototype, name);
			expect(d, `${name} is not on the prototype`).toBeDefined();
			expect(typeof d!.value, name).toBe("function");
			expect(
				{ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable },
				name
			).toEqual({ writable: true, enumerable: false, configurable: true });
		}
	});

	it("each moved name is declared once in the pointer path file and not in the class", () => {
		const classStart = surfaceSrc.indexOf("export class SlidesDeck");
		expect(classStart).toBeGreaterThan(-1);
		const classSrc = surfaceSrc.slice(classStart, surfaceSrc.indexOf("\n}\n", classStart));
		for (const name of MOVED) {
			const inFile = pathSrc.match(new RegExp(`^\\t(?:async )?function ${name}\\(\\s*this: SlidesDeck\\b`, "gm"));
			expect(inFile?.length ?? 0, `${name} in SlidesPointerPath.ts`).toBe(1);
			const inClass = classSrc.match(new RegExp(`^\\t(?:private |public )?(?:async )?${name}\\(`, "gm"));
			expect(inClass, `${name} still declared in the class`).toBeNull();
		}
	});

	it("the class installs once, after the mount install and before the module controller", () => {
		const call = "installSlidesPointerPath(SlidesDeck.prototype);";
		expect(surfaceSrc.split(call).length - 1).toBe(1);
		const at = surfaceSrc.indexOf(call);
		expect(at).toBeGreaterThan(surfaceSrc.indexOf("installSlidesMount(SlidesDeck.prototype);"));
		expect(at).toBeLessThan(surfaceSrc.lastIndexOf("\nexport {", surfaceSrc.lastIndexOf('} from "./SlidesController";')));
	});

	it("the pointer path file takes exactly the listed names from the surface", () => {
		const imports = [...pathSrc.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"\.\/SlidesInkSurface";/g)];
		expect(imports.length).toBeGreaterThan(0);
		const names = imports
			.flatMap((m) => m[1]!.split(","))
			.map((n) => n.trim().replace(/^type\s+/, ""))
			.filter(Boolean)
			.sort();
		expect(names, "slideScale read for the grid").toEqual([...FROM_SURFACE].sort());
	});
});
