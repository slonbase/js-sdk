import { admin } from "../../dist/admin.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { inAnHour, mocked, token } from "./helpers.mjs";

const query = (request) => Object.fromEntries(new URL(request.url).searchParams);
const slowly = (answer) => ({ signal }) =>
  new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
    setTimeout(() => resolve(answer), 10);
  });

test("upsert", async () => {
  const { sb, requests } = mocked(slowly({ id: "a" }));
  const products = sb.collection("products");
  // (two at a time: neither cancels the other)
  await Promise.all([
    products.upsert({ sku: "1", shop: "x" }, { onConflict: ["shop", "sku"], expand: "shop" }),
    products.upsert({ id: "a" }),
  ]);
  assert.equal(requests[0].method, "PUT");
  assert.deepEqual(query(requests[0]), { onConflict: "shop,sku", expand: "shop" });
  assert.equal(requests[1].url, "https://app.test/api/collections/products/records");
});

test("an upsert of the signed-in record changes the stored one", async () => {
  const { sb } = mocked(() => ({ id: "u1", name: "new" }));
  sb.authStore.save(token({ id: "u1", exp: inAnHour() }), { id: "u1", collectionName: "users", name: "old", x: 1 });
  await sb.collection("users").upsert({ id: "u1", name: "new" });
  assert.deepEqual(sb.authStore.record, { id: "u1", collectionName: "users", name: "new", x: 1 });
});

test("a batch's upsert", async () => {
  const { sb, requests } = mocked(() => []);
  const batch = sb.createBatch();
  batch.collection("p").upsert({ a: 1 }, { onConflict: ["a", "b"] });
  batch.collection("p").upsert({ id: "x" });
  await batch.send();
  assert.deepEqual(JSON.parse(requests[0].body).requests.map((r) => r.url), [
    "/api/collections/p/records?onConflict=a%2Cb",
    "/api/collections/p/records",
  ]);
});

test("aggregate: different figures don't cancel each other, the same ones do", async () => {
  const { sb, requests } = mocked(slowly({ items: [] }));
  const orders = sb.collection("orders");
  const options = { aggregate: ["count()", "sum(amount) as total"], groupBy: ["status"], sort: "-total" };
  const results = await Promise.allSettled([
    orders.aggregate({ ...options, filter: "a = 1" }),
    orders.aggregate(),
    orders.aggregate({ ...options, filter: "a = 2" }),
  ]);
  assert.deepEqual(results.map((r) => r.reason?.isAbort ?? false), [true, false, false]);
  assert.deepEqual(query(requests.at(-1)), {
    aggregate: "count(),sum(amount) as total", groupBy: "status", sort: "-total", filter: "a = 2",
  });
});

test("search builds the filter and sorts by rank", async () => {
  const { sb, requests } = mocked(() => ({ items: [] }));
  const posts = sb.collection("posts");
  await posts.search("it's \\", { in: ["title", "body"], perPage: 5, fields: "id" });
  assert.deepEqual(query(requests[0]), {
    page: "1", perPage: "5", fields: "id", sort: "-@rank",
    filter: `fts('title,body', "it's  ") = true`,
  });
  await posts.search("x", { in: "title", filter: "a = 1 || b = 2 // either", sort: "-created" });
  assert.equal(query(requests[1]).filter, "fts('title', 'x') = true && (a = 1 || b = 2 // either\n)");
  assert.equal(query(requests[1]).sort, "-created");
  assert.throws(() => posts.search("x"), TypeError);
  assert.throws(() => posts.search("x", { in: [] }), TypeError);
});

test("nearest takes vectors and places", async () => {
  const { sb, requests } = mocked(() => ({ items: [] }));
  const docs = sb.collection("docs");
  await docs.nearest("v", new Float32Array([0.1, 0.2, 0.3]), { filter: "a = 1", page: 2 });
  await docs.nearest("loc", { lon: 23.3219012345, lat: 42.69 }, { sort: "name" });
  await docs.nearest("loc", [1, 2]);
  assert.deepEqual(query(requests[0]), {
    page: "2", perPage: "30", filter: "a = 1", sort: "@nearest(v,[0.100000001,0.200000003,0.300000012])",
  });
  assert.equal(query(requests[1]).sort, "@nearest(loc,[23.3219012345,42.69]),name");
  assert.equal(query(requests[2]).sort, "@nearest(loc,[1,2])");
  for (const bad of [[], [NaN, 1], ["1", 2], { lon: 1 }]) assert.throws(() => docs.nearest("v", bad), TypeError);
});

test("revokeTokens signs out, but only for one's own record", async () => {
  const { sb, requests } = mocked(() => new Response(null, { status: 204 }));
  sb.authStore.save(token({ id: "u1", exp: inAnHour() }), { id: "u1", collectionName: "users" });
  await sb.collection("users").revokeTokens("u2");
  assert.ok(sb.authStore.isValid);
  await sb.collection("users").revokeTokens("u1");
  assert.equal(sb.authStore.token, "");
  assert.equal(requests[1].url, "https://app.test/api/collections/users/records/u1/revoke-tokens");
  await assert.rejects(sb.collection("users").revokeTokens(""), { status: 404 });
  await assert.rejects(sb.collection("users").getHistory(""), { status: 404 });
  assert.equal(requests.length, 2);
});

test("importRecords: lists, texts and streams", async () => {
  const { sb, requests } = mocked(() => ({ imported: 2, failed: 0, errors: [] }));
  const posts = sb.collection("posts");
  await posts.importRecords([{ a: "1\n2" }, { a: 2 }], { atomic: true });
  assert.equal(requests[0].body, '{"a":"1\\n2"}\n{"a":2}');
  assert.equal(requests[0].headers["Content-Type"], "application/x-ndjson");
  assert.deepEqual(query(requests[0]), { format: "ndjson", atomic: "true" });
  await posts.importRecords("a\n1", { format: "csv" });
  assert.equal(requests[1].headers["Content-Type"], "text/csv");
  assert.equal(requests[1].duplex, undefined);
  await posts.importRecords(new Blob(["a\n1"]).stream(), { format: "csv", headers: { "X-A": "1" } });
  assert.equal(requests[2].duplex, "half");
  assert.equal(requests[2].headers["X-A"], "1");
  await assert.rejects(posts.importRecords("a\n1"), TypeError);
});

test("a topic needs a name", () => {
  for (const name of ["", undefined, null, "a/b", "a?options=x", "a b"]) assert.throws(() => mocked().sb.topic(name), TypeError);
});

test("a new member never gets more rights than asked for", async () => {
  for (const [version, count] of [["2.8.2", 1], ["1.9.9", 1], [undefined, 1], ["2.8.3", 2], ["2.10.0", 2], ["3.0.0-rc.1", 2]]) {
    const { sb, requests } = mocked(() => ({ version, id: "ann" }));
    const adding = admin(sb).team.addMember({ email: "a@b.co", password: "p", role: "viewer" });
    // (before 2.8.3, the server would make an owner)
    if (count === 1) await assert.rejects(adding, /2\.8\.3/);
    else assert.equal((await adding).id, "ann");
    assert.equal(requests.length, count, version);
    if (count === 2) assert.match(requests[1].url, /\?role=viewer$/);
  }
});
