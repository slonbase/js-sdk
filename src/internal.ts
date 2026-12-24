// Helpers the services share. Nothing here is part of the public API.
import { SlonbaseError } from "./errors.js";
import type { AnyObject, SendOptions } from "./types.js";

/** The options that belong to `fetch` or to the SDK; any other one is a query parameter. */
const SEND_OPTIONS = new Set([
  // the SDK's
  "body", "fetch", "headers", "query", "requestKey", "retries", "timeout",
  // fetch's
  "cache", "credentials", "dispatcher", "duplex", "integrity", "keepalive", "method", "mode",
  "next", "priority", "redirect", "referrer", "referrerPolicy", "signal", "window",
]);

/** A copy of the options with the unknown ones moved to `query`, and headers as an object. */
export function normalizeOptions(options: SendOptions): SendOptions & { headers: Record<string, string>; query: AnyObject } {
  const known: AnyObject = {};
  const query: AnyObject = { ...options.query };
  for (const [key, value] of Object.entries(options)) {
    if (SEND_OPTIONS.has(key)) known[key] = value;
    else if (!(key in query)) query[key] = value;
  }
  const headers: Record<string, string> = {};
  const given = options.headers as unknown;
  if (typeof Headers !== "undefined" && given instanceof Headers) {
    given.forEach((value, name) => (headers[name] = value));
  } else {
    Object.assign(headers, given);
  }
  return { ...known, headers, query };
}

/** Options with the body fields of the method, over which the caller's own body wins. */
export function withBody(method: string, body: AnyObject | undefined, options: SendOptions = {}): SendOptions {
  if (!body) return { method, ...options };
  const extra = options.body;
  if (extra !== undefined && !isPlainObject(extra)) return { method, ...options };
  return { method, ...options, body: { ...body, ...extra } };
}

export function serializeQuery(query: AnyObject): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item === null || item === undefined) continue;
      const text = item instanceof Date ? formatDate(item) : typeof item === "object" ? JSON.stringify(item) : String(item);
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(text)}`);
    }
  }
  return parts.join("&");
}

/** A list as the text with commas that the API takes. */
export function joined(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(",") : value;
}

/** A date as the API writes it: `2030-01-02 03:04:05.678Z`. */
export function formatDate(date: Date): string {
  return date.toISOString().replace("T", " ");
}

export function isPlainObject(value: unknown): value is AnyObject {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype || Object.getPrototypeOf(proto) === null;
}

export function isFormData(value: unknown): value is FormData {
  return (
    value !== null &&
    typeof value === "object" &&
    // (React Native and some polyfills bring a FormData of their own)
    ((typeof FormData !== "undefined" && value instanceof FormData) || value.constructor?.name === "FormData")
  );
}

export function isFile(value: unknown): value is Blob {
  if (value === null || typeof value !== "object") return false;
  if (typeof Blob !== "undefined" && value instanceof Blob) return true;
  // React Native names a file by its address
  return (
    typeof navigator !== "undefined" &&
    (navigator as { product?: string }).product === "ReactNative" &&
    typeof (value as { uri?: unknown }).uri === "string"
  );
}

export function hasFiles(value: unknown): boolean {
  return isFile(value) || (Array.isArray(value) && value.some(isFile));
}

/**
 * The body to give to `fetch`: a form when an object holds files. The fields without files go
 * in it as JSON, so that numbers, lists and `null` arrive as they are.
 */
export function toRequestBody(body: unknown): unknown {
  if (!isPlainObject(body) || !Object.values(body).some(hasFiles)) return body;
  const form = new FormData();
  const plain: AnyObject = {};
  for (const [key, value] of Object.entries(body)) {
    if (!hasFiles(value)) {
      plain[key] = value;
      continue;
    }
    for (const item of Array.isArray(value) ? value : [value]) form.append(key, item);
  }
  if (Object.keys(plain).length > 0) form.append("@jsonPayload", JSON.stringify(plain));
  return form;
}

/** Calls `onAbort` when the signal is aborted, at once if it already is. Returns how to stop. */
export function onAbort(signal: AbortSignal, listener: () => void): () => void {
  if (signal.aborted) {
    listener();
    return () => {};
  }
  signal.addEventListener("abort", listener, { once: true });
  return () => signal.removeEventListener("abort", listener);
}

export const encode = encodeURIComponent;

/**
 * Refuses a path with a `.` or `..` in it. Encoding leaves them as they are, and `fetch` takes
 * them for steps up the path: with an id of `..`, a request about a record would be one about its
 * collection. (It also takes `%2e` for a dot and `\` for a slash, and skips tabs, line breaks, and spaces at the end.)
 */
export function checkPath(path: string): string {
  const [address = ""] = path.split(/[?#]/);
  const parts = address
    .replace(/[\t\r\n]/g, "")
    .split(/[/\\]/)
    .map((part) => part.replace(/[\0- ]+$/, ""));
  if (parts.some((part) => /^(\.|%2e){1,2}$/i.test(part))) throw notFound(path);
  return path;
}

export function notFound(url: string): SlonbaseError {
  return new SlonbaseError({
    url,
    status: 404,
    response: { status: 404, message: "The requested resource wasn't found.", data: {} },
  });
}

/** Waits, or rejects with the signal's reason when it is aborted. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unlink = onAbort(signal, () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
    if (signal.aborted) return;
    timer = setTimeout(() => {
      unlink();
      resolve();
    }, ms);
  });
}
