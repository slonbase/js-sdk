import { isTokenExpired } from "../token.js";
import { BaseAuthStore, DEFAULT_KEY, parseAuth, type AuthRecord } from "./base.js";

/** Where the PocketBase SDK keeps its sign-in. */
const POCKETBASE_KEY = "pocketbase_auth";

/**
 * Keeps the sign-in in the browser's local storage, in step between tabs. Where there is none
 * (Node, or a browser that blocks it) it is kept in memory.
 */
export class LocalAuthStore extends BaseAuthStore {
  private storage: Storage | null;

  constructor(private storageKey: string = DEFAULT_KEY) {
    super();
    this.storage = browserStorage();
    if (!this.storage) return;
    if (storageKey === DEFAULT_KEY) this.adopt();
    this.read();
    window.addEventListener?.("storage", (event) => {
      // (the key is null when the whole storage was cleared)
      if (event.storageArea !== this.storage || (event.key !== null && event.key !== this.storageKey)) return;
      this.read();
      this.triggerChange();
    });
  }

  override save(token: string, record: AuthRecord = null): void {
    try {
      this.storage?.setItem(this.storageKey, JSON.stringify({ token, record }));
    } catch {
      // full or blocked: the sign-in lasts as long as the page
    }
    super.save(token, record);
  }

  override clear(): void {
    try {
      this.storage?.removeItem(this.storageKey);
    } catch {
      // see save()
    }
    super.clear();
  }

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

  /**
   * An app that moves here from the PocketBase SDK keeps its users signed in. The old entry is
   * removed, so that signing out later leaves no working token behind.
   */
  private adopt(): void {
    try {
      const storage = this.storage!;
      if (storage.getItem(this.storageKey) !== null) return;
      const { token, record } = parseAuth(storage.getItem(POCKETBASE_KEY));
      if (!token || isTokenExpired(token)) return;
      storage.setItem(this.storageKey, JSON.stringify({ token, record }));
      storage.removeItem(POCKETBASE_KEY);
    } catch {
      // see save()
    }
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
