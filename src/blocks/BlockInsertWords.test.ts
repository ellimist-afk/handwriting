import { describe, expect, it } from "vitest";
import { EN } from "../i18n/en";

const BEFORE = 564;
const ADDED = [
	"Insert handwriting block",
	"Insert handwriting block?",
	"Warning: inserting a handwriting block creates an SVG file in your vault for each block you insert.",
	"Insert",
];
const LATER = [
	"Left vertical",
	"Right vertical",
	"Zoom on regular notes",
	"Zoom in and out on regular notes. Notes with Infinite canvas always have zoom enabled. Default off.",
	"Zoom bar appearance on regular notes",
	"Zoom button behavior on regular notes. Auto hides the bar while you write. Off hides the bar. Default off.",
	"from a handwriting block",
	"from a handwriting block in the note \"{name}\"",
	"Handwriting: the linked note is gone",
	"Linked to {name}. Tap the link icon to open it.",
	"Missing image",
	"Insert image",
	"Detach",
	"More",
	"Customize the toolbar by dragging buttons on or off.",
	"Toolbar reset to default.",
	"{name}, not on the toolbar. Press up to put it back.",
	"{name}, behind More on this screen. Press left or right to move it, down to take it off.",
	"{name}. Press left or right to move it, down to take it off.",
	"{name} taken off the toolbar.",
	"{name} moved.",
	"Remove handwriting block?",
	"You can get its ink back in the Ink recovery window.",
	"Remove",
	"Send image behind text",
	"Bring image in front of text",
	"Zoom",
	"Update available for Handwriting. -alan",
	"Update dot",
	"Shows a blue dot on the toolbar when a new version of Handwriting is out. Checks GitHub periodically.",
	"Copy image",
];
const REMOVED = [
	"Recolor white ink on white pages",
	"Recolor black ink on black pages",
	"Drag to order. Everything fits on the screen.",
	"Drag to order. Buttons below this line will collapse when window narrows.",
	"Drag to order. Buttons below this line are not on the toolbar.",
	"behind More on this screen",
	"stays on the first row",
	"not on the toolbar",
	"Always shown",
	"Always shown: {NEVER_FOLDING_FACES}",
	"Keep on the toolbar",
	"Preview",
	"Live",
	"Reorder {label}",
	"Order reset to default.",
	"Reorder {label}, position {i} of {length}, {rowFate}. Drag, or press the up and down arrow keys.",
	"Behind More on this screen.",
	"Stays on the first row.",
	"Not on the toolbar.",
	"{label} moved to position {at} of {length}. {value}",
	"Detected · {width} px",
	"Drag the dots to reorder. The bottom of the list disappears first.",
];

describe("the English list for inserting a handwriting block", () => {
	it("gains exactly the four new strings, each once", () => {
		expect(EN.length).toBe(BEFORE + ADDED.length + LATER.length - REMOVED.length);
		for (const s of ADDED) expect(EN.filter((e) => e === s), s).toHaveLength(1);
	});

	it("no string in the list says ink block, any case or with a hyphen", () => {
		expect(EN.filter((s) => /ink[\s-]?block/i.test(s))).toEqual([]);
	});
});
