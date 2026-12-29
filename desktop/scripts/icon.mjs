import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, crc]);
}

// The four shapes of Brand in src/window/components/icons.tsx.
function pixel(x, y) {
  const roundRect = (x, y, left, top, width, height, radius) =>
    Math.hypot(Math.max(Math.abs(x - left - width / 2) - width / 2 + radius, 0),
      Math.max(Math.abs(y - top - height / 2) - height / 2 + radius, 0)) <= radius;
  if (!roundRect(x, y, 0, 0, 32, 32, 7)) return [0, 0, 0, 0];
  x -= 4; y -= 4;
  if (roundRect(x, y, 1.5, 1.5, 10, 10, 2.5)) return [119, 169, 111, 255];
  if (Math.abs(x - 17.5) + Math.abs(y - 6.5) <= 5.7) return [108, 151, 213, 255];
  if (Math.hypot(x - 6.5, y - 17.5) <= 5.2) return [195, 144, 189, 255];
  const line = (ax, ay, bx, by) => {
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)) <= 0.8;
  };
  if (line(13.5, 13.5, 22.5, 13.5) || line(22.5, 13.5, 22.5, 22.5) ||
      line(22.5, 22.5, 13.5, 22.5) || line(13.5, 22.5, 13.5, 13.5) ||
      line(15.5, 18, 17.5, 20) || line(17.5, 20, 21, 16)) return [245, 244, 239, 255];
  return [20, 20, 19, 255];
}

function png(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const color = [0, 0, 0, 0];
    for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
      const sample = pixel((x + (sx + 0.5) / 2) * 32 / size, (y + (sy + 0.5) / 2) * 32 / size);
      sample.forEach((v, c) => { color[c] += v / 4; });
    }
    color.forEach((v, c) => { raw[y * (size * 4 + 1) + 1 + x * 4 + c] = Math.round(v); });
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export function makeIcon(out, platform) {
  mkdirSync(out, { recursive: true });
  const file = join(out, "icon.png");
  writeFileSync(file, png(512));
  if (platform !== "darwin") return file;
  const images = [["icp4", 16], ["icp5", 32], ["icp6", 64], ["ic07", 128], ["ic08", 256],
    ["ic09", 512], ["ic10", 1024], ["ic11", 32], ["ic12", 64], ["ic13", 256], ["ic14", 512]];
  const entries = images.map(([type, size]) => {
    const data = png(size);
    const header = Buffer.alloc(8);
    header.write(type); header.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([header, data]);
  });
  const header = Buffer.alloc(8);
  header.write("icns"); header.writeUInt32BE(8 + entries.reduce((sum, entry) => sum + entry.length, 0), 4);
  const icns = join(out, "icon.icns");
  writeFileSync(icns, Buffer.concat([header, ...entries]));
  return icns;
}
