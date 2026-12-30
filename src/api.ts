import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import rateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import { config } from "./config.js";
import { db } from "./db.js";
import { dlq, enqueue, queue, replay } from "./pipeline.js";
import { ensureBucket, fileSize, presignUpload } from "./storage.js";

const app = Fastify({ logger: true });
// Limits apply only to the routes that ask for them.
await app.register(rateLimit, { global: false });
const limited = { rateLimit: { max: config.uploadsPerMinute, timeWindow: "1 minute" } };

const idParams = {
  type: "object",
  properties: { id: { type: "string", format: "uuid" } },
  required: ["id"],
} as const;

// The web page
app.get("/", async (_req, reply) => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf-8");
  return reply.type("text/html").send(html);
});

app.get("/health", async () => {
  await db.query("SELECT 1");
  return { ok: true };
});

// Step 1: the browser asks where to upload
app.post<{ Body: { filename: string } }>(
  "/uploads",
  {
    config: limited,
    schema: {
      body: {
        type: "object",
        properties: { filename: { type: "string", minLength: 1, maxLength: 200 } },
        required: ["filename"],
      },
    },
  },
  async (req, reply) => {
    const id = randomUUID();
    const key = `incoming/${id}.csv`; // we choose the name, never the user
    await db.query("INSERT INTO uploads (id, filename, object_key) VALUES ($1,$2,$3)", [
      id, req.body.filename, key,
    ]);
    return reply.code(201).send({ id, uploadUrl: await presignUpload(key) });
  },
);

// Step 3: the browser says "I'm done", and we add a job to the queue
app.post<{ Params: { id: string } }>(
  "/uploads/:id/complete",
  { schema: { params: idParams } },
  async (req, reply) => {
    const { id } = req.params;
    const found = await db.query("SELECT object_key, status FROM uploads WHERE id=$1", [id]);
    if (found.rowCount === 0) return reply.code(404).send({ error: "Unknown upload" });

    const { object_key, status } = found.rows[0];
    if (status !== "waiting_upload" && status !== "queued") return { id, status };

    const size = await fileSize(object_key);
    if (size === null) return reply.code(409).send({ error: "File has not been uploaded" });
    if (size > config.maxFileBytes) return reply.code(413).send({ error: "File is over 5 MB" });

    await db.query(
      "UPDATE uploads SET status='queued', updated_at=now() WHERE id=$1 AND status='waiting_upload'",
      [id],
    );
    await enqueue(id); // calling "complete" twice does not create two jobs
    return reply.code(202).send({ id, status: "queued" });
  },
);

app.get("/uploads", async () => {
  const res = await db.query(
    "SELECT id, filename, status, total_rows, error FROM uploads ORDER BY created_at DESC LIMIT 20",
  );
  return res.rows;
});

app.get<{ Params: { id: string } }>(
  "/uploads/:id",
  { schema: { params: idParams } },
  async (req, reply) => {
    const res = await db.query(
      "SELECT id, filename, status, total_rows, error FROM uploads WHERE id=$1",
      [req.params.id],
    );
    return res.rows[0] ?? reply.code(404).send({ error: "Unknown upload" });
  },
);

// ---- Failed uploads ----

// See what is in the dead-letter queue
app.get("/dlq", async () => (await dlq.getJobs(["waiting"])).map((j) => j.data));

// A new upload URL, so a failed file can be corrected
app.post<{ Params: { id: string } }>(
  "/uploads/:id/upload-url",
  { schema: { params: idParams }, config: limited },
  async (req, reply) => {
    const res = await db.query("SELECT object_key FROM uploads WHERE id=$1 AND status='failed'", [req.params.id]);
    if (res.rowCount === 0) return reply.code(409).send({ error: "Only failed uploads can be replaced" });
    return { uploadUrl: await presignUpload(res.rows[0].object_key) };
  },
);

// Try a failed upload again
app.post<{ Params: { id: string } }>(
  "/dlq/:id/replay",
  { schema: { params: idParams } },
  async (req, reply) => {
    if (!(await replay(req.params.id))) return reply.code(409).send({ error: "This upload is not failed" });
    return reply.code(202).send({ id: req.params.id, status: "queued" });
  },
);

await ensureBucket();
await app.listen({ host: "0.0.0.0", port: 3000 });

process.on("SIGTERM", async () => {
  await app.close();
  await queue.close();
  await dlq.close();
  await db.end();
  process.exit(0);
});
