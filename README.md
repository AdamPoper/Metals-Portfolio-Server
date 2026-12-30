# Metals-Portfolio-Server

## Backfilling portfolio snapshots
Rebuilds past portfolio snapshots from historical metals.dev prices and the lots in `portfolio_position`. Existing weekday snapshots are replaced. Weekends and today are skipped, and sales are not taken into account.

```
npm run backfill -- --dry-run
npm run backfill
```

| Option | Meaning |
|---|---|
| `--dry-run` | Show old and new values without saving to the database |
| `--from`, `--to` | Limit the run to a date range (`YYYY-MM-DD`) |
| `--max-requests` | Most API requests the run may make (default 5). A run that needs more stops before making any |

Fetched prices, including those from a dry run, are kept in `.price-cache.json`, so each day is only requested once.
