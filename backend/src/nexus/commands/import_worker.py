"""Drain queued import jobs outside the web request.

    python -m nexus.commands.import_worker            # drain the queue, then exit
    python -m nexus.commands.import_worker --watch    # keep polling
    python -m nexus.commands.import_worker --limit 5  # stop after five jobs

The claim-and-run logic lives in :mod:`nexus.core.import_queue`, which the API's
own poll loop uses too (``IMPORT_POLL_ENABLED``). Run this worker when you want
the imports off the web process, for example on a host with a background worker
service.
"""

from __future__ import annotations

import argparse
import asyncio
import logging

from nexus.core.import_queue import process_one

logger = logging.getLogger("vbase.import_worker")


async def run(watch: bool, limit: int | None, interval: float) -> int:
    processed = 0
    while True:
        worked = await process_one()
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
