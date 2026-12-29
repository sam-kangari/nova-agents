// Builds and packages the selected target, checks native files, and flips Electron fuses.
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { targetOptions, checkNativeBinary } from "./target.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);

const { platform, arch, isTest } = targetOptions();
execFileSync(process.execPath, ["scripts/build.mjs", ...process.argv.slice(2)], { stdio: "inherit" });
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

const zipName = `electron-v${electronVersion}-${platform}-${arch}.zip`;
const cachedZipDir = findCachedZipDir(cacheRoot, zipName);

const [dir] = await packager({
  name: pkg.productName,
  dir: isTest ? "out/app-test" : "out/app",
  out: isTest ? "out/test" : "out/release",
  overwrite: true,
  platform,
  arch,
  executableName: platform === "linux" ? "nova-agents-app" : pkg.productName,
  icon: join(root, isTest ? "out/app-test/dist" : "out/app/dist", platform === "darwin" ? "icon.icns" : "icon.png"),
  electronVersion,
  appVersion: pkg.version,
  appBundleId: "io.github.sam-kangari.nova-agents",
  prune: false,
  asar: { unpackDir: "node_modules/node-pty" },
  ...(cachedZipDir ? { electronZipDir: cachedZipDir } : { download: { cacheRoot } }),
  tmpdir: join(root, ".cache", "tmp"),
  osxSign: false,
});

const appPath = platform === "darwin" ? join(dir, `${pkg.productName}.app`) : join(dir, "nova-agents-app");
const resources = platform === "darwin" ? join(appPath, "Contents", "Resources") : join(dir, "resources");
const pty = join(resources, "app.asar.unpacked", "node_modules", "node-pty");
const nativeDir = platform === "darwin" ? `prebuilds/darwin-${arch}` : "build/Release";
checkNativeBinary(join(pty, nativeDir, "pty.node"), platform, arch);
if (platform === "darwin") {
  const helper = join(pty, nativeDir, "spawn-helper");
  accessSync(helper, constants.X_OK);
  checkNativeBinary(helper, platform, arch);
} else {
  accessSync(join(dir, "chrome-sandbox"), constants.X_OK);
}

await flipFuses(appPath, {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  ...(platform === "darwin" ? { [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true } : {}),
});

if (platform === "darwin") {
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
}
console.log(appPath);
