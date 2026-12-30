import { readFileSync } from "node:fs";
import type { Plugin } from "esbuild";

declare const process: { env: Record<string, string | undefined> };

const PEN = "InkOverlayPenPath.ts", HITS = "BlockHits.ts";
const BREAKS: Record<string, [file: string, ...places: string[]]> = {
	"held-samples-lost": [PEN, "if (held.samples.length > 0) o.penRaw(held.samples, ev);", "if (held.samples.length > 1) o.penRaw(held.samples.slice(-1), ev);"],
	"eraser-presses": [PEN, 'const lockHit = button && penContactIntent(ev.buttons, ev.button, tipMode()) === "erase" ? null : button;', "const lockHit = button;"],
	"ring-stays": [PEN, 'if (contact.kind === "erase") this.hideEraserCursor();', ""],
	"starts-late": [PEN, "penStart.call(o, held.sample, held.down, false)", "penStart.call(o, held.samples.at(-1) ?? held.sample, held.down, false)"],
	"live-place": [HITS, "return landedOn(hit)?.rect ?? hit.wrap.getBoundingClientRect();", "return hit.wrap.getBoundingClientRect();"],
	"bin-has-no-block": [HITS, "this.block = [...(listed.get(views.get(hit)!) ?? [])].find((b) => b.wrap === hit.wrap && b.pen) ?? hit;", "this.block = hit;"],
	"mouse-by-average": [HITS, "return stillTap(ev.clientX - this.down.clientX, ev.clientY - this.down.clientY, 0) &&", "return"],
	"capture-is-lift": [PEN, 'lost = ev?.type === "lostpointercapture";', "lost = false;"],
	"not-counted": [HITS, "beginBlockContact(hit.pageId);", "this.counted = false;"],
	"never-ended": [PEN, "contact.cancel();", ""],
	"goes-on-never-ended": [HITS, "landed = null; this.cancel(); }", "landed = null; }"],
	"try-edge": [HITS, "const own = hit.wrap.clientWidth;", "const own = landedOn(hit)?.own ?? hit.wrap.clientWidth;", "private counted = true;", "private counted = true; readonly own: number;", "beginBlockContact(hit.pageId);", "beginBlockContact(hit.pageId); this.own = hit.wrap.clientWidth;"],
};

export function readerBreak(): Plugin[] {
	const name = process.env.READER_BREAK;
	if (!name) return [];
	const found = BREAKS[name];
	if (!found) throw new Error(`no break named ${name}`);
	const [file, ...places] = found;
	return [{
		name: "reader-break",
		setup(build) {
			let hits = 0;
			build.onLoad({ filter: new RegExp(`[\\\\/]src[\\\\/].*[\\\\/]${file.replace(".", "\\.")}$`) }, ({ path }) => {
				let contents = readFileSync(path, "utf8");
				for (let i = 0; i < places.length; i += 2) {
					const old = places[i]!;
					hits = contents.split(old).length - 1;
					if (hits !== 1) throw new Error(`${name}: ${hits} places, not 1`);
					contents = contents.replace(old, () => places[i + 1]!);
				}
				return { contents, loader: "ts" };
			});
			build.onEnd(() => { if (hits !== 1) throw new Error(`${name}: not put in`); console.log(`READER BREAK ${name} is in`); });
		},
	}];
}
