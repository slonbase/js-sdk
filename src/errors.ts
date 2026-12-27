import type { AnyObject } from "./types.js";

/** What went wrong with one field of a request, as the server reports it. */
export interface FieldError {
  code: string;
  message: string;
}

/** The parts an error can be made from. */
export interface SlonbaseErrorInit {
  url?: string;
  status?: number;
  response?: AnyObject;
  isAbort?: boolean;
  originalError?: unknown;
}

/**
 * The error every method rejects with, whether the server refused the request, the network
 * failed or the request was cancelled.
 */
export class SlonbaseError extends Error {
  /** The address that was requested. */
  url: string;
  /** The HTTP status, or 0 when there was no answer. */
  status: number;
  /** The server's JSON answer (`{status, message, data}`), or `{}`. */
  response: AnyObject;
  /** Whether the request was cancelled, by the app or by auto-cancellation. */
  isAbort: boolean;
  /** The error this one was made from, if any. */
  originalError: any;

  constructor(init: SlonbaseErrorInit = {}) {
    const response = init.response ?? {};
    // (errors end up in logs: no password of the address, and no file token)
    super(hidden(describe(init, response)));
    this.name = "SlonbaseError";
    this.url = hidden(withoutCredentials(init.url ?? ""));
    this.status = init.status ?? 0;
    this.response = response;
    this.isAbort = init.isAbort ?? false;
    this.originalError = init.originalError ?? null;
  }

  /** Makes a `SlonbaseError` of anything that was thrown. */
  static from(error: unknown, url = ""): SlonbaseError {
    if (error instanceof SlonbaseError) return error;
    const isAbort = (error as { name?: unknown } | null)?.name === "AbortError";
    return new SlonbaseError({ url, isAbort, originalError: error });
  }

  /** The same as `response`. */
  get data(): AnyObject {
    return this.response;
  }

  /** The errors of single fields by the field's name, to show in a form. */
  get fieldErrors(): Record<string, FieldError> {
    const errors: Record<string, FieldError> = {};
    const data = this.response.data;
    if (data === null || typeof data !== "object") return errors;
    for (const [field, value] of Object.entries(data as AnyObject)) {
      if (typeof value?.message === "string") {
        errors[field] = { code: String(value.code ?? ""), message: value.message };
      }
    }
    return errors;
  }

  toJSON(): AnyObject {
    return {
      name: this.name,
      message: this.message,
      url: this.url,
      status: this.status,
      response: this.response,
      isAbort: this.isAbort,
    };
  }
}

/** @internal The name and password at the start of an address. */
export const CREDENTIALS = /^((?:[a-z][a-z\d+.-]*:)?\/\/)[^/?#]*@/i;

/** @internal An address as `fetch` reads it (it takes `\` for `/`, and skips spaces), or `null` when it can't. */
export function readAddress(url: string): string | null {
  try {
    // (a base for those that are relative)
    return new URL(url, "http://localhost").href;
  } catch {
    return null;
  }
}

function withoutCredentials(url: string): string {
  // (as it was given first: React Native's `URL` takes an address with a password for a path)
  if (CREDENTIALS.test(url)) return url.replace(CREDENTIALS, "$1");
  const address = readAddress(url);
  // (one that can't be read may have a password anywhere)
  if (address === null) return "";
  return CREDENTIALS.test(address) ? address.replace(CREDENTIALS, "$1") : url;
}

/** A text without the file tokens of the addresses in it. */
function hidden(text: string): string {
  // (the address may also be within another one, and encoded for it once or more)
  return text.replace(/((?:[?&]|%(?:25)*(?:3f|26))token(?:=|%(?:25)*3d))(?:(?!%(?:25)*(?:26|23))[^&#\s'"])+/gi, "$1***");
}

function describe(init: SlonbaseErrorInit, response: AnyObject): string {
  if (typeof response.message === "string" && response.message) return response.message;
  if (init.isAbort) return "The request was cancelled.";
  const cause = (init.originalError as { message?: unknown } | null | undefined)?.message;
  if (typeof cause === "string" && cause) return cause;
  return init.status ? `The request failed with status ${init.status}.` : "The request failed.";
}
