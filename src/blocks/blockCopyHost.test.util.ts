import { Text } from "@codemirror/state";
import { TFile } from "obsidian";
import { readSvgCopyMarker } from "../ink/SvgExport";
import { parsePage } from "../model/PageData";
import { blockEmbedsIn, blockHeldAway, type BlockEmbedHost } from "./BlockEmbedExtension";
import { blockEmbedHost } from "./BlockSvgWiring";
import { rig, type Rig } from "./blockDuplicateMoveRig.test.util";

export function hostOn(paths: string[], unload: (() => void)[]): { r: Rig; host: BlockEmbedHost } {
	const r = rig(paths);
	const file = (p: string) => (r.texts.has(p) ? Object.assign(new TFile(), { path: p, name: p, basename: p.slice(0, -3), extension: "md" }) : null);
	r.plugin.app.vault.getAbstractFileByPath = file;
	r.plugin.app.vault.getFileByPath = file;
	r.plugin.register = (run: () => void) => void unload.push(run);
	return { r, host: blockEmbedHost(r.plugin) };
}

export function draws(r: Rig, host: BlockEmbedHost, notePath: string): string[] {
	const doc = Text.of(r.texts.get(notePath)!.split("\n"));
	return blockEmbedsIn(
		doc,
		[{ from: 0, to: doc.length }],
		notePath,
		(link) => (r.fake.files.has(link) ? link : null),
		(path) => readSvgCopyMarker(r.fake.files.get(path) ?? ""),
		(pageId) => {
			const t = r.fake.files.get(`.handwriting/${pageId}.json`);
			return t === undefined ? null : parsePage(t, pageId).data;
		},
		[],
		undefined,
		undefined,
		undefined,
		undefined,
		(pageId) => blockHeldAway(pageId, notePath, host.noteFor, host.owners)
	).map((b) => b.pageId);
}
