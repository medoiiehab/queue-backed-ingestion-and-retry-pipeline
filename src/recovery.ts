// Repairs uploads that got stuck because something crashed between two steps.
import { db } from "./db.js";
import { deadLetter, enqueue, queue } from "./pipeline.js";
import { fileSize } from "./storage.js";
import { config } from "./config.js";

export async function recover() {
  // 1. The file reached storage, but "complete" was never called.
  const waiting = await db.query(
    `SELECT id, object_key FROM uploads WHERE status='waiting_upload'
       AND created_at < now() - make_interval(secs => $1)
       AND created_at > now() - interval '1 day'
     ORDER BY created_at DESC LIMIT 100`,
    [config.recoveryAfterSeconds],
  );
  for (const u of waiting.rows) {
    const size = await fileSize(u.object_key);
    if (size === null || size > config.maxFileBytes) continue;
    await db.query("UPDATE uploads SET status='queued', updated_at=now() WHERE id=$1 AND status='waiting_upload'", [u.id]);
    await enqueue(u.id);
    console.log(`recovery: queued ${u.id} (uploaded but never completed)`);
  }

  // 2. The database says queued/processing, but Redis disagrees.
  const stuck = await db.query(
    `SELECT id FROM uploads WHERE status IN ('queued','processing')
       AND updated_at < now() - make_interval(secs => $1) LIMIT 100`,
    [config.recoveryAfterSeconds],
  );
  for (const u of stuck.rows) {
    const job = await queue.getJob(u.id);
    if (!job) {
      await enqueue(u.id);
      console.log(`recovery: re-added lost job ${u.id}`);
    } else if (await job.isFailed()) {
      await deadLetter(u.id, job.failedReason || "Job failed", job.attemptsMade);
      console.log(`recovery: moved ${u.id} to the dead-letter queue`);
    }
  }
}
