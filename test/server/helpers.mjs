import Slonbase, { BaseAuthStore } from "../../dist/index.js";

export const URL_ = process.env.TEST_URL;
export const EMAIL = process.env.TEST_EMAIL;
export const PASSWORD = process.env.TEST_PASSWORD;

export const client = (url = URL_) => new Slonbase(url, { authStore: new BaseAuthStore() });

export async function admin() {
  const sb = client();
  await sb.collection("_superusers").authWithPassword(EMAIL, PASSWORD);
  await sb.settings.update({ rateLimits: { enabled: false }, batch: { enabled: true } });
  return sb;
}

export const open = { listRule: "", viewRule: "", createRule: "", updateRule: "", deleteRule: "" };
export const uid = (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

export async function eventually(check, ms = 8000) {
  for (const end = Date.now() + ms; ; ) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 25));
  }
}
