import assert from "node:assert/strict";
import { test } from "node:test";
import { admin } from "slonbase/admin";
import { mocked } from "./helpers.mjs";

test("requests of the admin services", async () => {
  const { sb, requests } = mocked(() => ({ items: [] }));
  const ops = admin(sb);
  await ops.projects.delete("a b", { backup: false });
  await ops.projects.getFullList();
  await ops.templates.send("t1", { to: "a@b.co" }, { idempotencyKey: "k1", headers: { "X-A": "1" } });
  await ops.automations.run("user:abc");
  await ops.jobs.getRuns({ job: "user:abc", limit: 5 });
  await ops.branding.upload(new Blob(["x"], { type: "image/png" }));
  await ops.extensions.updateSettings("shop", { a: 1 });
  assert.deepEqual(
    requests.map(({ method, url }) => `${method} ${url.replace("https://app.test/api", "")}`),
    [
      "DELETE /projects/a%20b?backup=false&confirm=a%20b",
      "GET /projects",
      "POST /templates/t1/send",
      "POST /automations/user%3Aabc",
      "GET /jobs/runs?job=user%3Aabc&limit=5",
      "POST /branding/assets",
      "PATCH /extensions/settings/shop",
    ],
  );
  assert.equal(requests[2].headers["Idempotency-Key"], "k1");
  assert.equal(requests[2].headers["X-A"], "1");
  assert.equal(requests[2].body, '{"to":"a@b.co"}');
  assert.ok(requests[5].body.get("file") instanceof Blob);
  assert.equal(requests[6].body, '{"values":{"a":1}}');
  assert.equal(ops.branding.getURL("i1"), "https://app.test/api/branding/assets/i1");
});

test("two emails at once are both sent, and an empty id names nothing", async () => {
  const { sb, requests } = mocked(() => new Promise((resolve) => setTimeout(resolve, 5, { queued: true })));
  const { templates, projects, team } = admin(sb);
  await Promise.all([templates.send("t", { to: "a@b.co" }), templates.send("t", { to: "b@b.co" })]);
  assert.equal(requests.length, 2);
  await assert.rejects(projects.delete(""), TypeError);
  await assert.rejects(team.deleteKey(""), TypeError);
  assert.equal(requests.length, 2);
});
