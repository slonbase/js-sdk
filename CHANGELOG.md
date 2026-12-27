# Changelog

The versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version can
change the API.

## 0.4.1

Security, upgrade soon:

- `authRefresh()`, and the renewal of a superuser's session, no longer undo a sign-out, or another
  sign-in, that happened while they ran.
- `AsyncAuthStore` saves a sign-out also when a listener throws. The token stayed in the storage, and
  the next start was signed in again.
- `LocalAuthStore` with a full storage no longer goes back to who was signed in before at the next load.
- An app that has a `pb_auth` cookie from PocketBase's SDK stays signed out after a sign-out. The empty
  store now writes an empty cookie that lasts, in place of deleting `slonbase_auth`.
- `filter()` throws a `TypeError` for a value that is `undefined`. It was written as `null`, so that a
  parameter that was missing found every record with an empty field. Pass `null` to look for those.
- In a worker with a relative address, a path that starts with a backslash or a tab can't lead to
  another host.
- Errors no longer show a token with a line break in it, a password in the server's address, or a file
  token.

Fixed, in realtime:

- A subscription that the server refuses no longer makes others fail.
- One that gets no answer stopped every later one, and reconnecting. It now has 15 seconds, or the
  client's `timeout`.
- After an answer that was lost, `subscribe()` could resolve without the server knowing the topic.
- An `onDisconnect` that throws no longer ends reconnecting. What it or `onReconnect` throws is an
  uncaught error, as in a listener.
- A renewed token is told to the server, again if need be, so no event is lost when the first one runs out.
- Connections that end soon after they began are reopened more and more slowly.
- Each listener gets an event of its own, and none after it was stopped. Large events are read faster.

Fixed, in signing in:

- `authWithOAuth2()`: a new try in a popup ends the one before it, and a second click no longer closes
  its own window. `signal` and `requestKey` cancel its last step too. The README says what to do when
  the person closes the window.
- `confirmPasswordReset()` signs out when the new password is the signed-in record's, as
  `confirmEmailChange()` does: its tokens have ended.
- `fields` works with every way to sign in.
- Two clients of one server on a page share their sign-in.
- After a superuser signs out, the next sign-in no longer waits for, or fails with, the renewal of the
  superuser's session.
- `authStore.record` follows changes also when `fields` leaves out the id, or the collection's name was
  given in another case.

Fixed, elsewhere:

- An answer that isn't JSON, such as the page of a proxy or of a wrong address, is an error for every
  method. It looked like an empty record. `send()` still takes any answer.
- `getFullList({ sort: "@random" })` gives every record once: over several pages it repeated some and
  missed others. `iterate({ sort: "@random" })` throws when there is more than one page.
- A listener of the sign-in that throws no longer hides a `401`: it is in `error.originalError`.
- `getFullList(undefined, options)` ignored its options, the filter too.
- `timeout` counts the waits between tries too, and takes `Infinity`.
- `URLSearchParams` and `Blob` bodies keep their own `Content-Type`. A header that is `undefined` is left
  out. An object of a class may hold files, and `importRecords()` takes any iterable.
- A `401` for a token that `beforeSend` put in doesn't sign out the stored one, and options that it
  makes anew can still be cancelled.
- `npx slonbase types`: fields of views can be empty, `"field:autogenerate"` is there, and some names
  and help texts no longer make a file that doesn't compile. **Run it again.**
- `templates.send()` keeps headers given as `Headers`, and its `queued` is a number. The `name` and
  `enabled` of an automation may be missing, as for the jobs of hooks.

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
