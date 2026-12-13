# Imports: when a file is queued, and what runs it

Every import is **queued** by default: the API answers at once, a runner does the
work in the background, and the import page keeps showing live progress and the
time remaining. A request that waits for a large file can be cut off part-way by a
proxy or a restart; a queued job is saved in batches and picks up again.

## Where the split happens

| Rows in the file | What the import page does |
|---|---|
| at or above `IMPORT_QUEUE_THRESHOLD_ROWS` (default **1**) | `POST /import/queue/{id}` — job marked `queued`, started at once, and the page polls `/import/progress/{id}` until it finishes |
| below the threshold | `POST /import/run/{id}` — runs in the request, answer is the final summary |

The threshold comes from the API (`GET /import/options` → `queue_threshold_rows`),
so the two sides cannot disagree. Raise it to run smaller files inside the
request, or set it to `1` to queue every import.

Both paths use the same row loop (`/import/run`), the same mapping, the same
duplicate handling, the same per-row savepoints and the same error report. The
only difference is where the loop runs.

## What runs a queued job

Two runners exist. Both claim a job with `FOR UPDATE SKIP LOCKED`, so they never
take the same job, and running both at the same time is safe.

1. **Inside the API process (default).** `app.lifespan` starts a poll loop when
   `IMPORT_POLL_ENABLED=true`. Every `IMPORT_POLL_SECONDS` (default 2) it runs up
   to `IMPORT_BATCH_SIZE` (default 10) queued jobs. Queueing a job also starts it
   at once in that same process, so the first batch lands in about a second.
   This is what makes the queue work on the hosted free instance, which has no
   separate worker service.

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
- A run that stops saving rows keeps its `running` status and its counters, but
  its heartbeat goes stale. After `IMPORT_STALE_MINUTES` (default 2) the job is
  put back in the queue and finishes on its own; rows saved before the stop stay
  saved and are matched again, so nothing is imported twice. The corner is also
  clean: a restart recovers stale jobs at startup (one minute), and the import
  page offers **Resume import** after 90 seconds without a saved row.
- The row loop keeps only the mapped row in memory, and reads the raw values of
  one batch at a time straight from the file, so a big file is not held twice.
- On a host that suspends an idle instance (Render free), a queued job starts on
  the first poll after the next request wakes the app.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `IMPORT_QUEUE_THRESHOLD_ROWS` | `1` | File size at which the page queues instead of waiting |
| `IMPORT_POLL_ENABLED` | `true` | Run queued imports inside the API process |
| `IMPORT_POLL_SECONDS` | `2` | How often that loop looks for queued jobs |
| `IMPORT_BATCH_SIZE` | `10` | Jobs one poll pass may run |
| `IMPORT_STALE_MINUTES` | `2` | Minutes without a heartbeat before a run is queued again |

## Checking it yourself

```bash
# Queue a job from the UI, then watch the API log:
#   Import queue ran 1 job(s)
# or run the CLI directly against the same database:
python -m nexus.commands.import_worker --limit 1
```

`GET /import/progress/{id}` returns `status`, `rows_processed`, `rows_total`,
`percent`, `elapsed_seconds`, `eta_seconds`, `last_heartbeat` and per-status
counts for the same job the UI shows. The import page turns `elapsed_seconds`
and the measured row rate into the time remaining it displays.
