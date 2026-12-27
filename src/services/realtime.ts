import { SlonbaseError } from "../errors.js";
import { checkAddress, loudly, normalizeOptions } from "../internal.js";
import { getTokenPayload } from "../token.js";
import type { Slonbase } from "../client.js";
import type { SendOptions, UnsubscribeFunc } from "../types.js";
import { BaseService } from "./base.js";

export interface EventSourceLike {
  addEventListener(type: string, listener: (event: any) => void): void;
  close(): void;
  onerror: ((event: any) => void) | null;
}
export type EventSourceConstructor = new (url: string) => EventSourceLike;

type Listener = (data: any) => void;

/** An open event stream. */
interface Stream {
  clientId: string;
  /** The topics the server was last told, or `null` before the first time. */
  sent: string | null;
  /** The token they were sent with, or `null` when it isn't known what the server took. */
  sentAs: string | null;
  /** When the server first knew the topics. */
  since: number;
  close(): void;
  /** Asks for the events of a topic. */
  listenTo(topic: string): void;
}

interface Waiter {
  /** Whether it needs a connection. Unsubscribing doesn't: the next connection leaves it out. */
  connects: boolean;
  resolve(): void;
  reject(error: unknown): void;
  /** What was added for it. */
  added?: { key: string; listener: Listener };
}

/** The first event of a stream; apps may listen to it as to a topic. */
const CONNECT = "PB_CONNECT";
/** How long to wait for a stream's first event. */
const CONNECT_TIMEOUT_MS = 15_000;
/** The server writes something at least every 30 seconds: silence for longer is a dead line. */
const SILENCE_TIMEOUT_MS = 90_000;
/** How long to wait for the answer to a subscription, unless the client has a `timeout`. */
const SUBSCRIBE_TIMEOUT_MS = 15_000;
/** A connection that lasted this long is a good one: the next loss starts with a short wait again. */
const STABLE_MS = 10_000;
/** The most an event may hold (the server keeps up to 32 MiB for a client). */
const MAX_EVENT_LENGTH = 64 * 1024 * 1024;
const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 10_000;

/** Record changes and messages as they happen, over one connection for the whole client. */
export class RealtimeService extends BaseService {
  /**
   * Runs when the connection ends, with the topics that are still wanted: none after the last
   * unsubscribe, some when the connection was lost (the client then connects again by itself).
   */
  onDisconnect?: (activeSubscriptions: string[]) => void;

  /**
   * Runs when a lost connection is back and subscribed again. Events from the time between are
   * not sent again, so this is where to load your data anew.
   */
  onReconnect?: () => void;

  private listeners = new Map<string, Set<Listener>>();
  private stream: Stream | null = null;
  private waiters: Waiter[] = [];
  private syncing = false;
  /** Topics that wait for their turn, after the server refused several at once. */
  private held = new Set<string>();
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Whether a connection was lost and is not back yet. */
  private lost = false;
  /** Whom the subscriptions were made as, and how to stop watching the sign-in. */
  private identity = "";
  private unwatchAuth: (() => void) | undefined;
  /** Cancels the subscription request that is running. */
  private posting: AbortController | undefined;

  constructor(
    client: Slonbase<any>,
    /** @internal Whether a change of who is signed in makes a new connection. */
    private followsSignIn = true,
  ) {
    super(client);
  }

  /** The id the server knows this connection by, or an empty text. */
  get clientId(): string {
    return this.stream?.clientId ?? "";
  }

  get isConnected(): boolean {
    return this.stream?.sent != null;
  }

  /**
   * Listens to a topic, such as `posts/*`, `posts/RECORD_ID` or `custom/room-1`, connecting if
   * needed. Resolves, once the server knows of it, with a function that stops listening.
   */
  async subscribe(topic: string, callback: (data: any) => void, options?: SendOptions): Promise<UnsubscribeFunc> {
    if (!topic) throw new TypeError("A topic is needed to subscribe.");
    const key = topicKey(topic, options);
    // (wrapped, so that each subscription of the same function is one of its own)
    const listener: Listener = (data) => callback(data);
    wrapped.set(listener, callback);
    this.add(key, listener);
    try {
      await this.sync(true, { key, listener });
    } catch (error) {
      if (this.listeners.size === 0) this.disconnect();
      throw error;
    }
    return async () => {
      if (this.remove(key, listener)) await this.sync(false);
    };
  }

  /** Stops every subscription to a topic, or all there are. */
  async unsubscribe(topic?: string): Promise<void> {
    await this.removeWhere((key) => !topic || key === topic || key.startsWith(topic + "?"));
  }

  /** Stops every subscription to the topics that start with a text. */
  async unsubscribeByPrefix(prefix: string): Promise<void> {
    await this.removeWhere((key) => (key + "?").startsWith(prefix));
  }

  /** Stops the subscriptions of one function to a topic. */
  async unsubscribeByTopicAndListener(topic: string, callback: (data: any) => void): Promise<void> {
    let removed = false;
    for (const [key, set] of [...this.listeners]) {
      if (key !== topic && !key.startsWith(topic + "?")) continue;
      for (const listener of [...set]) {
        if (wrapped.get(listener) === callback) removed = this.remove(key, listener) || removed;
      }
    }
    if (removed) await this.sync(false);
  }

  private add(key: string, listener: Listener): void {
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
  }

  /** Whether the listener was there. */
  private remove(key: string, listener: Listener): boolean {
    const set = this.listeners.get(key);
    if (!set?.delete(listener)) return false;
    if (set.size === 0) this.listeners.delete(key);
    return true;
  }

  private async removeWhere(matches: (key: string) => boolean): Promise<void> {
    let removed = false;
    for (const key of [...this.listeners.keys()]) {
      if (matches(key)) removed = this.listeners.delete(key) || removed;
    }
    if (removed) await this.sync(false);
  }

  /** The topics to tell the server. */
  private topics(): string[] {
    // (what was added since waits for its own turn: the server may refuse it, and all that is with it)
    const later = new Set(this.waiters.map((waiter) => waiter.added?.listener));
    return [...this.listeners]
      .filter(([key, set]) => key !== CONNECT && !this.held.has(key) && [...set].some((listener) => !later.has(listener)))
      .map(([key]) => key)
      .sort();
  }

  // --- keeping the server up to date -----------------------------------------------------------

  /**
   * Brings the connection in line with the listeners. Calls made together share one request, and
   * requests go one after another, so the server's last word is always ours.
   */
  private sync(connects: boolean, added?: Waiter["added"]): Promise<void> {
    return new Promise((resolve, reject) => {
      this.waiters.push({ connects, resolve, reject, added });
      if (this.syncing) return;
      this.syncing = true;
      queueMicrotask(() => void this.runSync());
    });
  }

  private async runSync(): Promise<void> {
    while (this.waiters.length > 0) {
      const waiters = this.waiters.splice(0);
      if (await this.settle(waiters)) continue;
      // (one that the server refuses must not take the others with it)
      // (a topic that also has older listeners stays on the server's list meanwhile)
      const added = new Set(waiters.map((waiter) => waiter.added?.listener));
      this.held = new Set(
        waiters.flatMap(({ added: own }) =>
          own && [...(this.listeners.get(own.key) ?? [])].every((listener) => added.has(listener)) ? own.key : [],
        ),
      );
      for (const waiter of waiters) {
        if (waiter.added) this.held.delete(waiter.added.key);
        await this.settle([waiter]);
      }
      this.held.clear();
    }
    this.syncing = false;
  }

  /** Answers the waiters, or returns false when they are to be tried one by one. */
  private async settle(waiters: Waiter[]): Promise<boolean> {
    try {
      await this.apply(waiters.some((waiter) => waiter.connects));
      for (const waiter of waiters) waiter.resolve();
    } catch (error) {
      const status = (error as { status?: number } | null)?.status ?? 0;
      if (status === 400 && waiters.length > 1 && waiters.some((waiter) => waiter.added)) return false;
      // (before anything else is sent, or it would be refused too)
      for (const { added } of waiters) if (added) this.remove(added.key, added.listener);
      // (a new subscription that failed must not end the retries for the others)
      // (and a server that couldn't be told of a new token, or of a topic less, is told again)
      const mayPass = status === 0 || status === 429 || status >= 500;
      if (this.stream ? mayPass : this.lost) this.retryLater();
      for (const waiter of waiters) {
        if (waiter.connects) waiter.reject(error);
        else waiter.resolve();
      }
    }
    return true;
  }

  private async apply(connects: boolean): Promise<void> {
    if (this.listeners.size === 0) return this.disconnect();
    for (let attempt = 0; ; attempt++) {
      if (!this.stream && !connects) return;
      const stream = this.stream ?? (await this.connect());
      const topics = this.topics();
      const wanted = JSON.stringify(topics);
      const token = this.client.authStore.token;
      if (stream.sent === wanted && stream.sentAs === token) return;
      topics.forEach(stream.listenTo);
      const posting = (this.posting = new AbortController());
      try {
        await this.api("/api/realtime", {
          method: "POST",
          body: { clientId: stream.clientId, subscriptions: topics },
          requestKey: null,
          signal: posting.signal,
          timeout: this.client._options.timeout || SUBSCRIBE_TIMEOUT_MS,
        });
      } catch (error) {
        // (it may have been applied all the same)
        stream.sentAs = null;
        // the stream ended meanwhile, and the server forgot its id: once more on a new one
        if (this.stream !== stream && attempt === 0 && connects) continue;
        if (this.stream !== stream) throw lostWhileSubscribing();
        if (stream.sent === null) this.drop(stream);
        throw error;
      }
      stream.sent = wanted;
      stream.sentAs = token;
      if (this.stream === stream) return this.connected(stream);
      // (a server that ends every stream at once is left alone for a while)
      if (attempt > 1) throw lostWhileSubscribing();
    }
  }

  /** The connection is up and subscribed. */
  private connected(stream: Stream): void {
    stream.since ||= Date.now();
    if (!this.lost) return;
    this.lost = false;
    loudly(() => this.onReconnect?.());
  }

  // --- the connection --------------------------------------------------------------------------

  private async connect(): Promise<Stream> {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.watchAuth();
    const url = this.client.buildURL("/api/realtime");
    let stream: Stream | null = null;
    const ended = () => {
      if (stream) this.connectionLost(stream);
    };
    const opened = await openStream(this.client._options, url, (event, data) => this.dispatch(event, data), ended);
    stream = { ...opened, sent: null, sentAs: null, since: 0 };
    this.stream = stream;
    return stream;
  }

  private dispatch(event: string, data: string): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      // (another one may have stopped it just now)
      if (this.listeners.get(event) !== set || !set.has(listener)) continue;
      // (parsed for each, since a listener may change what it gets)
      let value: unknown = {};
      try {
        value = JSON.parse(data);
      } catch {
        // not JSON: only that there was an event
      }
      loudly(() => listener(value));
    }
  }

  private connectionLost(stream: Stream): void {
    if (this.stream !== stream) return;
    this.stream = null;
    this.lost = true;
    this.posting?.abort();
    if (stream.since && Date.now() - stream.since >= STABLE_MS) this.retries = 0;
    this.retryLater();
    loudly(() => this.onDisconnect?.([...this.listeners.keys()]));
  }

  private retryLater(): void {
    if (this.listeners.size === 0) return;
    const delay = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** this.retries++);
    clearTimeout(this.retryTimer);
    // (spread out, so that a restarted server isn't met by all its clients at once)
    this.retryTimer = setTimeout(
      () => {
        this.sync(true).catch(() => {
          // the next try is already set
        });
      },
      delay * (0.5 + Math.random() / 2),
    );
  }

  /** Lets go of a stream that was never subscribed. */
  private drop(stream: Stream): void {
    stream.close();
    if (this.stream === stream) this.stream = null;
  }

  private disconnect(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.unwatchAuth?.();
    this.unwatchAuth = undefined;
    this.lost = false;
    this.retries = 0;
    const stream = this.stream;
    this.stream = null;
    if (!stream) return;
    stream.close();
    if (stream.sent !== null) loudly(() => this.onDisconnect?.([]));
  }

  /**
   * What a subscriber may see follows the sign-in: when it changes, so does the connection. A
   * renewed token is told to the server, which ends the stream when the one it knows runs out.
   */
  private watchAuth(): void {
    this.unwatchAuth?.();
    if (!this.followsSignIn) return;
    this.identity = whoIs(this.client.authStore.token);
    this.unwatchAuth = this.client.authStore.onChange((token) => {
      const stream = this.stream;
      if (whoIs(token) === this.identity) {
        // (also while a request with the old one is on its way: this one waits for its turn)
        if (stream && stream.sentAs !== token) void this.sync(false);
        return;
      }
      this.identity = whoIs(token);
      if (!stream) return;
      stream.close();
      this.retries = 0;
      this.connectionLost(stream);
    });
  }
}

function lostWhileSubscribing(): SlonbaseError {
  return new SlonbaseError({ originalError: new Error("The realtime connection was lost while subscribing.") });
}

/** The app's own function behind each listener. */
const wrapped = new WeakMap<Listener, Listener>();

function topicKey(topic: string, options?: SendOptions): string {
  if (!options) return topic;
  const { query, headers } = normalizeOptions(options);
  // (as in a request, where these mean "not given")
  for (const name in query) if (query[name] === null || query[name] === undefined) delete query[name];
  const wanted: { query?: object; headers?: object } = {};
  if (Object.keys(query).length > 0) wanted.query = query;
  if (Object.keys(headers).length > 0) wanted.headers = headers;
  if (Object.keys(wanted).length === 0) return topic;
  return `${topic}${topic.includes("?") ? "&" : "?"}options=${encodeURIComponent(JSON.stringify(wanted))}`;
}

function whoIs(token: string): string {
  const { id, collectionId } = getTokenPayload(token);
  return id ? `${collectionId}/${id}` : token;
}

// --- reading a stream ----------------------------------------------------------------------------

type OnEvent = (event: string, data: string) => void;
/** What events are read from. */
interface Source {
  close(): void;
  listenTo(topic: string): void;
}
type Opened = Omit<Stream, "sent" | "sentAs" | "since">;

/**
 * Opens a stream and waits for its first event. `onEnd` is called once if it ends later without
 * `close()`.
 */
function openStream(
  options: { fetch?: typeof fetch; EventSource?: EventSourceConstructor },
  url: string,
  onEvent: OnEvent,
  onEnd: () => void,
): Promise<Opened> {
  return new Promise((resolve, reject) => {
    let state: "opening" | "open" | "closed" = "opening";
    let source: Source | undefined;
    const close = () => {
      state = "closed";
      clearTimeout(timer);
      source?.close();
    };
    const end = (error: unknown) => {
      if (state === "closed") return;
      const wasOpen = state === "open";
      close();
      if (wasOpen) onEnd();
      else reject(SlonbaseError.from(error, url));
    };
    const timer = setTimeout(() => end(new Error("The realtime connection took too long.")), CONNECT_TIMEOUT_MS);
    const event: OnEvent = (name, data) => {
      if (state === "closed") return;
      if (state === "opening") {
        if (name !== CONNECT) return;
        let clientId = "";
        try {
          clientId = JSON.parse(data).clientId;
        } catch {
          // told apart below
        }
        if (!clientId) return end(new Error("The server opened no realtime connection."));
        state = "open";
        clearTimeout(timer);
        resolve({ clientId, close, listenTo: (topic) => source?.listenTo(topic) });
      }
      onEvent(name, data);
    };

    const EventSource = options.EventSource ?? (canStream() ? undefined : globalEventSource());
    try {
      checkAddress(url);
      source = EventSource ? fromEventSource(EventSource, url, event, end) : fromFetch(options.fetch ?? fetch, url, event, end);
    } catch (error) {
      end(error);
    }
  });
}

function canStream(): boolean {
  return typeof ReadableStream !== "undefined" && typeof Response !== "undefined" && "body" in Response.prototype;
}

function globalEventSource(): EventSourceConstructor | undefined {
  return (globalThis as { EventSource?: EventSourceConstructor }).EventSource;
}

function fromFetch(doFetch: typeof fetch, url: string, onEvent: OnEvent, onEnd: (error: unknown) => void): Source {
  const controller = new AbortController();
  let silence: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(silence);
    // (what was read already may come after `close()`)
    if (controller.signal.aborted) return;
    silence = setTimeout(() => {
      onEnd(new Error("The realtime connection went silent."));
    }, SILENCE_TIMEOUT_MS);
  };
  const read = async () => {
    const response = await doFetch(url, {
      headers: { Accept: "text/event-stream" },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new SlonbaseError({ url, status: response.status, response: data });
    }
    if (!response.body) {
      throw new Error("`fetch` can't stream answers here: pass an `EventSource` to the client's options.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parse = eventParser(onEvent);
    heard();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("The server closed the realtime connection.");
      heard();
      parse(decoder.decode(value, { stream: true }));
    }
  };
  read().catch(onEnd);
  return {
    close() {
      clearTimeout(silence);
      controller.abort();
    },
    // every event is read, whatever its name
    listenTo() {},
  };
}

/** Takes a stream's text piece by piece, and gives its events. */
export function eventParser(onEvent: OnEvent): (text: string) => void {
  // (the pieces of a line that has no end yet: looking through it again with each piece would take
  // seconds for an event of some megabytes)
  let pieces: string[] = [];
  let size = 0;
  let name = "";
  let data: string[] = [];
  return (text) => {
    // (a `\r` at the very end may be half of a `\r\n`, and is kept for the next piece)
    let rest = pieces.at(-1) === "\r" ? pieces.pop() + text : text;
    for (;;) {
      const at = rest.search(/\r|\n/);
      if (at < 0 || (rest[at] === "\r" && at === rest.length - 1)) {
        if (at < 0) pieces.push(rest);
        else pieces.push(rest.slice(0, -1), "\r");
        size += rest.length;
        if (size > MAX_EVENT_LENGTH) throw new Error("The server sent an event that is too large.");
        return;
      }
      const line = pieces.join("") + rest.slice(0, at);
      pieces = [];
      size += at;
      rest = rest.slice(at + (rest.startsWith("\r\n", at) ? 2 : 1));
      if (line === "") {
        if (data.length > 0) onEvent(name || "message", data.join("\n"));
        name = "";
        data = [];
        size = 0;
        continue;
      }
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "event") name = value;
      else if (field === "data") data.push(value);
    }
  };
}

function fromEventSource(
  Constructor: EventSourceConstructor,
  url: string,
  onEvent: OnEvent,
  onEnd: (error: unknown) => void,
): Source {
  const source = new Constructor(url);
  // An EventSource gives only the events that are named beforehand, so the names are added as
  // they are asked for: see `listenTo`.
  const names = new Set<string>();
  const listenTo = (name: string) => {
    if (names.has(name)) return;
    names.add(name);
    source.addEventListener(name, (event) => onEvent(name, event.data));
  };
  listenTo(CONNECT);
  source.onerror = () => onEnd(new Error("The realtime connection failed."));
  return { close: () => source.close(), listenTo };
}
