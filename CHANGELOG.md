# Changelog

The versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version can
change the API.

## 0.4.0

Security, upgrade soon:

- An id of `.` or `..` is refused with a `404` error, and so is a path that has one. `fetch` takes
  them for steps up the path, so a request about a record could become one about its collection.
- Local storage has a sign-in for each server. Before, clients of two servers on one page shared
  one, and could send a token to the wrong server. **Users sign in once more after this upgrade.**
  To go on with the old entry, pass `new LocalAuthStore("slonbase_auth")`, or
  `new LocalAuthStore("pocketbase_auth")` for the one of PocketBase's SDK, which is no longer taken
  over by itself. An app that doesn't use the old entries should remove them, since their tokens
  work until they expire: `localStorage.removeItem("slonbase_auth")`, and the same for
  `pocketbase_auth`.
- `update()` and `delete()` refuse an empty id, and printing a client in Node doesn't show its token.

New:

- `iterate()` goes through every record one after another. It and `getFullList()` page by cursor
  where the server can, so records that are added or removed meanwhile make them neither skip nor
  repeat any. `getList()` takes and returns a `cursor`.
- Reads are tried again when the network fails or the server is busy (`retries`, 2 by default), and
  requests can have a `timeout`.
- `sb.request()` gives the `Response` itself; `files.download()` and `backups.download()`.
- `ops.team.addMember()`, on slonbase 2.8.3 or later, and `removeMember()`.
- `collections.getCounts()` and `getTimeSeries()`, `settings.previewMail()` and
  `explainRateLimits()`, `sql.getStatus()`, `maxRows` for `sql.run()`, and `identity` for
  `backups.restore()`.
- `npx slonbase types` knows that a relation with a unique index expands to one record from the
  other side too, on servers after 2.8.3.

Fixed:

- `sb.filter()` writes backslashes as servers after 2.8.3 read them, so a value such as `C:\new`
  finds itself there. **Upgrade the server first:** on 2.8.3 and earlier, a value with a backslash
  now finds nothing. It still can't change the rest of a filter on either.
- `sb.filter()` quotes a `bigint` beyond 2^53, which lost digits.
- `sb.topic()` refuses a name that the server would refuse.

## 0.3.0

- `npx slonbase types` writes TypeScript types from a server's collections. With them,
  `new Slonbase<Schema>(url)` knows the fields of every record, body and expanded relation.
- `slonbase/admin`: projects, the team and its API keys, automations, job runs, email templates,
  branding, extensions and the system's status. It needs slonbase 2.8.

Fixed:

- `sb.filter()` writes very small and very large numbers without an exponent, which the server
  refused, and throws a `TypeError` for `NaN` and infinity.

## 0.2.0

What slonbase has beyond PocketBase. The methods need slonbase 2.8 or later.

- `upsert()`, by the `id` or the fields of a unique index, also in a batch.
- `aggregate()`: counts, sums, averages and extremes, grouped by fields and time spans.
- `search()`: full-text search.
- `nearest()`: the records closest to a vector or a place.
- `getHistory()`: the changes of a record.
- `revokeTokens()`: signs a record out on every device.
- `importRecords()` and `refresh()`, for superusers: bulk loads and materialized views.
- `sb.topic(name)`: messages on realtime topics of your own.

Fixed:

- After `autoCancellation(false)`, two `getFirstListItem()` calls with the same filter cancelled
  each other.

Security:

- `sb.filter()` keeps every value inside its quotes with later servers too. **Upgrade to this
  version before you upgrade a server past 2.8.3.**

## 0.1.0

The first version.

- Records: reading, writing, files, batches and realtime.
- Signing in with a password, OAuth2, a one-time password or an API key; verification, password
  reset, email change and impersonation.
- The services of an installation: collections, settings, logs, backups, scheduled jobs and the
  SQL console.
- The names and arguments of the PocketBase JavaScript SDK 0.29. slonbase's compatibility suite
  passes with this SDK in its place.
- Realtime needs no `EventSource`, has `onReconnect`, and follows the sign-in.
