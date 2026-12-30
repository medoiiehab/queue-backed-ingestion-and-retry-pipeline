// Day 2 check: bad file -> dead-letter queue -> fix -> replay -> done, then the rate limit.
import { readFile } from "node:fs/promises";

const api = "http://localhost:3000";
async function call(path, options) {
  const res = await fetch(api + path, options);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}
const post = (path, body) => call(path, {
  method: "POST",
  ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
});
const put = async (url, file) => {
  const res = await fetch(url, { method: "PUT", body: await readFile(file) });
  if (!res.ok) throw new Error(`storage: HTTP ${res.status}`);
};
async function finished(id) {
  for (let i = 0; i < 60; i++) {
    const u = await call(`/uploads/${id}`);
    if (u.status === "done" || u.status === "failed") return u;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("timed out");
}
const expect = (ok, text) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${text}`);
  if (!ok) process.exit(1);
};

const { id, uploadUrl } = await post("/uploads", { filename: "bad.csv" });
await put(uploadUrl, "sample/bad.csv");
await post(`/uploads/${id}/complete`);
let u = await finished(id);
expect(u.status === "failed", `bad file failed: ${u.error}`);
expect((await call("/dlq")).some((j) => j.uploadId === id), "it is in the dead-letter queue");

const fix = await post(`/uploads/${id}/upload-url`);
await put(fix.uploadUrl, "sample/fixed.csv");
await post(`/dlq/${id}/replay`);
u = await finished(id);
expect(u.status === "done" && u.total_rows === 2, `replayed after fix: ${u.status}, ${u.total_rows} rows`);
expect(!(await call("/dlq")).some((j) => j.uploadId === id), "it left the dead-letter queue");

let limitedAt = 0;
for (let i = 1; i <= 40 && !limitedAt; i++) {
  const res = await fetch(api + "/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ filename: "limit-test.csv" }),
  });
  if (res.status === 429) limitedAt = i;
}
expect(limitedAt > 0, `rate limit answered 429 on request ${limitedAt} of the burst`);
