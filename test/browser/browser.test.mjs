// The script file in a real page: script tag, local storage, realtime and the OAuth2 popup.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { admin, open, uid, URL_ } from "../server/helpers.mjs";

const users = uid("people");
let root, browser, pages, provider;

const listen = (handler) =>
  new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => (server.closeAllConnections(), server.close()) }));
  });

before(async () => {
  root = await admin();
  const script = await readFile(new URL("../../dist/slonbase.global.js", import.meta.url));
  // the app's page, on another origin than the server
  pages = await listen((req, res) => {
    if (req.url === "/slonbase.js") return res.setHeader("Content-Type", "text/javascript").end(script);
    res.setHeader("Content-Type", "text/html").end(`<!doctype html><script src="/slonbase.js"></script><button>Sign in</button>`);
  });
  // an OpenID provider that says yes to everyone
  provider = await listen((req, res) => {
    const url = new URL(req.url, "http://provider");
    const answer = (body) => res.setHeader("Content-Type", "application/json").end(JSON.stringify(body));
    if (url.pathname === "/token") return answer({ access_token: "t", token_type: "Bearer" });
    if (url.pathname === "/user") return answer({ sub: "42", email: "ann@example.com", email_verified: true, name: "Ann" });
    const back = new URL(url.searchParams.get("redirect_uri"));
    back.searchParams.set("code", "a-code");
    back.searchParams.set("state", url.searchParams.get("state"));
    res.writeHead(302, { Location: back.href }).end();
  });
  await root.collections.create({
    name: users,
    type: "auth",
    ...open,
    oauth2: {
      enabled: true,
      providers: [{ name: "oidc", clientId: "id", clientSecret: "secret", authURL: `${provider.url}/auth`, tokenURL: `${provider.url}/token`, userInfoURL: `${provider.url}/user` }],
    },
  });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  pages?.close();
  provider?.close();
  await root?.collections.delete(users);
});

async function newPage() {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (err) => page.errors.push(err.message));
  await page.goto(pages.url);
  return page;
}

test("a script tag, realtime and a kept sign-in", async () => {
  const page = await newPage();
  const seen = await page.evaluate(async ([url, users]) => {
    const sb = (window.sb = new Slonbase(url));
    if (!(new Slonbase.SlonbaseError() instanceof Error)) throw new Error("exports");
    const got = new Promise((resolve) => sb.collection(users).subscribe("*", (e) => resolve(e.record.id)).then(() => {
      sb.collection(users).create({ id: "browseruser0001", email: "b@example.com", password: "a-long-password", passwordConfirm: "a-long-password" });
    }));
    const id = await got;
    await sb.collection(users).authWithPassword("b@example.com", "a-long-password");
    return id;
  }, [URL_, users]);
  assert.equal(seen, "browseruser0001");
  await page.reload();
  assert.equal(await page.evaluate((url) => new Slonbase(url).authStore.record.id, URL_), seen);
  // as the PocketBase SDK would have left it
  await page.evaluate((url) => {
    localStorage.setItem("pocketbase_auth", localStorage.getItem(`slonbase_auth:${url}`));
    localStorage.removeItem(`slonbase_auth:${url}`);
  }, URL_);
  await page.reload();
  const adopted = await page.evaluate(async ([url, users]) => (await new Slonbase(url, new Slonbase.LocalAuthStore("pocketbase_auth")).collection(users).authRefresh()).record.id, [URL_, users]);
  assert.equal(adopted, seen);
  assert.deepEqual(page.errors, []);
});

test("signing in with OAuth2 in a popup", async () => {
  const page = await newPage();
  await page.evaluate(([url, users]) => {
    const sb = (window.sb = new Slonbase(url));
    document.querySelector("button").onclick = () => {
      window.result = sb.collection(users).authWithOAuth2({ provider: "oidc" }).then((r) => ({ email: r.meta.email, id: r.record.id }), (e) => ({ error: e.message }));
    };
  }, [URL_, users]);
  const popup = page.waitForEvent("popup");
  await page.click("button");
  const window_ = await popup;
  const result = await page.evaluate(() => window.result);
  assert.equal(result.error, undefined);
  assert.equal(result.email, "ann@example.com");
  assert.equal(await page.evaluate(() => sb.authStore.record.id), result.id);
  if (!window_.isClosed()) await window_.waitForEvent("close");
  assert.deepEqual(page.errors, []);
});

test("cancelling an OAuth2 sign-in", async () => {
  const page = await newPage();
  const result = await page.evaluate(async ([url, users]) => {
    const sb = new Slonbase(url);
    const signIn = sb.collection(users).authWithOAuth2({ provider: "oidc", requestKey: "oauth", urlCallback: () => sb.cancelRequest("oauth") });
    return signIn.then(() => "signed in", (e) => e.isAbort);
  }, [URL_, users]);
  assert.equal(result, true);
});
