import { drawBlock, leaveNote, note, onScreen, ROW, sampleAt, sizeSeen, STRIP, upright, view, type Box, type Drawn } from "./blockDirections.test.util";
import { blockAt } from "./BlockHits";
import { BlockPenContact } from "./BlockPenContact";

const made = (text: number): Box => ({ width: STRIP + text, height: 3 * ROW, strip: STRIP });
const widened = (text: number, by: number): Box => ({ ...made(text), width: STRIP + text + by, madeWidth: STRIP + text });

const FOR_THE_OTHER = /^(no |)(right|--handwriting-block-end)(: |$)/;

function row(name: string, steps: number, d: Drawn): string {
	const { cssWidth, cssHeight, left, cam, cap, reach } = d.layout();
	return `${name} | ${steps} measures, ${d.styled()} styles | ${d.log.splice(0).filter((w) => !FOR_THE_OTHER.test(w)).join("; ")} | frame ${cssWidth} x ${cssHeight}, strip ${left}, zoom ${cam.zoom}, cap ${cap}, reach ${reach} | at ${d.start()}, ${d.wide()} wide`;
}

export function leftToRightRows(): string[] {
	const rows: string[] = [];
	const draw = (name: string, box: Box, infinite = false): Drawn => {
		leaveNote();
		const d = drawBlock(box, { infinite, strokes: [upright("before", 100)] });
		rows.push(row(name, d.steps, d));
		return d;
	};
	const lay = (margin: number, column: number, own = false, pane = Math.round(column + 2 * margin)): void => void Object.assign(note, { rtl: false, own, margin, column, pane, zoom: 1 });

	for (const margin of [0, 1, 5, 12, 20, 32, 45, 60, 140]) {
		lay(margin, 620.25);
		draw(`${margin} px`, made(620));
	}
	Object.assign(note, { paneLeft: 44, margin: 43.71, column: 1321.16, pane: 1409 });
	draw("beside the sidebar", made(1321));
	note.paneLeft = 0;
	lay(32, 620.25);
	draw("narrower", made(200));
	draw("no strip", { width: 620, height: 3 * ROW });
	for (const margin of [20, 140]) {
		for (const infinite of [false, true]) {
			lay(margin, 620.25);
			draw(`${margin} px, widened, canvas ${infinite}`, widened(620, 50.37), infinite);
			draw(`${margin} px, widened past the pane, canvas ${infinite}`, widened(620, 1240.41), infinite);
		}
	}
	lay(60, 620.25);
	const zoomed = draw("to be zoomed", made(620));
	for (note.zoom of [1.5, 0.6, 1]) rows.push(row(`zoom ${note.zoom}`, zoomed.again(), zoomed));
	const narrowed = draw("to be narrowed", made(620));
	for (const by of [0.5, 60, 100]) {
		lay(60 - by / 2, 620.25 - by);
		rows.push(row(`narrower by ${by}`, narrowed.again(), narrowed));
	}
	lay(140, 620, true);
	draw("own lines", made(620));
	draw("own lines, widened", widened(620, 50.37));
	lay(60, 620, true, 900);
	draw("own lines not in the middle", made(620));
	for (const own of [false, true]) {
		for (const margin of [20, 140]) {
			lay(margin, 620, own);
			const name = `pen, ${margin} px, own lines ${own}`, d = draw(name, made(620));
			const x = onScreen(margin + 300);
			const contact = BlockPenContact.start(blockAt(view, x, 10)!, sampleAt(x, 10, 0), { clientX: x, clientY: 10, pointerType: "pen" }, 1, false)!;
			sizeSeen();
			rows.push(row(`${name}, down`, d.settle(), d));
			const far = margin + 620 + margin - 4;
			for (let i = 1; i <= 12; i++) contact.move([sampleAt(onScreen(margin + 300 + ((far - margin - 300) * i) / 12), 10 + (i % 3), i)]);
			contact.lift();
			sizeSeen();
			rows.push(row(`${name}, lifted`, d.settle(), d));
		}
	}
	lay(140, 109.125, false, 390);
	for (const infinite of [false, true]) draw(`a narrow pane, widened, canvas ${infinite}`, widened(109, 50.37), infinite);
	leaveNote();
	return rows;
}

export function besideRows(left: number, right: number): string[] {
	leaveNote();
	Object.assign(note, { rtl: false, own: true, margin: left, column: 620, pane: left + 620 + right, zoom: 1 });
	const d = drawBlock(made(620), { strokes: [upright("before", 100)] });
	const rows = [row("rest", d.steps, d)];
	const from = left + 300, to = note.pane - 4, x = onScreen(from);
	const contact = BlockPenContact.start(blockAt(view, x, 10)!, sampleAt(x, 10, 0), { clientX: x, clientY: 10, pointerType: "pen" }, 1, false)!;
	sizeSeen();
	rows.push(row("down", d.settle(), d));
	for (let i = 1; i <= 12; i++) contact.move([sampleAt(onScreen(from + ((to - from) * i) / 12), 10 + (i % 3), i)]);
	contact.lift();
	sizeSeen();
	rows.push(row("lifted", d.settle(), d));
	return rows.map((r) => r.replace(/\d+\.\d{3,}/g, (n) => String(Math.round(Number(n) * 100) / 100)));
}

export function besideAsBefore(left: number, right: number): string[] {
	const to = Math.round((644.27 + right) * 100) / 100, at = Math.round((left - 24.28) * 100) / 100;
	const layout = (frame: string): string => `frame ${frame}, strip 24.27, zoom 1, cap ${to}, reach ${to}`;
	return [
		`rest | 2 measures, 2 styles | position: relative; width: 100%; left: -24.27px; width: 644.27px; is is-in-text-column; maxWidth: none; --handwriting-block-start: ${left}px; height: 45px | ${layout("644.27 x 45")} | at ${at}, 644.27 wide`,
		`down | 1 measures, 3 styles | left: -24.27px; width: ${to}px | ${layout("644.27 x 45")} | at ${at}, ${to} wide`,
		`lifted | 1 measures, 4 styles | height: 45px; left: -24.27px; width: 644.27px; left: -24.27px; width: ${to}px; height: 90px | ${layout(`${to} x 90`)} | at ${at}, ${to} wide`,
	];
}

export const LEFT_TO_RIGHT = [
	"0 px | 1 measures, 1 styles | position: relative; width: 100%; height: 45px | frame 620 x 45, strip 0, zoom 0.9623286966252645, cap 644.27, reach 620 | at 0, 620.25 wide",
	"1 px | 2 measures, 2 styles | position: relative; width: 100%; left: -1px; width: calc(100% + 2px); height: 45px | frame 622 x 45, strip 1, zoom 0.9654329827434106, cap 644.27, reach 622 | at 0, 622.25 wide",
	"5 px | 2 measures, 2 styles | position: relative; width: 100%; left: -5px; width: calc(100% + 10px); height: 45px | frame 630 x 45, strip 5, zoom 0.9778501272159946, cap 644.27, reach 630 | at 0, 630.25 wide",
	"12 px | 2 measures, 2 styles | position: relative; width: 100%; left: -12px; width: calc(100% + 24px); height: 45px | frame 644 x 45, strip 12, zoom 0.9995801300430167, cap 644.27, reach 644 | at 0, 644.25 wide",
	"20 px | 3 measures, 3 styles | position: relative; width: 100%; left: -20px; width: calc(100% + 24.270509831248432px); height: 45px; left: -20px; width: calc(100% + 23.541019662496865px) | frame 644.2705098312484 x 45, strip 20, zoom 1, cap 660, reach 660 | at 0, 643.78125 wide",
	"32 px | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 24.270509831248432px); height: 45px; left: -24.259920457831065px; width: calc(100% + 24.259920457831072px); height: 45px | frame 643.9894106265826 x 45, strip 24.259920457831065, zoom 0.9995636938205671, cap 676.28, reach 675.9894106265826 | at 7.734375, 644.5 wide",
	"45 px | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 24.270509831248432px); height: 45px; left: -24.259920457831065px; width: calc(100% + 24.259920457831072px); height: 45px | frame 643.9894106265826 x 45, strip 24.259920457831065, zoom 0.9995636938205671, cap 689.29, reach 688.9894106265826 | at 20.734375, 644.5 wide",
	"60 px | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 24.270509831248432px); height: 45px; left: -24.259920457831065px; width: calc(100% + 24.259920457831072px); height: 45px | frame 643.9894106265826 x 45, strip 24.259920457831065, zoom 0.9995636938205671, cap 704.29, reach 703.9894106265826 | at 35.734375, 644.5 wide",
	"140 px | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 24.270509831248432px); height: 45px; left: -24.259920457831065px; width: calc(100% + 24.259920457831072px); height: 45px | frame 643.9894106265826 x 45, strip 24.259920457831065, zoom 0.9995636938205671, cap 784.33, reach 783.9894106265826 | at 115.734375, 644.5 wide",
	"beside the sidebar | 2 measures, 2 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 24.27050983124832px); height: 45px; height: 45px | frame 1346 x 45, strip 24.270509831248425, zoom 1, cap 1389, reach 1389 | at 19.42875, 1345.421875 wide",
	"narrower | 2 measures, 2 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 24.270509831248432px); height: 45px; height: 45px | frame 644 x 45, strip 24.270509831248425, zoom 1, cap 676, reach 676 | at 7.71875, 644.515625 wide",
	"no strip | 1 measures, 1 styles | position: relative; width: 100%; height: 45px | frame 620 x 45, strip 0, zoom 1, cap 652, reach 652 | at 32, 620.25 wide",
	"20 px, widened, canvas false | 2 measures, 2 styles | position: relative; width: 100%; left: -20px; width: calc(100% + 40px); height: 45px | frame 660 x 45, strip 20, zoom 0.9501317453546385, cap 694.64, reach 660 | at 0, 660.25 wide",
	"20 px, widened past the pane, canvas false | 2 measures, 2 styles | position: relative; width: 100%; left: -8.349302730042835px; width: calc(100% + 28.349302730042723px); height: 45px; left: -8.344745801546651px; width: calc(100% + 28.344745801546537px); height: 45px | frame 647.9954430715038 x 45, strip 8.344745801546651, zoom 0.34382243552225433, cap 1884.68, reach 647.9954430715038 | at 11.640625, 648.59375 wide",
	"20 px, widened, canvas true | 2 measures, 2 styles | position: relative; width: 100%; left: -20px; width: calc(100% + 40px); height: 45px | frame 694.6405098312484 x 45, strip 20, zoom 1, cap Infinity, reach 694.6405098312484 | at 0, 660.25 wide",
	"20 px, widened past the pane, canvas true | 2 measures, 2 styles | position: relative; width: 100%; left: -20px; width: calc(100% + 40px); height: 45px | frame 1884.6805098312484 x 45, strip 20, zoom 1, cap Infinity, reach 1884.6805098312484 | at 0, 660.25 wide",
	"140 px, widened, canvas false | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 74.64050983124844px); height: 45px; left: -24.270509831248425px; width: calc(100% + 74.28101966249687px) | frame 694.6405098312484 x 45, strip 24.270509831248425, zoom 1, cap 784, reach 784 | at 115.71875, 694.515625 wide",
	"140 px, widened past the pane, canvas false | 3 measures, 3 styles | position: relative; width: 100%; left: -9.914796991925867px; width: calc(100% + 149.91479699192575px); height: 45px; left: -9.902862746578801px; width: calc(100% + 148.90286274657865px); height: 45px | frame 768.9880657546529 x 45, strip 9.902862746578801, zoom 0.40802038422072234, cap 1884.68, reach 768.9880657546529 | at 130.09375, 769.140625 wide",
	"140 px, widened, canvas true | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 74.64050983124844px); height: 45px; left: -24.270509831248425px; width: calc(100% + 74.28101966249687px) | frame 694.6405098312484 x 45, strip 24.270509831248425, zoom 1, cap Infinity, reach 784 | at 115.71875, 694.515625 wide",
	"140 px, widened past the pane, canvas true | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 164.27050983124843px); height: 45px; left: -24.259920457831065px; width: calc(100% + 164.25992045783107px); height: 45px | frame 1883.8582120785522 x 45, strip 24.259920457831065, zoom 0.9995636938205671, cap Infinity, reach 1883.8582120785522 | at 115.734375, 784.5 wide",
	"to be zoomed | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 24.270509831248432px); height: 45px; left: -24.259920457831065px; width: calc(100% + 24.259920457831072px); height: 45px | frame 643.9894106265826 x 45, strip 24.259920457831065, zoom 0.9995636938205671, cap 704.29, reach 703.9894106265826 | at 35.734375, 644.5 wide",
	"zoom 1.5 | 1 measures, 4 styles | left: -24.260334989269182px; width: calc(100% + 24.260334989269154px); height: 45px | frame 644.0004145314381 x 45, strip 24.260334989269182, zoom 0.9995807734551112, cap 704.29, reach 704.0004145314381 | at 35.734375, 644.5 wide",
	"zoom 0.6 | 1 measures, 5 styles | left: -24.2603187620283px; width: calc(100% + 24.260318762028305px); height: 45px | frame 643.9999837727592 x 45, strip 24.2603187620283, zoom 0.9995801048560174, cap 704.29, reach 704.0003983041972 | at 35.734375, 644.5 wide",
	"zoom 1 | 1 measures, 6 styles | left: -24.260319397259607px; width: calc(100% + 24.26031939725965px); height: 45px | frame 644.0000006352313 x 45, strip 24.260319397259607, zoom 0.9995801310289866, cap 704.29, reach 704.0000006352313 | at 35.734375, 644.5 wide",
	"to be narrowed | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 24.270509831248432px); height: 45px; left: -24.259920457831065px; width: calc(100% + 24.259920457831072px); height: 45px | frame 643.9894106265826 x 45, strip 24.259920457831065, zoom 0.9995636938205671, cap 704.29, reach 703.9894106265826 | at 35.734375, 644.5 wide",
	"narrower by 0.5 | 1 measures, 4 styles | left: -24.260334989269182px; width: calc(100% + 24.260334989269154px); height: 45px | frame 644.0004145314381 x 45, strip 24.260334989269182, zoom 0.9995807734551112, cap 703.29, reach 703.0004145314381 | at 35.484375, 644 wide",
	"narrower by 60 | 3 measures, 7 styles | left: -21.911559746101037px; width: calc(100% + 21.911559746101034px); height: 45px; left: -21.92521289604976px; width: calc(100% + 21.925212896049743px); height: 45px | frame 582.0136531499487 x 45, strip 21.92521289604976, zoom 0.9033684520224177, cap 676.37, reach 611.0136531499487 | at 8.0625, 582.171875 wide",
	"narrower by 100 | 3 measures, 10 styles | left: -9.98771289604976px; width: calc(100% + 18.987712896049743px); height: 45px; left: -9.98771289604976px; width: calc(100% + 19.987712896049743px); height: 45px | frame 540 x 45, strip 9.98771289604976, zoom 0.8381572518994239, cap 644.27, reach 540 | at 0, 540.234375 wide",
	"own lines | 2 measures, 2 styles | position: relative; width: 100%; left: -24.270509831248425px; width: 644.2705098312484px; is is-in-text-column; maxWidth: none; --handwriting-block-start: calc(50% - 310px); height: 45px | frame 644.2705098312484 x 45, strip 24.270509831248425, zoom 1, cap 784.27, reach 784.2705098312484 | at 115.71875, 644.265625 wide",
	"own lines, widened | 2 measures, 2 styles | position: relative; width: 100%; left: -24.270509831248425px; width: 694.6405098312484px; is is-in-text-column; maxWidth: none; --handwriting-block-start: calc(50% - 310px); height: 45px | frame 694.6405098312484 x 45, strip 24.270509831248425, zoom 1, cap 784.27, reach 784.2705098312484 | at 115.71875, 694.625 wide",
	"own lines not in the middle | 2 measures, 2 styles | position: relative; width: 100%; left: -24.270509831248425px; width: 644.2705098312484px; is is-in-text-column; maxWidth: none; --handwriting-block-start: 60px; height: 45px | frame 644.2705098312484 x 45, strip 24.270509831248425, zoom 1, cap 864.27, reach 864.2705098312484 | at 35.71875, 644.265625 wide",
	"pen, 20 px, own lines false | 3 measures, 3 styles | position: relative; width: 100%; left: -20px; width: calc(100% + 24.270509831248432px); height: 45px; left: -20px; width: calc(100% + 24.259920457831072px); height: 45px | frame 643.9894106265826 x 45, strip 20, zoom 0.9995636938205671, cap 660.28, reach 660 | at 0, 644.25 wide",
	"pen, 20 px, own lines false, down | 1 measures, 4 styles | left: -20px; width: calc(100% + 40.27050983124843px) | frame 643.9894106265826 x 45, strip 20, zoom 0.9995636938205671, cap 660.28, reach 660 | at 0, 660.265625 wide",
	"pen, 20 px, own lines false, lifted | 1 measures, 5 styles | height: 45px; left: -20px; width: calc(100% + 24.259920457831072px); left: -20px; width: calc(100% + 40.26242558709248px); height: 90px | frame 659.991915755844 x 90, strip 20, zoom 0.9995636938205671, cap 660.28, reach 660 | at 0, 660.25 wide",
	"pen, 140 px, own lines false | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 24.270509831248432px); height: 45px; left: -24.259920457831065px; width: calc(100% + 24.259920457831072px); height: 45px | frame 643.9894106265826 x 45, strip 24.259920457831065, zoom 0.9995636938205671, cap 784.33, reach 783.9894106265826 | at 115.734375, 644.25 wide",
	"pen, 140 px, own lines false, down | 1 measures, 4 styles | left: -24.259920457831065px; width: calc(100% + 164.25992045783107px) | frame 643.9894106265826 x 45, strip 24.259920457831065, zoom 0.9995636938205671, cap 784.33, reach 783.9894106265826 | at 115.734375, 784.25 wide",
	"pen, 140 px, own lines false, lifted | 1 measures, 6 styles | height: 45px; left: -24.259920457831065px; width: calc(100% + 24.259920457831072px); left: -24.259920457831065px; width: calc(100% + 164.25830180553385px); height: 90px | frame 783.9877919742854 x 90, strip 24.259920457831065, zoom 0.9995636938205671, cap 784.33, reach 783.9894106265826 | at 115.734375, 784.25 wide",
	"pen, 20 px, own lines true | 2 measures, 2 styles | position: relative; width: 100%; left: -20px; width: 644.2705098312484px; is is-in-text-column; maxWidth: none; --handwriting-block-start: calc(50% - 310px); height: 45px | frame 644.2705098312484 x 45, strip 20, zoom 1, cap 660, reach 660 | at 0, 644.265625 wide",
	"pen, 20 px, own lines true, down | 1 measures, 3 styles | left: -20px; width: 660px | frame 644.2705098312484 x 45, strip 20, zoom 1, cap 660, reach 660 | at 0, 660 wide",
	"pen, 20 px, own lines true, lifted | 1 measures, 4 styles | height: 45px; left: -20px; width: 644.2705098312484px; left: -20px; width: 660px; height: 90px | frame 660 x 90, strip 20, zoom 1, cap 660, reach 660 | at 0, 660 wide",
	"pen, 140 px, own lines true | 2 measures, 2 styles | position: relative; width: 100%; left: -24.270509831248425px; width: 644.2705098312484px; is is-in-text-column; maxWidth: none; --handwriting-block-start: calc(50% - 310px); height: 45px | frame 644.2705098312484 x 45, strip 24.270509831248425, zoom 1, cap 784.27, reach 784.2705098312484 | at 115.71875, 644.265625 wide",
	"pen, 140 px, own lines true, down | 1 measures, 3 styles | left: -24.270509831248425px; width: 784.2705098312484px | frame 644.2705098312484 x 45, strip 24.270509831248425, zoom 1, cap 784.27, reach 784.2705098312484 | at 115.71875, 784.265625 wide",
	"pen, 140 px, own lines true, lifted | 1 measures, 4 styles | height: 45px; left: -24.270509831248425px; width: 644.2705098312484px; left: -24.270509831248425px; width: 784.27px; height: 90px | frame 784.27 x 90, strip 24.270509831248425, zoom 1, cap 784.27, reach 784.2705098312484 | at 115.71875, 784.265625 wide",
	"a narrow pane, widened, canvas false | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 74.64050983124844px); height: 45px; left: -24.12789056375919px; width: calc(100% + 74.20190450687863px); height: 45px | frame 182.5613946756302 x 45, strip 24.12789056375919, zoom 0.9941237630160694, cap 275.47, reach 273.85738073251076 | at 115.859375, 183.3125 wide",
	"a narrow pane, widened, canvas true | 3 measures, 3 styles | position: relative; width: 100%; left: -24.270509831248425px; width: calc(100% + 74.64050983124844px); height: 45px; left: -24.12789056375919px; width: calc(100% + 74.20190450687863px); height: 45px | frame 182.5613946756302 x 45, strip 24.12789056375919, zoom 0.9941237630160694, cap Infinity, reach 273.85738073251076 | at 115.859375, 183.3125 wide",
];
