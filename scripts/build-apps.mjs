// Builds each MCP App UI (src/apps/<name>/index.html) into a single-file HTML
// bundle under src/apps/dist/<name>/index.html, which src/index.ts imports as
// a raw string (wrangler's default esbuild module rules treat `**/*.html` as
// text). Runs before `wrangler dev`/`deploy` via the `predev`/`predeploy`
// npm script hooks — see package.json.
import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appsDir = path.join(__dirname, "..", "src", "apps");
const outRoot = path.join(appsDir, "dist");

const APPS = ["issue-detail", "daily-report", "issue-list"];

async function buildApp(name) {
	const root = path.join(appsDir, name);
	await build({
		root,
		configFile: false,
		logLevel: "warn",
		plugins: [viteSingleFile()],
		build: {
			outDir: path.join(outRoot, name),
			emptyOutDir: true,
			rollupOptions: { input: path.join(root, "index.html") },
		},
	});
}

await rm(outRoot, { recursive: true, force: true });
for (const name of APPS) {
	console.log(`[build-apps] building ${name}...`);
	await buildApp(name);
}
console.log(`[build-apps] done: ${APPS.join(", ")}`);
