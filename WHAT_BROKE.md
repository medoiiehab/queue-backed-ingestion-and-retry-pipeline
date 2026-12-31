# What Broke

## 1. First run: "BullMQ could not load the optional 'ioredis' package"
- **Symptom:** the upload reached storage, but `POST /uploads/:id/complete` returned HTTP 500.
- **Cause:** the installed BullMQ version does not bring a Redis client with it in this setup.
- **Fix:** `npm install ioredis`, then rebuild.
- **Lesson:** a successful TypeScript build does not prove the app runs. Test the whole flow.

(Found while testing the Day 1 code outside Docker.)

## 2. Killing the worker left jobs waiting
- **Test:** 30 files, 3 s per job, worker killed with `docker compose kill worker` mid-run.
- **Symptom:** progress paused and the run took 69.3 s.
- **Cause:** a running job holds a lock (30 s by default). A killed worker cannot release it,
  so the job is retried only after the lock expires.
- **Outcome:** 5 jobs were running at the kill. All 5 were logged as stalled, re-queued and
  completed. All 30 files finished, none dead-lettered or pending.
- **Trade-off:** a shorter lock recovers faster, but risks running a slow job twice.
  I kept the default.

(Measured with `docker compose` on my computer.)