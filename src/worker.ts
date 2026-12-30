import { UnrecoverableError, Worker } from "bullmq";
import { parse } from "csv-parse/sync";
import { db } from "./db.js";
import { config } from "./config.js";
import { deadLetter } from "./pipeline.js";
import { recover } from "./recovery.js";
import { connection, MAX_ATTEMPTS, QUEUE_NAME, type IngestJob } from "./queue.js";
import { readFile } from "./storage.js";

type Row = { order_id?: string; customer?: string; amount?: string };

// Read the CSV and check every row. One bad row rejects the whole file.
function parseOrders(text: string) {
  const rows: Row[] = parse(text, { columns: true, skip_empty_lines: true, trim: true, bom: true });
  if (rows.length === 0) throw new Error("The file has no data rows");

  return rows.map((row, i) => {
    const line = i + 2; // line 1 is the header
    if (!row.order_id || !row.customer) throw new Error(`Line ${line}: order_id and customer are required`);
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(row.amount ?? "")) {
      throw new Error(`Line ${line}: invalid amount "${row.amount}"`);
    }
    return { rowNumber: i + 1, orderId: row.order_id, customer: row.customer, amount: row.amount! };
  });
}

// Save all rows or none of them (a transaction).
async function save(uploadId: string, orders: ReturnType<typeof parseOrders>) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM orders WHERE upload_id=$1", [uploadId]); // safe to run again
    for (const o of orders) {
      await client.query(
        "INSERT INTO orders (upload_id,row_number,order_id,customer,amount) VALUES ($1,$2,$3,$4,$5)",
        [uploadId, o.rowNumber, o.orderId, o.customer, o.amount],
      );
    }
    await client.query(
      "UPDATE uploads SET status='done', total_rows=$2, error=NULL, updated_at=now() WHERE id=$1",
      [uploadId, orders.length],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

const worker = new Worker<IngestJob>(
  QUEUE_NAME,
  async (job) => {
    const { uploadId } = job.data;
    const attempt = job.attemptsMade + 1;
    const res = await db.query(
      "UPDATE uploads SET status='processing', updated_at=now() WHERE id=$1 AND status<>'done' RETURNING object_key",
      [uploadId],
    );
    if (res.rowCount === 0) return; // already done (or unknown): nothing to do

    try {
      await new Promise((r) => setTimeout(r, config.processDelayMs));
      if (Math.random() < config.failRate) throw new Error("Simulated temporary failure (FAIL_RATE)");
      const text = await readFile(res.rows[0].object_key);

      let orders;
      try {
        orders = parseOrders(text);
      } catch (err) {
        // Bad data stays bad, so retrying is pointless.
        throw new UnrecoverableError((err as Error).message);
      }

      await save(uploadId, orders);
      console.log(`upload ${uploadId}: saved ${orders.length} rows (attempt ${attempt})`);
    } catch (err) {
      const message = (err as Error).message;
      console.error(`upload ${uploadId}: attempt ${attempt}/${MAX_ATTEMPTS} failed: ${message}`);
      if (err instanceof UnrecoverableError || attempt >= MAX_ATTEMPTS) {
        await deadLetter(uploadId, message, attempt);
        console.error(`upload ${uploadId}: moved to the dead-letter queue`);
      } else {
        await db.query("UPDATE uploads SET status='queued', error=$2, updated_at=now() WHERE id=$1", [
          uploadId, `Attempt ${attempt} failed, will retry: ${message}`,
        ]);
      }
      throw err; // tells BullMQ this attempt failed
    }
  },
  { connection, concurrency: 5, limiter: { max: config.jobsPerSecond, duration: 1000 } },
);

worker.on("ready", () => console.log("worker ready"));
worker.on("stalled", (id) => console.warn(`job ${id} stalled (its worker died): putting it back in the queue`));
worker.on("error", (err) => console.error("worker error:", err.message));

// Run the recovery sweep every 15 seconds.
let sweeping = false;
const sweep = setInterval(async () => {
  if (sweeping) return;
  sweeping = true;
  try {
    await recover();
  } catch (err) {
    console.error("recovery error:", (err as Error).message);
  } finally {
    sweeping = false;
  }
}, 15_000);

process.on("SIGTERM", async () => {
  clearInterval(sweep);
  await worker.close(); // finish the current jobs first
  await db.end();
  process.exit(0);
});
