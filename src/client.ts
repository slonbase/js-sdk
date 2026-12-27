import { SlonbaseError } from "./errors.js";
import {
  checkAddress,
  checkPath,
  formatDate,
  isFormData,
  notJSON,
  normalizeOptions,
  onAbort,
  pause,
  serializeQuery,
  toRequestBody,
} from "./internal.js";
import { BatchService } from "./services/batch.js";
import { CollectionService } from "./services/collections.js";
import { FileService } from "./services/files.js";
import { RealtimeService, type EventSourceConstructor } from "./services/realtime.js";
import { RecordService } from "./services/records.js";
import { TopicService } from "./services/topics.js";
import { BackupService, CronService, HealthService, LogService, SettingsService, SQLService } from "./services/system.js";
import { BaseAuthStore } from "./stores/base.js";
import { LocalAuthStore } from "./stores/local.js";
import type { AnyObject, CreateOf, FileOptions, RecordModel, RecordOf, SendOptions, UpdateOf } from "./types.js";

export interface SlonbaseOptions {
  /** Where the sign-in is kept: by default the browser's local storage, or memory on a server. */
  authStore?: BaseAuthStore | null;
  /** The language of messages, sent as `Accept-Language` (`en-US`). */
  lang?: string;
  /** Sends every request in place of the global `fetch`. */
  fetch?: typeof fetch;
  /** How many milliseconds to wait for an answer: by default, as long as `fetch` does. */
  timeout?: number;
  /**
   * How often to try a read again when the network fails or the server is busy (`429`, `502`,
   * `503` and `504`): 2 by default. Writes and sign-ins are never sent twice.
   */
  retries?: number;
  /** Reads realtime events where `fetch` can't stream an answer, as in React Native. */
  EventSource?: EventSourceConstructor;
}

const RETRIES = 2;
const FIRST_RETRY_MS = 300;
/** A server that asks to wait for longer is not asked again. */
const MAX_RETRY_MS = 20_000;
const BUSY = [429, 502, 503, 504];

export interface BeforeSendResult {
  url?: string;
  options?: AnyObject;
}

/**
 * A connection to one slonbase installation or project. `Schema` is the type that
 * `npx slonbase types` writes, which gives the records of `collection("posts")` their fields.
 */
export class Slonbase<Schema extends object = {}> {
  baseURL: string;
  authStore: BaseAuthStore;
  lang: string;

  /** Runs before each request, and can change its address and options. */
  beforeSend?: (url: string, options: AnyObject) => BeforeSendResult | void | Promise<BeforeSendResult | void>;
  /** Runs after each answer, and returns the data to hand on. */
  afterSend?: (response: Response, data: any, options: AnyObject) => any;

  readonly settings: SettingsService;
  readonly collections: CollectionService;
  readonly files: FileService;
  readonly logs: LogService;
  readonly realtime: RealtimeService;
  readonly health: HealthService;
  readonly backups: BackupService;
  readonly crons: CronService;
  readonly sql: SQLService;

  /** @internal */
  readonly _options: SlonbaseOptions;
  /** @internal Renews a superuser's session before a request (see `autoRefreshThreshold`). */
  _keepAlive: (() => Promise<void>) | null = null;

  private pending = new Map<string, AbortController>();
  private autoCancel = true;
  private autoClear = true;

  constructor(baseURL = "/", authStore?: BaseAuthStore | SlonbaseOptions | null, lang?: string) {
    const options: SlonbaseOptions = isAuthStore(authStore) ? { authStore } : { ...authStore };
    this._options = options;
    this.baseURL = baseURL;
    this.lang = lang ?? options.lang ?? "en-US";
    this.authStore = options.authStore ?? new LocalAuthStore(undefined, this.buildURL("").replace(/\/+$/, ""));

    this.settings = new SettingsService(this);
    this.collections = new CollectionService(this);
    this.files = new FileService(this);
    this.logs = new LogService(this);
    this.realtime = new RealtimeService(this);
    this.health = new HealthService(this);
    this.backups = new BackupService(this);
    this.crons = new CronService(this);
    this.sql = new SQLService(this);
  }

  /** @deprecated Use `baseURL`. */
  get baseUrl(): string {
    return this.baseURL;
  }
  set baseUrl(url: string) {
    this.baseURL = url;
  }

  /** @deprecated Use `collection("_superusers")`. */
  get admins(): RecordService {
    return this.collection("_superusers");
  }

  /** The records of a collection, by its name or id. */
  collection<Name extends keyof Schema & string>(
    name: Name,
  ): RecordService<RecordOf<Schema[Name]>, CreateOf<Schema[Name]>, UpdateOf<Schema[Name]>>;
  collection<T = RecordModel>(idOrName: string): RecordService<T>;
  collection(idOrName: string): RecordService<any, any, any> {
    return new RecordService(this, idOrName);
  }

  /**
   * Messages on a realtime topic of your own, sent by SQL or a hook. The server's settings say
   * who may receive them. Needs slonbase 2.8.
   */
  topic<T = any>(name: string): TopicService<T> {
    return new TopicService<T>(this, name);
  }

  /** Several creates, updates, upserts and deletes that all apply, or none. */
  createBatch(): BatchService<Schema> {
    return new BatchService<Schema>(this);
  }

  /**
   * Whether starting a request cancels one with the same method and path that has no answer yet.
   * It is on by default. For a single request, `requestKey` gives a key of its own, which works
   * with this off too, and `null` turns it off.
   */
  autoCancellation(enable: boolean): this {
    this.autoCancel = enable;
    return this;
  }

  /** Whether a `401` for the stored token signs out. It is on by default. */
  autoClearAuthStore(enable: boolean): this {
    this.autoClear = enable;
    return this;
  }

  cancelRequest(requestKey: string): this {
    this.pending.get(requestKey)?.abort();
    this.pending.delete(requestKey);
    return this;
  }

  cancelAllRequests(): this {
    for (const key of [...this.pending.keys()]) this.cancelRequest(key);
    return this;
  }

  /**
   * Puts values in a filter, quoted as they need to be: write `{:name}` in the filter for each.
   * Use it for anything a user typed. It throws a `TypeError` for a text that ends with a
   * backslash, which servers up to 2.8.3 can't read; there, one with a backslash elsewhere finds
   * nothing.
   *
   * ```js
   * sb.filter("title ~ {:text} && created > {:since}", { text, since: new Date(0) })
   * ```
   */
  filter(raw: string, params: AnyObject = {}): string {
    // (one pass, so that a value that looks like a placeholder stays as it is)
    return raw.replace(/\{:([^{}]+)\}/g, (placeholder, name: string) =>
      Object.hasOwn(params, name) ? filterValue(params[name]) : placeholder,
    );
  }

  /**
   * The full address of a path of the API. A path can't have `.` or `..` in it, which would lead
   * elsewhere: that is a `404` error, for every method.
   */
  buildURL(path: string): string {
    checkPath(path);
    let base = this.baseURL;
    if (typeof window !== "undefined" && window.location?.href && !/^https?:\/\//i.test(base)) {
      base = new URL(base || "/", window.location.href).href;
    }
    // (with a relative base, as in a worker, a second slash of any kind would name another host)
    return base.replace(/\/+$/, "") + "/" + path.replace(/^[/\\\t\r\n]+/, "");
  }

  /** @deprecated Use `buildURL()`. */
  buildUrl(path: string): string {
    return this.buildURL(path);
  }

  /** @deprecated Use `files.getURL()`. */
  getFileUrl(record: AnyObject, filename: string, options: FileOptions = {}): string {
    return this.files.getURL(record, filename, options);
  }

  /** Sends a request to any path, such as a route of your own, and returns its JSON. */
  async send<T = any>(path: string, options: SendOptions = {}): Promise<T> {
    return this.exchange(path, options, false);
  }

  /**
   * Like `send()`, for an answer that isn't JSON: resolves with the `Response` itself, once it has
   * begun, to read as a text, a blob or a stream. An error status still rejects. It cancels no
   * other request, and `afterSend` doesn't run.
   */
  async request(path: string, options: SendOptions = {}): Promise<Response> {
    return this.exchange(path, { requestKey: null, ...options }, true);
  }

  private async exchange(path: string, options: SendOptions, raw: boolean): Promise<any> {
    if (this._keepAlive && !hasHeader(options.headers, "authorization")) await this._keepAlive();

    let request: AnyObject = { method: "GET", ...normalizeOptions(options) };
    try {
      request.body = toRequestBody(request.body);
    } catch (error) {
      throw SlonbaseError.from(error);
    }
    if (request.body !== undefined && request.body !== null && !hasOwnType(request.body)) {
      if (!hasHeader(request.headers, "content-type")) request.headers["Content-Type"] = "application/json";
    }
    if (!hasHeader(request.headers, "accept-language")) request.headers["Accept-Language"] = this.lang;
    const token = this.authStore.token;
    const sendsToken = Boolean(token) && !hasHeader(request.headers, "authorization");
    if (sendsToken) request.headers["Authorization"] = token;
    if (request.headers["Authorization"] === "") delete request.headers["Authorization"];

    // cancelling, by the request's key and by the caller's own signal
    const { requestKey, signal, timeout = this._options.timeout ?? 0, retries = this._options.retries ?? RETRIES, ...rest } =
      request;
    request = rest;
    let url = this.buildURL(path);
    const controller = new AbortController();
    const key: string | null =
      requestKey === null || (requestKey === undefined && !this.autoCancel)
        ? null
        : (requestKey ?? `${request.method} ${path.split("?")[0]}`);
    if (key !== null) {
      this.cancelRequest(key);
      this.pending.set(key, controller);
    }
    const unlink = signal ? onAbort(signal, () => controller.abort(signal.reason)) : undefined;
    // (`any` lets go of a request that is over; a listener would stay as long as the caller's signal)
    const useAny = raw && signal && typeof AbortSignal.any === "function";
    request.signal = useAny ? AbortSignal.any([signal, controller.signal]) : controller.signal;

    let done = false;
    try {
      if (this.beforeSend) {
        const changed = await this.beforeSend(url, request);
        url = changed?.url ?? url;
        request = changed?.options ?? request;
      }
      const { query, fetch: ownFetch, ...init } = request;
      init.signal ??= controller.signal;
      const search = query ? serializeQuery(query) : "";
      if (search) url += (url.includes("?") ? "&" : "?") + search;
      if (init.body !== null && typeof init.body === "object" && isJSONBody(init.body)) {
        init.body = JSON.stringify(init.body);
      }

      // (`fetch` refuses these too, with a message that shows the token or the password)
      for (const [name, value] of headerList(init.headers)) {
        if (/[^\t\x20-\xff]|\x7f/.test(String(value).trim())) {
          throw new TypeError(`The header ${name} has a character that a header can't have.`);
        }
      }
      checkAddress(url);

      const doFetch: typeof fetch = ownFetch ?? this._options.fetch ?? fetch;
      const until = timeout > 0 ? Date.now() + timeout : Infinity;
      const isRead = /^(get|head)$/i.test(init.method ?? "GET");
      let answer: Answer;
      for (let attempt = 0; ; attempt++) {
        if (controller.signal.aborted) throw controller.signal.reason;
        const isLast = !isRead || !(attempt < retries);
        let delay = FIRST_RETRY_MS * 2 ** attempt * (0.5 + Math.random() / 2);
        try {
          answer = await fetchAnswer(doFetch, url, init, timeout, until, raw);
          if (isLast || !BUSY.includes(answer.response.status)) break;
          delay = Math.max(delay, retryAfter(answer.response));
          if (delay > MAX_RETRY_MS || Date.now() + delay >= until) break;
        } catch (error) {
          // (one that took too long would only add to what the server has to do)
          if (isLast || controller.signal.aborted || error instanceof TimeoutError) throw error;
          if (Date.now() + delay >= until) throw error;
        }
        await pause(delay, controller.signal);
      }

      const { response } = answer;
      let { data } = answer;
      let originalError: unknown;
      if (response.status === 401 && this.autoClear && sendsToken && this.authStore.token === token) {
        // (`beforeSend` may have sent another one)
        const sent = headerList(init.headers).find(([name]) => name.toLowerCase() === "authorization");
        try {
          if (sent?.[1] === token) this.authStore.clear();
        } catch (error) {
          // (a listener's: the answer still counts)
          originalError = error;
        }
      }
      if (this.afterSend && !raw) data = await this.afterSend(response, data, request);
      if (response.status >= 400) {
        throw new SlonbaseError({ url: response.url || url, status: response.status, response: data, originalError });
      }
      if (answer.isBroken) {
        const originalError = new Error("The answer isn't one of slonbase's API. Is the address right?");
        notJSON.set(answer.data, new SlonbaseError({ url: response.url || url, status: response.status, originalError }));
      }
      done = true;
      return raw ? response : data;
    } catch (error) {
      if (error instanceof SlonbaseError) throw error;
      // (a signal's own reason may be any value)
      throw new SlonbaseError({ url, isAbort: controller.signal.aborted, originalError: error });
    } finally {
      // (the caller's signal still ends the reading of an answer that was handed on)
      if (!(raw && done) || useAny) unlink?.();
      if (key !== null && this.pending.get(key) === controller) this.pending.delete(key);
    }
  }

  /** @internal A key for one kind of request, unless cancelling is off. */
  _autoKey(key: string): string | undefined {
    return this.autoCancel ? key : undefined;
  }

  /** @internal Lets something other than a request be cancelled by its key. */
  _track(key: string, controller: AbortController): () => void {
    this.cancelRequest(key);
    this.pending.set(key, controller);
    return () => {
      if (this.pending.get(key) === controller) this.pending.delete(key);
    };
  }
}

class TimeoutError extends Error {}

interface Answer {
  response: Response;
  data: any;
  /** Whether there was an answer that is not JSON. */
  isBroken?: boolean;
}

/** One try of a request. A `raw` answer that isn't an error is left to be read. */
async function fetchAnswer(
  doFetch: typeof fetch,
  url: string,
  init: AnyObject,
  timeout: number,
  until: number,
  raw: boolean,
): Promise<Answer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unlink: (() => void) | undefined;
  let signal: AbortSignal | undefined = init.signal;
  let late: TimeoutError | undefined;
  if (timeout > 0) {
    const controller = new AbortController();
    if (signal) unlink = onAbort(signal, () => controller.abort(init.signal.reason));
    timer = setTimeout(() => {
      late = new TimeoutError(`There was no answer within ${timeout} ms.`);
      controller.abort(late);
    }, Math.min(Math.max(until - Date.now(), 1), 2 ** 31 - 1));
    signal = controller.signal;
  }
  let isHandedOn = false;
  try {
    const response = await doFetch(url, { ...init, signal } as RequestInit);
    if (raw && response.status < 400) {
      isHandedOn = true;
      return { response, data: undefined };
    }
    const text = await response.text();
    let data: any = {};
    let isBroken = false;
    try {
      if (text) data = JSON.parse(text);
    } catch {
      isBroken = true;
    }
    return { response, data, isBroken };
  } catch (error) {
    // (some versions of `fetch` reject with an error of their own)
    throw late ?? error;
  } finally {
    clearTimeout(timer);
    if (!isHandedOn) unlink?.();
  }
}

/** How long the server asks to wait, in milliseconds. */
function retryAfter(response: Response): number {
  const value = response.headers?.get("retry-after");
  if (!value) return 0;
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return ms > 0 ? ms : 0;
}

function isAuthStore(value: unknown): value is BaseAuthStore {
  return value instanceof BaseAuthStore || typeof (value as { save?: unknown } | null | undefined)?.save === "function";
}

function hasHeader(headers: AnyObject | undefined, name: string): boolean {
  return headerList(headers).some(([key, value]) => key.toLowerCase() === name && value !== undefined && value !== null);
}

function headerList(headers: unknown): [name: string, value: unknown][] {
  if (typeof Headers !== "undefined" && headers instanceof Headers) return [...headers.entries()];
  return Array.isArray(headers) ? headers : Object.entries(headers ?? {});
}

/** Whether `fetch` itself says what kind of body it is. */
function hasOwnType(body: unknown): boolean {
  if (isFormData(body)) return true;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return true;
  return typeof Blob !== "undefined" && body instanceof Blob && body.type !== "";
}

/** Whether a body is data to write as JSON, and not something `fetch` sends as it is. */
function isJSONBody(body: object): boolean {
  if (isFormData(body)) return false;
  if (typeof Blob !== "undefined" && body instanceof Blob) return false;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return false;
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) return false;
  return !(body instanceof ArrayBuffer || ArrayBuffer.isView(body));
}

/** A number without an exponent, which filters don't take: `0.0000001`, not `1e-7`. */
function numberText(value: number): string {
  if (!Number.isFinite(value)) throw new TypeError(`A filter can't hold the number ${value}.`);
  const [digits = "", exponent] = String(value).split("e");
  if (exponent === undefined) return digits;
  const sign = digits.startsWith("-") ? "-" : "";
  const [whole = "", part = ""] = digits.replace("-", "").split(".");
  const point = whole.length + Number(exponent);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${whole}${part}`;
  // (an exponent is only written for numbers with more places than digits)
  return sign + (whole + part).padEnd(point, "0");
}

function filterValue(value: unknown): string {
  if (value === undefined) throw new TypeError("A filter's value is undefined. Use null to find empty ones.");
  if (value === null) return "null";
  if (typeof value === "number") return numberText(value);
  if (typeof value === "boolean") return String(value);
  // (a longer number is a double in a filter, and loses digits, unless it is quoted)
  if (typeof value === "bigint") return BigInt.asIntN(54, value) === value ? String(value) : `'${value}'`;
  const text = value instanceof Date ? formatDate(value) : typeof value === "string" ? value : JSON.stringify(value);
  // A server up to 2.8.3 takes a backslash for an escape only before the closing quote. Written like
  // this a text ends where it should there too, unless its last character is a backslash.
  if (text.endsWith("\\")) {
    throw new TypeError("A filter can't hold a text that ends with a backslash.");
  }
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const escaped = text.replace(quote === "'" ? /[\\']/g : /[\\"]/g, "\\$&");
  return quote + escaped + quote;
}
