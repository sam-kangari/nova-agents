// Bundles main, preload, and window into out/app (release) or out/app-test (--test).
import { build } from "esbuild";
import { accessSync, chmodSync, constants, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { targetOptions, checkNativeBinary } from "./target.mjs";
import { makeIcon } from "./icon.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);

const { platform, arch, isTest } = targetOptions();
const stage = isTest ? "out/app-test" : "out/app";

rmSync(stage, { recursive: true, force: true });
mkdirSync(`${stage}/dist`, { recursive: true });

const common = { bundle: true, minify: true, logLevel: "warning" };

await build({
  ...common,
  entryPoints: ["src/main/index.ts"],
  outfile: `${stage}/dist/main.js`,
  platform: "node",
  format: "esm",
  external: ["electron", "node-pty"],
  define: {
    __NOVA_TEST_BUILD__: isTest ? "true" : "false",
  },
});

await build({
  ...common,
  entryPoints: ["src/preload/index.ts"],
  outfile: `${stage}/dist/preload.cjs`,
  platform: "node",
  format: "cjs",
  external: ["electron"],
});

if (existsSync("src/window/main.tsx") && existsSync("src/window/index.html")) {
  await build({
    ...common,
    entryPoints: ["src/window/main.tsx"],
    outfile: `${stage}/dist/window.js`,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
  });
  cpSync("src/window/index.html", `${stage}/dist/index.html`);
  if (!existsSync(`${stage}/dist/window.css`)) {
    writeFileSync(`${stage}/dist/window.css`, "");
  }
} else {
  // Minimal fallback page only when src/window has not been added yet.
  writeFileSync(
    `${stage}/dist/index.html`,
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Nova Agents</title><link rel="stylesheet" href="window.css"></head><body><div id="app"></div><script src="window.js" defer></script></body></html>\n',
  );
  writeFileSync(`${stage}/dist/window.css`, "body{margin:0;background:#141413;color:#f5f4ef;font:14px system-ui}\n");
  writeFileSync(`${stage}/dist/window.js`, 'document.getElementById("app").textContent="Nova Agents placeholder";\n');
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync(
  `${stage}/package.json`,
  JSON.stringify(
    {
      name: pkg.name,
      productName: pkg.productName,
      version: pkg.version,
      type: "module",
      main: "dist/main.js",
    },
    null,
    2,
  ),
);

// Ship only what node-pty needs at run time on this architecture.
const pty = `${stage}/node_modules/node-pty`;
const nativeDir = platform === "darwin" ? `prebuilds/darwin-${arch}` : "build/Release";
for (const part of ["package.json", "LICENSE", "lib", nativeDir]) {
  cpSync(`node_modules/node-pty/${part}`, `${pty}/${part}`, {
    recursive: true,
    filter: (src) => !/\.(map|test\.js)$/.test(src),
  });
}

checkNativeBinary(`${pty}/${nativeDir}/pty.node`, platform, arch);
if (platform === "darwin") {
  const helper = `${pty}/${nativeDir}/spawn-helper`;
  chmodSync(helper, 0o755);
  accessSync(helper, constants.X_OK);
  checkNativeBinary(helper, platform, arch);
}
makeIcon(`${stage}/dist`, platform);
console.log(stage);
