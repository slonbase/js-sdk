import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const smoke = new URL("smoke.mjs", import.meta.url).pathname;

for (const [name, ...args] of [["node"], ["bun", "run"], ["deno", "run", "-A"]]) {
  test(name, async (t) => {
    const missing = await run(name, ["--version"]).then(() => false, () => true);
    if (missing) return t.skip(`${name} isn't installed`);
    await run(name, [...args, smoke], { timeout: 60_000 });
  });
}
