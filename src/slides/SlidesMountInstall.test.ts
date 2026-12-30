import { describe, expect, it } from "vitest";

import { installSlidesMount } from "./SlidesMount";
import { SlidesDeck } from "./SlidesInkSurface";
import surfaceRaw from "./SlidesInkSurface.ts?raw";
import mountRaw from "./SlidesMount.ts?raw";

const MOVED = [
	"remount",
	"mountCanvases",
	"measureDeckTheme",
	"setDeckTheme",
	"onCssChange",
	"win",
	"measureGeometry",
	"geometry",
	"refresh",
	"watchResolution",
	"unwatchResolution",
	"syncGeometry",
	"ensureCanvasesMounted",
	"repaint",
	"dressWet",
] as const;

const FROM_SURFACE = [
	"BLACK_DECK_LINK",
	"COMMITTED_CLASS",
	"DeckGeometry",
	"HeadLike",
	"Layers",
	"SLIDES_DESYNCHRONIZED",
	"SlidesDeck",
	"TAIL_CLASS",
	"WET_CLASS",
	"WHITE_DECK_LINK",
	"describe",
	"log",
	"opaqueRgb",
	"presentIndex",
	"slideCamera",
	"slideScale",
	"slidesBackingScale",
];

const surfaceSrc = surfaceRaw.replace(/\r\n/g, "\n");
const mountSrc = mountRaw.replace(/\r\n/g, "\n");

function bareDeck(): SlidesDeck {
	return Object.create(SlidesDeck.prototype) as SlidesDeck;
}

describe("mount, geometry and theme on the slides deck prototype", () => {
	it("load with the mount file imported first, and moved methods run on a bare deck", () => {
		expect(typeof installSlidesMount).toBe("function");

		const deck = bareDeck();
		const geom = { sentinel: true } as unknown as NonNullable<SlidesDeck["geom"]>;
		deck.geom = geom;
		expect(deck.geometry()).toBe(geom);

		const removed: Array<[string, unknown]> = [];
		const fn = () => {};
		deck.mediaQuery = {
			removeEventListener: (type: string, listener: unknown) => removed.push([type, listener]),
		} as unknown as MediaQueryList;
		deck.mediaFn = fn;
		deck.unwatchResolution();
		expect(removed).toEqual([["change", fn]]);
		expect(deck.mediaQuery).toBeNull();
		expect(deck.mediaFn).toBeNull();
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

	it("each moved name is declared once in the mount file and not in the class", () => {
		const classStart = surfaceSrc.indexOf("export class SlidesDeck");
		expect(classStart).toBeGreaterThan(-1);
		const classSrc = surfaceSrc.slice(classStart, surfaceSrc.indexOf("\n}\n", classStart));
		for (const name of MOVED) {
			const inFile = mountSrc.match(new RegExp(`^\\t(?:async )?function ${name}\\(\\s*this: SlidesDeck\\b`, "gm"));
			expect(inFile?.length ?? 0, `${name} in SlidesMount.ts`).toBe(1);
			const inClass = classSrc.match(new RegExp(`^\\t(?:private |public )?(?:async )?${name}\\(`, "gm"));
			expect(inClass, `${name} still declared in the class`).toBeNull();
		}
	});

	it("the class installs once, after the pen guards install and before the module controller", () => {
		const call = "installSlidesMount(SlidesDeck.prototype);";
		expect(surfaceSrc.split(call).length - 1).toBe(1);
		const at = surfaceSrc.indexOf(call);
		expect(at).toBeGreaterThan(surfaceSrc.indexOf("installSlidesPenGuards(SlidesDeck.prototype);"));
		expect(at).toBeLessThan(surfaceSrc.lastIndexOf("\nexport {", surfaceSrc.lastIndexOf('} from "./SlidesController";')));
	});

	it("the mount file takes exactly the listed names from the surface", () => {
		const imports = [...mountSrc.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"\.\/SlidesInkSurface";/g)];
		expect(imports.length).toBeGreaterThan(0);
		const names = imports
			.flatMap((m) => m[1]!.split(","))
			.map((n) => n.trim().replace(/^type\s+/, ""))
			.filter(Boolean)
			.sort();
		expect(names).toEqual([...FROM_SURFACE].sort());
	});
});
