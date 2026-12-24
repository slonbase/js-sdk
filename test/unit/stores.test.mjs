import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { AsyncAuthStore, BaseAuthStore, LocalAuthStore, isTokenExpired } from "../../dist/index.js";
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
  assert.match(store.exportToCookie(), /1970/);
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

test("a sign-in of the PocketBase SDK is taken over once", () => {
  const page = browser({ pocketbase_auth: JSON.stringify({ token: jwt(), record: user }) });
  const store = new LocalAuthStore();
  assert.deepEqual(store.record, user);
  assert.deepEqual([...page.map.keys()], ["slonbase_auth"]);
  store.clear();
  assert.equal(new LocalAuthStore().token, "", "signing out lasts");
  // one that ran out is left alone, and so is everything for a store of another name
  const old = browser({ pocketbase_auth: JSON.stringify({ token: jwt({ exp: 1 }), record: user }) });
  assert.equal(new LocalAuthStore().token, "");
  assert.equal(new LocalAuthStore("mine").token, "");
  assert.deepEqual([...old.map.keys()], ["pocketbase_auth"]);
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
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(saved, ['{"token":"a.b.c","record":null}', ""]);
  // a sign-in made meanwhile wins
  const late = new AsyncAuthStore({ save: async () => {}, initial: new Promise((r) => setTimeout(r, 5, '{"token":"old"}')) });
  late.save("new");
  await late.ready;
  assert.equal(late.token, "new");
});
