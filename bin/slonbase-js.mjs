#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import Slonbase, { BaseAuthStore } from "../dist/index.js";
import { generateTypes } from "../dist/typegen.js";

const HELP = `Writes TypeScript types from the collections of a slonbase server.

  npx slonbase types --url https://app.example.com --out slonbase-types.ts

  --url   the server, or a project's address (or SLONBASE_URL)
  --out   the file to write; without it, the types are printed

It signs in with the environment variable SLONBASE_API_KEY (a key with the role viewer is
enough), or with SLONBASE_EMAIL and SLONBASE_PASSWORD of a superuser.
`;

class UsageError extends Error {}

async function main() {
  const { values, positionals } = parse();
  if (values.help || positionals.length === 0) return void process.stdout.write(HELP);
  if (positionals.length > 1 || positionals[0] !== "types") {
    throw new UsageError(`Unknown command: ${positionals.join(" ")}`);
  }
  const { SLONBASE_URL, SLONBASE_API_KEY: key, SLONBASE_EMAIL: email, SLONBASE_PASSWORD: password } = process.env;
  const url = values.url ?? SLONBASE_URL;
  if (!url) throw new UsageError("Give the server's address with --url.");
  if (!/^https?:\/\//i.test(url)) throw new UsageError("The address must start with https:// or http://.");
  if (/^https?:\/\/[^/?#]*@/i.test(url)) throw new UsageError("The address can't have a user name or password in it.");
  if (!key && !(email && password)) {
    throw new UsageError("Set SLONBASE_API_KEY, or SLONBASE_EMAIL and SLONBASE_PASSWORD.");
  }

  const sb = new Slonbase(url, { authStore: new BaseAuthStore() });
  if (key) sb.authStore.save(key);
  else await sb.collection("_superusers").authWithPassword(email, password);
  // (without its version, the server is taken for a new one)
  const [collections, status] = await Promise.all([
    sb.collections.getFullList(),
    sb.send("/api/system/status").catch(() => ({})),
  ]);
  const types = generateTypes(collections, status.version);
  if (!values.out) return void process.stdout.write(types);
  writeFileSync(values.out, types);
  console.error(`Wrote ${values.out}`);
}

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: { url: { type: "string" }, out: { type: "string", short: "o" }, help: { type: "boolean", short: "h" } },
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
}

main().catch((error) => {
  const about = [error.status, error.url].filter(Boolean).join(", ");
  console.error(error.message + (about && ` (${about})`));
  if (error instanceof UsageError) console.error("See: npx slonbase --help");
  process.exitCode = 1;
});
