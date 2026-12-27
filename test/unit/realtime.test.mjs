import assert from "node:assert/strict";
import { test } from "node:test";
import { eventParser } from "../../dist/services/realtime.js";
import { inAnHour, json, mocked, token } from "./helpers.mjs";

const until = async (check) => {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out");
};

/** A client on a server whose streams the test holds, and what the server was told. */
function live({ post = () => ({}), open = () => true, options = {} } = {}) {
  const streams = [];
  const told = [];
  const { sb } = mocked(async ({ method, body, signal }) => {
    if (method === "POST") {
      told.push(JSON.parse(body));
      return post(told.length, streams);
    }
    const stream = { id: `client${streams.length + 1}` };
    streams.push(stream);
    if (!open(streams.length)) return json(503, {});
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(controller) {
          stream.send = (event, data) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          stream.end = () => {
            if (!stream.aborted) controller.close();
            stream.end = () => {};
          };
          signal.addEventListener("abort", () => { stream.aborted = true; controller.error(signal.reason); });
          stream.send("PB_CONNECT", { clientId: stream.id });
        },
      }),
    );
  }, options);
  return { sb, streams, told };
}

test("an event stream in pieces", () => {
  const events = [];
  const parse = eventParser((name, data) => events.push([name, data]));
  const text = ": hi\r\n\r\nid:1\r\nevent: a\r\ndata: one\r\ndata:two\r\n\r\ndata: plain\n\nevent: none\n\nevent: b\rdata: 3\r\r";
  for (const char of text + "\n") parse(char);
  assert.deepEqual(events, [["a", "one\ntwo"], ["message", "plain"], ["b", "3"]]);
});

test("subscriptions made together are sent together", async () => {
  const { sb, streams, told } = live();
  const seen = [];
  const [stopA, stopB] = await Promise.all([
    sb.collection("posts").subscribe("*", (e) => seen.push(["a", e.action])),
    sb.collection("posts").subscribe("*", (e) => seen.push(["b", e.action])),
    sb.collection("tags").subscribe("t1", () => {}, { filter: "x = 1", headers: { "X-A": "1" } }),
  ]);
  assert.equal(streams.length, 1);
  assert.equal(told.length, 1);
  const options = encodeURIComponent('{"query":{"filter":"x = 1"},"headers":{"X-A":"1"}}');
  assert.deepEqual(told[0], { clientId: "client1", subscriptions: ["posts/*", `tags/t1?options=${options}`] });
  streams[0].send("posts/*", { action: "create" });
  await until(() => seen.length === 2);
  await stopA();
  assert.equal(told.length, 1, "the topic is still wanted");
  streams[0].send("posts/*", { action: "update" });
  await until(() => seen.length === 3);
  assert.deepEqual(seen[2], ["b", "update"]);
  await stopB();
  assert.equal(told.length, 2);
  await sb.collection("tags").unsubscribe();
  assert.equal(streams[0].aborted, true);
  assert.equal(sb.realtime.isConnected, false);
});

test("a lost connection comes back", async () => {
  const { sb, streams, told } = live({ open: (n) => n !== 2 });
  const events = [];
  sb.realtime.onDisconnect = (topics) => events.push(["lost", topics]);
  sb.realtime.onReconnect = () => events.push(["back"]);
  const seen = [];
  await sb.realtime.subscribe("posts/*", (e) => seen.push(e));
  streams[0].end();
  // (the second try is refused, the third works)
  await until(() => events.length === 2);
  assert.deepEqual(events, [["lost", ["posts/*"]], ["back"]]);
  assert.deepEqual(told.map((t) => t.clientId), ["client1", "client3"]);
  streams[2].send("posts/*", 1);
  await until(() => seen.length === 1);
  await sb.realtime.unsubscribe();
  assert.deepEqual(events.at(-1), ["lost", []]);
});

test("a subscription that fails while the connection is down leaves the others", async () => {
  let up = true;
  const { sb, streams } = live({ open: () => up });
  await sb.realtime.subscribe("a", () => {});
  up = false;
  streams[0].end();
  await until(() => !sb.realtime.isConnected);
  await assert.rejects(sb.realtime.subscribe("b", () => {}));
  up = true;
  await until(() => sb.realtime.isConnected);
  await sb.realtime.unsubscribe();
});

test("a first connection that fails is an error", async () => {
  const { sb } = live({ open: () => false });
  const err = await sb.realtime.subscribe("posts/*", () => {}).catch((e) => e);
  assert.equal(err.status, 503);
  const refused = live({ post: () => json(403, { message: "No." }) });
  const no = await refused.sb.realtime.subscribe("posts/*", () => {}).catch((e) => e);
  assert.equal(no.message, "No.");
  assert.equal(refused.streams[0].aborted, true, "the stream isn't left open");
});

test("signing in as someone else connects again, a new token doesn't", async () => {
  const { sb, streams, told } = live();
  await sb.realtime.subscribe("posts/*", () => {});
  sb.authStore.save(token({ id: "u1", exp: inAnHour() }));
  await until(() => streams.length === 2 && sb.realtime.isConnected);
  assert.equal(streams[0].aborted, true);
  sb.authStore.save(token({ id: "u1", exp: inAnHour() + 1 }));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(streams.length, 2);
  assert.deepEqual(told.map((t) => t.clientId), ["client1", "client2", "client2"], "the server gets it for the same stream");
  await sb.realtime.unsubscribe();
});

test("listeners by function and by prefix", async () => {
  const { sb, told } = live();
  const one = () => {};
  await sb.realtime.subscribe("posts/1", one);
  await sb.realtime.subscribe("posts/2", one, { fields: "id" });
  await sb.realtime.subscribe("postscript/1", one);
  await sb.realtime.unsubscribeByTopicAndListener("posts/1", one);
  assert.equal(told.at(-1).subscriptions.length, 2);
  await sb.collection("posts").unsubscribe();
  assert.deepEqual(told.at(-1).subscriptions, ["postscript/1"]);
  await sb.realtime.unsubscribe();
});

test("an EventSource, where fetch can't stream", async () => {
  const sources = [];
  class Source {
    listeners = {};
    constructor(url) {
      this.url = url;
      sources.push(this);
      setTimeout(() => this.emit("PB_CONNECT", { clientId: "es" }));
    }
    addEventListener(name, listener) { this.listeners[name] = listener; }
    emit(name, data) { this.listeners[name]?.({ data: JSON.stringify(data) }); }
    close() { this.closed = true; }
  }
  const { sb } = mocked(({ body }) => (told0.push(JSON.parse(body)), {}), { EventSource: Source });
  const seen = [];
  await sb.realtime.subscribe("a", (e) => seen.push(e));
  await sb.realtime.subscribe("b", (e) => seen.push(e));
  sources[0].emit("a", 1);
  sources[0].emit("b", 2);
  assert.deepEqual(seen, [1, 2]);
  assert.equal(told0.at(-1).clientId, "es");
  await sb.realtime.unsubscribe();
  assert.equal(sources[0].closed, true);
});
const told0 = [];

const refuseLong = () => {
  const { sb, told } = live({ post: async () => (await pause(20), told.at(-1).subscriptions.some((t) => t.length > 99) ? json(400, {}) : {}) });
  return { sb, told, long: (topic) => sb.realtime.subscribe(topic, () => {}, { filter: "x".repeat(99) }) };
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test("a subscription that is refused doesn't take others with it", async () => {
  const { sb, told, long } = refuseLong();
  const together = await Promise.allSettled([long("a"), sb.realtime.subscribe("a", () => {}), sb.realtime.subscribe("b", () => {})]);
  assert.deepEqual(together.map((r) => r.status), ["rejected", "fulfilled", "fulfilled"]);
  const twice = await Promise.allSettled([long("x"), sb.realtime.subscribe("a", () => {}), long("x"), sb.realtime.subscribe("b", () => {})]);
  assert.deepEqual(twice.map((r) => r.status), ["rejected", "fulfilled", "rejected", "fulfilled"]);
  const bad = assert.rejects(long("c"));
  await pause(5);
  await sb.realtime.subscribe("d", () => {});
  await bad;
  assert.deepEqual(told.at(-1).subscriptions, ["a", "b", "d"]);
  await sb.realtime.unsubscribe();
});

test("a refused subscription that is added while another one is on its way", async () => {
  const { sb, told, long } = refuseLong();
  // while the first one connects
  const first = sb.realtime.subscribe("a", () => {});
  const refused = Promise.allSettled([long("b")]);
  assert.equal(typeof (await first), "function");
  // and while several are tried one by one
  const several = [long("c"), sb.realtime.subscribe("d", () => {}), sb.realtime.subscribe("e", () => {})];
  await until(() => told.length > 3);
  several.push(long("f"), sb.realtime.subscribe("g", () => {}));
  assert.deepEqual((await Promise.allSettled(several)).map((r) => r.status), ["rejected", "fulfilled", "fulfilled", "rejected", "fulfilled"]);
  assert.equal((await refused)[0].status, "rejected");
  assert.deepEqual(told.at(-1).subscriptions, ["a", "d", "e", "g"]);
  await sb.realtime.unsubscribe();
});

test("a renewed token that can't be told at first", async () => {
  const payload = { id: "u1", collectionId: "c1" };
  const sentAs = [];
  let sb;
  const server = live({ post: (n) => (sentAs.push(sb.authStore.token), n === 2 || n === 3 ? json(503, {}) : {}) });
  sb = server.sb;
  sb.authStore.save(token({ ...payload, exp: inAnHour() }));
  await sb.realtime.subscribe("a", () => {});
  const renewed = token({ ...payload, exp: inAnHour() + 1 });
  sb.authStore.save(renewed);
  await until(() => sentAs.length === 4);
  await pause(300);
  assert.deepEqual(sentAs.slice(1), [renewed, renewed, renewed], "until it is, and no more after");
  assert.equal(server.streams.length, 1);
  await sb.realtime.unsubscribe();
});

test("a renewed token isn't lost with a subscription that is refused", async () => {
  const payload = { id: "u1", collectionId: "c1" };
  const { sb, told, long } = refuseLong();
  sb.authStore.save(token({ ...payload, exp: inAnHour() }));
  await sb.realtime.subscribe("a", () => {});
  sb.authStore.save(token({ ...payload, exp: inAnHour() + 1 }));
  await assert.rejects(long("b"));
  assert.ok(told.slice(1).some(({ subscriptions }) => subscriptions.length === 1), "it was told by itself");
  await sb.realtime.unsubscribe();
});

test("a subscription whose answer was lost is sent again", async () => {
  const { sb, told } = live({ post: (n) => (n === 3 ? json(502, {}) : {}) });
  await sb.realtime.subscribe("a", () => {});
  const stop = await sb.realtime.subscribe("b", () => {});
  await stop();
  await sb.realtime.subscribe("b", () => {});
  assert.equal(told.length, 4);
  assert.deepEqual(told[3].subscriptions, ["a", "b"]);
  await sb.realtime.unsubscribe();
});

test("a subscription without an answer doesn't stop the others", async () => {
  const { sb, streams } = live({ post: (n) => (n === 2 ? new Promise(() => {}) : {}) });
  // (this mock doesn't end a request that is cancelled, as `fetch` does)
  const { fetch } = sb._options;
  sb._options.fetch = (url, init) =>
    Promise.race([fetch(url, init), new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)))]);
  await sb.realtime.subscribe("a", () => {});
  const second = sb.realtime.subscribe("b", () => {});
  await pause(10);
  streams[0].end();
  await second;
  assert.equal(sb.realtime.clientId, "client2");
  await sb.realtime.unsubscribe();
});

test("callbacks that throw, and listeners that change the event", async () => {
  const errors = [];
  const listeners = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", (error) => errors.push(error.message));
  try {
    const { sb, streams } = live();
    sb.realtime.onDisconnect = () => { throw new Error("one"); };
    sb.realtime.onReconnect = () => { throw new Error("two"); };
    const seen = [];
    let stop;
    await sb.realtime.subscribe("a", (e) => { seen.push(e.title); e.title = "changed"; stop?.(); });
    await sb.realtime.subscribe("a", (e) => seen.push(e.title));
    stop = await sb.realtime.subscribe("a", () => seen.push("was stopped"));
    streams[0].end();
    await until(() => streams.length === 2 && sb.realtime.isConnected && errors.length === 2);
    streams[1].send("a", { title: "x" });
    await until(() => seen.length === 2);
    await pause(10);
    assert.deepEqual(seen, ["x", "x"]);
    assert.deepEqual(errors, ["one", "two"]);
    await sb.realtime.unsubscribe();
    await pause(10);
  } finally {
    process.removeAllListeners("uncaughtException");
    for (const listener of listeners) process.on("uncaughtException", listener);
  }
});

test("a server that ends each stream is asked less and less often", async () => {
  const early = live({ post: (_, streams) => (streams.at(-1).end(), pause(2).then(() => ({}))) });
  await assert.rejects(early.sb.realtime.subscribe("a", () => {}));
  assert.ok(early.streams.length <= 3, String(early.streams.length));
  const late = live({ post: (_, streams) => (setTimeout(() => streams.at(-1).end(), 5), {}) });
  await late.sb.realtime.subscribe("a", () => {});
  await pause(1500);
  assert.ok(late.streams.length <= 5, String(late.streams.length));
  await late.sb.realtime.unsubscribe();
});

test("a token that is renewed while a subscription is on its way", async () => {
  const sentAs = [];
  let sb;
  const first = token({ id: "u1", exp: inAnHour() });
  const second = token({ id: "u1", exp: inAnHour() + 1 });
  const server = live({ post: async (n) => {
    sentAs.push(sb.authStore.token);
    if (n === 1) sb.authStore.save(second);
    await pause(10);
    return {};
  } });
  sb = server.sb;
  sb.authStore.save(first);
  await sb.realtime.subscribe("a", () => {});
  await until(() => sentAs.length === 2);
  await pause(50);
  assert.deepEqual(sentAs, [first, second]);
  assert.equal(server.streams.length, 1);
  await sb.realtime.unsubscribe();
});

test("large events", () => {
  let size = 0;
  const parse = eventParser((_, data) => (size += data.length));
  const started = Date.now();
  const piece = "x".repeat(16 * 1024);
  parse("data:");
  for (let i = 0; i < 1000; i++) parse(piece);
  parse("\n\n");
  assert.equal(size, 1000 * piece.length);
  assert.ok(Date.now() - started < 2000);
  assert.throws(() => { for (let i = 0; i < 5000; i++) parse(piece); }, /too large/);
});
