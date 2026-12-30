import { HIGHLIGHTER_COLORS, PEN_COLORS, inkColorLabel } from "./ink/InkColor";
import { INK_SIZE_STEPS } from "./ink/InkSize";
import { PRESET_COMMANDS } from "./ink/InkPresetCommands";
import { tl } from "./i18n/tl";

export interface PaletteCommand {
	readonly id: string;
	readonly name: string;
}

export const ALWAYS_COMMANDS: readonly PaletteCommand[] = [
	{ id: "inline-tool-pen", name: tl("Keyboard on / off") },
	{ id: "inline-tool-highlighter", name: tl("Highlighter") },
	{ id: "mouse-ink-toggle", name: tl("Mouse on / off") },
	{ id: "paper-cycle", name: tl("Paper: none / lines / grid / dots") },
	{ id: "toolbar-zoom-bar-toggle", name: tl("Toolbar on / off") },
	{ id: "export-ink-svg", name: tl("Export ink as an SVG (handwriting only)") },
	{ id: "export-ink-pdf", name: tl("Export ink as a PDF (handwriting only)") },
	{ id: "flatten-pdf-ink", name: tl("Flatten ink into a copy of this PDF") },
	{ id: "snip-pdf-selection", name: tl("Snip the selection to an image") },
	{ id: "delete-all-ink", name: tl("Delete all ink on this note") },
	{ id: "delete-all-pdf-ink", name: tl("Delete all ink on this PDF") },
	{ id: "highlight-pdf-text-selection", name: tl("Highlight selected PDF text") },
	{ id: "copy-selected-ink", name: tl("Lasso: copy selection") },
	{ id: "cut-selected-ink", name: tl("Lasso: cut selection") },
	{ id: "delete-selected-ink", name: tl("Lasso: delete selection") },
	{ id: "paste-ink", name: tl("Lasso: paste") },
	{ id: "attach-ink-to-text", name: tl("Lasso: attach ink to text") },
	{ id: "detach-ink", name: tl("Lasso: detach ink from text") },
	{ id: "lasso-link-to-note", name: tl("Lasso: link to a note") },
	{ id: "pen-only-toggle", name: tl("Toggle pen only mode on / off") },
];

export const GATED_FIXED_COMMANDS: readonly PaletteCommand[] = [
	{ id: "inline-tool-eraser", name: tl("Toggle eraser on / off") },
	{ id: "inline-tool-lasso", name: tl("Toggle lasso on / off") },
	{ id: "inline-tool-space", name: tl("Toggle insert space on / off") },
	{ id: "inline-tool-pan", name: tl("Toggle pan on / off") },
	{ id: "ink-color-cycle", name: tl("Ink color: next") },
	{ id: "pen-color-cycle", name: tl("Pen color: next") },
	{ id: "highlighter-color-cycle", name: tl("Highlighter color: next") },
	{ id: "ink-size-cycle", name: tl("Ink size: next") },
	{ id: "eraser-size-cycle", name: tl("Eraser size: next") },
];

export function gatedGeneratedCommands(): PaletteCommand[] {
	const out: PaletteCommand[] = [];
	for (const step of INK_SIZE_STEPS) out.push({ id: `ink-size-${step.name}`, name: tl("Ink size: {name}", { name: step.name }) });
	for (const name of inkColorNames())
		out.push({ id: `ink-color-${name}`, name: tl("Ink color: {inkColorCommandLabel}", { inkColorCommandLabel: inkColorCommandLabel(name) }) });
	for (const [i, c] of HIGHLIGHTER_COLORS.entries())
		out.push({ id: `highlighter-color-${c.name}`, name: tl("Highlighter color: {inkColorLabel}", { inkColorLabel: inkColorLabel("highlighter", i) }) });
	return out;
}

export function inkColorCommandLabel(name: string): string {
	const pen = PEN_COLORS.findIndex((c) => c.name === name);
	if (pen >= 0) return inkColorLabel("pen", pen);
	const hl = HIGHLIGHTER_COLORS.findIndex((c) => c.name === name);
	return hl >= 0 ? inkColorLabel("highlighter", hl) : name;
}

export function inkColorNames(): string[] {
	return [...new Set([...PEN_COLORS, ...HIGHLIGHTER_COLORS].map((c) => c.name))];
}

export function gatedPresetCommands(): PaletteCommand[] {
	return PRESET_COMMANDS.map((c) => ({ id: c.id, name: c.name }));
}

export function gatedCommands(): PaletteCommand[] {
	return [...GATED_FIXED_COMMANDS, ...gatedGeneratedCommands(), ...gatedPresetCommands()];
}

export function gatedCommandNames(): string[] {
	return gatedCommands().map((c) => c.name);
}

const actions = new Map<string, () => void>();

const retired = new Map<string, () => void>();

function bareId(id: string): string {
	return id.startsWith("handwriting:") ? id.slice("handwriting:".length) : id;
}

export function setGatedCommandAction(id: string, run: () => void): void {
	actions.set(bareId(id), run);
}

export function setRetiredCommandAction(id: string, run: () => void): void {
	retired.set(bareId(id), run);
}

export function runGatedCommand(id: string): boolean {
	const bare = bareId(id);
	const run = actions.get(bare) ?? retired.get(bare);
	if (!run) return false;
	run();
	return true;
}

export function clearGatedCommandActions(): void {
	actions.clear();
	retired.clear();
}

export function clearGatedCommandAction(id: string): void {
	actions.delete(id);
}

export function gatedCommandActionIds(): string[] {
	return [...actions.keys()];
}

export interface GatedCommandPlan {
	readonly toRegister: readonly string[];
	readonly toRemove: readonly string[];
	readonly toMirror: readonly string[];
	readonly toUnmirror: readonly string[];
}

export interface GatedCommandState {
	readonly registered: Iterable<string>;
	readonly mirrored: Iterable<string>;
	readonly want: boolean;
	readonly canRemove: boolean;
	readonly ids?: Iterable<string>;
}

export function planGatedCommands(state: GatedCommandState): GatedCommandPlan {
	const registered = new Set(state.registered);
	const mirrored = new Set(state.mirrored);
	const ids = new Set<string>(state.ids ?? gatedCommands().map((c) => c.id));
	for (const id of registered) ids.add(id);
	for (const id of mirrored) ids.add(id);

	const toRegister: string[] = [];
	const toRemove: string[] = [];
	const toMirror: string[] = [];
	const toUnmirror: string[] = [];
	for (const id of ids) {
		const isRegistered = registered.has(id);
		const isMirrored = mirrored.has(id);
		const wantRegistered = state.want || (!state.canRemove && isRegistered);
		const wantMirrored = !wantRegistered;
		if (wantRegistered && !isRegistered) toRegister.push(id);
		if (!wantRegistered && isRegistered) toRemove.push(id);
		if (wantMirrored && !isMirrored) toMirror.push(id);
		if (!wantMirrored && isMirrored) toUnmirror.push(id);
	}
	return { toRegister, toRemove, toMirror, toUnmirror };
}
