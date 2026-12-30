import { tl } from "../i18n/tl";
export const RELEASE_NOTES: Record<string, string[]> = {
	"1.3.10": ["undo works", "ink prediction v2", "toolbar ui fixes", "bug fixes"],
	"1.3.11": [
		"data safety fix",
		"palm rejection fix",
		"pdf handling fix",
		"mouse ink fixes",
		"ui polish",
		"ui fixes",
		"bug fixes",
	],
	"1.4.1": [
		"write on pdfs",
		"flatten a pdf with the ink in it",
		"export ink as pdf",
		"data safety fix",
		"palm rejection fix",
		"bug fixes",
	],
	"1.4.2": [
		"write on pdfs",
		"flatten a pdf with the ink in it",
		"export ink as pdf",
		"snip pdf regions to png",
		"pinch zoom on pdfs",
		"bug report: record and send",
		"pen and highlighter color commands",
		"toolbar ui fixes",
		"bug fixes",
	],
	"1.4.4": [
		"boox mode: new setting for e-ink, should reduce latency. please bug report",
		"ink prediction on by default",
		"pdf v2 groundwork",
		"house cleaning",
		"bug fixes",
	],
	"1.4.5": [
		"pen latency fix",
		"pdf fixes",
		"performance fix",
		"data fixes",
		"ui fixes",
		"bug fixes",
	],
	"1.4.6": [
		"pdf fixes",
		"ink smoothing fixed",
		"toolbar on mobile fixes",
		"settings fixes",
		"data reliability fixes",
		"bug fixes",
	],
	"1.4.7": [
		"emergency bug fix",
	],
	"1.4.8": [
		"slider fix",
		"eraser fix",
		"tool bar fixes",
		"pdf tool bar fix",
		"icon fix",
		"ios fix",
	],
	"1.4.9": [
		"ink fix fixes for minimal theme and other centered themes (ty samuelbits)",
		"pdf fixes",
		"more pdf fixes",
		"omg more pdf fixes",
		"data safety fix",
		"toolbar fixes",
		"bug fixes",
	],
	"1.4.10": [
		"mouse ink session bug fix",
		"even more pdf fixes",
		"bug fixes",
	],
	"1.4.11": [
		"keyboard mode button on the toolbar for boox users",
		"ink shows in embeds",
		"dotted paper",
		"bug fixes",
	],
	"1.4.12": [
		"bug fixes galore",
		"keyboard button on the toolbar",
		"check for broken ink command added",
		"toolbar fixes",
		"toolbar ui change (draggable!)",
		"bug report flow fixes",
		"bug fixes",
		"data safety fixes",
	],
	"1.4.13": [
		"slides added!!",
		"data safety 2.0",
		"ink pressure changes (let me know how it feels -alan)",
		"pdf ink color setting added",
		"cursor fixes",
		"lasso fixes",
		"undo fix",
		"toolbar fixes",
		"new toolbar anchors (drag toolbar to new locations!)",
		"notification spam fix",
		"dev mode",
		"boox/ipad hints",
		"bug fixes",
	],
	"1.4.14": ["ink thickness hotfix"],
	"1.4.15": ["properly done ink pressure sens patch", "bug fixes"],
	"1.4.16": [
		"per note lined/dotted/grid paper (hint: the ... button in the top right corner of the note -alan)",
		"ghost shape snapping",
		"toolbar settings changes",
		"reading mode ink bug fix",
		"notification bug fix",
		"zoom and fit to ink",
	],
	"1.4.17": ["plugin verification oops\n\nthank you for downloading Handwriting.\n\n - alan :)"],
	"1.4.19": [
		"ZOOM BUG FIX",
	],
	"1.4.20": [
		"zoom to 600% + bug fixes",
		"ink fixes",
		"infinite canvas per note (same place as line/dot/grid. check the ... in top right -alan)",
		"bounce added :)",
		"note background fixes",
		"bug fixes",
		"thank you to seekermarcel for help",
	],
	"1.4.21": ["Ink hotfix"],
	"1.4.22": [
		"lots of ink + zoom bug fixes",
		"keyboard popup bug fix",
		"mobile bug fixes",
		"sync fixes",
		"pdf fixes",
		"esc works",
		"inf. canvas and paper backgrounds buttons",
	],
	"1.4.23": [
		"lots of ink + pen fixes",
		"writing lag fixes",
		"pdf fixes, ink stays when a pdf changes",
		"line numbers stay",
		"zoom bar setting fix",
		"sync fixes",
		"toolbar fixes",
	],
	"1.4.24": [
		"BIG BIG latency and performance patch. hope you guys enjoy -alan :)",
		"many reading view ink fixes",
		"slides fixes",
		"pdf scroll fix",
		"keyboard popup fix",
		"export to pdf works",
		"faster touchpad zoom + fixes",
		"sync fixes",
		"android click to erase setting added",
	],
	"1.5.0": [
		"new feature release 1.5.0 :)",
		"attach ink to text",
		"lasso resize and rotate ink",
		"custom colors!",
		"shape snap resize and rotate + 5 more shapes (arrow, pentagon, hexagon, octagon, star)",
		"zoom v2.0",
		"",
		"fixes:",
		"more performance fixes",
		"pressure sens toggle now changes how new ink looks (no longer global toggle, pls message me if you want old behavior back)",
		"zoom with image embeds fix (ty woominKO)",
		"ink + typing fixes",
		"palm rejection small fix",
		"pdf dead input fix (linux users)",
		"side button setting works",
		"zoombar+toolbar polish and compatibility fix",
		"ui fixes",
	],
	"1.5.1": [
		"performance fix",
		"ink attach fix, attach range increased to two lines",
		"ink fixes",
		"save sync fix",
		"pdf highlight fix + pdf fixes",
	],
	"1.5.2": [
		"zoom to 800%",
		"page guides fixes",
		"ink attach now works with tables",
		"translation work v0.5",
		"bug report changes",
		"page color for pdf export setting added",
		"performance fixes",
		"pdf ink+highlight + export fixes",
		"many ink safety fixes",
	],
	"1.5.3": [
		"ink restore ui added",
		"color selected ink",
		"pdf shape snap",
		"blank line ink fixes",
		"pdf rename (icloud) + sync + export fixes",
		"save sync fixes",
		"slides sync fix",
		"ipad stutter fix (ty myhades)",
		"many more ink sync safety fixes",
	],
	"1.5.4": [
		"pdf pinch hotfix",
		"new setting added:white/black ink changes color on white/dark themes",
		"dark page background for native export to pdf",
		"ink recovery ui changes",
		"ink sync fixes",
	],
	"1.5.5": [
		"pen only mode feature",
		"settings remodeling (settings page will look different -alan)",
		"ink color in notes and pdfs setting works",
		"copy and highlight text popup for pdfs",
		"pdf pinch zoom and shape snap fix",
		"ink fixes + ink smoothing fix",
		"palm rejection + touch fixes",
		"smaller pen size (0.2px)",
		"exports match their theme",
		"pen on / off command renamed to keyboard on / off",
	],
	"1.6.0": [
		"integration with Obsidian .canvas boards :)",
		"handwriting blocks",
		"image module in notes",
		"automatic ink attach mode",
		"pen only mode (touch off)",
		"link to note in pdfs and notes",
		"vertical toolbar option",
		'zoom on regular notes, off by default (removal of "basic" infinite canvas)',
		"many bug fixes",
	],
};

export type NotesGroup = {
	version: string;
	notes: string[];
	collapsedCount?: number;
};

export type NotesDecision =
	| { show: false; record: string }
	| {
			show: true;
			record: string;
			version: string;
			notes: string[];
			groups: NotesGroup[];
	  };

export function decideWhatsNew(
	current: string,
	seen: string | null,
	fresh: boolean,
	notes: Record<string, string[]> = RELEASE_NOTES
): NotesDecision {
	if (fresh) return { show: false, record: current };
	if (seen === current) return { show: false, record: current };
	if (seen !== null && compareVersions(seen, current) > 0) return { show: false, record: seen };
	const rawGroups = notesSince(current, seen, notes);
	if (rawGroups.every((g) => g.notes.length === 0)) return { show: false, record: current };
	const groups = collapseOlderGroups(rawGroups);
	const lines = groups.flatMap((g) => g.notes);
	return { show: true, record: current, version: current, notes: lines, groups };
}

function compareVersions(a: string, b: string): number {
	const pa = a.split(".");
	const pb = b.split(".");
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (Number(pa[i]) || 0) - (Number(pb[i]) || 0);
		if (d !== 0) return d;
	}
	return 0;
}

function notesSince(
	current: string,
	seen: string | null,
	notes: Record<string, string[]>
): NotesGroup[] {
	const eligible = Object.keys(notes)
		.filter((v) => (notes[v] ?? []).length > 0 && compareVersions(v, current) <= 0)
		.filter((v) => seen === null || compareVersions(v, seen) > 0)
		.sort(compareVersions);
	const chosen = seen === null ? eligible.slice(-1) : eligible;
	const seenLines = new Set<string>();
	const groups: NotesGroup[] = [];
	for (const v of chosen) {
		const lines: string[] = [];
		for (const line of notes[v] ?? []) {
			if (v !== current && seenLines.has(line)) continue;
			seenLines.add(line);
			lines.push(line);
		}
		groups.push({ version: v, notes: lines });
	}
	return groups;
}

function collapsedNoticeText(count: number): string {
	return tl("and {count} earlier update{value}", { count, value: count === 1 ? "" : "s" });
}

function collapseOlderGroups(groups: NotesGroup[]): NotesGroup[] {
	if (groups.length <= 2) return groups;
	const collapsedCount = groups.length - 2;
	const notice: NotesGroup = {
		version: "",
		notes: [collapsedNoticeText(collapsedCount)],
		collapsedCount,
	};
	return [notice, ...groups.slice(-2)];
}

export function whatsNewFragment(
	version: string,
	notes: string[],
	groups?: NotesGroup[]
): DocumentFragment {
	const frag = createFragment();
	frag.createDiv({ cls: "handwriting-whats-new-title", text: tl("Handwriting {version}", { version }) });
	if (groups && (groups.length > 1 || groups.some((g) => g.version !== "" && g.version !== version))) {
		groups.forEach((group, i) => {
			if (group.collapsedCount !== undefined) {
				frag.createDiv({
					cls: "handwriting-whats-new-collapsed",
					text: group.notes[0] ?? "",
				});
				return;
			}
			if (i > 0 || group.version !== version) {
				frag.createDiv({
					cls: "handwriting-whats-new-version",
					text: group.version,
				});
			}
			const list = frag.createEl("ul", { cls: "handwriting-whats-new-list" });
			for (const line of group.notes) noteRow(list, line);
		});
	} else {
		const list = frag.createEl("ul", { cls: "handwriting-whats-new-list" });
		for (const line of notes) noteRow(list, line);
	}
	return frag;
}

function noteRow(list: HTMLElement, line: string): void {
	if (line === "") list.createEl("li", { cls: "handwriting-whats-new-gap" });
	else list.createEl("li", { text: line });
}

export const WHATS_NEW_MS = 15000;

export const WHATS_NEW_UNTIL_TAPPED = "1.5.0";

export function whatsNewStaysUntilTapped(version: string): boolean {
	return version === WHATS_NEW_UNTIL_TAPPED;
}

export function whatsNewDurationMs(lineCount: number): number {
	if (lineCount <= 4) return WHATS_NEW_MS;
	return Math.min(45000, WHATS_NEW_MS + (lineCount - 4) * 1500);
}
