# Imports: when a file is queued, and what runs it

A small file runs inside the browser's request. A large file is **queued**: the
API answers at once, a runner does the work in the background, and the import page
keeps showing live progress.

## Where the split happens

| Rows in the file | What the import page does |
|---|---|
| below `IMPORT_QUEUE_THRESHOLD_ROWS` (default **2000**) | `POST /import/run/{id}` — runs in the request, answer is the final summary |
| at or above the threshold | `POST /import/queue/{id}` — job marked `queued`, the page polls `/import/progress/{id}` until it finishes |

The threshold comes from the API (`GET /import/options` → `queue_threshold_rows`),
so the two sides cannot disagree. Set `IMPORT_QUEUE_THRESHOLD_ROWS=0` to queue
every import, or a very large number to always run in the request.

Both paths use the same row loop (`/import/run`), the same mapping, the same
duplicate handling, the same per-row savepoints and the same error report. The
only difference is where the loop runs.

## What runs a queued job

Two runners exist. Both claim a job with `FOR UPDATE SKIP LOCKED`, so they never
take the same job, and running both at the same time is safe.

1. **Inside the API process (default).** `app.lifespan` starts a poll loop when
   `IMPORT_POLL_ENABLED=true`. Every `IMPORT_POLL_SECONDS` (default 15) it runs up
   to `IMPORT_BATCH_SIZE` (default 5) queued jobs. This is what makes the queue
   work on the hosted free instance, which has no separate worker service.

2. **As its own process.** Run this when you want imports off the web process:

   ```bash
   python -m nexus.commands.import_worker            # drain the queue, then exit
   python -m nexus.commands.import_worker --watch    # keep polling
   python -m nexus.commands.import_worker --limit 5  # stop after five jobs
   ```

   On Render, a background worker service would use
   `python -m nexus.commands.import_worker --watch` as its start command. Render
   background workers need a paid instance type, which is why the in-process loop
   is the default for the free deployment.

## What happens when things go wrong

- Each row is applied inside a savepoint: a row the database rejects is flagged in
  the error report and the run continues.
- Rows are committed every 25 rows, and the job row carries the counters, so the
  progress page and the history page stay correct while the run continues.
- If a runner dies, the job stays `running` with the counters it reached. Rows
  committed before the crash stay saved. Queueing the job again is refused while
  it is `queued` or `running`.
- On a host that suspends an idle instance (Render free), a queued job starts on
  the first poll after the next request wakes the app.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `IMPORT_QUEUE_THRESHOLD_ROWS` | `2000` | File size at which the page queues instead of waiting |
| `IMPORT_POLL_ENABLED` | `true` | Run queued imports inside the API process |
| `IMPORT_POLL_SECONDS` | `15` | How often that loop looks for queued jobs |
| `IMPORT_BATCH_SIZE` | `5` | Jobs one poll pass may run |

## Checking it yourself

```bash
# Queue a job from the UI, then watch the API log:
#   Import queue ran 1 job(s)
# or run the CLI directly against the same database:
python -m nexus.commands.import_worker --limit 1
```

`GET /import/progress/{id}` returns `status`, `rows_processed`, `rows_total`,
`percent` and per-status counts for the same job the UI shows.
