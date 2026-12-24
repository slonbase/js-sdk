# Changelog

The versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version can
change the API.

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
