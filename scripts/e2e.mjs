// Optional end-to-end check from your computer (needs Node 18+): node scripts/e2e.mjs
import { readFile } from "node:fs/promises";

const api = "http://localhost:3000";
const file = process.argv[2] ?? "sample/orders.csv";

async function ok(res) {
  if (!res.ok) throw new Error(`HTTP ${res.status} ${await res.text()}`);
  return res;
}

const created = await (await ok(await fetch(`${api}/uploads`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ filename: file }),
}))).json();
console.log("1. got upload URL for", created.id);

await ok(await fetch(created.uploadUrl, { method: "PUT", body: await readFile(file) }));
console.log("2. file uploaded to storage");

await ok(await fetch(`${api}/uploads/${created.id}/complete`, { method: "POST" }));
console.log("3. job queued");

for (let i = 0; i < 30; i++) {
  const u = await (await ok(await fetch(`${api}/uploads/${created.id}`))).json();
  if (u.status === "done" || u.status === "failed") {
    console.log("4. result:", u.status, u.total_rows ?? u.error);
    process.exit(u.status === "done" ? 0 : 1);
  }
  await new Promise((r) => setTimeout(r, 1000));
}
console.log("Timed out: check `docker compose logs worker`");
process.exit(1);
