import type { Slonbase } from "../client.js";
import type { SendOptions, UnsubscribeFunc } from "../types.js";
import { BaseService } from "./base.js";

/** One realtime topic of your own (`custom/<name>` for the server). */
export class TopicService<T = any> extends BaseService {
  constructor(
    client: Slonbase<any>,
    readonly name: string,
  ) {
    super(client);
    if (typeof name !== "string" || !/^[\w.:-]{1,100}$/.test(name)) {
      throw new TypeError("A topic's name is up to 100 letters, digits, `_`, `.`, `:` or `-`.");
    }
  }

  /** Receives the topic's messages. Resolves with a function that stops it. */
  subscribe(callback: (message: T) => void, options?: SendOptions): Promise<UnsubscribeFunc> {
    return this.client.realtime.subscribe(`custom/${this.name}`, callback, options);
  }

  /** Stops every listener of the topic. */
  unsubscribe(): Promise<void> {
    return this.client.realtime.unsubscribe(`custom/${this.name}`);
  }
}
