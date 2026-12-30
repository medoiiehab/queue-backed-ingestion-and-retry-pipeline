import { Queue } from "bullmq";
import { config } from "./config.js";

export const QUEUE_NAME = "ingest";
export const DLQ_NAME = "ingest-dlq";
export const MAX_ATTEMPTS = 5;
export const connection = { url: config.redisUrl };

export type IngestJob = { uploadId: string };
export type DeadJob = { uploadId: string; error: string; attempts: number; failedAt: string };

export function createQueue() {
  return new Queue<IngestJob>(QUEUE_NAME, { connection });
}

// The dead-letter queue has no worker: jobs stay there until someone replays them.
export function createDlq() {
  return new Queue<DeadJob>(DLQ_NAME, { connection });
}
