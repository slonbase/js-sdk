// Builds dist/: the ES modules and their types with tsc, and one file for a <script> tag.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

/** The most the script file may weigh, compressed. */
const MAX_BYTES = 15 * 1024;

rmSync("dist", { recursive: true, force: true });
execFileSync("node_modules/.bin/tsc", { stdio: "inherit" });
await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/slonbase.global.js",
  bundle: true,
  minify: true,
  target: "es2022",
  format: "iife",
  globalName: "Slonbase",
  // `new Slonbase(url)`, with the other exports on it (`Slonbase.SlonbaseError`)
  footer: { js: "Slonbase=Object.assign(Slonbase.default,Slonbase);" },
});
const bytes = gzipSync(readFileSync("dist/slonbase.global.js")).length;
console.log(`dist/slonbase.global.js: ${(bytes / 1024).toFixed(1)} KB compressed`);
if (bytes > MAX_BYTES) throw new Error(`That is over the limit of ${MAX_BYTES / 1024} KB.`);
