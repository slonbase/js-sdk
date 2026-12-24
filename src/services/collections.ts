import type { AnyObject, CollectionModel, CommonOptions } from "../types.js";
import { CrudService, encode } from "./base.js";

/** The collections themselves: their fields, rules and indexes. For superusers. */
export class CollectionService extends CrudService<CollectionModel> {
  get baseCrudPath(): string {
    return "/api/collections";
  }

  /**
   * Creates and updates collections in one transaction. With `deleteMissing`, collections and
   * fields that aren't in the list are DELETED, with their data.
   */
  async import(collections: AnyObject[], deleteMissing = false, options?: CommonOptions): Promise<true> {
    await this.client.send(`${this.baseCrudPath}/import`, {
      method: "PUT",
      body: { collections, deleteMissing },
      ...options,
    });
    return true;
  }

  /** Deletes every record of a collection. */
  async truncate(collectionIdOrName: string, options?: CommonOptions): Promise<true> {
    await this.client.send(`${this.baseCrudPath}/${encode(collectionIdOrName)}/truncate`, {
      method: "DELETE",
      ...options,
    });
    return true;
  }

  /** What a new collection of each type starts with. */
  getScaffolds(options?: CommonOptions): Promise<Record<string, CollectionModel>> {
    return this.client.send(`${this.baseCrudPath}/meta/scaffolds`, { method: "GET", ...options });
  }

  /** The OAuth2 providers that can be set up. */
  getAllOAuth2Providers(options?: CommonOptions): Promise<AnyObject[]> {
    return this.client.send(`${this.baseCrudPath}/meta/oauth2-providers`, { method: "GET", ...options });
  }

  /** How many records each collection has, by its id; `estimated` lists those that weren't counted. */
  getCounts(options?: CommonOptions): Promise<{ counts: Record<string, number>; estimated: string[] }> {
    return this.client.send(`${this.baseCrudPath}/meta/counts`, { method: "GET", ...options });
  }

  /** What TimescaleDB does for time series, or `{ timescaledb: null }` without it. */
  getTimeSeries(options?: CommonOptions): Promise<AnyObject> {
    return this.client.send(`${this.baseCrudPath}/meta/time-series`, { method: "GET", ...options });
  }

  /** The first rows of a view's query, without saving it. */
  dryRunViewQuery(query: string, options?: CommonOptions): Promise<any> {
    return this.client.send(`${this.baseCrudPath}/meta/dry-run-view`, { method: "POST", body: { query }, ...options });
  }
}
