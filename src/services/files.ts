import { normalizeOptions, serializeQuery } from "../internal.js";
import type { AnyObject, CommonOptions, FileOptions } from "../types.js";
import { BaseService, encode, notFound } from "./base.js";

export class FileService extends BaseService {
  /** The address of a record's file, or an empty text when the record or the name is missing. */
  getURL(record: AnyObject, filename: string, options: FileOptions = {}): string {
    const collection = record?.collectionId || record?.collectionName;
    if (!filename || !record?.id || !collection) return "";
    const { query } = normalizeOptions(options);
    // (the server takes any value of `download` for a yes)
    if (query.download === false) delete query.download;
    const search = serializeQuery(query);
    const path = `/api/files/${encode(collection)}/${encode(record.id)}/${encode(filename)}`;
    return this.client.buildURL(path) + (search ? `?${search}` : "");
  }

  /**
   * Fetches a record's file. The answer has it as `await response.blob()`, `.text()`, or the stream
   * `response.body`. A protected file needs a `token`.
   */
  async download(record: AnyObject, filename: string, options: FileOptions = {}): Promise<Response> {
    const collection = record?.collectionId || record?.collectionName;
    if (!filename || !record?.id || !collection) throw notFound("");
    return this.client.request(`/api/files/${encode(collection)}/${encode(record.id)}/${encode(filename)}`, options);
  }

  /** @deprecated Use `getURL()`. */
  getUrl(record: AnyObject, filename: string, options: FileOptions = {}): string {
    return this.getURL(record, filename, options);
  }

  /** A token that opens protected files for a few minutes: pass it as `token` to `getURL`. */
  async getToken(options?: CommonOptions): Promise<string> {
    const result = await this.client.send("/api/files/token", { method: "POST", ...options });
    return result?.token ?? "";
  }
}
