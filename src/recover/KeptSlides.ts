import { parseMarkdownPage } from "../model/MarkdownPage";
import type { PageData } from "../model/PageData";
import { pageOfSlide, sectionHash, slideOfPage, splitSlideSections } from "../slides/SlidesSections";

export interface SlideNote {
	path: string;
	read(): Promise<string>;
}

export interface KeptDeck {
	body: string;
	page: PageData;
	from: string | null;
}

const HEAD = "---\nhandwriting-page-id: x\n---\n";

export async function deckForKeptSlides(page: PageData, notes: Iterable<SlideNote>): Promise<KeptDeck> {
	const table = new Map((page.slides ?? []).map((slide) => [slide.index, slide.hash]));
	const known = new Set(table.values());
	const inked = [...new Set(page.strokes.map((s) => slideOfPage(s.page)))];
	const texts = new Map<string, string>();
	if (known.size > 0) {
		for (const note of notes) {
			const text = await note.read().catch(() => null);
			if (text === null) continue;
			const body = parseMarkdownPage(text).rawBody.replace(/\r\n/g, "\n");
			const sections = splitSlideSections(HEAD + body);
			const hashes = sections.map(sectionHash);
			hashes.forEach((hash, i) => {
				if (known.has(hash) && !texts.has(hash)) texts.set(hash, sections[i]!);
			});
			if (hashes.length < table.size || !hashes.every((hash) => known.has(hash))) continue;
			const to = placesIn(hashes, table, inked);
			if (to !== null) return { body, page: placed(page, hashes, to), from: note.path };
		}
	}
	const last = [...table.keys(), ...inked].reduce((a, b) => Math.max(a, b), 0);
	const found = Array.from({ length: last + 1 }, (_, slot) => texts.get(table.get(slot) ?? "") ?? "");
	let body = bodyOf(found);
	let hashes = splitSlideSections(HEAD + body).map(sectionHash);
	if (hashes.length !== found.length || !found.every((text, i) => hashes[i] === sectionHash(text))) {
		body = bodyOf(found.map(() => ""));
		hashes = splitSlideSections(HEAD + body).map(sectionHash);
	}
	return { body, page: placed(page, hashes, new Map()), from: null };
}

function placesIn(hashes: readonly string[], table: ReadonlyMap<number, string>, inked: readonly number[]): Map<number, number> | null {
	const to = new Map<number, number>();
	for (const slot of inked) {
		const hash = table.get(slot);
		if (hash === undefined) return null;
		const at = hashes[slot] === hash ? slot : hashes.indexOf(hash);
		if (at < 0 || (at !== slot && hashes.lastIndexOf(hash) !== at) || [...to.values()].includes(at)) return null;
		to.set(slot, at);
	}
	return to;
}

function bodyOf(texts: readonly string[]): string {
	return `${texts.map((text, i) => text.replace(/^\n+|\s+$/g, "") || `<!-- ${i + 1} -->`).join("\n\n---\n\n")}\n`;
}

function placed(page: PageData, hashes: readonly string[], to: ReadonlyMap<number, number>): PageData {
	return {
		...page,
		slides: hashes.map((hash, index) => ({ index, hash })),
		strokes: page.strokes.map((s) => ({ ...s, page: pageOfSlide(to.get(slideOfPage(s.page)) ?? slideOfPage(s.page)) })),
	};
}
