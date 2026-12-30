import "./landsFromTheLiftPage";
import * as Ink from "../../src/inline/InkOverlay";
import { applyImageChange } from "../../src/images/NoteImageStore";
import type { Leg, Under } from "./landsFromTheLiftPage";
import type { Look } from "./zoomTextOutPage";

export type Stood = { picture: number; lines: Record<number, number> };
export type LegWith = Leg & { stood: { last: Stood; lift: Stood; half: Stood; rest: Stood } };

const PATH = "notes/old note.md", room = (window as any).room as Record<string, (...a: any[]) => any>;
const O = (): any => Ink.overlayForPath(PATH), frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>(r => requestAnimationFrame(() => r())); };
const picture = (): number => document.querySelector(".handwriting-note-image")?.getBoundingClientRect().top ?? NaN;

const look = room.look!;
let read: Stood[] = [];
Object.assign(room, {
	look: (): Look => { const l = look() as Look; read.push({ picture: picture(), lines: l.lines }); return l; },
	putPicture: async (x: number, y: number, width: number, height: number): Promise<number> => {
		if (!applyImageChange(Ink.inlineInk.record(PATH), { before: [], after: [{ id: "loose", x, y, width, height, z: 0 }] })) throw new Error("the picture was refused");
		O().updateExtent(true); O().scheduleRepaint(); await frames(30);
		return picture();
	},
	legWith: async (k: number, u: Under): Promise<LegWith> => {
		read = [];
		const l = await room.leg!(k, u) as Leg;
		if (read.length !== 41) throw new Error(`${read.length} readings`);
		return { ...l, stood: { last: read[1]!, lift: read[2]!, half: read[39]!, rest: read[40]! } };
	},
	stoodNow: (): Stood => { read = []; room.look!(); return read[0]!; },
});
