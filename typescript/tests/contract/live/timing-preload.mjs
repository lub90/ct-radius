// Preloaded (`node --import`) into the ct-radius CLI processes of timing.live.test.ts; never part of a deployment.
//
// 1. Routes the ct-pass-store backend to the local contract sandbox, as routedFetch in sandbox.ts does in-process:
//    requests below CT_TIMING_BACKEND_URL go to CT_TIMING_SANDBOX_URL (same path), any other request to the
//    backend's origin is refused, so the deployed backend is never called.
// 2. Counts the process's HTTP requests (ChurchTools through axios/node:http, the backend through fetch/undici) and
//    writes them, with timestamps, durations, method and path (no host, no query, no header), to CT_TIMING_STATS_FILE at exit.
import diagnostics from "node:diagnostics_channel";
import fs from "node:fs";

const loadedAt = Date.now();
const backend = (process.env.CT_TIMING_BACKEND_URL ?? "").replace(/\/+$/, "");
const sandbox = process.env.CT_TIMING_SANDBOX_URL ?? "";
const statsFile = process.env.CT_TIMING_STATS_FILE ?? "";
if (!backend || !sandbox || !statsFile) throw new Error("timing-preload: CT_TIMING_BACKEND_URL, CT_TIMING_SANDBOX_URL and CT_TIMING_STATS_FILE are required");

const origin = new URL(backend).origin;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (href.startsWith(`${backend}/`)) return realFetch(`${sandbox}${href.slice(backend.length)}`, init);
  if (new URL(href).origin === origin) throw new Error("refused: a request to the backend's origin outside its base URL");
  return realFetch(input, init);
};

const requests = [];
const open = new WeakMap();
const pathOnly = (p) => String(p ?? "").split("?")[0];
const started = (kind, request) => {
  const record = { t: Date.now(), kind, method: request.method, path: pathOnly(request.path) };
  requests.push(record);
  open.set(request, record);
};
// `ms`: from the request's start to its response headers
const answered = (request) => {
  const record = open.get(request);
  if (record) record.ms = Date.now() - record.t;
};
diagnostics.subscribe("http.client.request.start", ({ request }) => started("ct", request));
diagnostics.subscribe("http.client.response.finish", ({ request }) => answered(request));
diagnostics.subscribe("undici:request:create", ({ request }) => started("backend", request));
diagnostics.subscribe("undici:request:headers", ({ request }) => answered(request));

process.on("exit", () => {
  fs.writeFileSync(statsFile, JSON.stringify({ loadedAt, requests }), { mode: 0o600 });
});
