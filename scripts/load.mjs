// Load test: uploads many CSV files at once, then waits until every one is finished.
// Runs inside the api container:  node scripts/load.mjs [number of files]
import http from "node:http";

const API = process.env.API_URL ?? "http://localhost:3000";
const STORAGE = new URL(process.env.S3_INTERNAL_URL ?? "http://localhost:8333");
const FILES = Number(process.argv[2] ?? 100);
const PARALLEL = 10;
const ROWS = 20;

const csv = "order_id,customer,amount\n" +
  Array.from({ length: ROWS }, (_, i) => `${i + 1},Customer ${i + 1},${i + 10}.50`).join("\n") + "\n";

async function api(path, body) {
  const res = await fetch(API + path, body === undefined ? {} : {
    method: "POST",
    ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

// The upload URL is signed for the browser's address (localhost:8333). Inside Docker we
// connect to storage:8333 but send the signed Host header, so the signature still matches.
function upload(signedUrl) {
  const url = new URL(signedUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: STORAGE.hostname,
      port: STORAGE.port,
      method: "PUT",
      path: url.pathname + url.search,
      headers: { host: url.host, "content-length": Buffer.byteLength(csv) },
    }, (res) => {
      res.resume();
      res.on("end", () => (res.statusCode === 200 ? resolve() : reject(new Error(`storage: HTTP ${res.statusCode}`))));
    });
    req.on("error", reject);
    req.end(csv);
  });
}

const started = Date.now();
const ids = [];
const times = [];
const errors = [];
let next = 0;

async function sender() {
  while (next < FILES) {
    const n = next++;
    const t = Date.now();
    try {
      const { id, uploadUrl } = await api("/uploads", { filename: `load-${n}.csv` });
      await upload(uploadUrl);
      await api(`/uploads/${id}/complete`, null);
      ids.push(id);
      times.push(Date.now() - t);
    } catch (err) {
      errors.push(err.message);
    }
  }
}

console.log(`Load test started ${new Date().toISOString()}: ${FILES} files, ${PARALLEL} in parallel, ${ROWS} rows each`);
await Promise.all(Array.from({ length: PARALLEL }, sender));
console.log(`Accepted ${ids.length}/${FILES} in ${((Date.now() - started) / 1000).toFixed(1)}s. Waiting for the worker...`);

const pending = new Set(ids);
let done = 0, failed = 0, wrongRows = 0, lastReport = Date.now();
while (pending.size > 0 && Date.now() - started < 5 * 60_000) {
  for (const id of [...pending]) {
    const u = await api(`/uploads/${id}`);
    if (u.status === "done") { done++; if (u.total_rows !== ROWS) wrongRows++; pending.delete(id); }
    else if (u.status === "failed") { failed++; pending.delete(id); }
  }
  if (Date.now() - lastReport > 5000) {
    console.log(`  ...done ${done}, failed ${failed}, pending ${pending.size}`);
    lastReport = Date.now();
  }
  await new Promise((r) => setTimeout(r, 500));
}

times.sort((a, b) => a - b);
const pct = (p) => times[Math.min(times.length - 1, Math.floor((p / 100) * times.length))] ?? 0;
const seconds = (Date.now() - started) / 1000;

console.log("\n===== RESULT =====");
console.log(`files sent        ${FILES}`);
console.log(`accepted          ${ids.length}`);
console.log(`request errors    ${errors.length}${errors.length ? "  e.g. " + errors[0] : ""}`);
console.log(`done              ${done}`);
console.log(`dead-lettered     ${failed}`);
console.log(`still pending     ${pending.size}`);
console.log(`wrong row count   ${wrongRows}`);
console.log(`upload time (ms)  p50 ${pct(50)}, p95 ${pct(95)}`);
console.log(`total time        ${seconds.toFixed(1)}s (${(done / seconds).toFixed(1)} files/s)`);

const ok = errors.length === 0 && pending.size === 0 && wrongRows === 0;
console.log(ok ? "PASS: every accepted file reached a final state" : "FAIL");
process.exit(ok ? 0 : 1);
