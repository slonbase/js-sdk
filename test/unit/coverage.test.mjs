import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { admin } from "../../dist/admin.js";
import { mocked } from "./helpers.mjs";

test("there is a method for every endpoint of the API reference", async () => {
  const wanted = readFileSync("test/unit/endpoints.txt", "utf8").split("\n").filter((line) => line && !line.startsWith("#"));
  const connected = new TextEncoder().encode('event: PB_CONNECT\ndata: {"clientId":"c1"}\n\n');
  const answer = ({ url, method }) =>
    url.endsWith("/api/realtime") && method !== "POST"
      ? new Response(new ReadableStream({ start: (c) => c.enqueue(connected) }))
      : { items: [{ id: "x" }], token: "t", record: { id: "x" } };
  const { sb, requests } = mocked(answer);
  const [c, ops] = [sb.collection("ID"), admin(sb)];

  const calls = [
    c.getList(), c.getOne("ID"), c.create({}), c.update("ID", {}), c.upsert({}), c.delete("ID"), c.aggregate(),
    c.getHistory("ID"), c.importRecords([]), c.refresh(), c.revokeTokens("ID"), c.listAuthMethods(),
    c.authWithPassword("a", "b"), c.authWithOTP("a", "b"), c.authWithOAuth2Code("a", "b", "c", "d"), c.authRefresh(),
    c.requestOTP("a"), c.impersonate("ID"), c.requestVerification("a"), c.confirmVerification("a"),
    c.requestPasswordReset("a"), c.confirmPasswordReset("a", "b", "b"), c.requestEmailChange("a"), c.confirmEmailChange("a", "b"),
    sb.createBatch().send(), sb.files.getToken(), sb.files.download({ id: "ID", collectionId: "ID" }, "ID"),
    sb.collections.getList(), sb.collections.getOne("ID"), sb.collections.create({}), sb.collections.update("ID", {}),
    sb.collections.delete("ID"), sb.collections.truncate("ID"), sb.collections.import([]), sb.collections.getScaffolds(),
    sb.collections.getAllOAuth2Providers(), sb.collections.dryRunViewQuery("a"), sb.collections.getCounts(), sb.collections.getTimeSeries(),
    sb.settings.getAll(), sb.settings.update({}), sb.settings.testS3(), sb.settings.testEmail("a", "b", "c"),
    sb.settings.generateAppleClientSecret("a", "b", "c", "d", 1), sb.settings.previewMail({}),
    sb.settings.explainRateLimits({ method: "GET", path: "/" }),
    sb.logs.getList(), sb.logs.getOne("ID"), sb.logs.getStats(), sb.logs.truncate(),
    sb.backups.getFullList(), sb.backups.create(), sb.backups.upload({}), sb.backups.restore("ID"), sb.backups.delete("ID"),
    sb.backups.download("ID"), sb.crons.getFullList(), sb.crons.run("ID"), sb.sql.run("a"), sb.sql.getStatus(), sb.health.check(),
    ops.projects.getFullList(), ops.projects.create({}), ops.projects.getOne("ID"), ops.projects.update("ID", {}),
    ops.projects.delete("ID"), ops.projects.restart("ID"), ops.projects.getSettings("ID"), ops.projects.updateSettings("ID", {}),
    ops.projects.getOverview(),
    ops.team.getAll(), ops.team.getMe(), ops.team.setRole("ID", "viewer"), ops.team.createKey({ name: "a" }), ops.team.deleteKey("ID"),
    ops.automations.getFullList(), ops.automations.create({}), ops.automations.update("ID", {}), ops.automations.delete("ID"),
    ops.automations.run("ID"), ops.automations.preview({}), ops.jobs.getRuns(),
    ops.templates.getFullList(), ops.templates.create({}), ops.templates.update("ID", {}), ops.templates.delete("ID"),
    ops.templates.preview({}), ops.templates.test("ID", "a"), ops.templates.send("ID", { to: "a" }),
    ops.branding.getFullList(), ops.branding.upload(new Blob(["a"])), ops.branding.rename("ID", "a"), ops.branding.delete("ID"),
    ops.extensions.getAll(), ops.extensions.getSettings(), ops.extensions.updateSettings("ID", {}),
    ops.system.getStatus(), ops.system.getWarnings(), ops.system.getStorage(), ops.system.clearThumbs(),
  ];
  await Promise.allSettled(calls);
  await (await c.subscribe("*", () => {}))();
  requests.push({ method: "GET", url: ops.branding.getURL("ID") });

  const seen = new Set(requests.map(({ method = "GET", url }) => `${method} ${new URL(url).pathname}`));
  const missing = wanted.filter((line) => !seen.has(line.replace(/\{\w+\}/g, "ID")));
  assert.deepEqual(missing, []);
});
