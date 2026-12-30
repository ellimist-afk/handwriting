import { describe, expect, it } from "vitest";
import HandwritingPlugin, { HandwritingSettingTab } from "./main";
import { AUTO_ATTACH_SHIPS, AUTO_SVG_COPY_SHIPS } from "./settings/HandwritingSettingTab";

const pinned = [
	{"name": "Infinite canvas", "key": "extendCanvasWhileScrolling", "descriptions": ["The note turns into an infinite canvas. Scroll forever. Global setting. Default off."]},
	{"name": "Hide status bar", "key": "hideStatusBarOnInkedNotes", "descriptions": ["Hide Obsidian's status bar on notes with handwriting. Default off."]},
	{"name": "Paper background", "key": "paperStyle", "descriptions": ["Choose lined, grid, or dotted paper. Global setting. Default none."]},
	{"name": "Page guides", "key": "pageGuides", "descriptions": ["Show faint lines where each page ends on Infinite canvas notes. Doesn't appear in exports. Default off."]},
	{"name": "Ink color in notes and PDFs", "key": "inkReadableOnScreen", "descriptions": ["In notes and PDFs, show all black ink as white on dark backgrounds, and all white ink as black on light backgrounds. Default keep original colors."]},
	{"name": "Toolbar appearance", "key": "penTools", "descriptions": ["Show or hide the toolbar while you write. Default auto."]},
	{"name": "Zoom bar appearance on Infinite canvas notes", "key": "noteZoomControls", "descriptions": ["Zoom button behavior on Infinite canvas notes. Auto hides the bar while you write. Off hides the bar. Default auto."]},
	{"name": "Zoom on regular notes", "key": "zoomRegularNotes", "descriptions": ["Zoom in and out on regular notes. Notes with Infinite canvas always have zoom enabled. Default off."]},
	{"name": "Zoom bar appearance on regular notes", "key": "noteZoomControlsRegular", "descriptions": ["Zoom button behavior on regular notes. Auto hides the bar while you write. Off hides the bar. Default off."]},
	{"name": "Toolbar placement", "key": "toolbarCorner", "descriptions": ["Choose where the toolbar sits. Default top right."]},
	{"name": "Ink color in flattened PDFs", "key": "inkPdfColorMode", "descriptions": ["In flattened PDFs, show all white ink as black on light pages, and all black ink as white on dark pages. Default automatic."]},
	{"name": "Ink color in exports", "key": "inkReadableInExports", "descriptions": ["In exports, prints, and snips, show all white ink as black on light pages, and all black ink as white on dark pages. Default automatic."]},
	{"name": "Color of page background in exports", "key": "exportPage", "descriptions": ["Use a white or dark background for the handwriting-only PDF export and note snips. Default automatic."]},
	{"name": "Auto-save ink as SVG (handwriting only)", "key": "autoSvgCopy", "descriptions": ["Save each note's ink as an SVG file next to the note. Default off."]},
	{"name": "Ink prediction", "key": "strokePrediction", "descriptions": ["Reduce visible pen lag. Default on."]},
	{"name": "Pressure sensitivity", "key": "pressureSensitivity", "descriptions": ["On applies pressure sensitivity for strokes if your pen has pressure levels. Off draws every stroke at a constant width. Default on."]},
	{"name": "Ink smoothing", "key": "inkSmoothing", "descriptions": ["Smooth and taper strokes. Default on."]},
	{"name": "Pen reticle", "key": "penReticle", "descriptions": ["Show a dot at the pen tip. Default on."]},
	{"name": "Shape snap", "key": "shapeSnap", "descriptions": ["Hold at the end of a stroke to snap it into a shape. Default on."]},
	{"name": "Automatic ink attach mode", "key": "autoAttach", "descriptions": ["Automatically attach ink to nearest text as you write so that ink will move with that text. Won't attach ink already on page. Default off."]},
	{"name": "Extra commands for hotkeys", "key": "colorSizeCommands", "descriptions": ["Add tool, color, size, and quick pen commands for hotkeys. Default off.", "Add tool, color, size, and quick pen commands for hotkeys. Default off. Turning it off takes effect after the plugin reloads."]},
	{"name": "Developer diagnostics", "key": "devDiagnostics", "descriptions": ["Show diagnostic commands. Reload after toggling on to see commands. Default off."]},
	{"name": "Boox mode", "key": "booxMode", "descriptions": ["Tune pen input and animations for e-ink screens like Boox. Default off."]},
	{"name": "Recalibrate pen pressure", "key": null, "descriptions": ["Reset pressure range if strokes feel off. This device only."]},
	{"name": "Update dot", "key": null, "descriptions": ["Shows a blue dot on the toolbar when a new version of Handwriting is out. Checks GitHub periodically."]},
];

const HELD: Readonly<Record<string, boolean>> = { autoSvgCopy: AUTO_SVG_COPY_SHIPS, autoAttach: AUTO_ATTACH_SHIPS };
const contract = pinned.filter((row) => HELD[row.key ?? ""] ?? true);
const ships = (name: string): boolean => contract.some((row) => row.name === name);

type Row = {
	name?: string;
	desc?: string;
	items?: Row[];
	control?: { type: string; key: string };
	render?: (setting: unknown) => void;
	picture?: string;
};

function definitions(canRemove: boolean): { rows: Row[]; available: boolean } {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version: "1.4.23" };
	plugin.settings = { booxMode: false, extendCanvasWhileScrolling: false };
	plugin.removeCommand = undefined;
	plugin.app = { commands: canRemove ? { removeCommand: () => {} } : {} };
	const available = HandwritingPlugin.prototype.gatedCommandRemovalAvailable.call(
		plugin as unknown as HandwritingPlugin,
	);
	const tab = Object.create(HandwritingSettingTab.prototype) as {
		plugin: unknown;
		getSettingDefinitions(): Row[];
		drawPicture: (setting: unknown, key: string) => void;
	};
	tab.plugin = plugin;
	let drawn: string | undefined;
	tab.drawPicture = (_setting, key) => { drawn = key; };
	const keyed = (row: Row): Row => {
		if (!row.render || !String(row.render).includes("drawPicture")) return row;
		drawn = undefined;
		row.render({});
		return { ...row, picture: drawn };
	};
	const flatten = (rows: Row[]): Row[] =>
		rows.flatMap((row) => row.items ? flatten(row.items) : [row]);
	return { rows: flatten(tab.getSettingDefinitions()).map(keyed), available };
}

function targets(rows: Row[]): Row[] {
	return rows.filter((row) =>
		row.control?.type === "toggle" || row.control?.type === "dropdown" || row.picture !== undefined ||
		row.name === "Recalibrate pen pressure" || row.name === "Update dot",
	);
}

function uniqueRow(rows: Row[], name: string): Row {
	const matches = rows.filter((row) => row.name === name);
	expect(matches, `exactly one ${name} row`).toHaveLength(1);
	return matches[0]!;
}

describe.each([true, false])("settings descriptions with command removal %s", (canRemove) => {
	it("exercises the real command-removal capability", () => {
		expect(definitions(canRemove).available).toBe(canRemove);
	});

	it("has one unique control per shipping row (21 while auto attach and the svg copy do not ship) and the two rows with no control of their own, recalibration and the update dot", () => {
		const rows = targets(definitions(canRemove).rows);
		expect(pinned).toHaveLength(25);
		expect(contract).toHaveLength(25 - Object.values(HELD).filter((s) => !s).length);
		expect(rows).toHaveLength(contract.length);
		expect(new Set(rows.map((row) => row.name)).size).toBe(contract.length);
		expect(rows.map((row) => row.name).sort()).toEqual(contract.map((row) => row.name).sort());
		const controls = rows.filter((row) => row.control || row.picture);
		expect(controls).toHaveLength(contract.length - 2);
		expect(new Set(controls.map((row) => row.control?.key ?? row.picture)).size).toBe(contract.length - 2);
		for (const expected of contract) {
			const actual = uniqueRow(rows, expected.name);
			expect(actual.control?.key ?? actual.picture ?? null, expected.name).toBe(expected.key);
		}
	});

	it.each(contract)("pins the complete $name description", (expected) => {
		const actual = uniqueRow(targets(definitions(canRemove).rows), expected.name);
		const description = !canRemove && expected.descriptions.length === 2
			? expected.descriptions[1] : expected.descriptions[0];
		expect(actual.desc).toBe(description);
	});

	it.each(contract.filter((row) => row.key !== null))(
		"$name explains its effect and lowercase default; only the rows a note can change say global, no other row",
		(expected) => {
			const actual = uniqueRow(targets(definitions(canRemove).rows), expected.name);
			expect(actual.desc).toMatch(/^.+\S[\s\S]*\bDefault [a-z][a-z ]*\./);
			const sayGlobal = ["extendCanvasWhileScrolling", "paperStyle"].includes(expected.key ?? "");
			if (sayGlobal) expect(actual.desc).toMatch(/^.+\S Global setting\. Default [a-z][a-z ]*\.$/);
			else expect(actual.desc).not.toContain("Global setting.");
		},
	);
});

it("says \"Global setting.\" only where a note can change the setting: Infinite canvas and Paper background keep it, Auto-save ink as SVG and the three ink color rows lose it", () => {
	const rows = definitions(true).rows;
	const keep = ["Infinite canvas", "Paper background"];
	const lose = ["Auto-save ink as SVG (handwriting only)", "Ink color in notes and PDFs", "Ink color in exports", "Ink color in flattened PDFs"].filter(ships);
	const global = (row: Row): boolean => typeof row.desc === "string" && row.desc.includes("Global setting.");
	const says = (name: string): [string, boolean] => [name, global(uniqueRow(rows, name))];
	expect(keep.map(says), "the two that keep it").toEqual(keep.map((name) => [name, true]));
	expect(lose.map(says), "the ones that lose it, of the rows on the page").toEqual(lose.map((name) => [name, false]));
	expect(rows.filter(global).map((row) => row.name).sort(), "no other row says it").toEqual([...keep].sort());
});
