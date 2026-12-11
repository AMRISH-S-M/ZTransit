"""Optional Render build-time GTFS pre-warm utility."""

from app.gtfs_store import ensure_feed_cached, get_india_bus_feeds

DEFAULT_PREWARM_FEEDS = ["tnstc", "mtc"]


def main() -> None:
    get_india_bus_feeds(force=True)
    for fid in DEFAULT_PREWARM_FEEDS:
        path = ensure_feed_cached(fid)
        size_mb = round(path.stat().st_size / 1024 / 1024, 2)
        print(f"Prewarmed {fid}: {size_mb} MB")


if __name__ == "__main__":
    main()
