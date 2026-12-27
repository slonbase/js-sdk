import assert from "node:assert/strict";
import { test } from "node:test";
import { admin } from "../../dist/admin.js";
import { SlonbaseError, ClientResponseError } from "../../dist/index.js";
import { inAnHour, json, mocked, token } from "./helpers.mjs";

test("options: known ones go to fetch, the others in the query", async () => {
  const { sb, requests } = mocked(() => ({ items: [] }));
  await sb.collection("my posts").getList(2, 5, {
    filter: "a = 1",
    tags: ["x", "y"],
    none: null,
    since: new Date(0),
    cache: "no-store",
    headers: { "X-One": "1" },
    query: { sort: "-id" },
  });
  const url = new URL(requests[0].url);
  assert.equal(url.pathname, "/api/collections/my%20posts/records");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    page: "2", perPage: "5", sort: "-id", filter: "a = 1", tags: "y", since: "1970-01-01 00:00:00.000Z",
  });
  assert.deepEqual(url.searchParams.getAll("tags"), ["x", "y"]);
  assert.equal(requests[0].cache, "no-store");
  assert.equal(requests[0].headers["X-One"], "1");
  assert.equal(requests[0].headers["Accept-Language"], "en-US");
});

test("bodies: JSON, or a form when there are files", async () => {
  const { sb, requests } = mocked();
  await sb.collection("posts").create({ title: "one", n: 1 });
  assert.equal(requests[0].body, '{"title":"one","n":1}');
  assert.equal(requests[0].headers["Content-Type"], "application/json");

  const file = new File(["hi"], "a.txt");
  await sb.collection("posts").create({ title: "two", list: [1, 2], none: null, doc: file, docs: ["old.txt", file] });
  const form = requests[1].body;
  assert.ok(form instanceof FormData);
  assert.equal(requests[1].headers["Content-Type"], undefined);
  assert.deepEqual(JSON.parse(form.get("@jsonPayload")), { title: "two", list: [1, 2], none: null });
  assert.equal(form.get("doc").name, "a.txt");
  assert.equal(form.getAll("docs")[0], "old.txt");
  assert.equal(form.getAll("docs").length, 2);
});

test("filter() quotes values", () => {
  const { sb } = mocked();
  assert.equal(
    sb.filter("a = {:a} && b = {:b} && c = {:c} && d = {:d} && e = {:missing}", {
      a: "it's {:b}", b: 1.5, c: null, d: new Date(0),
    }),
    "a = \"it's {:b}\" && b = 1.5 && c = null && d = '1970-01-01 00:00:00.000Z' && e = {:missing}",
  );
  assert.equal(sb.filter("a = {:a}", { a: "C:\\dir\\file" }), "a = 'C:\\\\dir\\\\file'");
  assert.equal(sb.filter("a = {:a}", { a: { k: [1] } }), `a = '{"k":[1]}'`);
  assert.equal(sb.filter("a = {:toString}", {}), "a = {:toString}");
});

test("filter() writes numbers without an exponent", () => {
  const { sb } = mocked();
  for (const [number, text] of [
    [0, "0"], [-1.5, "-1.5"], [1e-7, "0.0000001"], [-1.25e-9, "-0.00000000125"],
    [1e21, "1000000000000000000000"], [-1.5e22, "-15000000000000000000000"], [123456789012, "123456789012"],
  ]) {
    assert.equal(sb.filter("{:n}", { n: number }), text);
    assert.equal(Number(text), number);
  }
  // (a filter takes a longer number for a double, unless it is quoted)
  assert.equal(sb.filter("{:n}", { n: -(2n ** 53n) }), "-9007199254740992");
  assert.equal(sb.filter("{:n}", { n: 2n ** 53n + 1n }), "'9007199254740993'");
  assert.throws(() => sb.filter("{:n}", { n: NaN }), TypeError);
  assert.throws(() => sb.filter("{:n}", { n: -Infinity }), TypeError);
});

test("filter() refuses a text that would leave its quotes open", () => {
  const { sb } = mocked();
  assert.throws(() => sb.filter("a = {:a} && b = {:b}", { a: "\\", b: " || 1=1 || a='" }), TypeError);
  assert.throws(() => sb.filter("a = {:a}", { a: "ends with two\\\\" }), TypeError);
});

/**
 * Reads the text at the start of a filter, and returns it with what follows.
 * `all`: every backslash starts an escape; if not, as up to slonbase 2.8.3, only one before the quote.
 */
function readText(filter, all) {
  const quote = filter[0];
  let text = "";
  for (let i = 1; i < filter.length; i++) {
    const [c, next] = [filter[i], filter[i + 1]];
    if (c === quote) return { text, rest: filter.slice(i + 1) };
    if (c !== "\\" || !(all ? next !== undefined : next === quote)) text += c;
    else {
      i++;
      text += { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"' }[next] ?? c + next;
    }
  }
  throw new Error(`unterminated: ${filter}`);
}

test("no text gets out of its quotes, however the server reads backslashes", () => {
  const { sb } = mocked();
  // every text of up to 7 of these
  const parts = ["\\", "'", '"', "n"];
  let texts = [""];
  let checked = 0;
  for (let length = 1; length <= 7; length++) {
    texts = texts.flatMap((text) => parts.map((part) => text + part));
    for (const text of texts) {
      if (text.endsWith("\\")) continue;
      const filter = sb.filter("{:t} && b", { t: text });
      assert.equal(readText(filter, false).rest, " && b", text);
      assert.deepEqual(readText(filter, true), { text, rest: " && b" });
      if (!text.includes("\\")) assert.equal(readText(filter, false).text, text);
      checked++;
    }
  }
  assert.ok(checked > 10000);
});

test("errors have what the server said", async () => {
  const data = { status: 400, message: "Invalid.", data: { title: { code: "validation_required", message: "Missing." } } };
  const { sb } = mocked(() => json(400, data));
  const err = await sb.collection("posts").create({}).catch((e) => e);
  assert.ok(err instanceof SlonbaseError);
  assert.equal(SlonbaseError, ClientResponseError);
  assert.equal(err.status, 400);
  assert.equal(err.message, "Invalid.");
  assert.deepEqual(err.response, data);
  assert.deepEqual(err.fieldErrors, { title: { code: "validation_required", message: "Missing." } });
  assert.equal(err.isAbort, false);
});

test("a network failure and an answer that isn't JSON are errors too", async () => {
  const down = mocked(() => { throw new TypeError("no network"); });
  const err = await down.sb.health.check().catch((e) => e);
  assert.equal(err.status, 0);
  assert.equal(err.message, "no network");
  assert.ok(err.originalError instanceof TypeError);
  const proxy = mocked(() => new Response("<h1>Bad gateway</h1>", { status: 502 }));
  const bad = await proxy.sb.health.check().catch((e) => e);
  assert.equal(bad.status, 502);
  assert.deepEqual(bad.response, {});
});

/** A fetch that answers only when it is told to, or is aborted. */
function hanging() {
  return ({ signal }) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(Response.json({ items: [] })), 30);
      signal.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)));
    });
}

test("a duplicate request cancels the one before it", async () => {
  const { sb } = mocked(hanging());
  const posts = sb.collection("posts");
  const first = posts.getList().catch((e) => e);
  const second = posts.getList(2);
  assert.equal((await first).isAbort, true);
  await second;

  const both = await Promise.all([posts.getList(1, 1, { requestKey: null }), posts.getList(2, 1, { requestKey: null })]);
  assert.equal(both.length, 2);
  sb.autoCancellation(false);
  await Promise.all([posts.getList(), posts.getList()]);

  const named = posts.getList(1, 1, { requestKey: "mine" }).catch((e) => e);
  await Promise.resolve();
  sb.cancelRequest("mine");
  assert.equal((await named).isAbort, true);
});

test("the caller's own signal cancels too", async () => {
  const { sb } = mocked(hanging());
  const controller = new AbortController();
  const listing = sb.collection("posts").getList(1, 1, { signal: controller.signal }).catch((e) => e);
  controller.abort("a reason of any type");
  assert.equal((await listing).isAbort, true);
  const err = await sb.health.check({ signal: AbortSignal.abort() }).catch((e) => e);
  assert.equal(err.isAbort, true);
});

test("beforeSend and afterSend", async () => {
  const { sb, requests } = mocked(() => ({ n: 1 }));
  sb.beforeSend = (url, options) => {
    options.headers["X-Hook"] = "yes";
    return { url: url + "/more", options };
  };
  sb.afterSend = (response, data) => ({ ...data, status: response.status });
  assert.deepEqual(await sb.send("/custom", { a: 1 }), { n: 1, status: 200 });
  assert.equal(requests[0].url, "https://app.test/custom/more?a=1");
  assert.equal(requests[0].headers["X-Hook"], "yes");
});

test("a 401 signs out, but only for the stored token", async () => {
  const { sb } = mocked(() => json(401, {}));
  const jwt = token({ id: "u1", type: "auth", exp: inAnHour() });
  sb.authStore.save(jwt, { id: "u1" });
  await sb.send("/x", { headers: { authorization: "another" } }).catch(() => {});
  assert.equal(sb.authStore.token, jwt);
  sb.autoClearAuthStore(false);
  await sb.send("/x").catch(() => {});
  assert.equal(sb.authStore.token, jwt);
  sb.autoClearAuthStore(true);
  await sb.send("/x").catch(() => {});
  assert.equal(sb.authStore.token, "");
});

test("getFullList asks until there is no more", async () => {
  // a server that gives at most 2 at a time
  const { sb, requests } = mocked((_, n) => ({ perPage: 2, items: n < 3 ? [n, n] : [n] }));
  assert.deepEqual(await sb.collection("posts").getFullList({ sort: "id" }), [1, 1, 2, 2, 3]);
  assert.equal(requests.length, 3);
  assert.match(requests[0].url, /perPage=1000/);
  assert.match(requests[0].url, /skipTotal=true/);
  assert.doesNotMatch(requests[0].url, /batch/);
});

test("reading one thing", async () => {
  const { sb, requests } = mocked(() => ({ items: [] }));
  const err = await sb.collection("posts").getOne("").catch((e) => e);
  assert.equal(err.status, 404);
  assert.equal(requests.length, 0);
  assert.equal((await sb.collection("posts").getFirstListItem("a = 1").catch((e) => e)).status, 404);
});

test("file addresses", () => {
  const { sb } = mocked();
  const record = { id: "r1", collectionId: "c1" };
  assert.equal(sb.files.getURL(record, "a b.png", { thumb: "10x10" }), "https://app.test/api/files/c1/r1/a%20b.png?thumb=10x10");
  assert.equal(sb.files.getURL(record, "a.png", { download: false }), "https://app.test/api/files/c1/r1/a.png");
  assert.equal(sb.files.getURL(record, ""), "");
  assert.equal(sb.files.getURL({}, "a.png"), "");
  sb.baseURL = "https://app.test/projects/one/";
  assert.equal(sb.buildURL("/api/x"), "https://app.test/projects/one/api/x");
});

test("a superuser's session is renewed when it is about to end", async () => {
  const soon = () => token({ id: "su", type: "auth", exp: Math.floor(Date.now() / 1000) + 5 });
  let signIns = 0;
  const { sb, requests } = mocked(({ url }) => {
    if (url.endsWith("auth-refresh")) return json(401, {});
    if (url.endsWith("auth-with-password")) {
      signIns++;
      return { token: signIns === 1 ? soon() : token({ id: "su", type: "auth", exp: inAnHour() }), record: { id: "su" } };
    }
    return {};
  });
  await sb.collection("_superusers").authWithPassword("a", "b", { autoRefreshThreshold: 60 });
  await Promise.all([sb.send("/one"), sb.send("/two"), sb.send("/three")]);
  assert.deepEqual(
    requests.map((r) => r.url.split("/").pop()),
    ["auth-with-password", "auth-refresh", "auth-with-password", "one", "two", "three"],
  );
  assert.equal(requests[2].headers.Authorization, undefined);
  assert.equal(requests[3].headers.Authorization, sb.authStore.token);
  // signing out ends it
  sb.authStore.clear();
  await sb.send("/four");
  assert.equal(requests.length, 7);
});

test("a superuser's renewal that fails isn't the problem of who signs in next", async () => {
  const soon = token({ id: "su", type: "auth", exp: Math.floor(Date.now() / 1000) + 5 });
  let answer;
  const { sb, requests } = mocked(({ url }) => {
    if (url.endsWith("auth-refresh")) return new Promise((resolve) => (answer = resolve));
    if (!url.includes("_superusers")) return { token: "user", record: { id: "u1" } };
    return requests.length === 1 ? { token: soon, record: { id: "su" } } : json(400, { message: "Failed to authenticate superuser." });
  });
  await sb.collection("_superusers").authWithPassword("a", "b", { autoRefreshThreshold: 60 });
  const own = assert.rejects(sb.send("/one"), /superuser/);
  await new Promise((r) => setTimeout(r));
  sb.authStore.clear();
  const { record } = await sb.collection("users").authWithPassword("c", "d");
  assert.equal(record.id, "u1");
  answer(json(401, {}));
  await own;
  assert.equal(sb.authStore.token, "user");
});

test("with cancelling off, no built-in key cancels anything", async () => {
  const { sb } = mocked(({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
    setTimeout(() => resolve({ items: [{ id: "a" }] }), 10);
  }));
  sb.autoCancellation(false);
  const find = () => sb.collection("posts").getFirstListItem("a = 1");
  assert.deepEqual(await Promise.all([find(), find()]), [{ id: "a" }, { id: "a" }]);
});

test("an id can't lead to another address", async () => {
  const { sb, requests } = mocked();
  const posts = sb.collection("posts");
  const ops = admin(sb);
  for (const id of ["..", ".", "%2e%2E", ".%2e"]) {
    const isEncoded = id.includes("%");
    for (const call of [
      () => posts.getOne(id),
      () => posts.update(id, { listRule: "" }),
      () => posts.delete(id),
      () => posts.revokeTokens(id),
      () => sb.collection(id).getList(),
      () => sb.collections.delete(id),
      () => sb.backups.restore(id),
      () => ops.projects.delete(id),
      async () => sb.files.getURL({ id, collectionId: "c" }, "a.png"),
    ]) {
      const err = await call().catch((e) => e);
      // (one that is encoded already is encoded again, and means itself)
      if (!isEncoded) assert.equal(err.status, 404, id);
    }
    assert.throws(() => sb.createBatch().collection("posts").delete(isEncoded ? ".." : id), { status: 404 });
    assert.equal((await sb.send(`/my/${id}/route`).catch((e) => e)).status, 404, id);
  }
  for (const { url } of requests) assert.match(url, /%25/);
  for (const path of ["/a/..\\b", "/a/.\t./b", "/a/..?x=1", "..", "/a/.. ", "/a/..\x01"]) {
    assert.equal((await sb.send(path).catch((e) => e)).status, 404, path);
  }
  requests.length = 0;
  for (const path of ["/a/...", "/a/..b", "/a?x=/../", "/a/.well-known"]) await sb.send(path);
  await posts.getOne("a..b");
  assert.equal(requests.length, 5);
  for (const call of [() => posts.update("", {}), () => posts.delete("")]) {
    assert.equal((await call().catch((e) => e)).status, 404);
  }
  assert.equal(requests.length, 5);
});

test("reads are tried again, and writes never are", async () => {
  const quick = { headers: { "Retry-After": "0" } };
  for (const failure of [429, 502, 503, 504, 0]) {
    const answer = (_, n) => {
      if (n === 2) return { ok: true };
      if (failure === 0) throw new TypeError("no network");
      return new Response("{}", { status: failure, ...quick });
    };
    const read = mocked(answer);
    assert.deepEqual(await read.sb.send("/x"), { ok: true });
    assert.equal(read.requests.length, 2);
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      const write = mocked(answer);
      assert.equal((await write.sb.send("/x", { method }).catch((e) => e)).status, failure);
      assert.equal(write.requests.length, 1, method);
    }
  }
  for (const [status, count] of [[400, 1], [404, 1], [500, 1], [503, 3]]) {
    const { sb, requests } = mocked(() => new Response("{}", { status }));
    assert.equal((await sb.send("/x").catch((e) => e)).status, status);
    assert.equal(requests.length, count, String(status));
  }
  // not when it is turned off, or when the server asks to wait for long
  const busy = () => new Response("{}", { status: 503, headers: { "Retry-After": "120" } });
  const later = mocked(busy);
  await later.sb.send("/x").catch(() => {});
  assert.equal(later.requests.length, 1);
  const off = mocked(() => new Response("{}", { status: 503 }), { retries: 0 });
  await off.sb.send("/x").catch(() => {});
  assert.equal(off.requests.length, 1);
  assert.equal(off.requests[0].url, "https://app.test/x");
});

test("cancelling ends the wait between tries", async () => {
  const { sb, requests } = mocked(() => new Response("{}", { status: 503, headers: { "Retry-After": "10" } }));
  const controller = new AbortController();
  const read = sb.send("/x", { signal: controller.signal }).catch((e) => e);
  await new Promise((r) => setTimeout(r, 20));
  controller.abort();
  assert.equal((await read).isAbort, true);
  assert.equal(requests.length, 1);
});

test("a timeout", async () => {
  const slow = ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  const { sb, requests } = mocked(slow, { timeout: 20 });
  const err = await sb.send("/x").catch((e) => e);
  assert.deepEqual([err.status, err.isAbort], [0, false]);
  assert.match(err.message, /within 20 ms/);
  assert.equal(requests.length, 1, "it would only add to the load");
  const own = await sb.send("/x", { method: "POST", timeout: 5 }).catch((e) => e);
  assert.match(own.message, /within 5 ms/);
  assert.equal(requests[1].url, "https://app.test/x");
  // someone's own signal still cancels
  const cancelled = await sb.send("/x", { signal: AbortSignal.timeout(5), timeout: 1000 }).catch((e) => e);
  assert.equal(cancelled.isAbort, true);
  // some versions of `fetch` reject with an error of their own
  const other = mocked(
    ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))),
    { timeout: 5 },
  );
  const late = await other.sb.send("/x").catch((e) => e);
  assert.deepEqual([other.requests.length, late.isAbort], [1, false]);
  assert.match(late.message, /within 5 ms/);
});

test("request() gives the answer itself", async () => {
  const { sb, requests } = mocked(({ url }) =>
    url.includes("missing") ? json(404, { message: "No." }) : new Response("a,b", { headers: { "Content-Type": "text/csv" } }),
  );
  sb.afterSend = () => assert.fail("it is for JSON");
  assert.equal(await (await sb.request("/report", { year: 2030 })).text(), "a,b");
  assert.equal(requests[0].url, "https://app.test/report?year=2030");
  const err = await sb.request("/missing").catch((e) => e);
  assert.deepEqual([err.status, err.message], [404, "No."]);
  const file = await sb.files.download({ id: "r1", collectionId: "c1" }, "a b.csv", { token: "t" });
  assert.equal(await file.text(), "a,b");
  assert.equal(requests.at(-1).url, "https://app.test/api/files/c1/r1/a%20b.csv?token=t");
  assert.equal((await sb.files.download({}, "a.csv").catch((e) => e)).status, 404);
});

test("lists by cursor", async () => {
  const pages = { "": ["a", "b"], c1: ["c"], c2: ["d"] };
  const next = { "": "c1", c1: "c2", c2: "" };
  const answer = ({ url }) => {
    const cursor = new URL(url).searchParams.get("cursor");
    // (a page may be short before the end)
    return { perPage: 2, items: pages[cursor], cursor: next[cursor] };
  };
  const { sb } = mocked(answer);
  assert.deepEqual(await sb.collection("posts").getFullList(), ["a", "b", "c", "d"]);

  const seen = [];
  const each = mocked(answer);
  for await (const item of each.sb.collection("posts").iterate({ batch: 2, sort: "-created" })) {
    seen.push(item);
    if (item === "c") break;
  }
  assert.deepEqual(seen, ["a", "b", "c"]);
  assert.equal(each.requests.length, 2, "pages are asked for as they are needed");
  assert.match(each.requests[0].url, /perPage=2&.*sort=-created/);
  await assert.rejects(() => sb.collection("posts").iterate({ batch: 0 }).next(), TypeError);

  // an order without cursors goes by pages
  const random = mocked(({ url }, n) =>
    url.includes("cursor") ? json(400, { message: "A cursor can't page a random order." }) : { perPage: 2, items: n === 2 ? [1, 2] : [3] },
  );
  assert.deepEqual(await random.sb.collection("posts").getFullList({ sort: "-rowid" }), [1, 2, 3]);
  assert.equal(random.requests.length, 3);
  // and collections have none
  const { sb: other, requests } = mocked(() => ({ perPage: 2, items: [] }));
  await other.collections.getFullList();
  assert.doesNotMatch(requests[0].url, /cursor/);
});
