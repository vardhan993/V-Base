"""Claim and run queued import jobs.

One code path serves every runner, so the import page, the CLI worker and the
in-process poll loop can never disagree about what a queued job means:

* the API marks a job ``queued`` (``POST /import/queue/{id}``);
* a runner calls :func:`process_one`, which claims the oldest queued job with
  ``FOR UPDATE SKIP LOCKED`` (two runners never take the same job), then runs the
  same row loop as ``POST /import/run`` under the owner's organization.

Runners:

* inside the API process — ``app.lifespan`` starts a poll loop when
  ``IMPORT_POLL_ENABLED`` is true (the default), so a queued job runs even on a
  host that only serves the web app;
* as a separate process — ``python -m nexus.commands.import_worker --watch``.

A job that a worker dies on stays ``running`` with its counters, and the rows
committed before the crash stay saved.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select

from nexus.core.db import get_session_factory

logger = logging.getLogger("vbase.import_queue")


async def process_one(session_factory: Any = None) -> bool:
    """Claim and run a single queued job. Returns False when the queue is empty.

    ``session_factory`` exists for tests and scripts that own their engine; the
    running app leaves it out and uses the shared pool.
    """
    from nexus.api.v1.import_ import execute_queued_job
    from nexus.database import ImportJob

    factory = session_factory or get_session_factory()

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


async def drain(limit: int | None = None, session_factory: Any = None) -> int:
    """Run queued jobs until the queue is empty or ``limit`` jobs are done."""
    processed = 0
    while limit is None or processed < limit:
        if not await process_one(session_factory):
            break
        processed += 1
    return processed
