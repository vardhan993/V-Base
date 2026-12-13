"""Queued imports: the endpoint, the shared runner and the option the UI reads.

The import page queues a large file instead of waiting for it. These tests prove
the three pieces that make that safe: the API marks the job ``queued`` (and
refuses a job with no mapping), the runner picks the job up and finishes it, and
the threshold the SPA uses comes from the API rather than being duplicated in the
frontend.
"""

from __future__ import annotations

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from nexus.core.db import build_connect_args
from nexus.core.import_queue import process_one

from .conftest import TEST_DATABASE_URL, unique


def _csv(rows: int) -> bytes:
    lines = ["first_name,last_name,email"]
    for i in range(rows):
        lines.append(f"Queue{i},Person,{unique('queue')}@example.com")
    return ("\n".join(lines) + "\n").encode()


def _upload(client, rows: int) -> int:
    response = client.post(
        "/api/v1/import/upload", files={"file": ("queue.csv", _csv(rows), "text/csv")}
    )
    assert response.status_code == 201, response.text
    return response.json()["job_id"]


def _map(client, job_id: int) -> None:
    response = client.post(
        f"/api/v1/import/mapping/{job_id}",
        json={
            "mapping": {"first_name": "first_name", "last_name": "last_name", "email": "email"},
            "strategy": "add_and_update",
        },
    )
    assert response.status_code == 200, response.text


def _set_running_with_old_heartbeat(job_id: int, minutes: int = 10) -> None:
    """Leave a job ``running`` with a heartbeat a dead process would have left."""

    from datetime import UTC, datetime, timedelta

    from sqlalchemy import update

    from nexus.database import ImportJob

    async def run() -> None:
        url, connect_args = build_connect_args(TEST_DATABASE_URL)
        engine = create_async_engine(url, connect_args=connect_args, poolclass=NullPool)
        try:
            async with engine.begin() as conn:
                await conn.execute(
                    update(ImportJob)
                    .where(ImportJob.id == job_id)
                    .values(
                        status="running",
                        last_heartbeat=datetime.now(UTC) - timedelta(minutes=minutes),
                    )
                )
        finally:
            await engine.dispose()

    asyncio.run(run())


def _run_one_queued_job() -> bool:
    """Run the shared runner on its own engine, like the CLI worker would."""

    async def run() -> bool:
        url, connect_args = build_connect_args(TEST_DATABASE_URL)
        engine = create_async_engine(url, connect_args=connect_args, poolclass=NullPool)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            return await process_one(factory)
        finally:
            await engine.dispose()

    return asyncio.run(run())


def test_options_publish_the_queue_threshold(auth_client):
    """The SPA takes the split point from the API, so the two cannot drift."""
    response = auth_client.get("/api/v1/import/options")
    assert response.status_code == 200, response.text
    threshold = response.json()["queue_threshold_rows"]
    assert isinstance(threshold, int)
    assert threshold > 0


def test_queue_requires_a_mapping(auth_client):
    job_id = _upload(auth_client, rows=2)
    response = auth_client.post(f"/api/v1/import/queue/{job_id}")
    assert response.status_code == 400, response.text
    assert "map the columns" in response.json()["detail"].lower()


def test_a_queued_job_runs_from_the_queue(auth_client):
    job_id = _upload(auth_client, rows=3)
    _map(auth_client, job_id)

    queued = auth_client.post(f"/api/v1/import/queue/{job_id}")
    assert queued.status_code == 202, queued.text
    assert queued.json()["queued"] is True
    assert queued.json()["status"] == "queued"

    # Queueing again must not put the same job in the queue twice.
    again = auth_client.post(f"/api/v1/import/queue/{job_id}")
    assert again.status_code == 202
    assert again.json()["queued"] is False

    assert _run_one_queued_job() is True
    # The queue is empty now.
    assert _run_one_queued_job() is False

    progress = auth_client.get(f"/api/v1/import/progress/{job_id}")
    assert progress.status_code == 200, progress.text
    body = progress.json()
    assert body["status"] == "completed"
    assert body["rows_processed"] == 3
    assert body["by_status"].get("added") == 3

    listed = auth_client.get("/api/v1/contacts", params={"page_size": 10, "stage": "New"})
    assert listed.status_code == 200, listed.text


def test_a_stalled_import_can_be_queued_again(auth_client):
    """A run whose process restarted is put back in the queue, not stuck forever."""
    job_id = _upload(auth_client, rows=2)
    _map(auth_client, job_id)
    assert auth_client.post(f"/api/v1/import/queue/{job_id}").status_code == 202

    _set_running_with_old_heartbeat(job_id)
    again = auth_client.post(f"/api/v1/import/queue/{job_id}")
    assert again.status_code == 202, again.text
    assert again.json()["queued"] is True
    assert again.json()["status"] == "queued"

    # While it is queued a second press changes nothing.
    third = auth_client.post(f"/api/v1/import/queue/{job_id}")
    assert third.status_code == 202, third.text
    assert third.json()["queued"] is False


def test_progress_reports_elapsed_and_time_left(auth_client):
    """The page shows time remaining from these two fields."""
    job_id = _upload(auth_client, rows=2)
    _map(auth_client, job_id)
    assert auth_client.post(f"/api/v1/import/run/{job_id}").status_code == 200

    body = auth_client.get(f"/api/v1/import/progress/{job_id}").json()
    assert body["status"] == "completed"
    assert isinstance(body["elapsed_seconds"], (int, float))
    assert body["eta_seconds"] is None  # nothing left to do


def test_queue_is_visible_in_history(auth_client):
    job_id = _upload(auth_client, rows=2)
    _map(auth_client, job_id)
    assert auth_client.post(f"/api/v1/import/queue/{job_id}").status_code == 202

    history = auth_client.get("/api/v1/import/history")
    assert history.status_code == 200, history.text
    entry = next(job for job in history.json()["jobs"] if job["id"] == job_id)
    assert entry["status"] == "queued"
