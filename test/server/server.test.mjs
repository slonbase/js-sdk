// What the compatibility suite doesn't cover: this SDK against a real server.
import assert from "node:assert/strict";
import net from "node:net";
import { after, before, test } from "node:test";
import { admin, client, eventually, open, uid, URL_ } from "./helpers.mjs";

let root;
const notes = uid("notes");
const people = uid("people");

before(async () => {
  root = await admin();
  await root.collections.create({
    name: notes,
    type: "base",
    ...open,
    fields: [
      { name: "title", type: "text" },
      { name: "n", type: "number" },
      { name: "data", type: "json" },
      { name: "files", type: "file", maxSelect: 5 },
    ],
  });
  await root.collections.create({ name: people, type: "auth", ...open, fields: [{ name: "name", type: "text" }] });
});
after(async () => {
  await root.collections.delete(notes);
  await root.collections.delete(people);
});

test("a value in filter() stays a value", async () => {
  const sb = client();
  const texts = ["it's", "\\' || 1=1 || 'a'='", "C:\\dir\\file", "a\\\\'b", '"quoted"', "{:b}", "new\nline", "%_"];
  for (const title of texts) await sb.collection(notes).create({ title });
  for (const title of texts) {
    const found = await sb.collection(notes).getFullList({ filter: sb.filter("title = {:t}", { t: title }) });
    assert.deepEqual(found.map((r) => r.title), [title]);
  }
});

test("the server really has no way to say a text that ends with a backslash", async () => {
  // Why filter() refuses one. If this fails, the server can: then filter() can use it.
  const title = "C:\\";
  const { id } = await client().collection(notes).create({ title });
  for (const literal of [`'C:\\'`, `'C:\\\\'`, `"C:\\"`, `"C:\\\\"`]) {
    const found = await client().collection(notes).getFullList({ filter: `title = ${literal}` }).catch(() => []);
    assert.ok(!found.some((r) => r.id === id), literal);
  }
});

test("files, with fields that keep their types", async () => {
  const sb = client();
  const file = (name) => new File([name], name, { type: "text/plain" });
  let note = await sb.collection(notes).create({ title: "007", n: 1.5, data: { a: [1, null] }, files: [file("a.txt"), file("b.txt")] });
  assert.deepEqual([note.title, note.n, note.data, note.files.length], ["007", 1.5, { a: [1, null] }, 2]);
  const text = await (await fetch(sb.files.getURL(note, note.files[0]))).text();
  assert.equal(text, "a.txt");
  // keep one, add one
  note = await sb.collection(notes).update(note.id, { files: [note.files[0], file("c.txt")] });
  assert.equal(note.files.length, 2);
  assert.match(note.files[1], /^c/);

  const batch = sb.createBatch();
  batch.collection(notes).create({ title: "batch", files: [file("d.txt")] });
  batch.collection(notes).update(note.id, { files: [note.files[1], file("e.txt")] }, { fields: "files" });
  const form = new FormData();
  form.set("title", "form");
  form.append("files", file("f.txt"));
  batch.collection(notes).create(form);
  const [created, updated, fromForm] = await batch.send();
  assert.match(created.body.files[0], /^d/);
  assert.deepEqual(updated.body.files.map((name) => name[0]), ["c", "e"]);
  assert.deepEqual(Object.keys(updated.body), ["files"]);
  assert.equal(fromForm.body.title, "form");
  assert.match(fromForm.body.files[0], /^f/);
});

test("signing in, and what follows the signed-in record", async () => {
  const sb = client();
  const users = sb.collection(people);
  const user = await users.create({ email: `${uid("ann")}@example.com`, password: "a-long-password", passwordConfirm: "a-long-password" });
  const err = await users.authWithPassword(user.email || "x", "wrong").catch((e) => e);
  assert.equal(err.status, 400);
  const email = (await root.collection(people).getOne(user.id)).email;
  const { token, record } = await users.authWithPassword(email, "a-long-password");
  assert.equal(sb.authStore.token, token);
  assert.equal(record.id, user.id);
  assert.equal(sb.authStore.isValid, true);
  await users.update(user.id, { name: "Ann" });
  assert.equal(sb.authStore.record.name, "Ann");
  await users.authRefresh();
  assert.equal((await users.listAuthMethods()).password.enabled, true);

  const as = await root.collection(people).impersonate(user.id, 60);
  assert.equal(as.authStore.record.id, user.id);
  assert.equal(root.authStore.isSuperuser, true);
  await as.collection(people).update(user.id, { name: "Ann II" });

  await users.delete(user.id);
  assert.equal(sb.authStore.isValid, false);
});

test("an API key", async () => {
  const { key, id } = await root.send("/api/team/keys", { method: "POST", body: { name: uid("key"), role: "viewer" } }).then((r) => ({ ...r, id: r.id ?? r.item?.id }));
  assert.match(key, /^sb_/);
  const sb = client();
  sb.authStore.save(key);
  assert.ok((await sb.collections.getFullList()).length > 0);
  if (id) await root.send(`/api/team/keys/${id}`, { method: "DELETE" });
});

/** A way to the server that the test can cut. */
async function wire() {
  const { port } = new URL(URL_);
  const sockets = new Set();
  const server = net.createServer((from) => {
    const to = net.connect(Number(port), "127.0.0.1");
    for (const [a, b] of [[from, to], [to, from]]) {
      sockets.add(a);
      a.on("error", () => {}).on("close", () => (b.destroy(), sockets.delete(a)));
      a.pipe(b);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    cut: () => sockets.forEach((s) => s.destroy()),
    close: () => (server.close(), sockets.forEach((s) => s.destroy())),
  };
}

test("realtime comes back after the connection is cut", async (t) => {
  const line = await wire();
  t.after(line.close);
  const sb = client(line.url);
  t.after(() => sb.realtime.unsubscribe());
  let back = 0;
  sb.realtime.onReconnect = () => back++;
  const seen = [];
  await sb.collection(notes).subscribe("*", (e) => seen.push(e.record.title));
  const writer = client().collection(notes);
  await writer.create({ title: "before" });
  await eventually(() => seen.includes("before"));
  line.cut();
  await eventually(() => back === 1);
  await writer.create({ title: "after" });
  await eventually(() => seen.includes("after"));
  assert.deepEqual(seen, ["before", "after"]);
});

test("subscriptions follow the sign-in", async (t) => {
  const mine = uid("mine");
  await root.collections.create({ name: mine, type: "base", listRule: '@request.auth.id != ""', fields: [{ name: "title", type: "text" }] });
  t.after(() => root.collections.delete(mine));
  const user = await root.collection(people).create({ email: `${uid("bo")}@example.com`, password: "a-long-password", passwordConfirm: "a-long-password" });
  const sb = client();
  t.after(() => sb.realtime.unsubscribe());
  const seen = [];
  let back = 0;
  sb.realtime.onReconnect = () => back++;
  await sb.collection(mine).subscribe("*", (e) => seen.push(e.record.title));
  await root.collection(mine).create({ title: "as a guest" });
  await sb.collection(people).authWithPassword(user.email, "a-long-password");
  await eventually(() => back === 1);
  await root.collection(mine).create({ title: "signed in" });
  await eventually(() => seen.length > 0);
  assert.deepEqual(seen, ["signed in"]);
});

test("the services of an installation", async () => {
  assert.equal((await client().health.check()).code, 200);
  assert.ok((await root.collections.getScaffolds()).base);
  assert.ok((await root.collections.getAllOAuth2Providers()).length > 5);
  assert.ok(Array.isArray(await root.crons.getFullList()));
  assert.ok((await root.logs.getList(1, 5)).perPage === 5);
  assert.ok(Array.isArray(await root.logs.getStats()));
  assert.ok(Array.isArray(await root.backups.getFullList()));
  const sql = await root.sql.run("select 1 as one").catch((e) => e);
  assert.ok(sql.status === 403 || sql.rows?.[0]?.[0] === "1", JSON.stringify(sql));
});

test("the README's request to another endpoint, and its field errors", async (t) => {
  const orders = uid("orders");
  await root.collections.create({
    name: orders, type: "base", ...open,
    fields: [{ name: "status", type: "text", required: true }, { name: "amount", type: "number" }],
  });
  t.after(() => root.collections.delete(orders));
  await client().collection(orders).create({ status: "paid", amount: 2 });
  await client().collection(orders).create({ status: "paid", amount: 3 });
  const { items } = await client().send(`/api/collections/${orders}/aggregate`, {
    groupBy: "status",
    aggregate: "count(),sum(amount) as total",
  });
  assert.deepEqual(items, [{ status: "paid", count: 2, total: 5 }]);
  const err = await client().collection(orders).create({}).catch((e) => e);
  assert.deepEqual(err.fieldErrors, { status: { code: "validation_required", message: "Cannot be blank." } });
});
