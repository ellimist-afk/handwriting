import type { NotArrangedCase } from "./toolbarNotArrangedPage";

const PANES = {
	"row 1400": { corner: "top-right", width: 1400, height: 700 },
	"row 390": { corner: "top-right", width: 390, height: 700 },
	"row 300": { corner: "top-right", width: 300, height: 700 },
	"left edge 1000x400": { corner: "left-edge", width: 1000, height: 400 },
} as const;

const FOLDS = { default: "", "redo first": "RT", "pan first": "PT", "space first": "ST", mixed: "VRTSCPK" } as const;

export const CASES: { name: string; opts: NotArrangedCase }[] = [];
for (const pen of [false, true]) {
	for (const touch of [false, true]) {
		for (const [fold, letters] of Object.entries(FOLDS)) {
			for (const [pane, box] of Object.entries(PANES)) {
				const name = `${pen ? "pen seen" : "no pen"}, ${touch ? "touch" : "no touch"}, fold ${fold}, ${pane}`;
				CASES.push({ name, opts: { pen, touch, fold: letters, ...box } });
			}
		}
	}
}
