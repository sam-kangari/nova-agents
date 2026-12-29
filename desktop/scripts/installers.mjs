import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { targetOptions } from "./target.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);
const { platform, arch, isTest } = targetOptions();
if (isTest) throw new Error("Installers must contain a release build");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
execFileSync(process.execPath, ["scripts/package.mjs", ...process.argv.slice(2)], { stdio: "inherit" });
const packaged = join(root, "out/release", `${pkg.productName}-${platform}-${arch}`);
const out = join(root, "out/installers");
mkdirSync(out, { recursive: true });
const stage = mkdtempSync(join(out, ".stage-"));
try {
  if (platform === "darwin") {
    // links inside the bundle must stay relative, or the app only opens on the machine that built it
    execFileSync("ditto", [join(packaged, `${pkg.productName}.app`), join(stage, `${pkg.productName}.app`)]);
    symlinkSync("/Applications", join(stage, "Applications"));
    const dmg = join(out, `Nova-Agents-mac-${arch}.dmg`);
    execFileSync("hdiutil", ["create", "-ov", "-format", "UDZO", "-fs", "HFS+", "-volname", pkg.productName,
      "-srcfolder", stage, dmg], { stdio: "inherit" });
    execFileSync("hdiutil", ["verify", dmg], { stdio: "inherit" });
    const mounted = mkdtempSync(join(tmpdir(), "nova-dmg-"));
    execFileSync("hdiutil", ["attach", "-quiet", "-nobrowse", "-readonly", "-mountpoint", mounted, dmg]);
    try {
      execFileSync("codesign", ["--verify", "--deep", "--strict", join(mounted, `${pkg.productName}.app`)], { stdio: "inherit" });
    } finally {
      execFileSync("hdiutil", ["detach", "-quiet", mounted]);
    }
    console.log(dmg);
  } else {
    const debArch = arch === "x64" ? "amd64" : "arm64";
    const app = join(stage, "opt/nova-agents-app");
    mkdirSync(join(stage, "DEBIAN"), { recursive: true });
    mkdirSync(join(stage, "usr/bin"), { recursive: true });
    mkdirSync(join(stage, "usr/share/applications"), { recursive: true });
    mkdirSync(join(stage, "usr/share/icons/hicolor/512x512/apps"), { recursive: true });
    cpSync(packaged, app, { recursive: true, verbatimSymlinks: true });
    chmodSync(join(app, "chrome-sandbox"), 0o4755);
    chmodSync(join(app, "nova-agents-app"), 0o755);
    symlinkSync("/opt/nova-agents-app/nova-agents-app", join(stage, "usr/bin/nova-agents-app"));
    cpSync("out/app/dist/icon.png", join(stage, "usr/share/icons/hicolor/512x512/apps/nova-agents-app.png"));
    writeFileSync(join(stage, "usr/share/applications/nova-agents-app.desktop"), `[Desktop Entry]
Type=Application
Name=Nova Agents
Comment=Manage projects, agents and tasks
Exec=/usr/bin/nova-agents-app %U
Icon=nova-agents-app
Terminal=false
Categories=Development;
StartupWMClass=nova-agents-app
`);
    writeFileSync(join(stage, "DEBIAN/control"), `Package: nova-agents-app
Version: ${pkg.version}
Section: devel
Priority: optional
Architecture: ${debArch}
Maintainer: Nova Agents <16312743+sam-kangari@users.noreply.github.com>
Homepage: https://github.com/sam-kangari/nova-agents
Depends: libasound2t64 | libasound2, libatk-bridge2.0-0, libatk1.0-0, libatspi2.0-0, libc6 (>= 2.35), libcairo2, libcups2, libdbus-1-3, libdrm2, libexpat1, libgbm1, libglib2.0-0, libgtk-3-0, libnspr4, libnss3, libpango-1.0-0, libstdc++6, libudev1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2, libxss1, python3, git, procps
Description: Nova Agents desktop application
 Manage projects, agents and tasks from a desktop window.
`);
    chmodSync(join(stage, "DEBIAN"), 0o755);
    const deb = join(out, `nova-agents-linux-${debArch}.deb`);
    execFileSync("dpkg-deb", ["--root-owner-group", "--build", stage, deb], { stdio: "inherit" });
    const listing = execFileSync("dpkg-deb", ["--contents", deb], { encoding: "utf8" });
    if (!listing.split("\n").some((line) => /^-rwsr-xr-x\s+root\/root\s/.test(line) && line.endsWith("/chrome-sandbox"))) {
      throw new Error("The deb must own chrome-sandbox as root:root with mode 4755");
    }
    console.log(deb);
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
