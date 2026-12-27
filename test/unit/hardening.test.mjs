// Wrong input, wrong answers, and what happens at the wrong moment.
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { admin } from "../../dist/admin.js";
import { SlonbaseError } from "../../dist/index.js";
import { inAnHour, json, mocked, token } from "./helpers.mjs";

const SECRET = "sb_THE_SECRET";
const failure = (promise) => promise.then(() => assert.fail("it worked"), (error) => error);

test("the page of something else is no success", async () => {
  for (const text of ["<!doctype html><title>Sign in to the Wi-Fi</title>", '{"id": "r', "ok"]) {
    const { sb } = mocked(() => new Response(text));
    sb.authStore.save(SECRET);
    const c = sb.collection("posts");
    const batch = sb.createBatch();
    batch.collection("posts").create({});
    const calls = [
      c.getList(), c.getFullList(), c.getFirstListItem("a = 1"), c.getOne("r"), c.create({}), c.update("r", {}), c.upsert({}),
      c.delete("r"), c.aggregate(), c.importRecords([{}]), c.authWithPassword("a", "b"), c.authRefresh(), c.requestOTP("a"),
      c.impersonate("r"), c.requestPasswordReset("a"), c.listAuthMethods(), batch.send(), sb.files.getToken(), sb.health.check(),
      sb.settings.update({}), sb.collections.create({}), sb.sql.run("select 1"), admin(sb).projects.delete("a"),
    ];
    for (const call of calls.map(failure)) {
      const error = await call;
      assert.ok(error instanceof SlonbaseError, String(error));
      assert.match(error.message, /Is the address right/);
      assert.equal(error.status, 200);
      assert.match(error.url, /^https:\/\/app\.test\/api\//);
    }
    assert.equal(sb.authStore.token, SECRET, "the sign-in is kept");
    assert.deepEqual(await sb.send("/my/route"), {}, "send() takes any answer");
  }
  // an answer without content is one, and so is what `afterSend` makes of a text
  const { sb } = mocked(() => new Response(null, { status: 204 }));
  assert.equal(await sb.collection("posts").delete("r"), true);
  const other = mocked(() => new Response("a,b")).sb;
  other.afterSend = async () => ({ id: "made" });
  assert.equal((await other.collection("posts").getOne("r")).id, "made");
});

test("a path can't name another host", () => {
  const { sb } = mocked();
  sb.baseURL = "/";
  for (const path of ["\\host/x", "/\\host/x", "//host/x", "/\t/host/x", "\n//host/x"]) {
    assert.equal(new URL(sb.buildURL(path), "https://app.test").host, "app.test", JSON.stringify(path));
  }
});

test("filter() refuses a value that is missing", () => {
  const { sb } = mocked();
  assert.throws(() => sb.filter("owner = {:id}", { id: undefined }), /undefined/);
  assert.equal(sb.filter("owner = {:id}", { id: null }), "owner = null");
});

test("bodies say what they are", async () => {
  const { sb, requests } = mocked();
  await sb.send("/a", { method: "POST", body: new URLSearchParams({ a: "1" }) });
  await sb.send("/b", { method: "POST", body: new Blob(["x"], { type: "text/plain" }) });
  await sb.send("/c", { method: "POST", body: { a: 1 }, headers: { "X-A": undefined, Authorization: undefined } });
  assert.deepEqual(requests.map((r) => r.headers["Content-Type"]), [undefined, undefined, "application/json"]);
  assert.deepEqual(Object.keys(requests[2].headers).sort(), ["Accept-Language", "Content-Type"]);

  class Post {
    title = "a";
    cover = new Blob(["x"]);
  }
  await sb.collection("posts").create(new Post());
  assert.ok(requests[3].body instanceof FormData);
  assert.equal(requests[3].body.get("@jsonPayload"), '{"title":"a"}');
  const error = await failure(sb.collection("posts").create({ n: 1n, cover: new Blob(["x"]) }));
  assert.ok(error instanceof SlonbaseError);
  await sb.collection("posts").getOne("a\ud800");
  assert.match(requests.at(-1).url, /a%EF%BF%BD$/);
});

test("a time limit counts the waits between tries too", async () => {
  const { sb, requests } = mocked(() => new Response("{}", { status: 503, headers: { "Retry-After": "5" } }));
  const started = Date.now();
  assert.equal((await failure(sb.health.check({ timeout: 300 }))).status, 503);
  assert.ok(Date.now() - started < 1000);
  assert.equal(requests.length, 1);
  const odd = mocked((_, n) => json(n > 3 ? 200 : 503, {}));
  assert.equal((await failure(odd.sb.health.check({ retries: NaN }))).status, 503);
  assert.equal(odd.requests.length, 1);
  const { sb: slow } = mocked(() => new Promise((r) => setTimeout(r, 20, { ok: 1 })));
  for (const timeout of [Infinity, 2 ** 31]) assert.deepEqual(await slow.health.check({ timeout }), { ok: 1 });
});

test("random pages of a server without cursors", async () => {
  const { sb } = mocked(({ url }) => {
    const page = Number(new URL(url).searchParams.get("page"));
    return { items: page < 3 ? [{ id: `${page}` }] : [], page, perPage: 1 };
  });
  const posts = sb.collection("posts");
  await assert.rejects(async () => { for await (const _ of posts.iterate({ batch: 1, sort: "@random" })); }, /@random/);
  assert.equal((await posts.getFullList({ batch: 1, sort: "@random" })).length, 2);
});

test("errors don't show secrets", async () => {
  const { sb } = mocked(undefined, { fetch });
  sb.authStore.save(`${SECRET}\nX: 1`);
  const [bad] = [await failure(sb.health.check())];
  sb.authStore.save("");
  sb.baseURL = `https://ann:${SECRET}@app.test`;
  const address = await failure(sb.health.check());
  const { sb: other } = mocked(() => json(404, {}));
  const file = await failure(other.files.download({ id: "r", collectionId: "c" }, "a.txt", { token: SECRET, thumb: "1x1" }));
  assert.match(file.url, /\?token=\*\*\*&thumb=1x1$/);
  sb.baseURL = "/";
  const relative = await failure(sb.files.download({ id: "r", collectionId: "c" }, "a.txt", { token: SECRET }));
  assert.match(relative.message, /token=\*\*\*$/);
  assert.ok(!JSON.stringify(relative).includes(SECRET));
  // whatever the password looks like, in a request and in realtime
  const others = [];
  for (const base of [`http://ann:${SECRET}@127.0.0.1:1`, `http://ann:x/${SECRET}@a.test`,
    `http://ann:x#${SECRET}@a.test`, ` http://ann:${SECRET}@a.test`, `http:\\\\ann:${SECRET}@a.test`, `//ann:${SECRET}@a.test`]) {
    sb.baseURL = base;
    others.push(await failure(sb.health.check()), await failure(sb.realtime.subscribe("a", () => {})));
  }
  assert.ok(others.every((error) => error.status === 0 && /The server's address/.test(error.message)));
  for (const error of [bad, address, file, ...others]) {
    const shown = [error.message, error.stack, error.url, JSON.stringify(error), String(error.originalError)].join();
    assert.ok(!shown.includes(SECRET), shown);
  }
});

test("errors don't show secrets in the address of another page, or in React Native", async () => {
  const { sb } = mocked(({ url }) => {
    let address = `${url}&thumb=1x1`;
    for (let i = 0; i < 2; i++) address = encodeURIComponent(address);
    const response = json(403, {});
    Object.defineProperty(response, "url", { value: `https://login.test/?rd=${address}&by=proxy` });
    return response;
  });
  const { url } = await failure(sb.files.download({ id: "r", collectionId: "c" }, "a.txt", { token: SECRET }));
  assert.ok(!url.includes(SECRET), url);
  assert.match(url, /^https:\/\/login\.test\/\?rd=.*1x1&by=proxy$/, "only the token is hidden");

  const standard = globalThis.URL;
  // (its own `URL` takes what it doesn't know for a path)
  globalThis.URL = class { constructor(url, base) { this.href = /^https?:\/\/[\w.:-]+(\/|$)/.test(url) ? url : `${base}/${url}`; } };
  try {
    sb.baseURL = `https://ann:${SECRET}@app.test`;
    for (const error of [await failure(sb.health.check()), await failure(sb.realtime.subscribe("a", () => {}))]) {
      assert.match(error.message, /user name or password/);
      assert.match(error.url, /^https:\/\/app\.test\/api\//);
    }
  } finally {
    globalThis.URL = standard;
  }
});

test("beforeSend with a token or options of its own", async () => {
  const { sb } = mocked(() => json(401, {}));
  sb.authStore.save("own");
  sb.beforeSend = (url, options) => ({ url, options: { ...options, headers: { ...options.headers, Authorization: "other" } } });
  await failure(sb.health.check());
  assert.equal(sb.authStore.token, "own", "the 401 was for the other one");
  sb.beforeSend = () => {};
  sb.authStore.onChange(() => { throw new Error("a bug"); });
  const expired = await failure(sb.health.check());
  assert.equal(sb.authStore.token, "");
  assert.equal(expired.status, 401, "whatever a listener throws");
  assert.equal(expired.originalError.message, "a bug");

  const hung = mocked(({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  hung.sb.beforeSend = (url) => ({ url, options: { method: "GET" } });
  const request = failure(hung.sb.health.check({ requestKey: "k" }));
  await new Promise((r) => setTimeout(r, 10));
  hung.sb.cancelRequest("k");
  assert.equal((await request).isAbort, true);
});

test("a signal of the app's keeps nothing of a request that is over", async () => {
  const { sb } = mocked(() => new Response("text"));
  const { signal } = new AbortController();
  for (let i = 0; i < 5; i++) assert.equal(await (await sb.request("/x", { signal })).text(), "text");
  assert.equal(getEventListeners(signal, "abort").length, 0);
});

test("a renewal doesn't undo a sign-out, or another sign-in", async () => {
  let meanwhile;
  const { sb } = mocked(() => (meanwhile(), { token: "new", record: { id: "u" } }));
  const users = sb.collection("users");
  for (const [after, change] of [["", () => sb.authStore.clear()], ["other", () => sb.authStore.save("other")], ["new", () => {}]]) {
    sb.authStore.save("old");
    meanwhile = change;
    assert.equal((await users.authRefresh()).token, "new");
    assert.equal(sb.authStore.token, after);
  }
  meanwhile = () => sb.authStore.clear();
  await users.authWithPassword("a", "b");
  assert.equal(sb.authStore.token, "new", "a sign-in counts");
});

test("`fields` of a sign-in", async () => {
  const { sb, requests } = mocked(() => ({ token: "t", record: {} }));
  const asked = async (options) => {
    await sb.collection("users").authWithPassword("a", "b", options);
    return new URL(requests.at(-1).url).searchParams.get("fields");
  };
  assert.equal(await asked({ fields: "record.id" }), "record.id,token");
  assert.equal(await asked({ query: { fields: "meta" } }), "meta,token,record");
  assert.equal(await asked({ fields: "*" }), "*");
  assert.equal(await asked({}), null);
});

test("the signed-in record in other cases", async () => {
  const { sb } = mocked(({ method }) => (method === "DELETE" ? {} : { name: "new" }));
  const own = { id: "u", collectionId: "c", collectionName: "Users", name: "old" };
  const signIn = () => sb.authStore.save(token({ id: "u", collectionId: "c", exp: inAnHour() }), own);
  signIn();
  await sb.collection("Users").upsert({ id: "u", name: "new" }, { fields: "name" });
  assert.equal(sb.authStore.record.name, "new");
  signIn();
  await sb.collection("users").update("u", { name: "new" });
  assert.equal(sb.authStore.record.name, "new");
  await sb.collection("USERS").delete("u");
  assert.equal(sb.authStore.token, "");
  signIn();
  await sb.collection("users").confirmPasswordReset(token({ id: "other", collectionId: "c" }), "a", "a");
  assert.notEqual(sb.authStore.token, "");
  await sb.collection("users").confirmPasswordReset(token({ id: "u", collectionId: "c" }), "a", "a");
  assert.equal(sb.authStore.token, "");
});

/** A server with so many records, which refuses a cursor for `@` orders. */
function pages(total) {
  return ({ url }) => {
    const asked = new URL(url).searchParams;
    if (asked.has("cursor") && asked.get("sort")?.includes("@")) return json(400, { message: "no cursor" });
    const [page, perPage] = [Number(asked.get("page")), Number(asked.get("perPage"))];
    const items = Array.from({ length: total }, (_, id) => ({ id })).slice((page - 1) * perPage, page * perPage);
    return { items, page, perPage, ...(asked.has("cursor") && { cursor: page * perPage < total ? `c${page}` : "" }) };
  };
}

test("random and nearest orders give each record once", async () => {
  const { sb, requests } = mocked(pages(50));
  const posts = sb.collection("posts");
  const ids = (await posts.getFullList({ batch: 10, sort: "@random" })).map(({ id }) => id);
  assert.deepEqual([...ids].sort((a, b) => a - b), Array.from({ length: 50 }, (_, id) => id));
  assert.notDeepEqual(ids, Array.from({ length: 50 }, (_, id) => id));
  assert.ok(requests.every(({ url }) => !url.includes("sort")));
  for (const sort of ["-@random", " @random,id"]) assert.equal((await posts.getFullList({ batch: 10, sort })).length, 50);
  await assert.rejects(posts.getFullList({ batch: 10, sort: "id,@random" }), /@random/);
  await assert.rejects(posts.iterate({ batch: 10, sort: "@random" }).next(), /@random/);
  let count = 0;
  for await (const _ of posts.iterate({ batch: 50, sort: "@random" })) count++;
  assert.equal(count, 50);

  requests.length = 0;
  assert.equal((await posts.getFullList({ batch: 20, sort: "@nearest(v,[1,2])" })).length, 50);
  assert.ok(requests.slice(1).every(({ url }) => new URL(url).searchParams.get("sort") === "@nearest(v,[1,2]),id"));
});

test("getFullList: its options as the second argument, and a server that goes round in circles", async () => {
  const { sb, requests } = mocked(pages(1));
  await sb.collection("posts").getFullList(undefined, { filter: "a = 1" });
  assert.match(requests[0].url, /filter=a%20%3D%201/);
  const circle = mocked(() => ({ items: [1], perPage: 1, cursor: "same" }));
  await assert.rejects(circle.sb.collection("posts").getFullList(), /same page twice/);
  assert.equal(circle.requests.length, 2);
  const odd = mocked(() => ({ items: [1] }));
  assert.deepEqual(await odd.sb.collections.getFullList(), [1]);
});

test("small things of the services", async () => {
  const { sb, requests } = mocked(() => ({ items: [{ id: "l" }] }));
  const last = () => requests.at(-1);
  await sb.collection("a").importRecords(new Set([{ n: 1 }, { n: 2 }]));
  assert.equal(last().body, '{"n":1}\n{"n":2}');

  const form = new FormData();
  form.append("constructor", "a");
  form.append("toString", "b");
  const batch = sb.createBatch();
  batch.collection("a").create(form);
  await batch.send();
  assert.deepEqual(JSON.parse(last().body).requests[0].body, { constructor: "a", toString: "b" });

  await admin(sb).templates.send("t", { to: "a" }, { headers: new Headers({ "X-A": "1" }), idempotencyKey: "k" });
  assert.equal(last().headers["Idempotency-Key"], "k");
  assert.equal(last().headers["x-a"], "1");
});

test("a second click on a sign-in button", async () => {
  const windows = [];
  globalThis.window = {
    open: (_, name) => {
      const same = windows.find((w) => w.name === name && !w.closed);
      if (same) return same;
      windows.push({ name, location: {}, close() { this.closed = true; } });
      return windows.at(-1);
    },
  };
  try {
    const connected = new TextEncoder().encode('event: PB_CONNECT\ndata: {"clientId":"c1"}\n\n');
    let authURL = "https://id.test/?redirect_uri=";
    const { sb } = mocked(({ url, method }) =>
      method === "POST" || url.endsWith("/auth-methods")
        ? { oauth2: { providers: [{ name: "x", authURL, codeVerifier: "v" }] } }
        : new Response(new ReadableStream({ start: (c) => c.enqueue(connected) })),
    );
    const users = sb.collection("users");
    for (const requestKey of [undefined, "key"]) {
      const first = failure(users.authWithOAuth2({ provider: "x", requestKey }));
      await new Promise((r) => setTimeout(r, 30));
      const second = failure(users.authWithOAuth2({ provider: "x", requestKey: requestKey ?? "k" }));
      assert.equal((await first).isAbort, true);
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(windows.splice(0).map((w) => Boolean(w.closed)), [true, false]);
      sb.cancelRequest(requestKey ?? "k");
      await second;
    }
    authURL = "javascript:alert(1)//";
    assert.match((await failure(users.authWithOAuth2({ provider: "x" }))).message, /address/);
  } finally {
    delete globalThis.window;
  }
});
