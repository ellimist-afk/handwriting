import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalBuildInputDigest } from "./build-provenance.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = ["main.js", "manifest.json", "styles.css"];

const REQUIRED_CSS = [
	[".cm-scroller.handwriting-touch-guard *", "RC3 nested-scroll-container guard (backlinks dead band)"],
	[".cm-scroller.handwriting-hscroll::-webkit-scrollbar", "v0.13.0 horizontal bearings"],
	[".cm-scroller.handwriting-hscroll-axis", "v0.13.8 horizontal axis patch (moved off inline styles)"],
	[".embedded-backlinks", "v0.13.0 backlinks border removal on Handwriting pages"],
	['.metadata-property[data-property-key="handwriting-page-id"]', "page-id property hidden from Properties UI"],
	["body.handwriting-active-page .status-bar", "status bar hidden on inked notes when that setting is on"],
	[".handwriting-corner-bottom-left", "toolbar corner placement (settings)"],
];

const problems = [];
function require_(ok, message) {
	if (!ok) problems.push(message);
	return ok;
}
function git(args, cwd) {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}
function blobAt(commit, relPath, cwd) {
	return execFileSync("git", ["show", `${commit}:${relPath}`], {
		cwd,
		encoding: "buffer",
		maxBuffer: 64 * 1024 * 1024,
	});
}
function normalizeEol(buf) {
	return Buffer.from(buf.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
}
function sha256(file) {
	return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
function readJson(file) {
	return JSON.parse(fs.readFileSync(file, "utf8"));
}

let root;
try {
	root = path.resolve(git(["rev-parse", "--show-toplevel"], SCRIPT_DIR));
} catch {
	console.error("FATAL: scripts/release.mjs is not inside a git worktree.");
	process.exit(1);
}
const expectedRoot = path.resolve(SCRIPT_DIR, "..");
if (root !== expectedRoot) {
	console.error(
		`FATAL: worktree root ${root} is not this script's parent ${expectedRoot}.\n` +
			"Refusing to package assets that may come from a different checkout."
	);
	process.exit(1);
}

const commit = git(["rev-parse", "HEAD"], root);
const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], root);

const dirty = git(["status", "--porcelain"], root);
require_(
	dirty === "",
	`the worktree has uncommitted changes, so the package would not correspond to ${commit.slice(0, 12)}:\n` +
		dirty.split("\n").map((l) => `      ${l}`).join("\n")
);

const manifestBytes = normalizeEol(blobAt(commit, "manifest.json", root));
const stylesBytes = normalizeEol(blobAt(commit, "styles.css", root));
const manifest = JSON.parse(manifestBytes.toString("utf8"));
const pkg = JSON.parse(blobAt(commit, "package.json", root).toString("utf8"));
const versions = JSON.parse(blobAt(commit, "versions.json", root).toString("utf8"));

const version = manifest.version;
const minApp = manifest.minAppVersion;
require_(
	typeof version === "string" && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version),
	`manifest.json version is not a version: ${JSON.stringify(version)}`
);
require_(
	typeof minApp === "string" && /^\d+\.\d+\.\d+$/.test(minApp),
	`manifest.json minAppVersion is not a version: ${JSON.stringify(minApp)}`
);
require_(
	pkg.version === version,
	`package.json version is "${pkg.version}", manifest.json says "${version}"`
);
require_(
	versions[version] === minApp,
	`versions.json maps ${version} to "${versions[version]}", manifest.json's minAppVersion is "${minApp}"`
);

if (process.env.GITHUB_REF_TYPE === "tag" && process.env.GITHUB_REF_NAME) {
	const tag = process.env.GITHUB_REF_NAME.replace(/^v/, "");
	require_(
		tag === version || tag.startsWith(`${version}-`),
		`this build is tagged ${process.env.GITHUB_REF_NAME}, but the commit packages ${version}`
	);
}

const css = stylesBytes.toString("utf8");
for (const [fragment, why] of REQUIRED_CSS) {
	require_(css.includes(fragment), `styles.css is missing "${fragment}" (${why})`);
}

if (problems.length > 0) {
	console.error("RELEASE ABORTED. Nothing was built or written.\n");
	for (const p of problems) console.error(`  ✗ ${p}`);
	console.error(`\n  worktree: ${root}\n  commit:   ${commit}\n`);
	process.exit(1);
}

const out = path.join(root, "release");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const builtMarker = Date.now();
const staleBundle = path.join(root, "main.js");
fs.rmSync(staleBundle, { force: true });

console.log(`building ${version} from ${commit.slice(0, 12)} (${branch})…`);
execFileSync("node", ["esbuild.config.mjs", "production"], { cwd: root, stdio: "inherit" });

if (!fs.existsSync(staleBundle) || fs.statSync(staleBundle).mtimeMs < builtMarker) {
	console.error("FATAL: esbuild did not produce a fresh main.js. Nothing packaged.");
	process.exit(1);
}

const bundleText = fs.readFileSync(staleBundle, "utf8");
for (const marker of [
	'sourceCommit:"unverified"',
	'dirtyStatus:"unverified"',
	"verified:!1",
]) {
	if (!bundleText.includes(marker)) {
		console.error(`FATAL: main.js embeds checkout-specific provenance; missing ${marker}.`);
		process.exit(1);
	}
}
const expectedInputDigest = canonicalBuildInputDigest(root);
if (!bundleText.includes(`sourceTree:"${expectedInputDigest}"`)) {
	console.error("FATAL: main.js is missing its canonical build-input identity.");
	process.exit(1);
}

const payload = {
	"main.js": normalizeEol(fs.readFileSync(staleBundle)),
	"manifest.json": manifestBytes,
	"styles.css": stylesBytes,
};
const receipt = [];
for (const name of ASSETS) {
	const to = path.join(out, name);
	fs.writeFileSync(to, payload[name]);
	receipt.push({ name, sha256: sha256(to), bytes: fs.statSync(to).size });
}

const text = [
	"Handwriting release receipt",
	"=====================",
	`plugin id     : ${manifest.id}`,
	`version       : ${manifest.version}`,
	`minAppVersion : ${manifest.minAppVersion}`,
	`commit        : ${commit}`,
	`branch        : ${branch}`,
	`worktree      : ${root}`,
	`built at      : ${new Date().toISOString()}`,
	"",
	"All three assets come from the single worktree and single commit above.",
	"main.js was rebuilt from that worktree's src/ in this run; manifest.json",
	"and styles.css are the commit's own blobs, not the checkout's copies.",
	"Line endings are normalized to LF, so these hashes identify the release",
	"rather than the machine that produced it.",
	"",
	"Preconditions checked and passed: clean worktree; manifest/package",
	"version; versions.json mapping; minAppVersion; all required v0.13.x",
	"stylesheet rules present; bundle freshly built in this run.",
	"",
	"SHA-256",
	"-------",
	...receipt.map((r) => `${r.sha256}  ${r.name}  (${r.bytes} bytes)`),
	"",
	"Install/update: copy ALL THREE files together into",
	"<vault>/.obsidian/plugins/handwriting/ and reload Obsidian.",
	"",
].join("\n");

fs.writeFileSync(path.join(out, "RECEIPT.txt"), text, "utf8");

console.log(`\n${text}`);
console.log(`packaged -> ${out}`);
