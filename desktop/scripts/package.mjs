// Packages out/app -> out/release (or out/app-test -> out/test with --test),
// checks spawn-helper, flips Electron fuses, and ad-hoc signs the .app bundle.
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);

const isTest = process.argv.includes("--test");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const electronVersion = JSON.parse(readFileSync("node_modules/electron/package.json", "utf8")).version;
const cacheRoot = join(root, ".cache", "electron");

/** Finds the pre-cached Electron zip so offline packaging needs no network access. */
function findCachedZipDir(dir, fileName) {
  if (!existsSync(dir)) return null;
  const direct = join(dir, fileName);
  if (existsSync(direct)) return dir;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = join(dir, entry.name, fileName);
    if (existsSync(candidate)) return dirname(candidate);
  }
  return null;
}

const zipName = `electron-v${electronVersion}-darwin-${process.arch}.zip`;
const cachedZipDir = findCachedZipDir(cacheRoot, zipName);

const [dir] = await packager({
  name: pkg.productName,
  dir: isTest ? "out/app-test" : "out/app",
  out: isTest ? "out/test" : "out/release",
  overwrite: true,
  platform: "darwin",
  arch: process.arch,
  electronVersion,
  appVersion: pkg.version,
  appBundleId: "io.github.sam-kangari.nova-agents",
  prune: false,
  asar: { unpackDir: "node_modules/node-pty" },
  ...(cachedZipDir ? { electronZipDir: cachedZipDir } : { download: { cacheRoot } }),
  tmpdir: join(root, ".cache", "tmp"),
  osxSign: false,
});

const appPath = join(dir, `${pkg.productName}.app`);

// A wrong unpack pattern fails silently at build time and every pty spawn fails at run time.
const helper = join(
  appPath,
  "Contents",
  "Resources",
  "app.asar.unpacked",
  "node_modules",
  "node-pty",
  "prebuilds",
  `darwin-${process.arch}`,
  "spawn-helper",
);
accessSync(helper, constants.X_OK);

await flipFuses(appPath, {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
});

execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], { stdio: "inherit" });
execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
console.log(appPath);
