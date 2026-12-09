# Load tests (SRV-08, QA-04)

[k6](https://k6.io) scripts for the ad server. `ad-server.js` sends ad requests at a fixed rate and,
for every ad that fills, the `rendered` and `viewable` events. Every request comes from a different
address in an Indian mobile network (`X-Forwarded-For`), so run the API with `TRUST_PROXY=1`.

**Target:** 95% of ad requests answered in under 50 ms at 200 requests per second, per instance.

## Running it

Never point it at production: every filled ad is a real, billable impression. Use a copy of the
database and its own Redis database, and no worker, so the queued events are never billed.

```bash
# 1. A copy of the local database (the same commands as the restore drill)
docker exec adspherio-mongo-1 mongodump --db adspherio --archive=/tmp/load.gz --gzip
docker exec adspherio-mongo-1 mongorestore --archive=/tmp/load.gz --gzip \
  --nsFrom='adspherio.*' --nsTo='adspherio_load.*' --drop

# 2. The built ad server on its own port, against the copy
pnpm --filter @adspherio/api build
cd apps/api
export MONGODB_URI='mongodb://localhost:27017/adspherio_load?directConnection=true'
export REDIS_URL='redis://localhost:6379/6'
node --env-file=.env dist/serving-rebuild.js
PORT=4800 API_ROLE=ads TRUST_PROXY=1 LOG_LEVEL=warn NODE_ENV=production \
  node --env-file=.env dist/server.js

# 3. k6 (installed, or from Docker as here). SITE and UNITS are an approved site's ad tag ids.
docker run --rm -i -e BASE_URL=http://host.docker.internal:4800 \
  -e SITE=<site id> -e UNITS=<unit>,<unit> -e PAGE_URL=https://www.<site domain>/page \
  grafana/k6 run - < load/ad-server.js
```

Options: `RATE` (requests per second, default 200) and `DURATION` (default `60s`). The run fails
when a threshold is missed. Afterwards drop `adspherio_load` and empty Redis database 6.

## Results

Local run on 8 December 2026: one API process (`API_ROLE=ads`, built code, MongoDB and Redis in
Docker on the same MacBook), k6 in Docker. The demo data has 3 approved sites and 4 live campaigns.

| Rate (requests/s) | Ad request p50 | Ad request p95 | Ad request p99 | Events p95 | Errors | Filled |
| ----------------- | -------------- | -------------- | -------------- | ---------- | ------ | ------ |
| 200 for 60 s      | 1.3 ms\*       | 4.8 ms         | 10.8 ms\*      | 0.7 ms     | 0%     | 100%   |
| 1,000 for 30 s    | 2.4 ms\*       | 52.4 ms        | 101 ms\*       | 6.1 ms     | 0%     | 100%   |

\* For all requests together (ad requests and events).

One instance meets the target with room to spare and handles about 990 requests per second before
the 95th percentile reaches 50 ms (k6 could not start 1% of the 1,000/s requests on time). Repeat
the 200/s run on staging after the cloud setup (5B): the network to the visitor adds to these
numbers, the server's own time should not.
