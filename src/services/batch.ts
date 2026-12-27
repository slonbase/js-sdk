import { checkPath, hasFiles, isFile, isFormData, normalizeOptions, joined, serializeQuery, withBody } from "../internal.js";
import type { AnyObject, BodyParams, CreateOf, RecordOptions, SendOptions, UpdateOf, UpsertOptions } from "../types.js";
import { BaseService, encode } from "./base.js";

interface BatchRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: AnyObject;
  files: [field: string, file: Blob][];
}

export interface BatchRequestResult {
  status: number;
  body: any;
}

/** Record writes that all apply, or none. Batch requests must be on in the server's settings. */
export class BatchService<Schema extends object = {}> extends BaseService {
  private requests: BatchRequest[] = [];

  collection<Name extends keyof Schema & string>(
    name: Name,
  ): SubBatchService<CreateOf<Schema[Name]>, UpdateOf<Schema[Name]>>;
  collection(idOrName: string): SubBatchService;
  collection(idOrName: string): SubBatchService<any, any> {
    return new SubBatchService(this.requests, idOrName);
  }

  /** Sends the writes; the answers are in the same order. */
  send(options: SendOptions = {}): Promise<BatchRequestResult[]> {
    const json = {
      requests: this.requests.map(({ method, url, headers, body }) => ({ method, url, headers, body })),
    };
    let body: unknown = json;
    if (this.requests.some((request) => request.files.length > 0)) {
      const form = new FormData();
      form.append("@jsonPayload", JSON.stringify(json));
      this.requests.forEach((request, index) => {
        for (const [field, file] of request.files) form.append(`requests.${index}.${field}`, file);
      });
      body = form;
    }
    return this.api("/api/batch", { method: "POST", body, ...options });
  }
}

export class SubBatchService<Create = AnyObject, Update = AnyObject> {
  constructor(
    private requests: BatchRequest[],
    readonly collectionIdOrName: string,
  ) {}

  create(body?: Create | FormData, options?: RecordOptions): void {
    this.add("POST", "", body, options);
  }

  update(id: string, body?: Update | FormData, options?: RecordOptions): void {
    this.add("PATCH", `/${encode(id)}`, body, options);
  }

  /** Updates the record with the body's `id`, or the `onConflict` fields, or creates one. */
  upsert(body?: Update | FormData, options: UpsertOptions = {}): void {
    this.add("PUT", "", body, { ...options, onConflict: joined(options.onConflict) });
  }

  delete(id: string, options?: SendOptions): void {
    this.add("DELETE", `/${encode(id)}`, {}, options);
  }

  private add(method: string, path: string, body: unknown = {}, options: SendOptions = {}): void {
    const { headers, query } = normalizeOptions(options);
    const search = serializeQuery(query);
    const url = `/api/collections/${encode(this.collectionIdOrName)}/records${path}${search ? `?${search}` : ""}`;
    checkPath(url);
    this.requests.push({ method, url, headers, ...splitFiles(withBody(method, formToObject(body as BodyParams), options).body) });
  }
}

/** A form as an object, so that its fields can go in the batch's JSON. */
function formToObject(body: BodyParams): AnyObject {
  if (!isFormData(body)) return body;
  const object: AnyObject = {};
  body.forEach((value, key) => {
    if (key === "@jsonPayload" && typeof value === "string") {
      Object.assign(object, JSON.parse(value));
    } else if (!Object.hasOwn(object, key)) {
      object[key] = value;
    } else {
      object[key] = (Array.isArray(object[key]) ? object[key] : [object[key]]).concat(value);
    }
  });
  return object;
}

function splitFiles(fields: AnyObject): { body: AnyObject; files: [string, Blob][] } {
  const body: AnyObject = {};
  const files: [string, Blob][] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!hasFiles(value)) {
      body[key] = value;
      continue;
    }
    const items: unknown[] = Array.isArray(value) ? value : [value];
    const names = items.filter((item) => !isFile(item));
    // the names of files to keep stay in the field, and the new files are added to them
    if (names.length > 0) body[key] = names;
    const field = names.length > 0 && !key.startsWith("+") && !key.endsWith("+") ? `${key}+` : key;
    for (const item of items) if (isFile(item)) files.push([field, item]);
  }
  return { body, files };
}
