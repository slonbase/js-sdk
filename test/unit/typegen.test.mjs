import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { generateTypes } from "../../dist/typegen.js";

const field = (type, name, more) => ({ id: name, name, type, system: false, hidden: false, required: false, ...more });
const id = field("text", "id", { required: true, primaryKey: true });
const collection = (name, type, fields, more) => ({ id: `pbc_${name}`, name, type, system: false, fields: [id, ...fields], ...more });

const collections = [
  collection("users", "auth", [
    field("password", "password", { required: true, hidden: true }),
    field("text", "tokenKey", { required: true, hidden: true }),
    field("email", "email", { required: true }),
    field("bool", "verified"),
  ]),
  collection("posts", "base", [
    field("text", "title", { required: true, help: "Shown */ in\nlists" }),
    field("text", "slug", { required: true, autogeneratePattern: "[a-z]{5}" }),
    field("select", "status", { required: true, values: ["draft", 'say "hi"'], maxSelect: 1 }),
    field("select", "tags", { values: ["a", "b"], maxSelect: 2 }),
    field("number", "views"),
    field("number", "price", { storage: "decimal" }),
    field("number", "double", { generated: "views * 2" }),
    field("date", "due"),
    field("json", "extra"),
    field("file", "cover", { maxSelect: 1 }),
    field("file", "photos", { maxSelect: 9 }),
    field("geoPoint", "place"),
    field("geography", "area"),
    field("vector", "embedding"),
    field("relation", "author", { collectionId: "pbc_users", maxSelect: 1 }),
    field("relation", "editors", { collectionId: "pbc_users", maxSelect: 5 }),
    field("relation", "owner", { collectionId: "pbc__superusers", maxSelect: 1 }),
    field("text", "secret", { hidden: true, required: true }),
    field("autodate", "created", { onCreate: true }),
  ]),
  collection("post_stats", "view", [field("number", "total")]),
  collection("post__stats", "base", []),
  collection("2024", "base", []),
  collection("_superusers", "auth", [], { system: true }),
];

// (test/types/schema.ts is checked by the compiler too: `UPDATE=1 npm test` writes it again)
const FILE = "test/types/schema.ts";

test("the types of each kind of field and collection", () => {
  const types = generateTypes(collections);
  if (process.env.UPDATE) writeFileSync(FILE, types);
  assert.equal(types, readFileSync(FILE, "utf8"));
  assert.equal(generateTypes([...collections].reverse()).length, types.length);
  assert.match(generateTypes([]), /export interface Schema \{\n\}/);
});

test("a back-relation that allows one record", () => {
  const typeOf = (index, version, more) => {
    const owner = field("relation", "owner", { collectionId: "pbc_people", maxSelect: 1, ...more });
    const all = [collection("people", "base", []), collection("cards", "base", [owner], { indexes: index ? [index] : [] })];
    return /cards_via_owner\?: (.*);/.exec(generateTypes(all, version))[1];
  };
  const [one, many] = ["CardsRecord", "CardsRecord[]"];
  const unique = "CREATE UNIQUE INDEX i ON cards (owner)";
  for (const [index, expected] of [
    [undefined, many],
    [unique, one],
    ["create unique index if not exists `i` on `cards` (`owner` COLLATE NOCASE DESC);", one],
    ['CREATE UNIQUE INDEX i ON "cards" ("owner") WHERE "owner" != \'\'', one],
    [`${unique} WHERE '' <> owner`, one],
    [`${unique} WHERE title != ''`, many],
    [`${unique} WHERE owner != 'x'`, many],
    ["CREATE UNIQUE INDEX i ON cards (owner, title)", many],
    ["CREATE UNIQUE INDEX i ON cards (title)", many],
    ["CREATE UNIQUE INDEX i ON cards (lower(owner))", many],
    ["CREATE INDEX i ON cards (owner)", many],
  ]) {
    assert.equal(typeOf(index), expected, index);
  }
  assert.equal(typeOf(unique, "", { maxSelect: 2 }), many);
  for (const [version, expected] of [["2.8.3", many], ["2.7.9", many], ["2.8.4", one], ["2.9.0-rc.1", one], ["3.0.0", one]]) {
    assert.equal(typeOf(unique, version), expected, version);
  }
});

test("the command says what is missing", () => {
  const run = (args, env = {}) => {
    const { PATH } = process.env;
    return spawnSync(process.execPath, ["bin/slonbase-js.mjs", ...args], { env: { PATH, ...env }, encoding: "utf8" });
  };
  assert.match(execFileSync(process.execPath, ["bin/slonbase-js.mjs", "--help"], { encoding: "utf8" }), /npx slonbase types/);
  for (const [args, message] of [
    [["other"], /Unknown command: other/],
    [["types"], /--url/],
    [["types", "--url", "app.example.com"], /https:/],
    [["types", "--url", "https://app.example.com"], /SLONBASE_API_KEY/],
    [["types", "--key", "sb_x"], /Unknown option/],
  ]) {
    const { status, stderr, stdout } = run(args);
    assert.deepEqual([status, stdout], [1, ""]);
    assert.match(stderr, message);
  }
  const { stderr } = run(["types", "--url", "http://127.0.0.1:1"], { SLONBASE_API_KEY: "sb_secret" });
  assert.match(stderr, /127\.0\.0\.1:1/);
  assert.doesNotMatch(stderr, /sb_secret/);
});

test("views, help texts, and names that come twice", () => {
  const place = [field("geoPoint", "place", { required: true }), field("vector", "v", { required: true })];
  const status = field("select", "status", { required: true, values: ["a"], maxSelect: 1 });
  const view = generateTypes([collection("shops", "view", [...place, status])]);
  assert.match(view, /place: GeoPoint \| null;\n {2}v: number\[\] \| null;\n {2}status: "a" \| "";/);
  assert.match(generateTypes([collection("shops", "base", place)]), /place: GeoPoint;\n {2}v: number\[\];/);
  assert.doesNotMatch(generateTypes([collection("a", "base", [field("text", "b", { help: "see: RecordModel" })])]), /import/);
  const author = field("relation", "author", { collectionId: "pbc_people", maxSelect: 1 });
  const twice = field("relation", "posts_via_author", { collectionId: "pbc_posts", maxSelect: 1 });
  const types = generateTypes([collection("posts", "base", [author]), collection("people", "base", [twice])]);
  assert.equal(types.match(/posts_via_author\?: Posts/g).length, 1);
});
