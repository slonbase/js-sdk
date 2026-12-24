import type { Slonbase } from "../client.js";
import { SlonbaseError } from "../errors.js";
import { encode, withBody } from "../internal.js";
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
    for (let page = 1; ; page++) {
      const result = await this.getList<T>(page, batch, { skipTotal: true, ...options });
      for (const item of result.items) items.push(item);
      // (the server may give fewer at a time than asked for)
      if (result.items.length === 0 || result.items.length < result.perPage) return items;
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

  update<T = M>(id: string, body?: Update | FormData, options?: CommonOptions): Promise<T> {
    return this.client.send(`${this.baseCrudPath}/${encode(id)}`, { method: "PATCH", body, ...options });
  }

  async delete(id: string, options?: CommonOptions): Promise<boolean> {
    await this.client.send(`${this.baseCrudPath}/${encode(id)}`, { method: "DELETE", ...options });
    return true;
  }
}

export function notFound(url: string): SlonbaseError {
  return new SlonbaseError({
    url,
    status: 404,
    response: { status: 404, message: "The requested resource wasn't found.", data: {} },
  });
}

export { encode, withBody };
