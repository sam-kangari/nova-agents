import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkNativeBinary, targetOptions } from "../scripts/target.mjs";
import { makeIcon } from "../scripts/icon.mjs";

test("native packages reject the wrong architecture and format", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nova-native-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "pty.node");
  for (const [arch, machine] of [["x64", 62], ["arm64", 183]]) {
    const elf = Buffer.alloc(64);
    elf.write("\x7fELF"); elf[4] = 2; elf[5] = 1; elf.writeUInt16LE(machine, 18);
    writeFileSync(file, elf);
    checkNativeBinary(file, "linux", arch);
    assert.throws(() => checkNativeBinary(file, "linux", arch === "x64" ? "arm64" : "x64"), /architecture/);
    assert.throws(() => checkNativeBinary(file, "darwin", arch), /architecture/);
  }
  const macho = Buffer.alloc(32);
  macho.writeUInt32LE(0xfeedfacf); macho.writeUInt32LE(0x0100000c, 4);
  writeFileSync(file, macho);
  checkNativeBinary(file, "darwin", "arm64");
  assert.throws(() => checkNativeBinary(file, "darwin", "x64"), /architecture/);
});

test("packaging defaults to this host and rejects unsupported targets", () => {
  assert.deepEqual(targetOptions([]), { platform: process.platform, arch: process.arch, isTest: false });
  assert.throws(() => targetOptions(["--platform=win32"]), /Supported targets/);
  assert.throws(() => targetOptions(["--arch=ia32"]), /Supported targets/);
  assert.throws(() => targetOptions(["--arch"]), /Supported targets/);
});

test("the shared icon contains PNG and complete ICNS images", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nova-icon-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = makeIcon(dir, "darwin");
  assert.equal(readFileSync(join(dir, "icon.png")).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const icns = readFileSync(file);
  assert.equal(icns.subarray(0, 4).toString(), "icns");
  assert.equal(icns.readUInt32BE(4), icns.length);
  let offset = 8;
  let images = 0;
  while (offset < icns.length) {
    assert.equal(icns.subarray(offset + 8, offset + 16).toString("hex"), "89504e470d0a1a0a");
    offset += icns.readUInt32BE(offset + 4);
    images++;
  }
  assert.equal(offset, icns.length);
  assert.equal(images, 11);
});
