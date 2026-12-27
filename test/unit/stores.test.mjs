import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { inspect } from "node:util";
import Slonbase, { AsyncAuthStore, BaseAuthStore, LocalAuthStore, isTokenExpired } from "../../dist/index.js";
import { inAnHour, token } from "./helpers.mjs";

const jwt = (more) => token({ id: "u1", type: "auth", collectionId: "c1", exp: inAnHour(), ...more });
const user = { id: "u1", collectionId: "c1", collectionName: "users", email: "ann@example.com", name: "Änn" };

test("who is signed in", () => {
  const store = new BaseAuthStore();
  assert.equal(store.isValid, false);
  store.save(jwt(), user);
  assert.equal(store.isValid, true);
  assert.equal(store.isSuperuser, false);
  assert.equal(store.model, store.record);
  store.save(jwt({ collectionId: "pbc_3142635823" }));
  assert.equal(store.isSuperuser, true);
  store.save(jwt({ exp: 1 }), user);
  assert.equal(store.isValid, false);
  store.save("sb_an_api_key");
  assert.equal(store.isValid, true);
  assert.equal(store.isSuperuser, true);
  assert.equal(isTokenExpired(jwt(), 7200), true);
  assert.equal(isTokenExpired("garbage"), true);
});

test("onChange", () => {
  const store = new BaseAuthStore();
  const seen = [];
  const stop = store.onChange((t, record) => seen.push(record?.id ?? null), true);
  store.save(jwt(), user);
  store.clear();
  stop();
  store.save(jwt(), user);
  assert.deepEqual(seen, [null, "u1", null]);
});

test("cookies there and back", () => {
  const store = new BaseAuthStore();
  store.save(jwt(), user);
  const cookie = store.exportToCookie();
  assert.match(cookie, /^slonbase_auth=.*; Path=\/; Expires=.*; HttpOnly; Secure; SameSite=Strict$/);
  const other = new BaseAuthStore();
  other.loadFromCookie(`a=b; ${cookie.split(";")[0]}; c=d`);
  assert.deepEqual(other.record, user);
  assert.equal(other.token, store.token);
  // PocketBase's cookie
  other.loadFromCookie(`pb_auth=${encodeURIComponent(JSON.stringify({ token: jwt(), model: user }))}`);
  assert.deepEqual(other.record, user);
  other.loadFromCookie("slonbase_auth=%7Bbroken");
  assert.equal(other.token, "");
  // cut down to what a cookie holds
  store.save(jwt(), { ...user, bio: "x".repeat(5000) });
  const small = store.exportToCookie({ httpOnly: false });
  assert.ok(small.length < 4096);
  assert.doesNotMatch(small, /HttpOnly/);
  store.clear();
  // (an empty one stays, and hides PocketBase's, which would sign in again)
  const empty = store.exportToCookie();
  assert.match(empty, /; Max-Age=34560000;/);
  // (one of the app's own is deleted, and so is ours when it is asked for)
  for (const gone of [store.exportToCookie({}, "mine"), store.exportToCookie({ expires: new Date(0) })]) {
    assert.match(gone, /Expires=Thu, 01 Jan 1970/);
    assert.doesNotMatch(gone, /Max-Age/);
  }
  other.loadFromCookie(`pb_auth=${encodeURIComponent(JSON.stringify({ token: jwt(), model: user }))}; ${empty.split(";")[0]}`);
  assert.equal(other.token, "");
  store.save(token({ exp: 1e300 }));
  assert.doesNotMatch(store.exportToCookie(), /Expires/);
  assert.throws(() => store.exportToCookie({ path: "/; Domain=evil.test" }), TypeError);
});

function browser(entries = {}) {
  const map = new Map(Object.entries(entries));
  const listeners = [];
  const localStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
  globalThis.window = { localStorage, addEventListener: (_, listener) => listeners.push(listener) };
  return { map, localStorage, fire: (key) => listeners.forEach((l) => l({ key, storageArea: localStorage })) };
}
afterEach(() => delete globalThis.window);

test("local storage, and other tabs", () => {
  const page = browser();
  const store = new LocalAuthStore();
  store.save(jwt(), user);
  assert.deepEqual(new LocalAuthStore().record, user);
  const seen = [];
  store.onChange((t) => seen.push(t));
  page.map.delete("slonbase_auth");
  page.fire("something_else");
  page.fire("slonbase_auth");
  assert.deepEqual(seen, [""]);
  assert.equal(store.record, null);
});

test("the entry of the PocketBase SDK can be used", () => {
  const page = browser({ pocketbase_auth: JSON.stringify({ token: jwt(), record: user }) });
  assert.deepEqual(new LocalAuthStore("pocketbase_auth").record, user);
  // (nothing says which server it is for, so it isn't used unasked)
  assert.equal(new Slonbase("https://app.test").authStore.token, "");
  new LocalAuthStore("pocketbase_auth").clear();
  assert.equal(page.map.size, 0);
});

test("each server has its own sign-in", () => {
  const { map } = browser({ slonbase_auth: JSON.stringify({ token: "sb_shared", record: null }) });
  const one = new Slonbase("https://one.test/");
  one.authStore.save("sb_one");
  const two = new Slonbase("https://two.test");
  assert.equal(two.authStore.token, "");
  two.authStore.save(jwt(), user);
  assert.equal(new Slonbase("https://one.test/p/shop").authStore.token, "");
  assert.equal(new Slonbase("https://one.test").authStore.token, "sb_one");
  assert.equal(new LocalAuthStore().token, "sb_shared", "a store of one's own is left alone");
  assert.deepEqual([...map.keys()].sort(), ["slonbase_auth", "slonbase_auth:https://one.test", "slonbase_auth:https://two.test"]);
});

test("a printed store or client doesn't show the token", () => {
  const sb = new Slonbase("https://app.test");
  sb.authStore.save("sb_secret");
  assert.match(inspect(sb, { depth: 9 }), /LocalAuthStore <API key>/);
  sb.authStore.save(jwt(), user);
  assert.ok(!inspect(sb, { depth: 9 }).includes(sb.authStore.token));
});

test("a storage that fails doesn't stop a sign-in", () => {
  browser();
  window.localStorage.setItem = () => { throw new Error("full"); };
  const store = new LocalAuthStore();
  store.save(jwt(), user);
  assert.equal(store.isValid, true);
});

test("asynchronous storage", async () => {
  const saved = [];
  const store = new AsyncAuthStore({
    save: async (text) => void (await new Promise((r) => setTimeout(r, saved.length ? 0 : 20)), saved.push(text)),
    initial: Promise.resolve(JSON.stringify({ token: jwt(), record: user })),
  });
  await store.ready;
  assert.deepEqual(store.record, user);
  assert.deepEqual(saved, [], "what was read isn't written back");
  store.save("a.b.c");
  store.clear();
  for (let i = 0; i < 200 && saved.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(saved, ['{"token":"a.b.c","record":null}', ""]);
  // a sign-in made meanwhile wins
  const late = new AsyncAuthStore({ save: async () => {}, initial: new Promise((r) => setTimeout(r, 5, '{"token":"old"}')) });
  late.save("new");
  await late.ready;
  assert.equal(late.token, "new");
});

test("a listener that throws keeps nobody from signing out", async () => {
  const saved = [];
  const store = new AsyncAuthStore({ save: async (text) => void saved.push(text) });
  store.save(jwt(), user);
  const told = [];
  store.onChange(() => { throw new Error("a bug"); });
  store.onChange((t) => told.push(t));
  assert.throws(() => store.clear(), /a bug/);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(saved.at(-1), "");
  assert.deepEqual(told, [""]);
});

test("two clients of a server on one page", () => {
  browser();
  const [one, two] = [new Slonbase("https://app.test"), new Slonbase("https://app.test")];
  const other = new Slonbase("https://other.test");
  const seen = [];
  two.authStore.onChange((t) => seen.push(t));
  other.authStore.onChange((t) => seen.push(t));
  one.authStore.save(jwt(), user);
  assert.deepEqual(two.authStore.record, user);
  one.authStore.clear();
  assert.equal(two.authStore.token, "");
  assert.deepEqual(seen, [jwt(), ""]);
  // a storage that is full doesn't sign the other one out
  window.localStorage.setItem = () => { throw new Error("full"); };
  one.authStore.save("sb_new");
  assert.equal(two.authStore.token, "sb_new");
  assert.deepEqual(seen, [jwt(), "", "sb_new"]);
  // only the record is another one
  one.authStore.save("sb_new", user);
  one.authStore.save("sb_new", { ...user });
  assert.deepEqual(seen, [jwt(), "", "sb_new", "sb_new"]);
});

test("a listener that signs out while the clients of a page are told", () => {
  const { localStorage } = browser();
  const stores = [1, 2, 3].map(() => new Slonbase("https://app.test").authStore);
  stores[1].onChange((token) => { if (token) stores[1].clear(); });
  stores[0].save(jwt(), user);
  assert.deepEqual(stores.map((store) => store.token), ["", "", ""]);
  assert.equal(localStorage.length ?? 0, 0);
});

test("a listener of another client that throws", async () => {
  browser();
  const [one, two, three] = [1, 2, 3].map(() => new Slonbase("https://app.test"));
  one.authStore.save(jwt(), user);
  two.authStore.onChange(() => { throw new Error("a bug"); });
  const errors = [];
  const listeners = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", (error) => errors.push(error.message));
  try {
    one.authStore.clear();
    await new Promise((r) => setTimeout(r, 10));
  } finally {
    process.removeAllListeners("uncaughtException");
    for (const listener of listeners) process.on("uncaughtException", listener);
  }
  assert.deepEqual(errors, ["a bug"]);
  assert.equal(three.authStore.token, "");
});

test("a full storage doesn't bring back who was signed in before", () => {
  const { map } = browser();
  const store = new LocalAuthStore();
  store.save(jwt(), user);
  window.localStorage.setItem = () => { throw new Error("full"); };
  store.save("other");
  assert.equal(map.size, 0);
  assert.equal(new LocalAuthStore().token, "");
});
