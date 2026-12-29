import { readFileSync } from "node:fs";

export function targetOptions(args = process.argv.slice(2)) {
  const option = (name, fallback) => {
    const arg = args.find((v) => v.startsWith(`--${name}=`));
    const index = args.indexOf(`--${name}`);
    return arg ? arg.slice(name.length + 3) : index >= 0 ? args[index + 1] : fallback;
  };
  const platform = option("platform", process.platform);
  const arch = option("arch", process.arch);
  if (!["darwin", "linux"].includes(platform) || !["arm64", "x64"].includes(arch)) {
    throw new Error("Supported targets: darwin or linux, with --arch arm64 or x64");
  }
  if (platform !== process.platform || (platform === "linux" && arch !== process.arch)) {
    throw new Error("Build on the target OS. Linux also requires the target architecture for node-pty.");
  }
  return { platform, arch, isTest: args.includes("--test") };
}

export function checkNativeBinary(file, platform, arch) {
  const bytes = readFileSync(file);
  if (platform === "linux") {
    if (bytes.subarray(0, 4).toString("hex") !== "7f454c46" || bytes[4] !== 2 || bytes[5] !== 1 ||
        bytes.readUInt16LE(18) !== (arch === "x64" ? 62 : 183)) {
      throw new Error(`Wrong ELF architecture: ${file}`);
    }
  } else if (bytes.readUInt32LE(0) !== 0xfeedfacf ||
             bytes.readUInt32LE(4) !== (arch === "x64" ? 0x01000007 : 0x0100000c)) {
    throw new Error(`Wrong Mach-O architecture: ${file}`);
  }
}
