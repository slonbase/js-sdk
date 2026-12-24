import { Slonbase } from "../client.js";
import { SlonbaseError } from "../errors.js";
import { normalizeOptions, onAbort } from "../internal.js";
import { BaseAuthStore } from "../stores/base.js";
import { getTokenPayload, isTokenExpired } from "../token.js";
import type {
  AnyObject,
  AuthMethodsList,
  AuthOptions,
  BodyParams,
  CommonOptions,
  ListResult,
  OAuth2AuthConfig,
  OTPResponse,
  RecordAuthResponse,
  RecordFullListOptions,
  RecordListOptions,
  RecordModel,
  RecordOptions,
  RecordSubscribeOptions,
  RecordSubscription,
  UnsubscribeFunc,
} from "../types.js";
import { CrudService, encode, withBody } from "./base.js";
import { RealtimeService } from "./realtime.js";

/** The records of one collection: reading, writing, listening and signing in. */
export class RecordService<M = RecordModel> extends CrudService<M> {
  constructor(
    client: Slonbase,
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

  override create<T = M>(body?: BodyParams, options?: RecordOptions): Promise<T> {
    return super.create<T>(body, options);
  }

  /** Changes a record. When it is the signed-in one, `authStore.record` changes with it. */
  override async update<T = M>(id: string, body?: BodyParams, options?: RecordOptions): Promise<T> {
    const record = await super.update<T>(id, body, options);
    const { authStore } = this.client;
    const current = authStore.record;
    if (current && this.isSignedIn(id)) {
      const updated = record as AnyObject;
      const merged: AnyObject = { ...current, ...updated };
      if (current.expand || updated.expand) merged.expand = { ...current.expand, ...updated.expand };
      authStore.save(authStore.token, merged as RecordModel);
    }
    return record;
  }

  /** Deletes a record. When it is the signed-in one, this signs out. */
  override async delete(id: string, options?: CommonOptions): Promise<boolean> {
    await super.delete(id, options);
    if (this.isSignedIn(id)) this.client.authStore.clear();
    return true;
  }

  private isSignedIn(id: string): boolean {
    const record = this.client.authStore.record;
    return (
      record?.id === id &&
      (record.collectionId === this.collectionIdOrName || record.collectionName === this.collectionIdOrName)
    );
  }

  // --- signing in ------------------------------------------------------------------------------

  /** The ways to sign in to this collection. */
  listAuthMethods(options: CommonOptions = {}): Promise<AuthMethodsList> {
    return this.client.send(`${this.baseCollectionPath}/auth-methods`, { method: "GET", ...options });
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
    const signIn = (options: RecordOptions) => this.postAuth<T>("auth-with-password", { identity, password }, options);
    if (this.isSuperusers) this.client._keepAlive = null;
    const result = await signIn(rest);
    if (this.isSuperusers && autoRefreshThreshold) {
      // (an empty header: no request of a renewal waits for the renewal, or carries the old token)
      const headers = { ...normalizeOptions(rest).headers, Authorization: "" };
      this.keepAlive(autoRefreshThreshold, () => signIn({ ...rest, requestKey: null, headers }));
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
   * Call it straight from a click: browsers block a popup that opens later.
   */
  async authWithOAuth2<T = M>(config: OAuth2AuthConfig): Promise<RecordAuthResponse<T>> {
    const { provider: name, scopes, createData, urlCallback, requestKey, signal, ...options } = config;
    // opened at once, while the browser still sees a click, and sent to the provider later
    const popup = urlCallback ? null : openPopup();
    const controller = new AbortController();
    const untrack = requestKey ? this.client._track(requestKey, controller) : undefined;
    const unlink = signal ? onAbort(signal, () => controller.abort(signal.reason)) : undefined;
    // (a connection of its own: its id goes to the provider and must not change meanwhile)
    const realtime = new RealtimeService(this.client);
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
        options,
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
    return this.client.send(`${this.baseCollectionPath}/request-otp`, withBody("POST", { email }, options));
  }

  /** Signs in with the one-time password that was emailed. */
  authWithOTP<T = M>(otpId: string, password: string, options?: RecordOptions): Promise<RecordAuthResponse<T>> {
    return this.postAuth<T>("auth-with-otp", { otpId, password }, options);
  }

  /** Trades the token for a new one, with the record as it is now. */
  authRefresh<T = M>(options?: RecordOptions): Promise<RecordAuthResponse<T>> {
    return this.postAuth<T>("auth-refresh", undefined, options);
  }

  /** A client that acts as a record, for superusers. Its sign-in is kept in memory only. */
  async impersonate(recordId: string, duration = 0, options: CommonOptions = {}): Promise<Slonbase> {
    const path = `${this.baseCollectionPath}/impersonate/${encode(recordId)}`;
    const { token, record } = await this.client.send(path, withBody("POST", { duration }, options));
    const { baseURL, lang, _options } = this.client;
    const client = new Slonbase(baseURL, { ..._options, authStore: new BaseAuthStore(), lang });
    client.authStore.save(token, record);
    return client;
  }

  // --- the account -----------------------------------------------------------------------------

  requestPasswordReset(email: string, options?: CommonOptions): Promise<boolean> {
    return this.post("request-password-reset", { email }, options);
  }

  confirmPasswordReset(
    passwordResetToken: string,
    password: string,
    passwordConfirm: string,
    options?: CommonOptions,
  ): Promise<boolean> {
    return this.post("confirm-password-reset", { token: passwordResetToken, password, passwordConfirm }, options);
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
    const link = await links.getFirstListItem(filter);
    return links.delete(link.id, options);
  }

  // --- helpers ---------------------------------------------------------------------------------

  private async post(action: string, body: AnyObject, options?: CommonOptions): Promise<boolean> {
    await this.client.send(`${this.baseCollectionPath}/${action}`, withBody("POST", body, options));
    return true;
  }

  private async postAuth<T>(
    action: string,
    body: AnyObject | undefined,
    options?: RecordOptions,
  ): Promise<RecordAuthResponse<T>> {
    const result = await this.client.send(`${this.baseCollectionPath}/${action}`, withBody("POST", body, options));
    this.client.authStore.save(result.token, result.record);
    return result;
  }

  /** Whether a token from an email is for the signed-in record. */
  private isAbout(token: string): boolean {
    const { id, collectionId } = getTokenPayload(token);
    const record = this.client.authStore.record;
    return Boolean(id) && record?.id === id && record?.collectionId === collectionId;
  }

  /** Renews the session before the requests that need it, as long as it is this one. */
  private keepAlive(threshold: number, signIn: () => Promise<unknown>): void {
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
        ? signIn()
        : // (refused, for one that was revoked: the password may still do)
          this.authRefresh({ requestKey: null, headers }).catch(signIn);
      renewing = renew.finally(() => (renewing = null));
      await renewing;
    };
    client._keepAlive = keepAlive;
  }
}

function openPopup(): Window | null {
  if (typeof window === "undefined" || typeof window.open !== "function") return null;
  const width = Math.min(1024, window.innerWidth || 1024);
  const height = Math.min(768, window.innerHeight || 768);
  const left = Math.round(((window.innerWidth || width) - width) / 2);
  const top = Math.round(((window.innerHeight || height) - height) / 2);
  return window.open("about:blank", "slonbase_oauth2", `width=${width},height=${height},left=${left},top=${top},resizable,menubar=no`);
}
