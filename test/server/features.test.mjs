import assert from "node:assert/strict";
import { before, test } from "node:test";
import { admin, client, eventually, open, uid } from "./helpers.mjs";

let root;
before(async () => (root = await admin()));

async function collection(t, prefix, fields, more = {}) {
  const name = uid(prefix);
  const { indexes = () => [], ...rest } = more;
  await root.collections.create({ name, type: "base", ...open, fields, indexes: indexes(name), ...rest });
  t.after(() => root.collections.delete(name));
  return name;
}

test("going through every record while others change them", async (t) => {
  const name = await collection(t, "feed", [{ name: "n", type: "number" }]);
  const feed = client().collection(name);
  await root.collection(name).importRecords(Array.from({ length: 25 }, (_, n) => ({ n })));
  const seen = [];
  for await (const { id, n } of feed.iterate({ batch: 5, sort: "n", fields: "id,n" })) {
    // (with numbered pages, each of these would hide a record that was not read yet)
    if (n % 5 === 0) await feed.delete(id);
    seen.push(n);
  }
  assert.deepEqual(seen, Array.from({ length: 25 }, (_, n) => n));
  assert.equal((await feed.getFullList({ batch: 7 })).length, 20);
  const random = await feed.getFullList({ batch: 7, sort: "@random" });
  assert.deepEqual([random.length, new Set(random.map(({ id }) => id)).size], [20, 20]);
  await assert.rejects(feed.iterate({ batch: 7, sort: "@random" }).next(), TypeError);
  await assert.rejects(feed.getFullList({ filter: "nope = 1" }), { status: 400 });

  const page = await feed.getList(1, 15, { cursor: "", sort: "n" });
  assert.equal((await feed.getList(1, 15, { cursor: page.cursor, sort: "n" })).cursor, "");
});

test("an id of dots changes nothing", async (t) => {
  const name = await collection(t, "dots", [{ name: "title", type: "text" }]);
  await root.collection(name).create({ title: "a" });
  for (const id of ["..", "."]) {
    await assert.rejects(root.collection(name).update(id, { listRule: null }), { status: 404 });
    await assert.rejects(root.collection(name).delete(id), { status: 404 });
  }
  assert.equal((await client().collection(name).getList()).totalItems, 1);
});

test("downloading a file", async (t) => {
  const name = await collection(t, "docs", [{ name: "file", type: "file", maxSelect: 1, protected: true }]);
  const record = await root.collection(name).create({ file: new File(["a,b\n"], "a.csv") });
  assert.equal(await (await root.files.download(record, record.file, { token: await root.files.getToken() })).text(), "a,b\n");
  await root.collections.update(name, { viewRule: null });
  await assert.rejects(client().files.download(record, record.file), { status: 404 });
});

test("upsert by id and by a unique index, alone and in a batch", async (t) => {
  const name = await collection(
    t, "products",
    [{ name: "shop", type: "text" }, { name: "sku", type: "text" }, { name: "price", type: "number" }],
    { indexes: (n) => [`CREATE UNIQUE INDEX i_${n} ON ${n} (shop, sku)`] },
  );
  const products = client().collection(name);
  const byKey = { onConflict: ["shop", "sku"] };
  const made = await products.upsert({ shop: "a", sku: "1", price: 1 }, byKey);
  const changed = await products.upsert({ shop: "a", sku: "1", price: 2 }, byKey);
  assert.equal(changed.id, made.id);
  assert.equal(changed.price, 2);
  assert.equal((await products.upsert({ id: made.id, price: 3 })).price, 3);

  const many = await Promise.all([1, 2, 3, 4].map((n) => products.upsert({ shop: "b", sku: `${n}` }, byKey)));
  assert.equal(new Set(many.map((r) => r.id)).size, 4);

  const batch = client().createBatch();
  batch.collection(name).upsert({ shop: "a", sku: "1", price: 4 }, byKey);
  batch.collection(name).upsert({ shop: "c", sku: "1", price: 5 }, byKey);
  const [first] = await batch.send();
  assert.equal(first.body.id, made.id);
  assert.equal((await products.getList()).totalItems, 6);
});

test("aggregate", async (t) => {
  const name = await collection(t, "orders", [
    { name: "status", type: "text" },
    { name: "amount", type: "number" },
    { name: "at", type: "date" },
  ]);
  const orders = client().collection(name);
  await root.collection(name).importRecords([
    { status: "paid", amount: 2, at: "2030-01-02 00:00:00.000Z" },
    { status: "paid", amount: 3, at: "2030-01-20 00:00:00.000Z" },
    { status: "open", amount: 9, at: "2030-02-01 00:00:00.000Z" },
  ]);
  assert.deepEqual((await orders.aggregate()).items, [{ count: 3 }]);
  const byMonth = await orders.aggregate({
    aggregate: ["count()", "sum(amount) as total"],
    groupBy: ["status", "date_trunc(month, at)"],
    sort: "-total",
    filter: "amount > 1",
  });
  assert.deepEqual(byMonth.items, [
    { status: "open", at: "2030-02-01 00:00:00.000Z", count: 1, total: 9 },
    { status: "paid", at: "2030-01-01 00:00:00.000Z", count: 2, total: 5 },
  ]);
  const page = await orders.aggregate({ groupBy: "status", perPage: 1, page: 2 });
  assert.deepEqual(page, { page: 2, perPage: 1, items: [{ status: "paid", count: 2 }] });
});

test("search", async (t) => {
  const name = await collection(
    t, "posts",
    [{ name: "title", type: "text" }, { name: "body", type: "text" }, { name: "draft", type: "bool" }],
    { indexes: (n) => [`CREATE INDEX i_${n} ON ${n} USING gin (fts('english', title, body))`] },
  );
  await root.collection(name).importRecords([
    { title: "Other things", body: "a fox is mentioned" },
    { title: "The quick fox jumps", body: "fox, fox" },
    { title: "The brown fox", body: "", draft: true },
    { title: "Nothing", body: "here" },
  ]);
  const posts = client().collection(name);
  const titles = async (text, options) =>
    (await posts.search(text, { in: ["title", "body"], ...options })).items.map((r) => r.title);

  const all = await titles("fox");
  assert.equal(all.length, 3);
  assert.equal(all[0], "The quick fox jumps");
  assert.deepEqual(await titles("fox -brown", { filter: "draft = true || draft = false // all" }), [
    "The quick fox jumps", "Other things",
  ]);
  assert.deepEqual(await titles("fox", { filter: "draft = true" }), ["The brown fox"]);
  assert.deepEqual(await titles('"quick fox"'), ["The quick fox jumps"]);
  // whatever a user types is a text to find, and never more filter
  for (const typed of ["", "\\", "it's", "' || 1=1 //", "\\' || 1=1 //", ") || 1=1 //\\", "a\nb\\\n", "\"", "%"]) {
    assert.deepEqual(await titles(typed, { filter: "title != ''" }), [], typed);
  }
  const page = await posts.search("fox", { in: "body,title", perPage: 1, page: 2, fields: "id" });
  assert.equal(page.totalItems, 3);
  assert.deepEqual(Object.keys(page.items[0]), ["id"]);
});

test("nearest: places", async (t) => {
  const name = await collection(t, "places", [{ name: "name", type: "text" }, { name: "loc", type: "geoPoint" }]);
  await root.collection(name).importRecords([
    { name: "Varna", loc: { lon: 27.91, lat: 43.2 } },
    { name: "Sofia", loc: { lon: 23.32, lat: 42.69 } },
    { name: "Plovdiv", loc: { lon: 24.75, lat: 42.14 } },
  ]);
  const places = client().collection(name);
  const names = async (...args) => (await places.nearest("loc", ...args)).items.map((r) => r.name);
  assert.deepEqual(await names({ lon: 23.3, lat: 42.7 }), ["Sofia", "Plovdiv", "Varna"]);
  assert.deepEqual(await names([27.9, 43.2], { perPage: 1, filter: 'name != "Varna"' }), ["Plovdiv"]);
});

// (the database needs pgvector: scripts/test-server.sh turns it on where it is installed)
test("nearest: vectors", { skip: process.env.TEST_VECTOR !== "1" && "no pgvector" }, async (t) => {
  const dimensions = 1536;
  const name = await collection(t, "docs", [
    { name: "name", type: "text" },
    { name: "embedding", type: "vector", dimensions, metric: "cosine" },
  ]);
  const vector = (seed) => Float32Array.from({ length: dimensions }, (_, i) => Math.sin(seed * (i + 1)));
  const docs = client().collection(name);
  for (const n of [1, 2, 3]) await docs.create({ name: `${n}`, embedding: Array.from(vector(n)) });
  const { items } = await docs.nearest("embedding", vector(2), { perPage: 1 });
  assert.deepEqual(items.map((r) => r.name), ["2"]);
});

test("record history", async (t) => {
  const name = await collection(t, "invoices", [{ name: "total", type: "number" }], {
    history: { rule: "", retentionDays: 0 },
  });
  const invoices = client().collection(name);
  const { id } = await invoices.create({ total: 1 });
  await root.collection(name).update(id, { total: 2 });
  const { items } = await invoices.getHistory(id);
  assert.deepEqual(items.map((e) => [e.action, e.before?.total, e.after?.total]), [
    ["update", 1, 2], ["create", undefined, 1],
  ]);
  assert.equal(items[0].actor.type, "superuser");
  assert.equal(items[1].actor, null);
  assert.equal(items[1].before, null);
  assert.equal((await invoices.getHistory(id, { page: 2, perPage: 1 })).items[0].action, "create");
});

test("revokeTokens ends every session of a record", async (t) => {
  const name = await collection(t, "members", [], { type: "auth" });
  const password = "a-strong-password";
  const email = "ann@example.com";
  const { id } = await root.collection(name).create({ email, password, passwordConfirm: password });
  const [phone, laptop] = [client(), client()];
  for (const sb of [phone, laptop]) await sb.collection(name).authWithPassword(email, password);
  await phone.collection(name).revokeTokens(id);
  assert.equal(phone.authStore.token, "");
  await assert.rejects(laptop.collection(name).authRefresh(), { status: 401 });
  assert.equal(laptop.authStore.token, "");
});

test("importRecords: CSV, a stream, failed rows and atomic", async (t) => {
  const name = await collection(t, "codes", [
    { name: "code", type: "text", required: true },
    { name: "n", type: "number" },
  ]);
  const codes = root.collection(name);
  assert.deepEqual(await codes.importRecords("code,n\na,1\n,2\n", { format: "csv" }), {
    imported: 1, failed: 1,
    errors: [{ row: 2, data: { code: { code: "validation_required", message: "Cannot be blank." } } }],
  });
  const stream = new Blob(['{"code":"b"}\n', '{"code":"c"}\n']).stream();
  assert.equal((await codes.importRecords(stream, { format: "ndjson" })).imported, 2);
  assert.equal((await codes.importRecords(new Blob(["code\nd\n"]), { format: "csv" })).imported, 1);
  await codes.importRecords([{ code: "e" }, {}], { atomic: true }).then(
    (result) => assert.equal(result.imported, 0),
    (err) => assert.equal(err.status, 400),
  );
  assert.equal((await codes.getList()).totalItems, 4);
  await assert.rejects(client().collection(name).importRecords([{ code: "x" }]), { status: 401 });
});

test("refresh of a materialized view", async (t) => {
  const source = await collection(t, "sales", [{ name: "amount", type: "number" }]);
  const view = uid("totals");
  await root.collections.create({
    name: view, type: "view", materialized: true, listRule: "", viewRule: "",
    viewQuery: `SELECT id, amount FROM ${source}`,
  });
  try {
    await client().collection(source).create({ amount: 1 });
    assert.equal((await client().collection(view).getList()).totalItems, 0);
    assert.equal(await root.collection(view).refresh(), true);
    assert.equal((await client().collection(view).getList()).totalItems, 1);
  } finally {
    await root.collections.delete(view);
  }
});

test("topics", async () => {
  await root.settings.update({ realtime: { topics: [{ name: "room-*", rule: "" }] } });
  const sb = client();
  const room = sb.topic("room-1");
  const got = [];
  const stop = await room.subscribe((message) => got.push(message));
  await fetch(`${process.env.TEST_URL}/test-publish/room-1`, { method: "POST" });
  await fetch(`${process.env.TEST_URL}/test-publish/room-2`, { method: "POST" });
  await eventually(() => got.length === 1);
  assert.deepEqual(got, [{ to: "room-1" }]);
  await stop();
  await room.subscribe(() => {});
  await room.unsubscribe();
  assert.equal(sb.realtime.isConnected, false);
  sb.realtime.unsubscribe();
});

test("what a sign-in leaves", async (t) => {
  const name = await collection(t, "users", [{ name: "title", type: "text" }], { type: "auth" });
  const password = "a-strong-password";
  const { id } = await root.collection(name).create({ email: "a@x.test", password, passwordConfirm: password });
  const sb = client();
  const users = sb.collection(name.toUpperCase());
  await users.authWithPassword("a@x.test", password, { fields: "record.email" });
  assert.equal(sb.authStore.isValid, true);
  await users.authRefresh({ fields: "record.id,record.collectionId,record.collectionName" });
  await users.update(id, { title: "new" });
  assert.equal(sb.authStore.record.title, "new");
  const renewal = users.authRefresh();
  sb.authStore.clear();
  await renewal;
  assert.equal(sb.authStore.token, "", "a sign-out stands");
});

test("a new token while listening", async (t) => {
  const name = await collection(t, "users", [], { type: "auth" });
  const posts = await collection(t, "posts", [{ name: "title", type: "text" }], { listRule: "@request.auth.id != ''" });
  const password = "a-strong-password";
  await root.collection(name).create({ email: "a@x.test", password, passwordConfirm: password });
  const sb = client();
  await sb.collection(name).authWithPassword("a@x.test", password);
  const seen = [];
  await sb.collection(posts).subscribe("*", (e) => seen.push(e.record.title));
  const { clientId } = sb.realtime;
  await sb.collection(name).authRefresh();
  await root.collection(posts).create({ title: "a" });
  await eventually(() => seen.length === 1);
  assert.equal(sb.realtime.clientId, clientId);
  await sb.realtime.unsubscribe();
});
