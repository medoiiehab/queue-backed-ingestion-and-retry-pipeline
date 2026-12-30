# Queue-Backed Ingestion Pipeline 

Upload a CSV of orders. A background worker checks it and saves it to PostgreSQL.

## Run it
1. Install Docker Desktop (Windows/macOS) or Docker Engine + Compose (Linux), and start it.
2. Unzip, open a terminal in the `ingest-pipeline` folder (the one with `docker-compose.yml`).
3. `docker compose up --build`   (first run downloads images; leave this terminal open)
4. Wait for `worker ready` and `Server listening`.
5. Open http://localhost:3000, choose `sample/orders.csv`, press Upload.

**Done when:** the row shows `done` with `5` rows.
Then try `sample/bad.csv`: it should show `failed` with the line number.

## Check the database
    docker compose exec postgres psql -U app -d ingest -c "select * from orders"

## Command-line test (optional, needs Node 18+ on your computer)
    node scripts/e2e.mjs

## Stop
    Ctrl+C, then: docker compose down
    Delete all data too: docker compose down -v

## If something fails
    docker compose ps -a
    docker compose logs api worker storage

- "port is already allocated": something else uses port 3000 or 8333. Stop it.
- "Cannot connect to the Docker daemon": Docker is not running.
- Changed `db/init.sql`? It only runs on an empty database: `docker compose down -v`.

## The flow
    Browser -> POST /uploads                -> row "waiting_upload" + temporary upload URL
    Browser -> PUT file to storage (:8333)
    Browser -> POST /uploads/:id/complete   -> row "queued" + job in Redis
    Worker  -> takes job -> "processing" -> reads file -> checks rows -> saves -> "done" / "failed"

## The code
| File | What it does |
|---|---|
| `docker-compose.yml` | Starts 5 services: redis (the queue), postgres (data), storage (files), api, worker. Health checks make api/worker wait for redis and postgres. |
| `Dockerfile` | Compiles TypeScript, then makes a small image. api and worker share it and run different files. |
| `db/init.sql` | Table `uploads` (status of each file) and table `orders` (the rows). |
| `storage/s3.json` | The storage username and password (local development only). |
| `src/config.ts` | Reads settings from environment variables; stops if one is missing. |
| `src/db.ts` | PostgreSQL connection pool. |
| `src/storage.ts` | Creates the bucket, signs upload URLs, checks file size, reads files. It uses two addresses: `storage:8333` inside Docker and `localhost:8333` for your browser. |
| `src/queue.ts` | The queue name and Redis connection, shared by api and worker. |
| `src/api.ts` | The web page and endpoints. It never processes files itself. |
| `src/worker.ts` | `parseOrders` checks each row; `save` writes all rows in one transaction (all or nothing). |
| `public/index.html` | Upload button and a status table that refreshes every 2 seconds. |
| `scripts/e2e.mjs` | Runs the whole flow from the command line. |

### Endpoints
- `POST /uploads` `{ "filename": "a.csv" }` returns `id` and `uploadUrl` (valid 5 minutes)
- `POST /uploads/:id/complete` returns 202 (queued), 409 (no file), 413 (over 5 MB)
- `GET /uploads`, `GET /uploads/:id`, `GET /health`

### Design choices you may be asked about
- **Why presigned URLs?** Large files don't pass through the API.
- **Why a separate worker?** The API answers fast, and jobs wait in Redis if the worker is down.
- **Why `jobId = upload id`?** Calling "complete" twice doesn't add a second job.
- **Why a transaction?** A crash halfway never leaves half a file in the database.

## Failures and recovery (Day 2)
| Case | What happens |
|---|---|
| Temporary error (storage or database hiccup) | Up to 5 attempts, waiting 1s, 2s, 4s, 8s, then the dead-letter queue |
| Bad data | Dead-letter queue at once, because retrying cannot help |
| Failed upload | **Replay** tries again; **Upload fixed file** replaces it, then replays |
| Uploaded but never completed | Recovery sweep queues it after about 1 minute |
| Job lost from Redis | Recovery sweep adds it again |
| Same job run twice | No duplicate rows: finished uploads are skipped, saving is one transaction |

Limits: 30 upload requests per minute per client (HTTP 429), 10 jobs per second.

New files: `src/pipeline.ts` (enqueue, dead-letter, replay), `src/recovery.ts` (sweep), `scripts/day2.mjs`.
New endpoints: `GET /dlq`, `POST /dlq/:id/replay`, `POST /uploads/:id/upload-url` (failed uploads only).

### Day 2 check
    node scripts/day2.mjs
Run it at most once per minute, because it uses up the rate limit.

### See exponential backoff
PowerShell:

    $env:FAIL_RATE="1"; docker compose up -d worker

Mac/Linux:

    FAIL_RATE=1 docker compose up -d worker

Upload `sample/orders.csv`, then run `docker compose logs -f worker`. You will see attempts 1 to 5.
Turn it off (PowerShell: `$env:FAIL_RATE="0"; docker compose up -d worker`,
Mac/Linux: `docker compose up -d worker`), then press **Replay**.

## Proof (Day 3)
Run from this folder. Output is saved in `results/`.

### 1. Stack is up
    docker compose up -d --build
    docker compose ps > results/compose-up.txt

### 2. Load and retry test (100 files, 30% of attempts fail on purpose)
    docker compose -f docker-compose.yml -f tests/load.yml up -d
    docker compose exec -T api node scripts/load.mjs 100 > results/load.txt
    docker compose logs worker > results/retries.txt

Expect `PASS` in `load.txt` and `attempt 1/5 failed` lines in `retries.txt`.
A file can occasionally fail all 5 attempts (about 1 in 400). It is then counted as dead-lettered, not lost.

### 3. Crash test (needs two terminals)
    docker compose -f docker-compose.yml -f tests/crash.yml up -d

Terminal 1:

    docker compose exec -T api node scripts/load.mjs 30 > results/crash.txt

Terminal 2, about 5 seconds later:

    docker compose kill worker
    docker compose start worker

When terminal 1 finishes (about a minute):

    docker compose logs worker > results/crash-worker.txt
    docker compose exec postgres psql -U app -d ingest -c "select count(*), count(distinct (upload_id,row_number)) from orders"

Expect `done 30`, `stalled` lines in the log, and two equal numbers from the last command.

### Back to normal
    docker compose up -d

## Limitations
No login. The dead-letter list and the rate limit are meant for one local setup.
The 5 MB limit is checked after upload, not during it.
