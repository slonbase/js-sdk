import { loudly } from "../internal.js";
import { BaseAuthStore, DEFAULT_KEY, parseAuth, type AuthRecord } from "./base.js";

/** The stores of this page. (Each is kept by its `storage` listener anyway.) */
const onThisPage = new Set<LocalAuthStore>();

/**
 * Keeps the sign-in in the browser's local storage, in step between tabs. Where there is none
 * (Node, or a browser that blocks it) it is kept in memory.
 */
export class LocalAuthStore extends BaseAuthStore {
  private storage: Storage | null;
  private storageKey: string;

  /**
   * @param storageKey The name of the entry: by default `slonbase_auth`, and the server's address.
   *   With `pocketbase_auth`, an app that comes from PocketBase's SDK keeps its users signed in.
   * @param baseURL The server the sign-in is for, so that no other one is ever sent its token.
   */
  constructor(storageKey?: string, baseURL?: string) {
    super();
    this.storageKey = storageKey ?? (baseURL ? `${DEFAULT_KEY}:${baseURL}` : DEFAULT_KEY);
    this.storage = browserStorage();
    if (!this.storage) return;
    this.read();
    window.addEventListener?.("storage", (event) => {
      // (the key is null when the whole storage was cleared)
      if (event.storageArea !== this.storage || (event.key !== null && event.key !== this.storageKey)) return;
      this.read();
      this.triggerChange();
    });
    // (the browser tells only the other pages: this is for other clients on this one)
    onThisPage.add(this);
  }

  override save(token: string, record: AuthRecord = null): void {
    const text = JSON.stringify({ token, record });
    try {
      try {
        this.storage?.setItem(this.storageKey, text);
      } catch {
        // full: without the old entry, which must not come back in its place, there may be room
        this.storage?.removeItem(this.storageKey);
        this.storage?.setItem(this.storageKey, text);
      }
    } catch {
      // full or blocked: the sign-in lasts as long as the page
    }
    try {
      super.save(token, record);
    } finally {
      this.tellOthers();
    }
  }

  override clear(): void {
    try {
      this.storage?.removeItem(this.storageKey);
    } catch {
      // see save()
    }
    try {
      super.clear();
    } finally {
      this.tellOthers();
    }
  }

  private tellOthers(): void {
    if (!this.storage) return;
    const { baseToken, baseRecord } = this;
    for (const store of onThisPage) {
      // (a listener of the one before may have signed out, or in, and told them all)
      if (this.baseToken !== baseToken || this.baseRecord !== baseRecord) return;
      if (store === this || store.storage !== this.storage || store.storageKey !== this.storageKey) continue;
      // (not read from the storage, which may be full or blocked)
      const changed = store.baseToken !== baseToken || JSON.stringify(store.baseRecord) !== JSON.stringify(baseRecord);
      store.baseToken = baseToken;
      store.baseRecord = baseRecord;
      // (what its listeners throw is not the error of who signs in here)
      if (changed) loudly(() => store.triggerChange());
    }
  }

  /** Takes over what the storage has. */
  private read(): void {
    let raw: string | null = null;
    try {
      raw = this.storage!.getItem(this.storageKey);
    } catch {
      // see save()
    }
    const { token, record } = parseAuth(raw);
    this.baseToken = token;
    this.baseRecord = record;
  }
}

function browserStorage(): Storage | null {
  try {
    // Only in a page: a server's local storage would share one user's sign-in with everyone.
    return typeof window !== "undefined" ? (window.localStorage ?? null) : null;
  } catch {
    return null;
  }
}
