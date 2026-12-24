# slonbase JavaScript SDK

The JavaScript and TypeScript client for [slonbase](https://slonbase.com), the open-source backend
platform on PostgreSQL. It has no dependencies, and works in browsers, Node 22.12 and later, Bun
and Deno.

```sh
npm install slonbase
```

```js
import Slonbase from "slonbase";

const sb = new Slonbase("https://app.example.com");

await sb.collection("users").authWithPassword("ann@example.com", "secret");

const posts = await sb.collection("posts").getList(1, 20, {
  filter: sb.filter("status = {:status}", { status: "live" }),
  sort: "-created",
  expand: "author",
});

const stop = await sb.collection("posts").subscribe("*", (e) => {
  console.log(e.action, e.record);
});
```

Without a build step, load the file for a script tag, which defines `Slonbase`:

```html
<script src="https://cdn.jsdelivr.net/npm/slonbase@0.1"></script>
```

> Before 1.0, a minor version can change the API: see the [changelog](CHANGELOG.md). It is tested
> with slonbase 2.8.

## Records

```js
const posts = sb.collection("posts");

await posts.getList(1, 20, { sort: "-created" }); // { page, perPage, totalItems, totalPages, items }
await posts.getFullList();                        // every record
await posts.getFirstListItem('slug = "hello"');   // a 404 error when there is none
await posts.getOne("RECORD_ID", { expand: "author" });

await posts.create({ title: "Hello", cover: fileInput.files[0] });
await posts.update("RECORD_ID", { title: "Hello again" });
await posts.delete("RECORD_ID");
```

Use `sb.filter()` for anything a user typed: it quotes the values. A text that ends with a
backslash can't be written in a filter, and `sb.filter()` throws a `TypeError` for one.

Several writes that all apply, or none (batch requests must be on in the server's settings):

```js
const batch = sb.createBatch();
batch.collection("orders").create({ id: "order0000000001", total: 12 });
batch.collection("stock").update("RECORD_ID", { "count-": 1 });
await batch.send();
```

The address of a file: `sb.files.getURL(record, record.cover, { thumb: "100x100" })`.

Create or update, matched by the fields of a unique index (or by `id`, without `onConflict`):

```js
await sb.collection("products").upsert({ sku: "A-100", price: 12 }, { onConflict: "sku" });
```

### Search, nearest and totals

These run in PostgreSQL, over the records the caller may list, and take a `filter` too.

```js
// full-text search, the best match first; needs a full-text index of these fields
await posts.search('quick -brown "fox jumps"', { in: ["title", "body"], perPage: 10 });

// the closest first: a vector field and an embedding, or a place
await sb.collection("docs").nearest("embedding", vector, { perPage: 10 });
await sb.collection("shops").nearest("location", { lon: 23.32, lat: 42.69 });

// totals
const { items } = await sb.collection("orders").aggregate({
  aggregate: ["count()", "sum(amount) as total"],
  groupBy: ["status", "date_trunc(month, created)"],
  sort: "-total",
}); // [{ status: "paid", created: "2030-01-01 00:00:00.000Z", count: 12, total: 940 }]
```

A long vector makes a long address (about 20 KB for 1536 numbers), which a proxy in front of the
server may refuse until its limit is raised.

### History

```js
const { items } = await sb.collection("invoices").getHistory("RECORD_ID");
// [{ action: "update", created, actor, before: { total: 1 }, after: { total: 2 } }, ...]
```

The collection must have `history` turned on, whose rule says who may read it.

### For superusers

```js
const result = await posts.importRecords([{ title: "One" }, { title: "Two" }]);
await posts.importRecords(csvFile, { format: "csv", atomic: true });
// { imported, failed, errors: [{ row, data }] }

await sb.collection("monthly_totals").refresh(); // a materialized view
```

An import runs no hooks or API rules.

## Signing in

```js
const users = sb.collection("users");

await users.authWithPassword("ann@example.com", "secret");
await users.authWithOAuth2({ provider: "google" }); // call it straight from a click

const { otpId } = await users.requestOTP("ann@example.com");
await users.authWithOTP(otpId, "123456");

sb.authStore.record;  // who is signed in, or null
sb.authStore.isValid;
sb.authStore.onChange((token, record) => {});
sb.authStore.clear(); // sign out
await users.revokeTokens(sb.authStore.record.id); // or on every device
```

Browsers keep the sign-in in local storage. For another place, pass a store:

```js
import AsyncStorage from "@react-native-async-storage/async-storage";
import Slonbase, { AsyncAuthStore } from "slonbase";

const authStore = new AsyncAuthStore({
  save: (text) => AsyncStorage.setItem("slonbase_auth", text),
  initial: AsyncStorage.getItem("slonbase_auth"),
});
const sb = new Slonbase("https://app.example.com", { authStore });
```

On a server, **make a client for each request**, so that one user's sign-in is never another's.
`authStore.loadFromCookie()` and `authStore.exportToCookie()` carry it in a cookie. A server's own
program can use an API key (Settings → Team): `sb.authStore.save(process.env.SLONBASE_API_KEY)`.

## Realtime

```js
await sb.collection("posts").subscribe("RECORD_ID", (e) => {});
await sb.collection("posts").subscribe("*", (e) => {}, { filter: 'status = "live"' });

await sb.collection("posts").unsubscribe();

sb.realtime.onReconnect = () => reload();
```

Topics of your own carry messages that SQL or a hook sends. The server's settings say who may
receive them:

```js
const stop = await sb.topic("room-1").subscribe((message) => {});
```

A lost connection comes back by itself. Events from the time between aren't sent again, so load your
data anew in `onReconnect`. It also runs after someone signs in or out, since what they may see
changes.

React Native can't stream answers with `fetch`: use a package that provides `EventSource`, as
`new Slonbase(url, { EventSource })`. This hasn't been tested on a device yet.

## Errors

Every method rejects with a `SlonbaseError`:

```js
try {
  await sb.collection("posts").create({});
} catch (err) {
  err.status;      // 400, or 0 when there was no answer
  err.message;     // what the server said
  err.fieldErrors; // { title: { code: "validation_required", message: "Cannot be blank." } }
  err.isAbort;     // whether it was cancelled
}
```

A request cancels an earlier one with the same method and path that has no answer yet, which suits a
search box. Give both `{ requestKey: null }` to run them side by side, or turn it off with
`sb.autoCancellation(false)`.

## TypeScript

```ts
interface Post {
  id: string;
  title: string;
}

const post = await sb.collection<Post>("posts").getOne("RECORD_ID");
```

## Any other endpoint

`sb.send()` sends the sign-in along and returns the JSON. Options it doesn't know become query
parameters:

```js
const report = await sb.send("/my/report", { method: "POST", body: { year: 2030 }, lang: "en" });
```

## Moving from PocketBase

```diff
- import PocketBase from "pocketbase";
- const pb = new PocketBase("https://old.example.com");
+ import Slonbase from "slonbase";
+ const pb = new Slonbase("https://new.example.com");
```

The methods have the names and arguments of PocketBase's SDK 0.29, and `ClientResponseError` is still
exported. What differs:

- Old forms that take `body` and `query` as separate arguments are gone: use the options object.
- slonbase doesn't accept tokens that PocketBase issued, so users sign in again after a move. Their
  passwords work.
- An app that already used PocketBase's SDK with slonbase keeps its users signed in.
- Cookies are named `slonbase_auth`; `pb_auth` is still read.

The server's side is in the
[migration guide](https://slonbase.com/docs/migrating-from-pocketbase/).

## Development

```sh
npm ci
npm test
```

The other tests need a slonbase server and an empty PostgreSQL database:

```sh
export SLONBASE_BIN=/path/to/slonbase
export DATABASE_URL='postgres://postgres:postgres@127.0.0.1:5432/sdk?sslmode=disable'
npm run test:server
scripts/test-server.sh test/browser/browser.test.mjs
scripts/test-server.sh test/runtimes/runtimes.test.mjs
SLONBASE_REPO=/path/to/slonbase/checkout scripts/test-compat.sh
```

## License

[Apache 2.0](LICENSE). slonbase isn't affiliated with PocketBase.
