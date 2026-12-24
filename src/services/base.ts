import type { Slonbase } from "../client.js";
import type { SlonbaseError } from "../errors.js";
import { encode, notFound, withBody } from "../internal.js";
import type { AnyObject, CommonOptions, FullListOptions, ListOptions, ListResult } from "../types.js";

export abstract class BaseService {
  constructor(readonly client: Slonbase<any>) {}
}

/** Listing, reading and writing, as records and collections have it. */
export abstract class CrudService<M, Create = AnyObject, Update = AnyObject> extends BaseService {
  /** Where the items are, such as `/api/collections`. */
  abstract get baseCrudPath(): string;

  /** Every item, asked for in parts. The first argument may be the size of a part. */
  getFullList<T = M>(options?: FullListOptions): Promise<T[]>;
  getFullList<T = M>(batch?: number, options?: ListOptions): Promise<T[]>;
  async getFullList<T = M>(batchOrOptions?: number | FullListOptions, listOptions?: ListOptions): Promise<T[]> {
    const { batch = 1000, ...options }: FullListOptions =
      typeof batchOrOptions === "number" ? { ...listOptions, batch: batchOrOptions } : { ...batchOrOptions };
    if (!(batch > 0)) throw new TypeError("`batch` must be more than 0.");
    const items: T[] = [];
    for await (const part of this.parts<T>(batch, options)) {
      for (const item of part) items.push(item);
    }
    return items;
  }

  /** Whether lists of this kind can be asked for by cursor. */
  protected get hasCursor(): boolean {
    return false;
  }

  /**
   * Every item, a page at a time. Where the server can, each page starts after the last item of
   * the one before, so that items added or removed meanwhile make it neither skip nor repeat any.
   */
  protected async *parts<T>(batch: number, options: ListOptions): AsyncGenerator<T[]> {
    let cursor = this.hasCursor ? "" : undefined;
    for (let page = 1; ; page++) {
      const ask = (more?: ListOptions) => this.getList<T>(page, batch, { skipTotal: true, ...options, ...more });
      let result: ListResult<T>;
      try {
        result = await ask(cursor === undefined ? undefined : { cursor });
      } catch (error) {
        // (some orders have no cursor, such as `@random`; what else is wrong fails again)
        if (cursor !== "" || (error as SlonbaseError).status !== 400) throw error;
        cursor = undefined;
        result = await ask();
      }
      yield result.items;
      // (there is none from an older server, or PocketBase)
      cursor = cursor === undefined ? undefined : result.cursor;
      if (cursor === "") return;
      // (the server may give fewer at a time than asked for)
      if (cursor === undefined && (result.items.length === 0 || result.items.length < result.perPage)) return;
    }
  }

  getList<T = M>(page = 1, perPage = 30, options: ListOptions = {}): Promise<ListResult<T>> {
    return this.client.send(this.baseCrudPath, {
      method: "GET",
      ...options,
      query: { page, perPage, ...options.query },
    });
  }

  /** The first item a filter finds; a `404` error when there is none. */
  async getFirstListItem<T = M>(filter: string, options: ListOptions = {}): Promise<T> {
    const result = await this.getList<T>(1, 1, {
      // (so that looking up two different things doesn't cancel the first)
      requestKey: this.client._autoKey(`first ${this.baseCrudPath} ${filter}`),
      skipTotal: true,
      filter,
      ...options,
    });
    if (result.items.length === 0) throw notFound(this.client.buildURL(this.baseCrudPath));
    return result.items[0]!;
  }

  async getOne<T = M>(id: string, options: CommonOptions = {}): Promise<T> {
    // (without an id the address would be the list's)
    if (!id) throw notFound(this.client.buildURL(this.baseCrudPath + "/"));
    return this.client.send(`${this.baseCrudPath}/${encode(id)}`, { method: "GET", ...options });
  }

  create<T = M>(body?: Create | FormData, options?: CommonOptions): Promise<T> {
    return this.client.send(this.baseCrudPath, { method: "POST", body, ...options });
  }

  async update<T = M>(id: string, body?: Update | FormData, options?: CommonOptions): Promise<T> {
    if (!id) throw notFound(this.client.buildURL(this.baseCrudPath + "/"));
    return this.client.send(`${this.baseCrudPath}/${encode(id)}`, { method: "PATCH", body, ...options });
  }

  async delete(id: string, options?: CommonOptions): Promise<boolean> {
    if (!id) throw notFound(this.client.buildURL(this.baseCrudPath + "/"));
    await this.client.send(`${this.baseCrudPath}/${encode(id)}`, { method: "DELETE", ...options });
    return true;
  }
}

export { encode, notFound, withBody };
