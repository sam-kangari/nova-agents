import assert from "node:assert/strict";
import { test } from "node:test";
import { readMachine } from "../src/core/machine.ts";

const probes = {
  arch: "x64" as const,
  cpus: () => [{ model: " Example CPU " }],
  totalmem: () => 16 * 1024 ** 3,
  modelsDir: "/store/models",
  statfs: async () => ({ bavail: 2 ** 20, bsize: 4096 }),
};

test("Apple silicon shares memory, while an Intel Mac has no supported GPU", async () => {
  const mac = { ...probes, platform: "darwin" as const };
  const machine = await readMachine({ ...mac, arch: "arm64" });
  assert.deepEqual(machine, {
    chip: "Example CPU", arch: "arm64", memoryGb: 16, freeDiskGb: 4,
    gpu: { kind: "apple", name: "Example CPU", memoryGb: 16 },
  });
  assert.equal((await readMachine(mac)).gpu, null);
});

test("Linux uses the biggest card and checks the nearest existing models parent", async () => {
  const paths: string[] = [];
  const machine = await readMachine({
    ...probes,
    platform: "linux",
    run: async (file, args, options) => {
      assert.equal(file, "nvidia-smi");
      assert.deepEqual(args, ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
      assert.equal(options.timeoutMs, 3000);
      return { code: 0, stdout: "Small, 8192\nBig, 24576\r\nOther, 16384\n", stderr: "", problem: null };
    },
    statfs: async (path) => {
      paths.push(path);
      if (path !== "/store") throw Object.assign(new Error(), { code: "ENOENT" });
      return { bavail: 0, bsize: 4096 };
    },
  });
  assert.deepEqual(paths, ["/store/models", "/store"]);
  assert.equal(machine.freeDiskGb, 0);
  assert.deepEqual(machine.gpu, { kind: "nvidia", name: "Big", memoryGb: 24 });
});

test("unavailable probes leave the rest of the machine readable", async () => {
  const fail = async (): Promise<never> => { throw new Error("unavailable"); };
  const machine = await readMachine({ ...probes, platform: "linux", cpus: () => [], run: fail, statfs: fail });
  assert.deepEqual(machine, { chip: "", arch: "x64", memoryGb: 16, gpu: null, freeDiskGb: null });
  const timeout = await readMachine({
    ...probes, platform: "linux",
    run: async () => ({ code: null, problem: "timeout", stdout: "Partial, 24576", stderr: "" }),
  });
  assert.equal(timeout.gpu, null);
});
