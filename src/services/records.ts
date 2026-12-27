import { Slonbase } from "../client.js";
import { SlonbaseError } from "../errors.js";
import { isFormData, joined, normalizeOptions, onAbort } from "../internal.js";
import { BaseAuthStore } from "../stores/base.js";
import { getTokenPayload, isTokenExpired } from "../token.js";
import type {
  AggregateOptions,
  AggregateResult,
  AnyObject,
  AuthMethodsList,
  AuthOptions,
  CommonOptions,
  GeoPoint,
  HistoryEntry,
  HistoryOptions,
  ImportOptions,
  ImportResult,
  ListResult,
  OAuth2AuthConfig,
  OTPResponse,
  PagedOptions,
  RecordAuthResponse,
  RecordFullListOptions,
  RecordListOptions,
  RecordModel,
  RecordOptions,
  RecordSubscribeOptions,
  RecordSubscription,
  SearchOptions,
  UnsubscribeFunc,
  UpsertOptions,
} from "../types.js";
import { CrudService, encode, notFound, withBody } from "./base.js";
import { RealtimeService } from "./realtime.js";

/**
 * The records of one collection: reading, writing, listening and signing in. `Create` and
 * `Update` are the bodies of its writes.
 */
export class RecordService<M = RecordModel, Create = AnyObject, Update = AnyObject> extends CrudService<M, Create, Update> {
  constructor(
    client: Slonbase<any>,
    readonly collectionIdOrName: string,
  ) {
    super(client);
  }

  get baseCollectionPath(): string {
    return `/api/collections/${encode(this.collectionIdOrName)}`;
  }

  get baseCrudPath(): string {
    return `${this.baseCollectionPath}/records`;
  }

  get isSuperusers(): boolean {
    return this.collectionIdOrName === "_superusers" || this.collectionIdOrName === "pbc_3142635823";
  }

  // --- realtime --------------------------------------------------------------------------------

  /**
   * Listens to the changes of every record (`"*"`) or of one (its id). Resolves with a function
   * that stops listening.
   */
  async subscribe<T = M>(
    topic: string,
    callback: (event: RecordSubscription<T>) => void,
    options?: RecordSubscribeOptions,
  ): Promise<UnsubscribeFunc> {
    if (!topic) throw new TypeError('Subscribe to "*" or to a record\'s id.');
    return this.client.realtime.subscribe(`${this.collectionIdOrName}/${topic}`, callback, options);
  }

  /** Stops listening to `"*"` or to a record, or to everything of this collection. */
  async unsubscribe(topic?: string): Promise<void> {
    if (topic) return this.client.realtime.unsubscribe(`${this.collectionIdOrName}/${topic}`);
    return this.client.realtime.unsubscribeByPrefix(`${this.collectionIdOrName}/`);
  }

  // --- records (the methods are CrudService's; here with the options of records) -----------------

  override getFullList<T = M>(options?: RecordFullListOptions): Promise<T[]>;
  override getFullList<T = M>(batch?: number, options?: RecordListOptions): Promise<T[]>;
  override getFullList<T = M>(batchOrOptions?: any, options?: RecordListOptions): Promise<T[]> {
    return super.getFullList<T>(batchOrOptions, options);
  }

  override getList<T = M>(page?: number, perPage?: number, options?: RecordListOptions): Promise<ListResult<T>> {
    return super.getList<T>(page, perPage, options);
  }

  override getFirstListItem<T = M>(filter: string, options?: RecordListOptions): Promise<T> {
    return super.getFirstListItem<T>(filter, options);
  }

  override getOne<T = M>(id: string, options?: RecordOptions): Promise<T> {
    return super.getOne<T>(id, options);
  }

  override create<T = M>(body?: Create | FormData, options?: RecordOptions): Promise<T> {
    return super.create<T>(body, options);
  }

  protected override get hasCursor(): boolean {
    return true;
  }

  /**
   * Every record, one after another, without holding them all in memory:
   *
   * ```js
   * for await (const post of sb.collection("posts").iterate({ sort: "created" })) console.log(post.id);
   * ```
   */
  async *iterate<T = M>(options: RecordFullListOptions = {}): AsyncGenerator<T, void, undefined> {
    const { batch = 500, ...rest } = options;
    if (!(batch > 0)) throw new TypeError("`batch` must be more than 0.");
    // (the loop may ask for a list of the same collection, which must not cancel this one)
    for await (const part of this.parts<T>(batch, { requestKey: null, ...rest })) yield* part;
  }

  /** Changes a record. When it is the signed-in one, `authStore.record` changes with it. */
  override async update<T = M>(id: string, body?: Update | FormData, options?: RecordOptions): Promise<T> {
    const record = await super.update<T>(id, body, options);
    this.keepSignedIn(id, record as AnyObject);
    return record;
  }

  /** Deletes a record. When it is the signed-in one, this signs out. */
  override async delete(id: string, options?: CommonOptions): Promise<boolean> {
    await super.delete(id, options);
    if (this.isSignedIn(id)) this.client.authStore.clear();
    return true;
  }

  // --- what slonbase adds ----------------------------------------------------------------------

  /**
   * Updates the record with the body's `id`, or creates one. With `onConflict`, the record is
   * found by the fields of a unique index instead: `upsert({ sku, price }, { onConflict: "sku" })`.
   * Unlike a create, it doesn't cancel another one that is running. Needs slonbase 2.8.
   */
  async upsert<T = M>(body: Update | FormData, options: UpsertOptions = {}): Promise<T> {
    const record = await this.api(this.baseCrudPath, {
      method: "PUT",
      body,
      requestKey: null,
      ...options,
      onConflict: joined(options.onConflict),
    });
    // (`fields` may have left out its id)
    const id = record?.id ?? (isFormData(body) ? body.get("id") : (body as AnyObject | undefined)?.id);
    if (id && record) this.keepSignedIn(String(id), record);
    return record;
  }

  /**
   * Counts, sums, averages and extremes, calculated by the database over the records the caller
   * may list. Needs slonbase 2.8.
   *
   * ```js
   * aggregate({ aggregate: ["count()", "sum(amount) as total"], groupBy: "status", sort: "-total" })
   * ```
   */
  aggregate<T = AnyObject>(options: AggregateOptions = {}): Promise<AggregateResult<T>> {
    const aggregate = joined(options.aggregate);
    const groupBy = joined(options.groupBy);
    const path = `${this.baseCollectionPath}/aggregate`;
    return this.api(path, {
      method: "GET",
      // (so that the different figures of a dashboard don't cancel each other)
      requestKey: this.client._autoKey(`aggregate ${path} ${aggregate} ${groupBy}`),
      ...options,
      aggregate,
      groupBy,
    });
  }

  /**
   * Full-text search, the best match first. `in` names the fields of a full-text index of the
   * collection. The text can be what a user typed: quotes make a phrase, `or` an alternative and
   * `-` leaves a word out. Needs slonbase 2.8.
   *
   * ```js
   * search('quick -brown "fox jumps"', { in: ["title", "body"], filter: "draft = false" })
   * ```
   */
  search<T = M>(text: string, options: SearchOptions): Promise<ListResult<T>> {
    const { page, perPage, in: fields, filter, ...rest } = options ?? {};
    if (!fields?.length) throw new TypeError("`in` must name the fields of a full-text index.");
    // (a backslash means nothing in a search, and one at the end is refused)
    const words = String(text).replaceAll("\\", " ");
    const match = this.client.filter("fts({:fields}, {:words}) = true", { fields: joined(fields), words });
    return this.getList<T>(page, perPage, {
      sort: "-@rank",
      requestKey: this.client._autoKey(`search ${this.baseCrudPath}`),
      ...rest,
      filter: and(match, filter),
    });
  }

  /**
   * The records closest to a vector or a place first, by a `vector`, `geoPoint` or `geography`
   * field. A place is `{ lon, lat }` or `[lon, lat]`. `sort` orders those at the same distance.
   * Needs slonbase 2.8.
   */
  nearest<T = M>(
    field: string,
    target: ArrayLike<number> | GeoPoint,
    options: PagedOptions = {},
  ): Promise<ListResult<T>> {
    const { page, perPage, sort, ...rest } = options;
    const numbers = "lon" in target ? [target.lon, target.lat] : Array.from(target as ArrayLike<number>);
    if (numbers.length === 0 || !numbers.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new TypeError("`target` must be a list of numbers, or a place with `lon` and `lat`.");
    }
    // (the database keeps vectors with 9 digits at most: more only make the address longer)
    const shown = numbers.length > 2 ? numbers.map((n) => Number(n.toPrecision(9))) : numbers;
    const nearest = `@nearest(${field},[${shown.join(",")}])`;
    return this.getList<T>(page, perPage, {
      requestKey: this.client._autoKey(`nearest ${this.baseCrudPath} ${field}`),
      ...rest,
      sort: sort ? `${nearest},${sort}` : nearest,
    });
  }

  /**
   * The changes of a record, the newest first, with who made them. The collection must have
   * `history` turned on. Needs slonbase 2.8.
   */
  async getHistory<T = M>(id: string, options: HistoryOptions = {}): Promise<ListResult<HistoryEntry<T>>> {
    if (!id) throw notFound(this.client.buildURL(this.baseCrudPath + "/"));
    return this.api(`${this.baseCrudPath}/${encode(id)}/history`, { method: "GET", ...options });
  }

  /**
   * Signs a record out on every device: all its tokens stop working. For the record itself, which
   * signs this client out too, or a superuser. Needs slonbase 2.3.
   */
  async revokeTokens(id: string, options?: CommonOptions): Promise<boolean> {
    if (!id) throw notFound(this.client.buildURL(this.baseCrudPath + "/"));
    await this.api(`${this.baseCrudPath}/${encode(id)}/revoke-tokens`, { method: "POST", ...options });
    if (this.isSignedIn(id)) this.client.authStore.clear();
    return true;
  }

  /**
   * Loads many records at once, for superusers: a list of records, or CSV or NDJSON as a text, a
   * file or a stream. Rows that fail are listed in the answer, and the others are loaded unless
   * `atomic` is set. API rules and hooks don't run. Needs slonbase 2.8.
   */
  async importRecords(
    data: Iterable<AnyObject> | string | Blob | ReadableStream | ArrayBuffer | ArrayBufferView,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    const isList = typeof data === "object" && data !== null && !ArrayBuffer.isView(data) && Symbol.iterator in data;
    const format = isList ? "ndjson" : options.format;
    if (!format) throw new TypeError('`format` must be "csv" or "ndjson".');
    const body = isList ? Array.from(data as Iterable<AnyObject>, (record) => JSON.stringify(record)).join("\n") : data;
    const isStream = typeof ReadableStream !== "undefined" && body instanceof ReadableStream;
    return this.api(`${this.baseCollectionPath}/import`, {
      method: "POST",
      requestKey: null,
      ...(isStream && { duplex: "half" }),
      ...options,
      headers: {
        "Content-Type": format === "csv" ? "text/csv" : "application/x-ndjson",
        ...normalizeOptions(options).headers,
      },
      format,
      body,
    });
  }

  /** Runs a materialized view's query again, for superusers. Needs slonbase 2.8. */
  async refresh(options?: CommonOptions): Promise<boolean> {
    await this.api(`${this.baseCollectionPath}/refresh`, { method: "POST", ...options });
    return true;
  }

  /** Puts the new values of a record in `authStore.record`, when it is the signed-in one. */
  private keepSignedIn(id: string, updated: AnyObject): void {
    const { authStore } = this.client;
    const current = authStore.record;
    if (!current || !this.isSignedIn(id)) return;
    const merged: AnyObject = { ...current, ...updated };
    if (current.expand || updated.expand) merged.expand = { ...current.expand, ...updated.expand };
    authStore.save(authStore.token, merged as RecordModel);
  }

  private isSignedIn(id: string): boolean {
    const record = this.client.authStore.record;
    // (the server finds a collection by its name in any case)
    const isThis = (name: unknown) => String(name).toLowerCase() === this.collectionIdOrName.toLowerCase();
    return record?.id === id && (isThis(record.collectionId) || isThis(record.collectionName));
  }

  // --- signing in ------------------------------------------------------------------------------

  /** The ways to sign in to this collection. */
  listAuthMethods(options: CommonOptions = {}): Promise<AuthMethodsList> {
    return this.api(`${this.baseCollectionPath}/auth-methods`, { method: "GET", ...options });
  }

  /**
   * Signs in with an email (or another identity field) and a password. When a second factor is
   * needed, this rejects with a `401` whose `response.mfaId` goes with the second sign-in.
   */
  async authWithPassword<T = M>(
    identity: string,
    password: string,
    options: AuthOptions = {},
  ): Promise<RecordAuthResponse<T>> {
    const { autoRefreshThreshold, ...rest } = options;
    const signIn = (options: RecordOptions, onlyFor?: string) =>
      this.postAuth<T>("auth-with-password", { identity, password }, options, onlyFor);
    if (this.isSuperusers) this.client._keepAlive = null;
    const result = await signIn(rest);
    if (this.isSuperusers && autoRefreshThreshold) {
      // (an empty header: no request of a renewal waits for the renewal, or carries the old token)
      const headers = { ...normalizeOptions(rest).headers, Authorization: "" };
      this.keepAlive(autoRefreshThreshold, (token) => signIn({ ...rest, requestKey: null, headers }, token));
    }
    return result;
  }

  /** Signs in with the code an OAuth2 provider gave. `authWithOAuth2` does the whole of it. */
  authWithOAuth2Code<T = M>(
    provider: string,
    code: string,
    codeVerifier: string,
    redirectURL: string,
    createData?: AnyObject,
    options?: RecordOptions,
  ): Promise<RecordAuthResponse<T>> {
    return this.postAuth<T>("auth-with-oauth2", { provider, code, codeVerifier, redirectURL, createData }, options);
  }

  /**
   * Signs in with an OAuth2 provider, in a popup and without leaving the page. The provider's
   * app needs `https://YOUR-SERVER/api/oauth2-redirect` as its redirect address.
   *
   * Call it straight from a click: browsers block a popup that opens later. When the person closes
   * the window, nothing tells the app: the sign-in stays pending until the next one, or until it is
   * cancelled with `signal` or `requestKey`, as by a cancel button.
   */
  async authWithOAuth2<T = M>(config: OAuth2AuthConfig): Promise<RecordAuthResponse<T>> {
    const { provider: name, scopes, createData, urlCallback, requestKey, signal, ...options } = config;
    const controller = new AbortController();
    const untrack = requestKey ? this.client._track(requestKey, controller) : undefined;
    if (!urlCallback) {
      // (a second click, perhaps after the window was closed, ends the first try)
      latestPopup?.abort();
      latestPopup = controller;
    }
    // opened at once, while the browser still sees a click, and sent to the provider later
    const popup = urlCallback ? null : openPopup();
    const unlink = signal ? onAbort(signal, () => controller.abort(signal.reason)) : undefined;
    // (a connection of its own: its id goes to the provider and must not change meanwhile)
    const realtime = new RealtimeService(this.client, false);
    try {
      const cancelled = new Promise<never>((_, reject) =>
        onAbort(controller.signal, () => reject(new SlonbaseError({ isAbort: true }))),
      );
      cancelled.catch(() => {});

      const methods = await Promise.race([this.listAuthMethods({ requestKey: null }), cancelled]);
      const provider = methods.oauth2.providers.find((p) => p.name === name);
      if (!provider) throw new Error(`The provider "${name}" isn't set up for this collection.`);
      const redirectURL = this.client.buildURL("/api/oauth2-redirect");

      let answered: (answer: AnyObject) => void;
      const answer = new Promise<AnyObject>((resolve) => (answered = resolve));
      const lost = new Promise<never>((_, reject) => {
        realtime.onDisconnect = (topics) => {
          if (topics.length > 0) reject(new Error("Lost the connection to the server while signing in."));
        };
      });
      lost.catch(() => {});

      let state = "";
      const subscribed = realtime.subscribe("@oauth2", (event) => {
        if (state && event?.state === state) answered(event);
      });
      subscribed.catch(() => {});
      await Promise.race([subscribed, cancelled]);
      state = realtime.clientId;
      const url = new URL(provider.authURL + encodeURIComponent(redirectURL));
      // (a `javascript:` address would run in the app's own page)
      if (!/^https?:$/.test(url.protocol)) throw new Error("The provider's address isn't one of the web.");
      url.searchParams.set("state", state);
      if (scopes?.length) url.searchParams.set("scope", scopes.join(" "));

      if (urlCallback) await urlCallback(url.href);
      else if (popup) popup.location.href = url.href;
      else throw new Error("The browser blocked the sign-in window.");

      const { code, error } = await Promise.race([answer, lost, cancelled]);
      if (error || !code) throw new Error(`The provider didn't sign you in: ${error || "it gave no code"}.`);
      return await this.authWithOAuth2Code<T>(
        provider.name,
        code,
        provider.codeVerifier,
        redirectURL,
        createData,
        { ...options, signal: controller.signal },
      );
    } catch (error) {
      throw SlonbaseError.from(error);
    } finally {
      realtime.onDisconnect = undefined;
      realtime.unsubscribe().catch(() => {});
      popup?.close();
      unlink?.();
      untrack?.();
    }
  }

  /** Emails a one-time password. */
  requestOTP(email: string, options?: CommonOptions): Promise<OTPResponse> {
    return this.api(`${this.baseCollectionPath}/request-otp`, withBody("POST", { email }, options));
  }

  /** Signs in with the one-time password that was emailed. */
  authWithOTP<T = M>(otpId: string, password: string, options?: RecordOptions): Promise<RecordAuthResponse<T>> {
    return this.postAuth<T>("auth-with-otp", { otpId, password }, options);
  }

  /** Trades the token for a new one, with the record as it is now. A sign-in or -out meanwhile stands. */
  authRefresh<T = M>(options?: RecordOptions): Promise<RecordAuthResponse<T>> {
    return this.postAuth<T>("auth-refresh", undefined, options, this.client.authStore.token);
  }

  /** A client that acts as a record, for superusers. Its sign-in is kept in memory only. */
  async impersonate(recordId: string, duration = 0, options: CommonOptions = {}): Promise<Slonbase> {
    const path = `${this.baseCollectionPath}/impersonate/${encode(recordId)}`;
    const { token, record } = await this.api(path, withBody("POST", { duration }, options));
    if (!token) throw this.unread();
    const { baseURL, lang, _options } = this.client;
    const client = new Slonbase(baseURL, { ..._options, authStore: new BaseAuthStore(), lang });
    client.authStore.save(token, record);
    return client;
  }

  // --- the account -----------------------------------------------------------------------------

  requestPasswordReset(email: string, options?: CommonOptions): Promise<boolean> {
    return this.post("request-password-reset", { email }, options);
  }

  /** Sets a new password. When it is the signed-in record's, this signs out: its tokens ended. */
  async confirmPasswordReset(
    passwordResetToken: string,
    password: string,
    passwordConfirm: string,
    options?: CommonOptions,
  ): Promise<boolean> {
    await this.post("confirm-password-reset", { token: passwordResetToken, password, passwordConfirm }, options);
    if (this.isAbout(passwordResetToken)) this.client.authStore.clear();
    return true;
  }

  requestVerification(email: string, options?: CommonOptions): Promise<boolean> {
    return this.post("request-verification", { email }, options);
  }

  /** Confirms an email. When it is the signed-in record's, `authStore.record` says so too. */
  async confirmVerification(verificationToken: string, options?: CommonOptions): Promise<boolean> {
    await this.post("confirm-verification", { token: verificationToken }, options);
    const { authStore } = this.client;
    if (authStore.record && !authStore.record.verified && this.isAbout(verificationToken)) {
      authStore.save(authStore.token, { ...authStore.record, verified: true });
    }
    return true;
  }

  requestEmailChange(newEmail: string, options?: CommonOptions): Promise<boolean> {
    return this.post("request-email-change", { newEmail }, options);
  }

  /** Confirms a new email. When it is the signed-in record's, this signs out: its tokens ended. */
  async confirmEmailChange(emailChangeToken: string, password: string, options?: CommonOptions): Promise<boolean> {
    await this.post("confirm-email-change", { token: emailChangeToken, password }, options);
    if (this.isAbout(emailChangeToken)) this.client.authStore.clear();
    return true;
  }

  /** @deprecated Read the `_externalAuths` collection. */
  listExternalAuths(recordId: string, options: CommonOptions = {}): Promise<RecordModel[]> {
    const filter = this.client.filter("recordRef = {:id}", { id: recordId });
    return this.client.collection("_externalAuths").getFullList({ ...options, filter });
  }

  /** @deprecated Delete from the `_externalAuths` collection. */
  async unlinkExternalAuth(recordId: string, provider: string, options?: CommonOptions): Promise<boolean> {
    const links = this.client.collection("_externalAuths");
    const filter = this.client.filter("recordRef = {:id} && provider = {:provider}", { id: recordId, provider });
    const { body: _, ...rest } = options ?? {};
    const link = await links.getFirstListItem(filter, rest);
    return links.delete(link.id, options);
  }

  // --- helpers ---------------------------------------------------------------------------------

  private async post(action: string, body: AnyObject, options?: CommonOptions): Promise<boolean> {
    await this.api(`${this.baseCollectionPath}/${action}`, withBody("POST", body, options));
    return true;
  }

  private async postAuth<T>(
    action: string,
    body: AnyObject | undefined,
    options?: RecordOptions,
    onlyFor?: string,
  ): Promise<RecordAuthResponse<T>> {
    const { fields } = normalizeOptions(options ?? {}).query;
    if (fields) {
      // (these pick from the whole answer, and the client can't do without its two parts)
      const names = String(fields).split(",").map((name) => name.trim());
      for (const needed of ["token", "record"]) {
        if (!names.some((name) => name === "*" || name.split(/[.:]/)[0] === needed)) names.push(needed);
      }
      options = { ...options, query: { ...options?.query, fields: names.join(",") } };
    }
    const result = await this.api(`${this.baseCollectionPath}/${action}`, withBody("POST", body, options));
    if (typeof result?.token !== "string" || !result.token) throw this.unread();
    const { authStore } = this.client;
    if (onlyFor === undefined || authStore.token === onlyFor) authStore.save(result.token, result.record);
    return result;
  }

  /** Whether a token from an email is for the signed-in record. */
  private isAbout(token: string): boolean {
    const { id, collectionId } = getTokenPayload(token);
    const record = this.client.authStore.record;
    return Boolean(id) && record?.id === id && record?.collectionId === collectionId;
  }

  /** Renews the session before the requests that need it, as long as it is this one. */
  private keepAlive(threshold: number, signIn: (token: string) => Promise<unknown>): void {
    const { client } = this;
    const idOf = (token: string) => getTokenPayload(token).id;
    const owner = idOf(client.authStore.token);
    let renewing: Promise<unknown> | null = null;
    const keepAlive = async () => {
      if (renewing) return void (await renewing);
      const { token } = client.authStore;
      if (idOf(token) !== owner) {
        // someone else signed in, or this one signed out
        if (client._keepAlive === keepAlive) client._keepAlive = null;
        return;
      }
      if (!isTokenExpired(token, threshold)) return;
      const headers = { Authorization: token };
      const renew = isTokenExpired(token)
        ? signIn(token)
        : // (refused, for one that was revoked: the password may still do)
          this.authRefresh({ requestKey: null, headers }).catch(() => signIn(token));
      renewing = renew.finally(() => (renewing = null));
      await renewing;
    };
    client._keepAlive = keepAlive;
  }
}

/** Both conditions. (On lines of their own: a filter may end in a comment.) */
function and(first: string, second?: string): string {
  return second?.trim() ? `${first} && (${second}\n)` : first;
}

let popups = 0;
/** Cancels the sign-in of the last window. */
let latestPopup: AbortController | undefined;

function openPopup(): Window | null {
  if (typeof window === "undefined" || typeof window.open !== "function") return null;
  const width = Math.min(1024, window.innerWidth || 1024);
  const height = Math.min(768, window.innerHeight || 768);
  const left = Math.round(((window.innerWidth || width) - width) / 2);
  const top = Math.round(((window.innerHeight || height) - height) / 2);
  // (a name of its own: closing an earlier try's window must not close this one)
  return window.open("about:blank", `slonbase_oauth2_${++popups}`, `width=${width},height=${height},left=${left},top=${top},resizable,menubar=no`);
}
