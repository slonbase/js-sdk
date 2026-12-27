// `slonbase/admin`: what superusers and servers manage, apart from the collections and records.
import type { Slonbase } from "./client.js";
import { encode, normalizeOptions, sendStrictly } from "./internal.js";
import type { AnyObject, SendOptions } from "./types.js";

/**
 * The admin services over a client, which must be signed in as a superuser or with an API key.
 * They need slonbase 2.8, and what each may do follows the role.
 *
 * ```js
 * const ops = admin(sb);
 * await ops.templates.send(templateId, { to: "ann@example.com", data: { name: "Ann" } });
 * ```
 */
export function admin(client: Slonbase<any>): Admin {
  return new Admin(client);
}

export class Admin {
  readonly projects: ProjectService;
  readonly team: TeamService;
  readonly automations: AutomationService;
  readonly jobs: JobService;
  readonly templates: TemplateService;
  readonly branding: BrandingService;
  readonly extensions: ExtensionService;
  readonly system: SystemService;

  constructor(readonly client: Slonbase<any>) {
    this.projects = new ProjectService(client);
    this.team = new TeamService(client);
    this.automations = new AutomationService(client);
    this.jobs = new JobService(client);
    this.templates = new TemplateService(client);
    this.branding = new BrandingService(client);
    this.extensions = new ExtensionService(client);
    this.system = new SystemService(client);
  }
}

abstract class AdminService {
  constructor(readonly client: Slonbase<any>) {}

  /** (Requests here never cancel each other: two emails sent at once are both meant.) */
  protected request<T = any>(method: string, path: string, body?: unknown, options?: SendOptions): Promise<T> {
    return sendStrictly(this.client, path, { method, body, requestKey: null, ...options });
  }
}

/** The path of one thing. An empty id would name all of them. */
function at(path: string, id: string): string {
  if (!id) throw new TypeError("An id or name is needed.");
  return `${path}/${encode(id)}`;
}

// --- projects ------------------------------------------------------------------------------------

export interface Project {
  name: string;
  database: string;
  /** Its own host names. */
  hosts: string[];
  /** Where it answers on this server, such as `/p/shop/`. */
  path: string;
  /** Its own PostgreSQL role, if it has one. */
  role: string | null;
  /** Whether its database was there before, and was connected. */
  external: boolean;
  server: string | null;
  status: string;
  statusDetail: string;
  created: string;
}

export interface ProjectCreate {
  name: string;
  superuserEmail?: string;
  superuserPassword?: string;
  /** Gives the project a PostgreSQL role of its own. */
  ownRole?: boolean;
  /** Connects a database that exists, in place of making one. */
  databaseUrl?: string;
  [key: string]: any;
}

export interface ProjectDeleted {
  /** The backup that was made first, if one was. */
  backup: string | null;
  files: string | null;
  /** Why the database was kept, if it was. */
  databaseKept: string | null;
}

/** The projects of an installation. */
export class ProjectService extends AdminService {
  async getFullList(options?: SendOptions): Promise<Project[]> {
    return (await this.request("GET", "/api/projects", undefined, options)).items;
  }

  async getOne(name: string, options?: SendOptions): Promise<Project> {
    return this.request("GET", at("/api/projects", name), undefined, options);
  }

  create(body: ProjectCreate, options?: SendOptions): Promise<Project> {
    return this.request("POST", "/api/projects", body, options);
  }

  async update(name: string, body: { hosts?: string[] }, options?: SendOptions): Promise<Project> {
    return this.request("PATCH", at("/api/projects", name), body, options);
  }

  /** DELETES a project with its database. A backup is made first, unless `backup` is `false`. */
  async delete(name: string, options: SendOptions & { backup?: boolean } = {}): Promise<ProjectDeleted> {
    return this.request("DELETE", at("/api/projects", name), undefined, { ...options, confirm: name });
  }

  /** Opens its connections and loads its hooks anew, on the instance that answers. */
  async restart(name: string, options?: SendOptions): Promise<boolean> {
    await this.request("POST", `${at("/api/projects", name)}/restart`, undefined, options);
    return true;
  }

  /** Its settings, without passwords and secrets. */
  async getSettings(name: string, options?: SendOptions): Promise<AnyObject> {
    return this.request("GET", `${at("/api/projects", name)}/settings`, undefined, options);
  }

  async updateSettings(name: string, body: AnyObject, options?: SendOptions): Promise<AnyObject> {
    return this.request("PATCH", `${at("/api/projects", name)}/settings`, body, options);
  }

  /** Every installation with its status, size and traffic. The first is the main one. */
  async getOverview(options?: SendOptions): Promise<(Project & AnyObject)[]> {
    return (await this.request("GET", "/api/projects/overview", undefined, options)).items;
  }
}

// --- the team ------------------------------------------------------------------------------------

export type Role = "owner" | "admin" | "developer" | "viewer";

export interface TeamMember {
  id: string;
  email: string;
  verified: boolean;
  created: string;
  role: Role;
}

export interface APIKey {
  id: string;
  name: string;
  /** How the key starts, to tell it by. */
  prefix: string;
  role: Role;
  /** The id of the superuser it acts for. */
  superuser: string;
  created: string;
  /** Empty when it doesn't expire. */
  expires: string;
  allowedIPs: string[];
  lastUsed: string | null;
}

export interface Team {
  members: TeamMember[];
  apiKeys: APIKey[];
  /** Which roles may do what. */
  capabilities: { id: string; roles: Role[] }[];
}

/** The superusers, their roles and their API keys. */
export class TeamService extends AdminService {
  getAll(options?: SendOptions): Promise<Team> {
    return this.request("GET", "/api/team", undefined, options);
  }

  /** Whom this client acts for, and with which role. */
  getMe(options?: SendOptions): Promise<{ id: string; email: string; role: Role }> {
    return this.request("GET", "/api/team/me", undefined, options);
  }

  async setRole(superuserId: string, role: Role, options?: SendOptions): Promise<{ id: string; role: Role }> {
    return this.request("PATCH", at("/api/team/members", superuserId), { role }, options);
  }

  /** Adds a superuser with a role. For owners who are signed in, not for API keys. Needs slonbase 2.8.3. */
  async addMember(
    member: { email: string; password: string; role: Role },
    options?: SendOptions,
  ): Promise<AnyObject & { id: string }> {
    const { email, password, role } = member;
    // (without a role the server makes an owner)
    if (!role) throw new TypeError("A role is needed.");
    const body = { email, password, passwordConfirm: password };
    // (an older server doesn't read the role, and makes an owner)
    const { version } = await this.request("GET", "/api/system/status", undefined, { ...options, fields: undefined, query: undefined });
    const [major = 0, minor = 0, patch = 0] = String(version).split(/\D+/).map(Number);
    if (major < 2 || (major === 2 && (minor < 8 || (minor === 8 && patch < 3)))) {
      throw new Error(`Adding a member with a role needs slonbase 2.8.3 or later: the server has ${version}.`);
    }
    return this.request("POST", "/api/collections/_superusers/records", body, {
      ...options,
      query: { ...options?.query, role },
    });
  }

  /** Removes a superuser, with their API keys. For owners who are signed in. */
  async removeMember(superuserId: string, options?: SendOptions): Promise<boolean> {
    await this.request("DELETE", at("/api/collections/_superusers/records", superuserId), undefined, options);
    return true;
  }

  /** Makes an API key. The key itself is in this answer only. Without a role, it can only read. */
  createKey(
    body: { name: string; role?: Role; /** 0, the default, is never. */ expiresDays?: number; allowedIPs?: string[] },
    options?: SendOptions,
  ): Promise<APIKey & { key: string }> {
    return this.request("POST", "/api/team/keys", body, options);
  }

  async deleteKey(id: string, options?: SendOptions): Promise<boolean> {
    await this.request("DELETE", at("/api/team/keys", id), undefined, options);
    return true;
  }
}

// --- automations and jobs ------------------------------------------------------------------------

export interface JobRun {
  id: string;
  /** `backup`, or `cron` for scheduled jobs and automations. */
  kind: string;
  /** The id of the job. */
  job: string;
  /** What started it, such as `manual`. */
  trigger: string;
  started: string;
  finished: string | null;
  durationMs: number | null;
  status: "running" | "ok" | "error" | "skipped";
  detail: string;
  /** For an automation, its steps. */
  meta: AnyObject | null;
}

/** What starts an automation when a record changes. */
export interface RecordTrigger {
  type: "record";
  /** A collection's name or id. */
  collection: string;
  actions: ("create" | "update" | "delete")[];
  condition?: string;
}

export interface AutomationStep {
  name: string;
  /** `query`, `condition`, `email`, `write`, `http`, `webhook`, `script`, `mail`, `cleanup` or `sql`. */
  type: string;
  config: AnyObject;
  forEach?: string;
}

export interface AutomationBody {
  name?: string;
  /** `steps` for an automation. The older kinds of one step are `cleanup`, `http`, `mail` and `sql`. */
  type?: string;
  /** For `steps`, `{ steps: [...] }`. */
  config?: { steps?: AutomationStep[]; [key: string]: any };
  /** When to run: a cron expression, or a `trigger` in place of it. */
  expression?: string;
  trigger?: RecordTrigger | { type: "schedule" };
  enabled?: boolean;
  /** How often to try again after a failure (0 to 5). */
  retries?: number;
  retryDelaySeconds?: number;
  /** Whom to tell when it starts failing, and when it works again. */
  notify?: { emails?: string[]; webhook?: string; rotateSecret?: boolean };
}

export interface Automation extends AnyObject {
  id: string;
  /** (Jobs of hooks and of the server have none, and no `enabled`.) */
  name?: string;
  /** `user` for those made here or in the dashboard. */
  kind: string;
  enabled?: boolean;
  expression: string;
  /** When it runs, in words. */
  description: string;
  next: string | null;
  lastRun: JobRun | null;
  /** Secrets that were just made. They are in this answer only. */
  secrets?: { notify?: string; steps?: Record<string, string> };
}

/** Automations and scheduled jobs. */
export class AutomationService extends AdminService {
  getFullList(options?: SendOptions): Promise<Automation[]> {
    return this.request("GET", "/api/automations", undefined, options);
  }

  /** `copyOf` is the id of one to copy the saved secrets from. */
  create(
    body: AutomationBody & { name: string; type: string; copyOf?: string },
    options?: SendOptions,
  ): Promise<Automation> {
    return this.request("POST", "/api/automations", body, options);
  }

  async update(id: string, body: AutomationBody, options?: SendOptions): Promise<Automation> {
    return this.request("PATCH", at("/api/automations", id), body, options);
  }

  async delete(id: string, options?: SendOptions): Promise<boolean> {
    await this.request("DELETE", at("/api/automations", id), undefined, options);
    return true;
  }

  /** Starts one now. It runs in the background: see `jobs.getRuns({ job: id })`. */
  async run(id: string, options?: SendOptions): Promise<boolean> {
    await this.request("POST", at("/api/automations", id), undefined, options);
    return true;
  }

  /** Checks one without saving it: when it would run and, for a cleanup, what it would delete. */
  preview(body: AutomationBody, options?: SendOptions): Promise<AnyObject> {
    return this.request("POST", "/api/cron-preview", body, options);
  }
}

export interface JobRunsOptions extends SendOptions {
  kind?: "backup" | "cron";
  /** The id of an automation or a scheduled job. */
  job?: string;
  status?: JobRun["status"];
  /** 50 by default, 200 at most. */
  limit?: number;
}

/** What backups, scheduled jobs and automations did. */
export class JobService extends AdminService {
  /** The runs, the newest first. The totals leave the `status` aside. */
  getRuns(options?: JobRunsOptions): Promise<{ items: JobRun[]; total: number; ok: number; errors: number }> {
    return this.request("GET", "/api/jobs/runs", undefined, options);
  }
}

// --- email templates -----------------------------------------------------------------------------

export interface TemplateBody {
  name?: string;
  description?: string;
  /** Like the body, in Jinja's syntax: `Hello {{ name }}`. */
  subject?: string;
  /** HTML. */
  body?: string;
  /** Data to preview it with. */
  sample?: AnyObject;
}

export interface EmailTemplate extends Required<TemplateBody> {
  id: string;
  created: string;
  updated: string;
}

export interface TemplateSendOptions extends SendOptions {
  /** Sends nothing the second time it is given, for 7 days: for a request you may repeat. */
  idempotencyKey?: string;
}

export class TemplateService extends AdminService {
  async getFullList(options?: SendOptions): Promise<EmailTemplate[]> {
    return (await this.request("GET", "/api/templates", undefined, options)).items;
  }

  create(body: TemplateBody & { name: string }, options?: SendOptions): Promise<EmailTemplate> {
    return this.request("POST", "/api/templates", body, options);
  }

  async update(id: string, body: TemplateBody, options?: SendOptions): Promise<EmailTemplate> {
    return this.request("PATCH", at("/api/templates", id), body, options);
  }

  async delete(id: string, options?: SendOptions): Promise<boolean> {
    await this.request("DELETE", at("/api/templates", id), undefined, options);
    return true;
  }

  /** What a template comes to, without saving or sending it. */
  preview(
    body: { subject: string; body: string; data?: AnyObject },
    options?: SendOptions,
  ): Promise<{ subject: string; html: string }> {
    return this.request("POST", "/api/templates/preview", body, options);
  }

  /** Sends it to one address, with `data` or its sample, and waits until it is sent. */
  async test(id: string, email: string, data?: AnyObject, options?: SendOptions): Promise<boolean> {
    await this.request("POST", `${at("/api/templates", id)}/test`, { email, data }, options);
    return true;
  }

  /** Sends it to up to 10 addresses, in the background. */
  async send(
    id: string,
    body: { to: string | string[]; data?: AnyObject },
    options: TemplateSendOptions = {},
  ): Promise<{ id: string; /** How many emails. */ queued: number; duplicate: boolean }> {
    const { idempotencyKey, ...rest } = options;
    const headers = { ...normalizeOptions(rest).headers, ...(idempotencyKey && { "Idempotency-Key": idempotencyKey }) };
    return this.request("POST", `${at("/api/templates", id)}/send`, body, { ...rest, headers });
  }
}

// --- branding, extensions and the system ---------------------------------------------------------

export interface BrandingAsset {
  id: string;
  name: string;
  mime: string;
  size: number;
  created: string;
  usedBy: any[];
}

/** Images for sign-in pages and emails. */
export class BrandingService extends AdminService {
  getFullList(options?: SendOptions): Promise<BrandingAsset[]> {
    return this.request("GET", "/api/branding/assets", undefined, options);
  }

  upload(file: Blob, options?: SendOptions): Promise<BrandingAsset> {
    return this.request("POST", "/api/branding/assets", { file }, options);
  }

  async rename(id: string, name: string, options?: SendOptions): Promise<BrandingAsset> {
    return this.request("PATCH", at("/api/branding/assets", id), { name }, options);
  }

  async delete(id: string, options?: SendOptions): Promise<boolean> {
    await this.request("DELETE", at("/api/branding/assets", id), undefined, options);
    return true;
  }

  /** The address of an image, which anyone can open. */
  getURL(id: string): string {
    return this.client.buildURL(at("/api/branding/assets", id));
  }
}

export interface ExtensionSettings {
  name: string;
  title: string;
  fields: AnyObject[];
  values: AnyObject;
}

/** What hooks add to an installation. */
export class ExtensionService extends AdminService {
  /** The hooks, routes, jobs and settings pages that are loaded. */
  getAll(options?: SendOptions): Promise<AnyObject> {
    return this.request("GET", "/api/extensions", undefined, options);
  }

  /** The settings pages that hooks declare, with their values. */
  getSettings(options?: SendOptions): Promise<ExtensionSettings[]> {
    return this.request("GET", "/api/extensions/settings", undefined, options);
  }

  async updateSettings(name: string, values: AnyObject, options?: SendOptions): Promise<any> {
    return this.request("PATCH", at("/api/extensions/settings", name), { values }, options);
  }
}

export interface SystemStatus extends AnyObject {
  version: string;
  startedAt: string;
  uptimeSeconds: number;
  instances: AnyObject[];
  database: AnyObject;
  /** What the dashboard's Health page shows. */
  checks: { id: string; status: string; title: string; detail: string; link: string }[];
}

export interface SystemWarning {
  code: string;
  title: string;
  message: string;
  subject: string;
  link: string;
}

export class SystemService extends AdminService {
  /** The version, instances, database, storage and checks of the installation. */
  getStatus(options?: SendOptions): Promise<SystemStatus> {
    return this.request("GET", "/api/system/status", undefined, options);
  }

  /** What in the settings and collections deserves a look. */
  async getWarnings(options?: SendOptions): Promise<SystemWarning[]> {
    return (await this.request("GET", "/api/settings/warnings", undefined, options)).items;
  }

  /** Where files are, and the space they take. */
  getStorage(options?: SendOptions): Promise<AnyObject> {
    return this.request("GET", "/api/settings/storage", undefined, options);
  }

  /** Deletes the thumbnails, which are made again when asked for. */
  clearThumbs(options?: SendOptions): Promise<{ directories: number; bytes: number }> {
    return this.request("POST", "/api/settings/storage/clear-thumbs", undefined, options);
  }
}
