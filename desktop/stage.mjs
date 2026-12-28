import { execSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	realpathSync,
	unlinkSync,
} from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
if (process.platform !== "win32" || process.arch !== "x64" || !process.version.startsWith("v24."))
	throw Error("Use Windows x64 Node 24");
const dir = resolve("desktop/dist/runtime");
mkdirSync(dir, { recursive: true });
const copy = (from, to = from) =>
	cpSync(from, resolve(dir, to), { recursive: true, dereference: true });
const packages = ["apps/server", "packages/protocol", "packages/agent", "apps/web"];
for (const path of [
	"package.json",
	"package-lock.json",
	...packages.map((p) => `${p}/package.json`),
])
	copy(path);
execSync(
	"npm.cmd ci --omit=dev --workspace @cline-remote/server --workspace cline-remote-agent --workspace @cline-remote/protocol --include-workspace-root=false --no-audit --no-fund",
	{ cwd: dir, stdio: "inherit" },
);
for (const p of packages) copy(`${p}/dist`);
for (const [name, p] of [
	["@cline-remote/protocol", "packages/protocol"],
	["@cline-remote/server", "apps/server"],
	["cline-remote-agent", "packages/agent"],
]) {
	const link = resolve(dir, "node_modules", name);
	if (lstatSync(link).isSymbolicLink() && realpathSync(link) === resolve(dir, p)) {
		unlinkSync(link);
		cpSync(resolve(dir, p), link, { recursive: true });
	}
}
copy("desktop/worker.mjs", "worker.mjs");
copyFileSync(process.execPath, resolve(dir, "node.exe"));
const license = resolve(process.execPath, "../LICENSE");
if (!existsSync(license))
	execSync(
		`curl.exe -fsSL https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE -o desktop/dist/runtime/Node-LICENSE.txt`,
	);
else copy(license, "Node-LICENSE.txt");
for (const p of ["node_modules/@cline/core/dist/hub/daemon/entry.js", "apps/web/dist/index.html"])
	realpathSync(resolve(dir, p));
