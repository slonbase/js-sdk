// Loaded with `node --import`: whatever imports "pocketbase" gets this SDK instead. It is how
// slonbase's compatibility suite, written for the PocketBase SDK, runs unchanged against ours.
import { registerHooks } from "node:module";

const sdk = new URL("../dist/index.js", import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "pocketbase") return { url: sdk, shortCircuit: true };
    return next(specifier, context);
  },
});
