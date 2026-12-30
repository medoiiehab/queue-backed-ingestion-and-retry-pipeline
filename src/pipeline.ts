// The three queue operations used by the API, the worker and the recovery sweep.
import { db } from "./db.js";
import { createDlq, createQueue, MAX_ATTEMPTS } from "./queue.js";

export const queue = createQueue();
export const dlq = createDlq();

// Add a job. jobId = upload id, so the same upload is never queued twice.
export async function enqueue(uploadId: string) {
  await queue.add("process-csv", { uploadId }, {
    jobId: uploadId,
    attempts: MAX_ATTEMPTS,
    backoff: { type: "exponential", delay: 1000 }, // waits 1s, 2s, 4s, 8s
    removeOnComplete: { age: 3600 },
  });
}

// Give up on a job: park it in the dead-letter queue and mark the upload failed.
export async function deadLetter(uploadId: string, error: string, attempts: number) {
  await dlq.add("dead", { uploadId, error, attempts, failedAt: new Date().toISOString() }, { jobId: uploadId });
  await db.query("UPDATE uploads SET status='failed', error=$2, updated_at=now() WHERE id=$1 AND status<>'done'", [
    uploadId, error,
  ]);
}

// Put a failed upload back in the main queue. Returns false if it is not failed.
export async function replay(uploadId: string): Promise<boolean> {
  const res = await db.query(
    "UPDATE uploads SET status='queued', error=NULL, updated_at=now() WHERE id=$1 AND status='failed'",
    [uploadId],
  );
  if (res.rowCount === 0) return false;
  await queue.remove(uploadId); // the old failed job has the same id and would block the new one
  await enqueue(uploadId);
  await dlq.remove(uploadId);
  return true;
}
