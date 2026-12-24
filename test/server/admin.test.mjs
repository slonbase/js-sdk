import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { before, test } from "node:test";
import { admin as adminServices } from "slonbase/admin";
import { EMAIL, PASSWORD, URL_, admin, client, eventually, open, uid } from "./helpers.mjs";

let root, ops;
before(async () => {
  root = await admin();
  ops = adminServices(root);
});

test("the team and its API keys", async (t) => {
  const me = await ops.team.getMe();
  assert.deepEqual([me.email, me.role], [EMAIL, "owner"]);
  const name = uid("key");
  const key = await ops.team.createKey({ name, role: "viewer", expiresDays: 2, allowedIPs: ["127.0.0.1"] });
  t.after(() => ops.team.deleteKey(key.id));
  assert.ok(Date.parse(key.expires) > Date.now() + 86_400_000);

  const server = client();
  server.authStore.save(key.key);
  assert.equal((await adminServices(server).team.getMe()).role, "viewer");
  await assert.rejects(adminServices(server).team.createKey({ name: "more" }), { status: 403 });

  const team = await ops.team.getAll();
  assert.ok(team.apiKeys.some((k) => k.id === key.id && k.name === name && !("key" in k)));
  assert.equal((await ops.team.setRole(me.id, "owner")).role, "owner");
});

test("a member of the team", async () => {
  const email = `${uid("ann")}@example.com`;
  const { id } = await ops.team.addMember({ email, password: PASSWORD, role: "viewer" });
  const ann = client();
  await ann.collection("_superusers").authWithPassword(email, PASSWORD);
  assert.equal((await adminServices(ann).team.getMe()).role, "viewer");
  await assert.rejects(ops.team.addMember({ email, password: PASSWORD }), TypeError);
  await ops.team.removeMember(id);
  assert.ok(!(await ops.team.getAll()).members.some((m) => m.id === id));
});

test("what the server says about itself", async () => {
  const { counts } = await root.collections.getCounts();
  assert.ok(Object.values(counts).every((n) => typeof n === "number"));
  assert.ok("timescaledb" in (await root.collections.getTimeSeries()));
  const mail = await root.settings.previewMail({ subject: "Hello", body: "<p>There</p>" });
  assert.equal(mail.subject, "Hello");
  assert.match(mail.html, /There/);
  const limits = await root.settings.explainRateLimits({ method: "GET", path: "/api/health" });
  assert.equal(limits.enabled, false);
  assert.ok(Array.isArray(limits.rules));
  assert.equal((await root.sql.getStatus()).enabled, true);
  const { rows, truncated } = await root.sql.run("SELECT generate_series(1, 5)", { maxRows: 2 });
  assert.deepEqual([rows.length, truncated], [2, true]);
});

test("downloading a backup", async (t) => {
  const key = `${uid("b")}.zip`;
  await root.backups.create(key);
  t.after(() => root.backups.delete(key));
  const zip = new Uint8Array(await (await root.backups.download(key)).arrayBuffer());
  assert.equal(String.fromCharCode(...zip.slice(0, 2)), "PK");
});

test("a project from its making to its end", async () => {
  const name = uid("shop").replace("_", "-");
  const made = await ops.projects.create({ name, superuserEmail: EMAIL, superuserPassword: PASSWORD });
  assert.deepEqual([made.name, made.path, made.status], [name, `/p/${name}/`, "ready"]);
  assert.ok((await ops.projects.getFullList()).some((p) => p.name === name));
  assert.deepEqual((await ops.projects.update(name, { hosts: [`${name}.example.com`] })).hosts, [`${name}.example.com`]);
  await ops.projects.updateSettings(name, { meta: { appName: "The shop" } });
  assert.equal((await ops.projects.getSettings(name)).meta.appName, "The shop");
  await ops.projects.restart(name);

  const inside = client(`${URL_}/p/${name}`);
  await eventually(() => inside.health.check().catch(() => false));
  await inside.collection("_superusers").authWithPassword(EMAIL, PASSWORD);
  assert.deepEqual((await ops.projects.getOverview()).map((p) => p.name).slice(0, 1), ["main"]);

  const gone = await ops.projects.delete(name, { backup: false });
  assert.equal(gone.databaseKept, null);
  await assert.rejects(ops.projects.getOne(name), { status: 404 });
});

test("an automation and its runs", async (t) => {
  const name = uid("people");
  await root.collections.create({ name, type: "base", fields: [{ name: "title", type: "text" }] });
  t.after(() => root.collections.delete(name));
  const config = { steps: [{ name: "find", type: "query", config: { collection: name } }] };
  const body = { name: uid("job"), type: "steps", expression: "0 3 * * *", enabled: true, config };
  assert.ok(await ops.automations.preview(body));
  const job = await ops.automations.create(body);
  assert.ok(job.next);
  await ops.automations.run(job.id);
  const run = await eventually(async () => (await ops.jobs.getRuns({ job: job.id, status: "ok" })).items[0]);
  assert.deepEqual([run.job, run.trigger, run.meta.steps[0].name], [job.id, "manual", "find"]);
  const trigger = { type: "record", collection: name, actions: ["create"] };
  assert.equal((await ops.automations.update(job.id, { trigger })).trigger.type, "record");
  assert.ok((await ops.automations.getFullList()).some((j) => j.id === job.id && j.lastRun.status === "ok"));
  await ops.automations.delete(job.id);
  assert.ok(!(await ops.automations.getFullList()).some((j) => j.id === job.id));
});

test("email templates", async () => {
  const made = await ops.templates.create({ name: uid("hello"), subject: "Hi {{ name }}", body: "<b>{{ name }}</b>" });
  assert.equal((await ops.templates.update(made.id, { sample: { name: "Ann" } })).sample.name, "Ann");
  assert.ok((await ops.templates.getFullList()).some((x) => x.id === made.id));
  const shown = await ops.templates.preview({ subject: made.subject, body: made.body, data: { name: "<Ann>" } });
  assert.match(shown.html, /<b>&lt;Ann&gt;<\/b>/);
  // (this server has no mail server, and says so)
  await assert.rejects(ops.templates.send(made.id, { to: "a@example.com" }), (e) => /SMTP/.test(e.fieldErrors.to.message));
  await assert.rejects(ops.templates.test(made.id, "a@example.com"), /SMTP/);
  await ops.templates.delete(made.id);
});

test("branding, extensions and the system", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const image = await ops.branding.upload(new File([png], "logo.png", { type: "image/png" }));
  assert.equal((await ops.branding.rename(image.id, "The logo")).name, "The logo");
  assert.equal((await ops.branding.getFullList()).find((i) => i.id === image.id).size, png.length);
  assert.equal((await fetch(ops.branding.getURL(image.id))).headers.get("content-type"), "image/png");
  await ops.branding.delete(image.id);

  const loaded = await ops.extensions.getAll();
  assert.ok(loaded.hooks.routes.some((route) => route.path.startsWith("/test-publish")));
  assert.ok(Array.isArray(await ops.extensions.getSettings()));
  const status = await ops.system.getStatus();
  assert.match(status.version, /^\d+\.\d+/);
  assert.ok(status.checks.some((check) => check.id === "database" && check.status === "ok"));
  assert.ok(Array.isArray(await ops.system.getWarnings()));
  assert.equal((await ops.system.getStorage()).kind, "local");
  assert.equal(typeof (await ops.system.clearThumbs()).bytes, "number");
});

test("the generated types are those of what the server sends", async (t) => {
  const [people, things, totals] = [uid("people"), uid("things"), uid("totals")];
  const users = await root.collections.create({ name: people, type: "auth", ...open, fields: [] });
  await root.collections.create({
    name: things,
    type: "base",
    // (expanded backwards as one record, by a server after 2.8.3)
    indexes: [`CREATE UNIQUE INDEX i_${things} ON ${things} (only) WHERE only != ''`],
    ...open,
    fields: [
      { name: "title", type: "text", required: true, help: "What it is" },
      { name: "html", type: "editor" },
      { name: "n", type: "number" },
      { name: "large", type: "number", storage: "bigint" },
      { name: "price", type: "number", storage: "decimal", precision: 10, scale: 2 },
      { name: "twice", type: "number", generated: "n * 2" },
      { name: "on", type: "bool" },
      { name: "mail", type: "email" },
      { name: "link", type: "url" },
      { name: "due", type: "date" },
      { name: "one", type: "select", values: ["a", "b c"], maxSelect: 1 },
      { name: "some", type: "select", values: ["a", "b"], maxSelect: 2 },
      { name: "data", type: "json" },
      { name: "file", type: "file", maxSelect: 1 },
      { name: "files", type: "file", maxSelect: 3 },
      { name: "place", type: "geoPoint" },
      ...(process.env.TEST_VECTOR ? [{ name: "v", type: "vector", dimensions: 2 }] : []),
      { name: "owner", type: "relation", collectionId: users.id, maxSelect: 1 },
      { name: "others", type: "relation", collectionId: users.id, maxSelect: 3 },
      { name: "secret", type: "text", hidden: true },
      { name: "only", type: "relation", collectionId: users.id, maxSelect: 1 },
      { name: "created", type: "autodate", onCreate: true },
    ],
  });
  await root.collections.create({ name: totals, type: "view", viewQuery: `SELECT id, price, count(*) AS c FROM ${things} GROUP BY id` });
  t.after(async () => {
    for (const name of [totals, things, people]) await root.collections.delete(name);
  });

  const user = await root.collection(people).create({ email: `${people}@example.com`, password: PASSWORD, passwordConfirm: PASSWORD });
  await root.collection(things).create({ title: "empty" });
  const full = {
    title: "full", n: 1.5, large: "9007199254740993", price: "1.50", on: true, due: new Date(0), one: "b c", some: ["a"],
    data: { a: 1 }, file: new File(["x"], "a.txt"), files: [new File(["y"], "b.txt")], place: { lon: 1, lat: 2 },
    owner: user.id, others: user.id, only: user.id,
  };
  await root.collection(things).create(full);

  const dir = ".run/types";
  mkdirSync(dir, { recursive: true });
  const env = { PATH: process.env.PATH, SLONBASE_URL: URL_, SLONBASE_EMAIL: EMAIL, SLONBASE_PASSWORD: PASSWORD };
  execFileSync("bin/slonbase-js.mjs", ["types", "--out", `${dir}/schema.ts`], { env, stdio: "pipe" });
  assert.match(readFileSync(`${dir}/schema.ts`, "utf8"), /\/\*\* What it is \*\/\n  title: string;/);

  // an object literal with a field too many, too few or of another type doesn't compile
  const expand = { expand: "owner,others" };
  const answers = {
    [things]: [
      ...(await root.collection(things).getFullList(expand)),
      ...(await client().collection(things).getFullList(expand)),
    ],
    [people]: [
      ...(await root.collection(people).getFullList({ expand: `${things}_via_owner,${things}_via_others,${things}_via_only` })),
      ...(await client().collection(people).getFullList()),
    ],
    [totals]: await root.collection(totals).getFullList(),
  };
  const checks = Object.entries(answers).map(
    ([name, records]) => `export const ${name}: Schema["${name}"]["record"][] = ${JSON.stringify(records, null, 1)};`,
  );
  writeFileSync(`${dir}/check.ts`, `import type { Schema } from "./schema.js";\n${checks.join("\n")}\n`);
  writeFileSync(
    `${dir}/tsconfig.json`,
    JSON.stringify({ extends: "../../tsconfig.json", compilerOptions: { rootDir: "../..", noEmit: true }, include: ["."] }),
  );
  assert.ok(answers[things].length === 4 && answers[things].some((r) => r.expand?.others?.length === 1));
  try {
    execFileSync("node_modules/.bin/tsc", ["-p", dir], { encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    assert.fail(error.stdout);
  }
});
