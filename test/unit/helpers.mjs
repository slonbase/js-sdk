import Slonbase, { BaseAuthStore } from "../../dist/index.js";

/** A JWT that nobody signed. */
export function token(payload) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part(payload)}.signature`;
}

export const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;

/** A client whose requests go to `answer(request)`, and the list of them. */
export function mocked(answer = () => ({}), options = {}) {
  const requests = [];
  const sb = new Slonbase("https://app.test", {
    authStore: new BaseAuthStore(),
    fetch: async (url, init) => {
      const request = { url: String(url), ...init };
      requests.push(request);
      const result = await answer(request, requests.length);
      if (result instanceof Response) return result;
      return Response.json(result);
    },
    ...options,
  });
  return { sb, requests };
}

export const json = (status, body) => new Response(JSON.stringify(body), { status });
