"""Drain queued import jobs outside the web request.

    python -m nexus.commands.import_worker            # drain the queue, then exit
    python -m nexus.commands.import_worker --watch    # keep polling
    python -m nexus.commands.import_worker --limit 5  # stop after five jobs

A job is claimed with ``FOR UPDATE SKIP LOCKED``, so two workers never run the
same import at once. Each run commits in batches, so a worker that dies mid-run
leaves the rows already written in place — the job stays ``running`` and its
progress counters show how far it got.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import time
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select

from nexus.core.db import get_session_factory

logger = logging.getLogger("vbase.import_worker")


async def _process_one() -> bool:
    """Claim and run a single queued job. Returns False when the queue is empty."""
    from nexus.api.v1.import_ import execute_queued_job
    from nexus.database import ImportJob

    factory = get_session_factory()

    async with factory() as session:
        job = (
            (
                await session.execute(
                    select(ImportJob)
                    .where(ImportJob.status == "queued")
                    .order_by(ImportJob.created_at)
                    .limit(1)
                    .with_for_update(skip_locked=True)
                )
            )
            .scalars()
            .first()
        )
        if job is None:
            return False
        job_id = job.id
        # Release the row lock before the (long) run; the status update inside the
        # runner marks it "running".
        await session.commit()

    async with factory() as session:
        job = await session.get(ImportJob, job_id)
        if job is None:
            return True
        try:
            summary = await execute_queued_job(session, job)
            logger.info("Import job %s completed: %s", job_id, summary.get("status"))
        except Exception as exc:  # noqa: BLE001 - one bad job must not stop the queue
            logger.exception("Import job %s failed", job_id)
            await session.rollback()
            job = await session.get(ImportJob, job_id)
            if job is not None:
                job.status = "failed"
                job.finished_at = datetime.now(UTC)
                job.error_summary = (job.error_summary or str(exc))[:500]
                await session.commit()
    return True


async def run(watch: bool, limit: int | None, interval: float) -> int:
    processed = 0
    while True:
        worked = await _process_one()
        if worked:
            processed += 1
            if limit is not None and processed >= limit:
                return processed
            continue
        if not watch:
            return processed
        await asyncio.sleep(interval)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run queued V-Base imports")
    parser.add_argument("--watch", action="store_true", help="keep polling instead of draining once")
    parser.add_argument("--limit", type=int, default=None, help="stop after this many jobs")
    parser.add_argument("--interval", type=float, default=10.0, help="seconds between polls with --watch")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    processed = asyncio.run(run(args.watch, args.limit, args.interval))
    logger.info("Processed %s import job(s)", processed)
    return 0


if __name__ == "__main__":  # pragma: no cover - CLI entry point
    raise SystemExit(main())
