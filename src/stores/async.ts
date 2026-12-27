import { BaseAuthStore, parseAuth, type AuthRecord } from "./base.js";

export type AsyncSaveFunc = (serialized: string) => Promise<void>;
export type AsyncClearFunc = () => Promise<void>;

export interface AsyncAuthStoreConfig {
  /** Writes the sign-in to the storage. */
  save: AsyncSaveFunc;
  /** Removes it. By default an empty text is saved. */
  clear?: AsyncClearFunc;
  /** What the storage holds when the app starts. */
  initial?: string | null | Promise<any>;
}

/** Keeps the sign-in in a storage that answers later, such as React Native's AsyncStorage. */
export class AsyncAuthStore extends BaseAuthStore {
  /** Resolves when the saved sign-in has been read. */
  readonly ready: Promise<void>;
  private last: Promise<void> = Promise.resolve();
  private changed = false;

  constructor(private config: AsyncAuthStoreConfig) {
    super();
    this.ready = this.load(config.initial);
  }

  override save(token: string, record: AuthRecord = null): void {
    this.changed = true;
    const serialized = JSON.stringify({ token, record });
    // (first: a listener may throw)
    this.enqueue(() => this.config.save(serialized));
    super.save(token, record);
  }

  override clear(): void {
    this.changed = true;
    this.enqueue(() => (this.config.clear ? this.config.clear() : this.config.save("")));
    super.clear();
  }

  private async load(initial: AsyncAuthStoreConfig["initial"]): Promise<void> {
    let raw: unknown;
    try {
      raw = await initial;
    } catch {
      return;
    }
    const { token, record } = parseAuth(raw);
    // a sign-in made while this was loading is newer
    if (this.changed || !token) return;
    super.save(token, record);
  }

  /** Writes happen one after another, so the last one stands. */
  private enqueue(write: () => Promise<void>): void {
    this.last = this.last.then(write).catch((err) => console.error("slonbase: the sign-in could not be saved.", err));
  }
}
