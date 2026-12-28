import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "dist");
const assets = join(dist, "assets");
const html = readFileSync(join(dist, "index.html"), "utf8");
const mainPath = /<script[^>]+src="\/assets\/(index-[^"]+\.js)"/.exec(html)?.[1];
if (!mainPath) throw new Error("dist/index.html does not reference a main bundle");

const main = readFileSync(join(assets, mainPath), "utf8");
const mainBytes = statSync(join(assets, mainPath)).size;
const files = readdirSync(assets);
const workerFile = files.find(file => /^conversion\.worker-.*\.js$/.test(file));
const exportWorkerFile = files.find(file => /^export\.worker-.*\.js$/.test(file));
const qrFile = files.find(file => /^jsQR-.*\.js$/.test(file));
if (!workerFile) throw new Error("conversion Worker bundle is missing");
if (!exportWorkerFile) throw new Error("export Worker bundle is missing");
if (!qrFile) throw new Error("on-demand QR decoder chunk is missing");

const worker = readFileSync(join(assets, workerFile), "utf8");
if (mainBytes > 512 * 1024) {
  throw new Error(`main bundle is ${(mainBytes / 1024).toFixed(1)} KiB; budget is 512 KiB`);
}
for (const forbidden of ["__wbindgen_malloc", "parseDocument", "AGFzbQ"]) {
  if (main.includes(forbidden)) {
    throw new Error(`main bundle unexpectedly contains ${forbidden}`);
  }
}
for (const required of ["__wbindgen_malloc", "parseDocument", "AGFzbQ"]) {
  if (!worker.includes(required)) {
    throw new Error(`conversion Worker bundle is missing ${required}`);
  }
}

console.log(
  `Bundle check OK | main ${(mainBytes / 1024).toFixed(1)} KiB | ` +
  `${workerFile} | ${exportWorkerFile}`,
);
