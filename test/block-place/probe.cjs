const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const esbuild = require("esbuild");
const base = path.resolve(__dirname, "../..");
const read = p => fs.readFileSync(p, "utf8");
const text=[
  "At first light the ferry nosed away from the wooden landing. A heron stood in the shallows, still enough to leave a second heron in the water. We spread the map over the rail and traced our route around the small island, past the white tower and into the sheltered cove.",
  "On the far bank a narrow path curved along the ridge. We followed it through the pines until the trees opened onto a field of wild thyme. From there we could see the whole crossing, a pale line on the water that slowly faded as we watched."
].join("\n\n");
const W = 704, N = 396;

module.exports = async function probe(out) {
	if (!path.isAbsolute(out) || !path.relative(base, out).startsWith("..") && !path.isAbsolute(path.relative(base, out))) {
		throw Error("Provide a fresh absolute output path outside the checkout");
	}
	fs.mkdirSync(out);
	const write = (n, o) => fs.writeFileSync(path.join(out, n), JSON.stringify(o, null, 2) + "\n", { flag: "wx" });
	const bundle = await esbuild.build({
		absWorkingDir: base, entryPoints: ["test/block-place/resize.ts"], write: false, bundle: true,
		metafile: true, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: path.join(base, "test/blocks/blockEmbedMountObsidian.ts") },
	});
	write("inputs.json", bundle.metafile.inputs);
	const errors = [];
	const rows = [];
	const checks = [];
	const check = (id, step, actual, expected) => checks.push({ id, step, actual, expected });
	const context = await chromium.launchPersistentContext(path.join(out, "profile"), {
		headless: true, viewport: { width: 850, height: 820 }, deviceScaleFactor: 1,
		offline: true, serviceWorkers: "block",
		args: ["--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-first-run"],
	});
	try {
		await context.route("**/*", route => { errors.push(route.request().url()); return route.abort(); });
		const nextPage = async () => {
			const p = await context.newPage();
			p.on("pageerror", e => errors.push(e.stack ?? String(e)));
			p.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
			await p.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body class="theme-light"><main class="markdown-source-view is-live-preview" id="pane"></main></body></html>');
			await p.addStyleTag({ content: read(path.join(base, "styles.css")) });
			await p.addStyleTag({ content: "body{margin:0;background:white;color:#202b36}#pane{margin:26px auto;height:520px;position:relative}.cm-editor.cm-focused{outline:none}" });
			await p.addScriptTag({ content: bundle.outputFiles[0].text });
			return p;
		};
		const run = (p, action, ...args) => p.evaluate(([a, params]) => window.proof[a](...params), [action, args]);
		const plain = {};
		for (const width of [W, N]) {
			const p = await nextPage();
			plain[width] = await run(p, "mount", text, width);
			await run(p, "close");
			await p.close();
		}
		write("plain.json", plain);
		for (const phase of ["fresh", "scroll", "narrow", "wide", "reopen"]) {
			for (const edge of ["above", "below"]) {
				let p = await nextPage();
				await run(p, "mount", text, W);
				const initial = await run(p, "insert");
				let g = initial.ink;
				if (phase === "fresh") {
					check("3a", edge, initial.fresh.docHeight, initial.fresh.span);
					check("4a", edge, g.text, text);
				}
				if (phase === "scroll") {
					g = await run(p, "scroll");
					if (g.scroll <= 0) throw Error("The editor did not scroll");
				}
				if (phase === "narrow" || phase === "wide") {
					const narrow = await run(p, "resize", N);
					g = phase === "wide" ? await run(p, "resize", W) : narrow;
					const prior = phase === "wide" ? narrow.height : initial.ink.height;
					if (phase === "wide" ? g.height <= prior : g.height >= prior) throw Error("Expected a real height change");
					check("3b", phase + " " + edge, g.docHeight, g.span);
				}
				if (phase === "reopen") {
					await run(p, "close");
					await p.close();
					p = await nextPage();
					g = await run(p, "mount", initial.ink.text, W, initial.files);
					if (edge === "above") write("cold.json", initial);
				}
				const step = phase + " " + edge;
				if (phase !== "reopen" && (g.count !== 1 || g.height < 1)) throw Error("No mounted block at " + step);
				const gap = g.distance - plain[g.width].distance;
				const single = { count: g.count, gap };
				const expected = { count: 1, gap: g.height };
				const point = g[edge];
				await p.mouse.click(point.x, point.y);
				const click = await run(p, "read");
				if (!click.trusted) throw Error("Missing trusted click at " + step);
				await p.keyboard.type("X");
				const typed = await run(p, "read");
				const target = edge === "above" ? g.text.indexOf("\n") : g.text.lastIndexOf("\n") + 1;
				const desired = g.text.slice(0, target) + "X" + g.text.slice(target);
				const actual = { caret: click.head, text: typed.text };
				const wanted = { caret: target, text: desired };
				if (phase === "fresh") {
					check("4b", step, single, expected);
					check(edge === "above" ? "4c" : "4d", step, actual, wanted);
				} else {
					check("4f", step + " bytes", g.text, text);
					check("4f", step + " gap", single, expected);
					check("4f", step + " typing", actual, wanted);
				}
				rows.push({ step, before: initial.fresh, ink: initial.ink, g, gap, click, target, typed });
				await run(p, "close");
				await p.close();
			}
		}
		for (const [start, end] of [[W, N], [N, W]]) {
			for (const edge of ["above", "below"]) {
				for (const resized of [false, true]) {
					const p = await nextPage();
					await run(p, "mount", text, start, null, true);
					const before = await run(p, "point");
					const g = resized ? await run(p, "resize", end) : before;
					if (g.count !== 1 || !g.height || g.text !== text || (resized && before.height === g.height)) {
						throw Error("Invalid point widget control");
					}
					const step = "point " + edge + " " + start + (resized ? " to " + end : "");
					check(resized ? "3b-point" : "3a-point", step, g.docHeight, g.span);
					await p.mouse.click(g[edge].x, g[edge].y);
					const click = await run(p, "read");
					if (!click.trusted) throw Error("Missing trusted click at " + step);
					await p.keyboard.type("X");
					const typed = await run(p, "read");
					const target = edge === "above" ? text.indexOf("\n") : text.lastIndexOf("\n") + 1;
					check(resized ? "4f-point" : edge === "above" ? "4c-point" : "4d-point", step,
						{ caret: click.head, text: typed.text },
						{ caret: target, text: text.slice(0, target) + "X" + text.slice(target) });
					rows.push({ step, before, g, click, target, typed });
					await run(p, "close");
					await p.close();
				}
			}
		}
		for (const print of [false, true]) {
			const p = await nextPage();
			const control = await run(p, "surface", print, true);
			if (!control.count) throw Error("No ordinary ink in " + (print ? "print" : "Reading view"));
			const placed = await run(p, "surface", print, false);
			rows.push({ print, control, placed });
			check(print ? "4h" : "4g", print ? "print" : "Reading view", placed,
				{ count: 1, gap: placed.height, height: placed.height, drawn: placed.height, between: true });
			await p.close();
		}
		if (errors.length) throw Error(errors.join("\n"));
		return checks;
	} finally {
		await context.close();
		write("result.json", { errors, rows, checks });
	}
};
