export type AnyObject = Record<string, any>;

/** The record, and the bodies to create and change it, of a collection in a schema. */
export type RecordOf<Entry> = Entry extends { record: any } ? Entry["record"] : RecordModel;
export type CreateOf<Entry> = Entry extends { create: any } ? Entry["create"] : AnyObject;
export type UpdateOf<Entry> = Entry extends { update: any } ? Entry["update"] : AnyObject;

/** A new file, or the name of one that the record already has. */
export type FileInput = Blob | string;

/** What a request can be sent with. */
export interface SendOptions extends Omit<RequestInit, "body" | "headers"> {
  /** Sends the request in place of the client's `fetch`. */
  fetch?: typeof fetch;
  headers?: Record<string, string>;
  /** An object is sent as JSON, or as a form when it holds files. */
  body?: any;
  /** Query parameters. Empty values are left out. */
  query?: AnyObject;
  /**
   * Names the request for cancelling: starting another one with the same key cancels it.
   * `null` turns that off for this request. The default is the method and path.
   */
  requestKey?: string | null;
  /** How many milliseconds to wait for the answer, in place of the client's `timeout`. */
  timeout?: number;
  /** How often to try a read again, in place of the client's `retries`. */
  retries?: number;
  /** Any other option is sent as a query parameter. */
  [key: string]: any;
}

export interface CommonOptions extends SendOptions {
  /** The fields to return, separated by commas. */
  fields?: string;
}

export interface ListOptions extends CommonOptions {
  sort?: string;
  filter?: string;
  /** Doesn't count the total, which makes large lists faster (`totalItems` is then -1). */
  skipTotal?: boolean;
}

/** The options of one page of records. */
export interface CursorOptions {
  /**
   * Asks for pages by position: an empty text for the first one, then each answer's `cursor`.
   * `page` is then ignored. Needs slonbase 2.8.
   */
  cursor?: string;
}

export interface FullListOptions extends ListOptions {
  /** How many records to ask for at a time (1000 by default, which is the most). */
  batch?: number;
}

export interface RecordOptions extends CommonOptions {
  /** The relations to include, separated by commas. */
  expand?: string;
}

export interface RecordListOptions extends ListOptions, RecordOptions, CursorOptions {}
export interface RecordFullListOptions extends FullListOptions, RecordOptions {}

export interface UpsertOptions extends RecordOptions {
  /** The fields of the unique index to match by, in place of the `id`. */
  onConflict?: string | string[];
}

/** The options of a list, with its page among them. */
export interface PagedOptions extends RecordListOptions {
  page?: number;
  perPage?: number;
}

export interface SearchOptions extends PagedOptions {
  /** The fields to search: all those of a full-text index, in any order. */
  in: string | string[];
}

export interface AggregateOptions extends SendOptions {
  /** What to calculate, such as `count()` (the default) or `sum(amount) as total`. */
  aggregate?: string | string[];
  /** Up to 5 fields, `date_trunc(month, created)` or `date_bin(15 minutes, created)`. */
  groupBy?: string | string[];
  filter?: string;
  /** Names of the answer's columns, `-` for descending. */
  sort?: string;
  page?: number;
  perPage?: number;
}

export interface AggregateResult<T = AnyObject> {
  page: number;
  perPage: number;
  items: T[];
}

export interface HistoryOptions extends CommonOptions {
  page?: number;
  perPage?: number;
}

/** One change of a record. */
export interface HistoryEntry<T = RecordModel> {
  id: number;
  action: "create" | "update" | "delete";
  created: string;
  /** Who made it; `null` when nobody was signed in. */
  actor: AnyObject | null;
  /** The record before the change; `null` for a create. */
  before: Partial<T> | null;
  /** The record after the change; `null` for a delete. */
  after: Partial<T> | null;
}

export interface ImportOptions extends SendOptions {
  /** What a text, a file or a stream holds. A list of records needs none. */
  format?: "csv" | "ndjson";
  /** Loads nothing if any row fails. */
  atomic?: boolean;
  /** Sends realtime events for the new records. */
  realtime?: boolean;
}

export interface ImportResult {
  imported: number;
  failed: number;
  /** The first 1000 rows that failed, counted from 1. */
  errors: { row: number; data: Record<string, { code: string; message: string }> }[];
}

export interface GeoPoint {
  lon: number;
  lat: number;
}

export interface RecordSubscribeOptions extends SendOptions {
  fields?: string;
  filter?: string;
  expand?: string;
}

export interface AuthOptions extends RecordOptions {
  /**
   * Superusers only: keeps the session alive by renewing the token when it has fewer than this
   * many seconds left, and by signing in again when it has run out.
   */
  autoRefreshThreshold?: number;
}

export interface FileOptions extends CommonOptions {
  /** The size of a thumbnail, such as `100x100`. */
  thumb?: string;
  /** Asks the browser to save the file rather than show it. */
  download?: boolean;
  /** A file token, for protected files. */
  token?: string;
}

export interface LogStatsOptions extends CommonOptions {
  filter?: string;
}

export interface ListResult<T> {
  page: number;
  perPage: number;
  totalItems: number;
  totalPages: number;
  items: T[];
  /** With the option `cursor`: what to ask the next page with, empty after the last one. */
  cursor?: string;
}

export interface BaseModel {
  [key: string]: any;
  id: string;
}

export interface RecordModel extends BaseModel {
  collectionId: string;
  collectionName: string;
  expand?: AnyObject;
}

export interface CollectionField extends AnyObject {
  id: string;
  name: string;
  type: string;
  system: boolean;
  hidden: boolean;
}

export interface CollectionModel extends BaseModel {
  name: string;
  type: "base" | "auth" | "view" | (string & {});
  fields: CollectionField[];
  indexes: string[];
  system: boolean;
  listRule?: string | null;
  viewRule?: string | null;
  createRule?: string | null;
  updateRule?: string | null;
  deleteRule?: string | null;
}

export interface LogModel extends BaseModel {
  level: number;
  message: string;
  created: string;
  data: AnyObject;
}

export interface RecordAuthResponse<T = RecordModel> {
  token: string;
  record: T;
  /** What the OAuth2 provider said, after an OAuth2 sign-in. */
  meta?: AnyObject;
}

export interface AuthProviderInfo {
  name: string;
  displayName: string;
  state: string;
  authURL: string;
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}

export interface AuthMethodsList {
  mfa: { enabled: boolean; duration: number };
  otp: { enabled: boolean; duration: number };
  password: { enabled: boolean; identityFields: string[] };
  oauth2: { enabled: boolean; providers: AuthProviderInfo[] };
}

export interface RecordSubscription<T = RecordModel> {
  /** `create`, `update` or `delete`. */
  action: string;
  record: T;
}

export interface OAuth2AuthConfig extends SendOptions {
  /** The provider's name, such as `google`. */
  provider: string;
  /** Scopes to ask for in place of the provider's usual ones. */
  scopes?: string[];
  /** Fields of the record, if this sign-in creates one. */
  createData?: AnyObject;
  /** Opens the provider's page. By default it opens in a popup. */
  urlCallback?: (url: string) => void | Promise<void>;
}

export interface OTPResponse {
  otpId: string;
}

export type UnsubscribeFunc = () => Promise<void>;
export type BodyParams = AnyObject | FormData;
