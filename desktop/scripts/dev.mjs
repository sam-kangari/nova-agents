// Builds the window with a made-up board into out/dev, to open by double click.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "out/dev");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: { window: "src/window/dev/main.tsx" },
  outdir: out,
  bundle: true,
  // A classic script: a page opened from disk may not load modules.
  format: "iife",
  platform: "browser",
  jsx: "automatic",
  logLevel: "warning",
});
copyFileSync(join(root, "src/window/index.html"), join(out, "index.html"));
console.log(`${pathToFileURL(join(out, "index.html"))}?screen=team&state=normal`);
