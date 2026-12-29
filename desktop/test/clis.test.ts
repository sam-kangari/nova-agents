import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { discover, findExecutable, knownDirs, loginShellPath } from "../src/core/clis.ts";
import { alive, script, temporary, waitFor } from "../testing/workspace.ts";

function setup(t: TestContext) {
  const { root } = temporary(t);
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  const ran = join(root, "ran");
  for (const name of ["claude", "codex"]) script(join(bin, name), `touch '${ran}'`);
  return { root, home, bin, ran, shell: join(root, "shell") };
}

const ended = async (pidFile: string) => {
  const pid = Number(readFileSync(pidFile, "utf8"));
  await waitFor(() => !alive(pid), "the left-over child to end");
};

test("takes PATH from the login shell and finds CLIs without running them", async (t) => {
  const { home, bin, ran, shell } = setup(t);
  // The stub runs the script it is given, after setting up its own PATH.
  script(shell, `[ "$1" = -ilc ] || exit 9\necho "welcome"; echo "warning" >&2\nexport PATH='${bin}:relative:.'\neval "$2"\necho "bye"`);
  const found = await discover({ shell, home, env: { PATH: "/usr/bin" }, names: ["claude", "codex", "no-such-cli"] });
  assert.equal(found.fromShell, true);
  assert.deepEqual(found.clis, { claude: join(bin, "claude"), codex: join(bin, "codex"), "no-such-cli": null });
  const dirs = found.path.split(":");
  assert.equal(dirs[0], bin);
  assert.ok(dirs.includes("/bin") && dirs.includes(join(home, ".local/bin")));
  assert.ok(dirs.every((dir) => dir.startsWith("/")));
  assert.equal(new Set(dirs).size, dirs.length);
  assert.equal(existsSync(ran), false);
});

test("works with a real shell and its startup file", async (t) => {
  const { root, home, bin } = setup(t);
  const pidFile = join(root, "child");
  // A startup file that leaves a child holding stdout.
  writeFileSync(join(home, ".profile"), `export PATH='${bin}':"$PATH"\nsleep 30 &\necho $! > '${pidFile}'\n`);
  const started = Date.now();
  const path = await loginShellPath({ shell: "/bin/sh", env: { HOME: home, PATH: "/usr/bin:/bin" }, timeoutMs: 20000 });
  assert.ok(path?.split(":").includes(bin), String(path));
  assert.ok(Date.now() - started < 10000);
  await ended(pidFile);
});

test("a hanging login shell times out and known folders still work", async (t) => {
  const { root, home, shell } = setup(t);
  const pidFile = join(root, "child");
  script(shell, `sleep 30 & echo $! > '${pidFile}'; wait`);
  const local = join(home, ".local/bin");
  mkdirSync(local, { recursive: true });
  script(join(local, "nova-fake-cli"), ":");
  const started = Date.now();
  const found = await discover({ shell, home, timeoutMs: 1500, env: {}, names: ["nova-fake-cli"] });
  assert.ok(Date.now() - started < 8000);
  assert.equal(found.fromShell, false);
  assert.equal(found.clis["nova-fake-cli"], join(local, "nova-fake-cli"));
  await ended(pidFile);
});

test("a slow login shell is waited for", async (t) => {
  const { bin, shell } = setup(t);
  script(shell, `sleep 1\nexport PATH='${bin}'\neval "$2"`);
  assert.equal(await loginShellPath({ shell, timeoutMs: 15000 }), bin);
});

test("a broken login shell gives null", async (t) => {
  const { root, shell } = setup(t);
  assert.equal(await loginShellPath({ shell: join(root, "no-such-shell") }), null);
  script(shell, "exit 1");
  assert.equal(await loginShellPath({ shell }), null);
  script(shell, "printf '__NOVA_PATH__/half'");
  assert.equal(await loginShellPath({ shell }), null);
});

test("looks in absolute folders only, for plain names, at runnable files", (t) => {
  const { root, bin } = setup(t);
  assert.equal(findExecutable("claude", ["", ".", "bin", bin]), join(bin, "claude"));
  assert.equal(findExecutable("bin/claude", [root]), null);
  mkdirSync(join(bin, "folder"));
  assert.equal(findExecutable("folder", [bin]), null);
  writeFileSync(join(bin, "plain"), "");
  assert.equal(findExecutable("plain", [bin]), null);
});

test("a chosen path wins only while it can run", async (t) => {
  const { root, home, bin, shell } = setup(t);
  script(shell, `export PATH='${bin}'\neval "$2"`);
  const chosen = join(root, "my-claude");
  script(chosen, ":");
  const options = { shell, home, env: {}, names: ["claude"], overrides: { claude: chosen } };
  assert.equal((await discover(options)).clis.claude, chosen);
  chmodSync(chosen, 0o644);
  assert.equal((await discover(options)).clis.claude, join(bin, "claude"));
});

test("prefers the newest nvm version", (t) => {
  const { home } = setup(t);
  for (const version of ["v9.0.0", "v22.1.0", "v10.0.0"]) {
    mkdirSync(join(home, ".nvm/versions/node", version, "bin"), { recursive: true });
  }
  const versions = knownDirs(home).filter((dir) => dir.includes(".nvm")).map((dir) => dir.split("/").at(-2));
  assert.deepEqual(versions, ["v22.1.0", "v10.0.0", "v9.0.0"]);
});

test("uses the configured executable shell and includes npm global folders", async (t) => {
  const { home, shell } = setup(t);
  script(shell, ":");
  const { loginShell } = await import("../src/core/clis.ts");
  assert.equal(loginShell({ SHELL: shell }), shell);
  assert.notEqual(loginShell({ SHELL: "relative-shell" }), "relative-shell");
  assert.notEqual(loginShell({ SHELL: "/missing-shell" }), "/missing-shell");
  for (const folder of [".local/bin", ".npm-global/bin", ".npm/bin"]) {
    assert.ok(knownDirs(home).includes(join(home, folder)));
  }
});
