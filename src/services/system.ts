// The services that run an installation. They are for superusers, except the health check.
import type { AnyObject, CommonOptions, ListOptions, ListResult, LogModel, LogStatsOptions } from "../types.js";
import { BaseService, encode, notFound, withBody } from "./base.js";

export interface HealthCheckResponse {
  code: number;
  message: string;
  data: AnyObject;
}

export class HealthService extends BaseService {
  check(options?: CommonOptions): Promise<HealthCheckResponse> {
    return this.client.send("/api/health", { method: "GET", ...options });
  }
}

export class SettingsService extends BaseService {
  getAll(options?: CommonOptions): Promise<AnyObject> {
    return this.client.send("/api/settings", { method: "GET", ...options });
  }

  /** Changes the settings that are given, and returns all of them. */
  update(body?: AnyObject | FormData, options?: CommonOptions): Promise<AnyObject> {
    return this.client.send("/api/settings", { method: "PATCH", body, ...options });
  }

  /** Checks a file storage (`storage` or `backups`) by writing, reading and deleting a file. */
  async testS3(filesystem = "storage", options?: CommonOptions): Promise<boolean> {
    await this.client.send("/api/settings/test/s3", { method: "POST", body: { filesystem }, ...options });
    return true;
  }

  async testEmail(
    collectionIdOrName: string,
    toEmail: string,
    emailTemplate: string,
    options?: CommonOptions,
  ): Promise<boolean> {
    await this.client.send("/api/settings/test/email", {
      method: "POST",
      body: { email: toEmail, template: emailTemplate, collection: collectionIdOrName },
      ...options,
    });
    return true;
  }

  generateAppleClientSecret(
    clientId: string,
    teamId: string,
    keyId: string,
    privateKey: string,
    duration: number,
    options?: CommonOptions,
  ): Promise<{ secret: string }> {
    return this.client.send("/api/settings/apple/generate-client-secret", {
      method: "POST",
      body: { clientId, teamId, keyId, privateKey, duration },
      ...options,
    });
  }

  /** An email as it would be sent, with sample values. */
  previewMail(body: MailPreview, options?: CommonOptions): Promise<{ subject: string; html: string }> {
    return this.client.send("/api/settings/mail/preview", { method: "POST", body, requestKey: null, ...options });
  }

  /** Which rate limits a request counts against. `audience` is `@auth` for someone signed in. */
  explainRateLimits(
    request: { method: string; path: string; audience?: "@auth" | "@guest" },
    options?: CommonOptions,
  ): Promise<RateLimitExplanation> {
    return this.client.send("/api/settings/rate-limits/explain", {
      method: "POST",
      body: request,
      requestKey: null,
      ...options,
    });
  }
}

export interface MailPreview {
  /** An auth collection, with the name of one of its templates. */
  collection?: string;
  template?: "verification" | "password-reset" | "email-change" | "otp" | "login-alert";
  /** What isn't saved yet, in place of the template's. */
  subject?: string;
  body?: string;
  layout?: { enabled?: boolean; html?: string };
}

export interface RateLimitRule {
  label: string;
  audience: string;
  duration: number;
  maxRequests: number;
}

export interface RateLimitExplanation extends AnyObject {
  /** Whether rate limits are on. */
  enabled: boolean;
  /** Every rule the request counts against. */
  rules: RateLimitRule[];
}

export interface HourlyStats {
  total: number;
  date: string;
}

export class LogService extends BaseService {
  getList(page = 1, perPage = 30, options: ListOptions = {}): Promise<ListResult<LogModel>> {
    return this.client.send("/api/logs", { method: "GET", ...options, query: { page, perPage, ...options.query } });
  }

  async getOne(id: string, options?: CommonOptions): Promise<LogModel> {
    if (!id) throw notFound(this.client.buildURL("/api/logs/"));
    return this.client.send(`/api/logs/${encode(id)}`, { method: "GET", ...options });
  }

  getStats(options?: LogStatsOptions): Promise<HourlyStats[]> {
    return this.client.send("/api/logs/stats", { method: "GET", ...options });
  }

  /** Deletes every log entry. */
  async truncate(options?: CommonOptions): Promise<true> {
    await this.client.send("/api/logs", { method: "DELETE", ...options });
    return true;
  }
}

export interface BackupFileInfo {
  key: string;
  size: number;
  modified: string;
}

export class BackupService extends BaseService {
  getFullList(options?: CommonOptions): Promise<BackupFileInfo[]> {
    return this.client.send("/api/backups", { method: "GET", ...options });
  }

  /** Makes a backup now. Without a name, the server chooses one. */
  async create(basename = "", options?: CommonOptions): Promise<boolean> {
    await this.client.send("/api/backups", { method: "POST", body: { name: basename }, ...options });
    return true;
  }

  /** Adds a backup file, given as `{ file }`. */
  async upload(body: AnyObject | FormData, options?: CommonOptions): Promise<boolean> {
    await this.client.send("/api/backups/upload", { method: "POST", body, ...options });
    return true;
  }

  async delete(key: string, options?: CommonOptions): Promise<boolean> {
    await this.client.send(`/api/backups/${encode(key)}`, { method: "DELETE", ...options });
    return true;
  }

  /**
   * REPLACES the installation's data with the backup's, and restarts it. A backup encrypted for an
   * offline key needs the text of its `identity` file.
   */
  async restore(key: string, options: CommonOptions & { identity?: string } = {}): Promise<boolean> {
    // (taken out, as other options go in the address)
    const { identity, ...rest } = options;
    const path = `/api/backups/${encode(key)}/restore`;
    await this.client.send(path, withBody("POST", identity ? { identity } : undefined, rest));
    return true;
  }

  /** Fetches a backup, for an owner who is signed in: stream it with `response.body`. */
  async download(key: string, options: CommonOptions = {}): Promise<Response> {
    if (!key) throw notFound(this.client.buildURL("/api/backups/"));
    const token = await this.client.files.getToken({ requestKey: null });
    return this.client.request(`/api/backups/${encode(key)}`, { ...options, query: { ...options.query, token } });
  }

  /** The address to download a backup from, with a superuser's file token. */
  getDownloadURL(token: string, key: string): string {
    return this.client.buildURL(`/api/backups/${encode(key)}?token=${encode(token)}`);
  }

  /** @deprecated Use `getDownloadURL()`. */
  getDownloadUrl(token: string, key: string): string {
    return this.getDownloadURL(token, key);
  }
}

export interface CronJob extends AnyObject {
  id: string;
  expression: string;
}

export class CronService extends BaseService {
  getFullList(options?: CommonOptions): Promise<CronJob[]> {
    return this.client.send("/api/crons", { method: "GET", ...options });
  }

  /** Runs a job now. */
  async run(jobId: string, options?: CommonOptions): Promise<boolean> {
    await this.client.send(`/api/crons/${encode(jobId)}`, { method: "POST", ...options });
    return true;
  }
}

export interface SQLResult {
  /** How long it took, in milliseconds. */
  execTime: number;
  affectedRows: number;
  columns: { name: string; type: string; nullable: boolean }[];
  rows: (string | null)[][];
  /** Whether there were more rows than the server returns. */
  truncated: boolean;
}

export interface SQLStatus extends AnyObject {
  enabled: boolean;
  /** Whether it may change data. */
  writes: boolean;
  defaultRows: number;
  maxRows: number;
  timeoutSeconds: number;
}

/** The SQL console, where it is turned on. For owners. */
export class SQLService extends BaseService {
  /** Runs a statement. `maxRows` is how many rows to return at most. */
  run(query: string, options: CommonOptions & { maxRows?: number } = {}): Promise<SQLResult> {
    const { maxRows, ...rest } = options;
    return this.client.send("/api/sql", { method: "POST", body: { query, maxRows }, ...rest });
  }

  /** Whether the console is on, whether it may write, and its limits. */
  getStatus(options?: CommonOptions): Promise<SQLStatus> {
    return this.client.send("/api/sql", { method: "GET", ...options });
  }
}
