# What Broke

## 1. First run: "BullMQ could not load the optional 'ioredis' package"
- **Symptom:** the upload reached storage, but `POST /uploads/:id/complete` returned HTTP 500.
- **Cause:** the installed BullMQ version does not bring a Redis client with it in this setup.
- **Fix:** `npm install ioredis`, then rebuild.
- **Lesson:** a successful TypeScript build does not prove the app runs. Test the whole flow.

(Found while testing the Day 1 code outside Docker. To see it yourself: `npm uninstall ioredis`,
`docker compose up --build`, upload a file. Then run `npm install ioredis` and rebuild.)
