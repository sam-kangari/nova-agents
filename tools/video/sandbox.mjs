// A throwaway project with its own HOME, PATH and tmux socket, and stand-in agents only.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import path from "node:path";

const HERE = import.meta.dirname;
export const REPO = path.resolve(HERE, "../..");
export const sleep = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

const gitSetting = (key) => spawnSync("git", ["config", key], { cwd: HERE, encoding: "utf8" }).stdout.trim();
// none of these may be readable on screen
const PRIVATE = [userInfo().username, userInfo().homedir, hostname().split(".")[0], gitSetting("user.name"), gitSetting("user.email")]
  .filter((s) => s.length > 2)
  .map((s) => s.toLowerCase());
export const isPrivate = (text) => PRIVATE.some((s) => text.toLowerCase().includes(s));

const found = (name) => execFileSync("/usr/bin/which", [name], { encoding: "utf8" }).trim();

export function file(target, text, mode) {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
  if (mode) chmodSync(target, mode);
}

const open = new Set();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    for (const box of open) box.close();
    process.exit(1);
  });
}

export function sandbox(extra = {}) {
  const realTmux = found("tmux");
  const realPython = found("python3");
  const box = realpathSync(mkdtempSync("/tmp/demo-"));
  const project = path.join(box, "shop");
  const install = path.join(project, ".orchestra");
  const stubs = path.join(box, ".stubs");
  const gates = path.join(box, ".gates");
  const socket = path.join(box, ".tmux", "sock");
  const conf = path.join(box, ".tmux.conf");
  const rc = path.join(box, ".bashrc");

  // Built from nothing: no ORCH_*, TMUX or agent variables from the caller get in.
  const env = {
    HOME: box,
    USER: "demo",
    LOGNAME: "demo",
    SHELL: "/bin/bash",
    PATH: [stubs, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    TMUX_TMPDIR: path.join(box, ".tmux"),
    TMPDIR: path.join(box, ".tmp"),
    TERM: "xterm-256color",
    LANG: "en_US.UTF-8",
    LC_CTYPE: "en_US.UTF-8",
    BASH_SILENCE_DEPRECATION_WARNING: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    ...extra,
  };

  for (const dir of [stubs, gates, path.dirname(socket), env.TMPDIR]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of ["claude", "codex", "agy"]) {
    copyFileSync(path.join(HERE, "standin.py"), path.join(stubs, name));
    chmodSync(path.join(stubs, name), 0o755);
  }
  symlinkSync(realPython, path.join(stubs, "python3"));
  // so that no model list of this machine can show up
  file(path.join(stubs, "ollama"), "#!/bin/sh\necho NAME\n", 0o755);
  // Every tmux call goes to our own socket, so the caller's tmux server is never touched.
  file(path.join(stubs, "tmux"), `#!/bin/sh\nexec '${realTmux}' -S '${socket}' -f '${conf}' "$@"\n`, 0o755);
  file(conf, [
    `set -g default-shell /bin/bash`,
    `set -g default-command "/bin/bash --noprofile --rcfile ${rc}"`,
    `set -g default-terminal screen-256color`,
    `set -sg escape-time 10`,
    "",
  ].join("\n"));
  file(rc, [
    `PS1='\\[\\e[1;32m\\]demo@shop\\[\\e[0m\\]:\\[\\e[1;34m\\]\\w\\[\\e[0m\\]$ '`,
    `HISTFILE=/dev/null`,
    `export PATH='${env.PATH}'`,
    "",
  ].join("\n"));
  // the app asks a login shell for PATH
  for (const name of [".zshrc", ".bash_profile"]) file(path.join(box, name), `export PATH='${env.PATH}'\nHISTFILE=/dev/null\n`);

  file(path.join(project, "shop/models.py"), "class Product:\n    def __init__(self, name, cents):\n        self.name, self.cents = name, cents\n");
  file(path.join(project, "shop/checkout.py"), "def total(cart):\n    return sum(cart)\n");
  file(path.join(project, "templates/base.html"), "<title>Shop</title>\n");
  const git = (...args) => execFileSync("/usr/bin/git", args, { cwd: project, env, stdio: "ignore" });
  git("init", "-q");
  git("config", "user.name", "demo");
  git("config", "user.email", "demo@example.com");
  git("add", ".");
  git("commit", "-qm", "Start the shop");

  for (const part of ["bin", "dash", "claude", "prompts", "config.sh", "start.sh", "dashboard.py"]) {
    cpSync(path.join(REPO, part), path.join(install, part), {
      recursive: true,
      filter: (source) => !source.includes("__pycache__"),
    });
  }
  file(path.join(project, ".git/info/exclude"), ".orchestra/\n");
  symlinkSync(path.join(install, "start.sh"), path.join(stubs, "nova-agents"));
  symlinkSync(path.join(install, "bin/orch"), path.join(stubs, "orch"));

  for (const name of ["claude", "codex", "agy", "ollama", "tmux"]) {
    const hit = spawnSync("/bin/bash", ["-c", `command -v ${name}`], { env, encoding: "utf8" }).stdout.trim();
    if (hit !== path.join(stubs, name)) throw new Error(`${name} does not resolve to the stand-in: ${hit}`);
  }

  const hooks = [];
  // Only processes whose command line names this sandbox, so only ones started from it.
  const leftovers = () => spawnSync("/usr/bin/pgrep", ["-f", path.basename(box)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(Number);
  function close() {
    if (!open.delete(handle)) return;
    for (const hook of hooks) {
      try {
        hook();
      } catch (error) {
        console.error(error.message);
      }
    }
    if (existsSync(socket)) spawnSync(realTmux, ["-S", socket, "kill-server"], { env, stdio: "ignore" });
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      spawnSync("/bin/sleep", ["1"]);
      for (const pid of leftovers()) {
        try {
          process.kill(pid, signal);
        } catch {}
      }
    }
    spawnSync("/bin/sleep", ["0.5"]);
    const left = leftovers();
    console.log(left.length ? `still running: ${left.join(" ")}` : "sandbox closed, nothing left running");
    if (!box.startsWith("/private/tmp/demo-")) throw new Error(`unexpected sandbox ${box}`);
    rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  const handle = {
    box, project, install, stubs, env, rc, close,
    beforeClose: (hook) => hooks.push(hook),
    openGate: (gate) => writeFileSync(path.join(gates, gate), ""),
  };
  open.add(handle);
  return handle;
}

// The part's clock. It stands still while a long wait is cut out.
export function clock() {
  const start = Date.now();
  let skipped = 0, frozen = null;
  const real = () => (Date.now() - start) / 1000;
  const now = () => frozen ?? real() - skipped;
  return {
    now,
    isCut: () => frozen !== null,
    async cut(wait) {
      frozen = now();
      await wait();
      skipped = real() - frozen;
      frozen = null;
    },
  };
}

// how the pointer and the zoom move: slow, fast, slow
export const ease = (k) => (k >= 1 ? 1 : k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
