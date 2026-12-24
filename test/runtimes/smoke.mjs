// A short run of the SDK in any runtime: `node`, `bun run` or `deno run -A` this file.
import { admin, client, open, uid } from "../server/helpers.mjs";

const check = (what, ok) => {
  if (!ok) throw new Error(`failed: ${what}`);
};
const root = await admin();
const name = uid("smoke");
await root.collections.create({
  name, ...open,
  fields: [{ name: "title", type: "text" }, { name: "doc", type: "file", maxSelect: 1 }],
});
try {
  const sb = client();
  const event = new Promise((resolve) => (globalThis.got = resolve));
  await sb.collection(name).subscribe("*", (e) => globalThis.got(e));
  const record = await sb.collection(name).create({ title: "hello", doc: new File(["hi"], "hi.txt") });
  check("a file", (await (await fetch(sb.files.getURL(record, record.doc))).text()) === "hi");
  check("an event", (await event).record.id === record.id);
  check("a list", (await sb.collection(name).getList()).totalItems === 1);
  const err = await sb.collection(name).getOne("missing").catch((e) => e);
  check("an error", err.status === 404);
  await sb.realtime.unsubscribe();
} finally {
  await root.collections.delete(name);
}
console.log("ok:", globalThis.Deno ? "deno" : globalThis.Bun ? "bun" : "node");
