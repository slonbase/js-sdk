import assert from "node:assert/strict";
import { test } from "node:test";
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
  assert.equal(sb.filter("a = {:a}", { a: "C:\\dir\\file" }), "a = 'C:\\dir\\file'");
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
 * `all`: every backslash starts an escape; if not, only one before the quote.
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
      assert.equal(readText(filter, true).rest, " && b", text);
      if (!text.includes("\\")) {
        assert.equal(readText(filter, false).text, text);
        assert.equal(readText(filter, true).text, text);
      }
      if (!/\\['"]/.test(text)) assert.equal(readText(filter, false).text, text);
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

test("with cancelling off, no built-in key cancels anything", async () => {
  const { sb } = mocked(({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
    setTimeout(() => resolve({ items: [{ id: "a" }] }), 10);
  }));
  sb.autoCancellation(false);
  const find = () => sb.collection("posts").getFirstListItem("a = 1");
  assert.deepEqual(await Promise.all([find(), find()]), [{ id: "a" }, { id: "a" }]);
});
