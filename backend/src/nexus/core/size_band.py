"""Map a headcount onto the company-size bucket the record editor offers."""

from __future__ import annotations

#: Upper bound of each bucket, largest first match wins. Anything above the last
#: ceiling lands in "1000+".
SIZE_BANDS: tuple[tuple[int, str], ...] = (
    (10, "1-10"),
    (50, "11-50"),
    (200, "51-200"),
    (500, "201-500"),
    (1000, "501-1000"),
)


def size_band(employees: int | None) -> str | None:
    """Return the bucket for this headcount, or None when it cannot be known."""
    if employees is None or employees <= 0:
        return None
    for ceiling, label in SIZE_BANDS:
        if employees <= ceiling:
            return label
    return "1000+"
