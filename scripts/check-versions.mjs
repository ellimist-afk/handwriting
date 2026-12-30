import { readFileSync } from "node:fs";

const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const manifest = read("manifest.json");
const pkg = read("package.json");
const lock = read("package-lock.json");
const versions = read("versions.json");

const problems = [];
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

if (typeof manifest.version !== "string" || !SEMVER.test(manifest.version)) {
	problems.push(`manifest.json version is not a version: ${JSON.stringify(manifest.version)}`);
}
if (typeof manifest.minAppVersion !== "string" || !SEMVER.test(manifest.minAppVersion)) {
	problems.push(
		`manifest.json minAppVersion is not a version: ${JSON.stringify(manifest.minAppVersion)}`
	);
}

if (manifest.version !== pkg.version) {
	problems.push(`manifest.json says ${manifest.version}, package.json says ${pkg.version}`);
}

if (lock.version !== pkg.version) {
	problems.push(`package-lock.json says ${lock.version}, package.json says ${pkg.version}`);
}
const lockRoot = lock.packages?.[""]?.version;
if (lockRoot !== pkg.version) {
	problems.push(
		`package-lock.json root package says ${lockRoot}, package.json says ${pkg.version}`
	);
}

const mapped = versions[manifest.version];
if (mapped === undefined) {
	problems.push(`versions.json has no entry for ${manifest.version}`);
} else if (mapped !== manifest.minAppVersion) {
	problems.push(
		`versions.json maps ${manifest.version} to Obsidian ${mapped}, ` +
			`but manifest.json's minAppVersion is ${manifest.minAppVersion}`
	);
}

for (const [release, minApp] of Object.entries(versions)) {
	if (!SEMVER.test(release)) problems.push(`versions.json has a bad release key: ${release}`);
	if (typeof minApp !== "string" || !SEMVER.test(minApp)) {
		problems.push(`versions.json maps ${release} to a bad minAppVersion: ${JSON.stringify(minApp)}`);
	}
}

if (process.env.GITHUB_REF_TYPE === "tag" && process.env.GITHUB_REF_NAME) {
	const tag = process.env.GITHUB_REF_NAME.replace(/^v/, "");
	if (tag !== manifest.version && !tag.startsWith(`${manifest.version}-`)) {
		problems.push(
			`the build is tagged ${process.env.GITHUB_REF_NAME}, but manifest.json says ${manifest.version}`
		);
	}
}

const release = readFileSync("scripts/release.mjs", "utf8");
for (const banned of ["EXPECT_VERSION", "EXPECT_MIN_APP"]) {
	if (release.includes(banned)) {
		problems.push(
			`scripts/release.mjs mentions ${banned}: the packager must read the version from manifest.json, not hold its own copy`
		);
	}
}

if (problems.length > 0) {
	for (const p of problems) console.error(`version mismatch: ${p}`);
	process.exit(1);
}

console.log(`versions agree: ${manifest.version} (Obsidian ${manifest.minAppVersion})`);
