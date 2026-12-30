# What Broke

## 1. First run: "BullMQ could not load the optional 'ioredis' package"
- **Symptom:** the upload reached storage, but `POST /uploads/:id/complete` returned HTTP 500.
- **Cause:** the installed BullMQ version does not bring a Redis client with it in this setup.
- **Fix:** `npm install ioredis`, then rebuild.
- **Lesson:** a successful TypeScript build does not prove the app runs. Test the whole flow.

(Found while testing the Day 1 code outside Docker. To see it yourself: `npm uninstall ioredis`,
`docker compose up --build`, upload a file. Then run `npm install ioredis` and rebuild.)

## 2. Killing the worker left jobs stuck in "processing"
- **Test:** 30 files, 3 s per job, worker killed with `kill -9` while 5 jobs were running.
- **Symptom:** those 5 stayed `processing` and did not resume as soon as the worker was back.
  The run took 46 s.
- **Cause:** BullMQ gives a running job a lock (30 s by default). A killed worker cannot release it,
  so the job is only retried after the lock expires and the stalled-job check notices.
- **Outcome:** all 5 were put back in the queue and all 30 files finished. No duplicate rows.
- **Trade-off:** a shorter lock recovers faster, but risks running a slow job twice.
  I kept the default.

(Measured outside Docker with a stand-in for file storage.)
