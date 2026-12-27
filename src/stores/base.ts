import { getTokenPayload, isApiKey, isTokenExpired } from "../token.js";
import type { AnyObject, RecordModel } from "../types.js";

export type AuthRecord = RecordModel | null;
export type OnStoreChangeFunc = (token: string, record: AuthRecord) => void;

export interface CookieOptions {
  maxAge?: number;
  domain?: string;
  path?: string;
  expires?: Date;
  httpOnly?: boolean;
  secure?: boolean;
  priority?: string;
  sameSite?: boolean | string;
}

const SUPERUSERS_ID = "pbc_3142635823";
export const DEFAULT_KEY = "slonbase_auth";
/** The PocketBase SDK's cookie, read when there is none of ours. */
const POCKETBASE_COOKIE = "pb_auth";
/** The most a browser keeps in a cookie. */
const MAX_COOKIE_BYTES = 4096;
/** The longest that browsers keep one. */
const EMPTY_COOKIE_SECONDS = 400 * 86_400;

/** Who is signed in, kept in memory. The other stores also save it somewhere. */
export class BaseAuthStore {
  protected baseToken = "";
  protected baseRecord: AuthRecord = null;
  private listeners = new Set<OnStoreChangeFunc>();

  get token(): string {
    return this.baseToken;
  }

  /** The signed-in record, or `null`. */
  get record(): AuthRecord {
    return this.baseRecord;
  }

  /** @deprecated Use `record`. */
  get model(): AuthRecord {
    return this.record;
  }

  /**
   * Whether there is a token that has not run out. The server may still refuse it; an API key
   * always counts as valid.
   */
  get isValid(): boolean {
    const token = this.token;
    return isApiKey(token) || !isTokenExpired(token);
  }

  /** Whether a superuser is signed in, or an API key is used. */
  get isSuperuser(): boolean {
    const token = this.token;
    if (isApiKey(token)) return true;
    const payload = getTokenPayload(token);
    if (payload.type !== "auth") return false;
    const name = this.record?.collectionName;
    return name ? name === "_superusers" : payload.collectionId === SUPERUSERS_ID;
  }

  /** @deprecated Use `isSuperuser`. */
  get isAdmin(): boolean {
    return this.isSuperuser;
  }

  /** @deprecated Use `!isSuperuser`. */
  get isAuthRecord(): boolean {
    return getTokenPayload(this.token).type === "auth" && !this.isSuperuser;
  }

  save(token: string, record: AuthRecord = null): void {
    this.baseToken = token || "";
    this.baseRecord = record || null;
    this.triggerChange();
  }

  /** Signs out on this device. The token itself stays valid until it runs out. */
  clear(): void {
    this.baseToken = "";
    this.baseRecord = null;
    this.triggerChange();
  }

  /**
   * Takes the sign-in from a `Cookie` header, for server-side rendering. Nothing is checked:
   * call `authRefresh()` before trusting it.
   */
  loadFromCookie(cookie: string, key: string = DEFAULT_KEY): void {
    const raw = readCookie(cookie, key) ?? (key === DEFAULT_KEY ? readCookie(cookie, POCKETBASE_COOKIE) : undefined);
    const { token, record } = parseAuth(raw);
    this.save(token, record);
  }

  /**
   * The sign-in as a `Set-Cookie` header, by default `Secure`, `HttpOnly`, `SameSite=Strict` and
   * for the whole site, until the token runs out. A record too large for a cookie is cut down to
   * its id, email and other basics.
   */
  exportToCookie(options: CookieOptions = {}, key: string = DEFAULT_KEY): string {
    // (a token's end can be any number: a date has a limit)
    const end = new Date(Number(getTokenPayload(this.token).exp ?? NaN) * 1000);
    const settings: CookieOptions = {
      secure: true,
      sameSite: true,
      httpOnly: true,
      path: "/",
      ...(this.token
        ? !Number.isNaN(end.getTime()) && { expires: end }
        : // (an empty one of ours stays: without it, `pb_auth` would be read again, and undo the sign-out)
          key === DEFAULT_KEY && !options.expires
          ? { maxAge: EMPTY_COOKIE_SECONDS }
          : { expires: new Date(0) }),
      ...options,
    };
    const { token, record } = this;
    const cookie = writeCookie(key, JSON.stringify({ token, record }), settings);
    if (!record || cookie.length <= MAX_COOKIE_BYTES) return cookie;
    const small: AnyObject = {};
    for (const field of ["id", "collectionId", "collectionName", "email", "username", "verified"]) {
      if (field in record) small[field] = record[field];
    }
    return writeCookie(key, JSON.stringify({ token, record: small }), settings);
  }

  /** Calls `callback` on every sign-in, sign-out and renewal. Returns how to stop. */
  onChange(callback: OnStoreChangeFunc, fireImmediately = false): () => void {
    // (wrapped, so that the same function can be added twice and removed once)
    const listener: OnStoreChangeFunc = (token, record) => callback(token, record);
    this.listeners.add(listener);
    if (fireImmediately) callback(this.token, this.record);
    return () => void this.listeners.delete(listener);
  }

  /** (What Node, Bun and Deno print of it: never the token, since that ends up in logs.) */
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    const who = isApiKey(this.token) ? "API key" : (this.record?.id ?? (this.token ? "signed in" : "signed out"));
    return `${this.constructor.name} <${who}>`;
  }

  /** Tells every listener, also when one throws; the first error is thrown in the end. */
  protected triggerChange(): void {
    const errors: unknown[] = [];
    for (const listener of [...this.listeners]) {
      // (another one may have stopped it just now)
      if (!this.listeners.has(listener)) continue;
      try {
        listener(this.token, this.record);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw errors[0];
  }
}

/** A saved sign-in, in our form or the PocketBase SDK's (older ones say `model`). */
export function parseAuth(raw: unknown): { token: string; record: AuthRecord } {
  let data: any = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }
  if (data === null || typeof data !== "object") return { token: "", record: null };
  const record = data.record ?? data.model;
  return {
    token: typeof data.token === "string" ? data.token : "",
    record: record !== null && typeof record === "object" && !Array.isArray(record) ? record : null,
  };
}

function readCookie(header: string, name: string): string | undefined {
  for (const part of (header || "").split(";")) {
    const at = part.indexOf("=");
    if (at < 0 || part.slice(0, at).trim() !== name) continue;
    const value = part.slice(at + 1).trim().replace(/^"(.*)"$/, "$1");
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

function writeCookie(name: string, value: string, options: CookieOptions): string {
  const safe = (part: string, what: string) => {
    if (/[;\r\n\0]/.test(part)) throw new TypeError(`The cookie's ${what} has a character it can't have.`);
    return part;
  };
  if (!/^[\w!#$%&'*.^`|~+-]+$/.test(name)) throw new TypeError("The cookie's name has a character it can't have.");
  let cookie = `${name}=${encodeURIComponent(value)}`;
  if (options.maxAge !== undefined) cookie += `; Max-Age=${Math.floor(options.maxAge)}`;
  if (options.domain) cookie += `; Domain=${safe(options.domain, "domain")}`;
  if (options.path) cookie += `; Path=${safe(options.path, "path")}`;
  if (options.expires) cookie += `; Expires=${options.expires.toUTCString()}`;
  if (options.httpOnly) cookie += "; HttpOnly";
  if (options.secure) cookie += "; Secure";
  if (options.priority) cookie += `; Priority=${safe(options.priority, "priority")}`;
  if (options.sameSite) {
    cookie += `; SameSite=${options.sameSite === true ? "Strict" : safe(options.sameSite, "sameSite")}`;
  }
  return cookie;
}
