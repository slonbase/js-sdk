import type { AnyObject } from "./types.js";

/** What an API key starts with. It is not a JWT: only the server can tell what it may do. */
const API_KEY_PREFIX = "sb_";

export function isApiKey(token: string): boolean {
  return token.startsWith(API_KEY_PREFIX);
}

/** What a token says, without checking its signature; `{}` when it can't be read. */
export function getTokenPayload(token: string): AnyObject {
  try {
    const part = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(part), (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return payload !== null && typeof payload === "object" ? payload : {};
  } catch {
    return {};
  }
}

/**
 * Whether a token has run out, or will within `threshold` seconds. One that can't be read counts
 * as expired, and one that names no end as valid.
 */
export function isTokenExpired(token: string, threshold = 0): boolean {
  const payload = getTokenPayload(token);
  if (Object.keys(payload).length === 0) return true;
  return typeof payload.exp === "number" && payload.exp - threshold <= Date.now() / 1000;
}
