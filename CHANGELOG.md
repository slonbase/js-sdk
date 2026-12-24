# Changelog

The versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version can
change the API.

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
