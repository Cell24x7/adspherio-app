# Backup and restore (SEC-04)

## What holds what

| Store                    | Holds                                                  | Backed up by                                                                                        | If it is lost                                                         |
| ------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| MongoDB Atlas            | Everything that matters: accounts, money, ads, reports | Atlas continuous backup (point in time, 7 days) and daily snapshots (7 daily, 4 weekly, 12 monthly) | Restore from Atlas (below)                                            |
| Redis (Render Key Value) | Job queues, rate limits, live serving counters, caches | Nothing: it can be rebuilt                                                                          | `serving:rebuild` (below); queued jobs run again from their schedules |
| Cloudflare R2            | Ad images and videos, KYC files, invoices, exports     | R2 keeps objects across zones; invoices and statements can be made again from MongoDB               | Ads must be uploaded again; invoices: regenerate                      |
| Secrets (Render env)     | Keys, including `DATA_ENCRYPTION_KEY`                  | The password manager (owner)                                                                        | Without `DATA_ENCRYPTION_KEY` the PAN and bank numbers cannot be read |

`DATA_ENCRYPTION_KEY` is the one thing no backup can replace: keep a copy of the production value in
the password manager, separate from the database backups.

## Atlas settings (production, done in the cloud setup 5B)

1. Cluster → Backup → **Continuous Cloud Backup: on** (needs M10 or above).
2. Backup policy: hourly snapshots kept 2 days, daily 7 days, weekly 4 weeks, monthly 12 months.
3. Point-in-time restore window: 7 days.
4. Backup compliance policy on, so nobody can delete backups by mistake.
5. Alert: "Backup failed" by email to the owner.

## Restoring MongoDB

Choose the moment just before the damage (for example, before a bad migration ran).

1. Stop writes: in Render, **Suspend** the worker, then the API (Settings → Suspend service). The app
   and ad serving go offline; the tag shows nothing and no one is charged. If it will take long,
   email the active advertisers and publishers.
2. Atlas → Cluster → Backup → **Restore** → Point in time → the moment → **restore to a new
   cluster** (never over the live one), for example `restore-2027-01-15`.
3. Check the new cluster: sign in with Compass, count the documents in `users`, `ledgerEntries`,
   `invoices`, `payouts` and compare with what you expect. Open the latest ledger entries and invoices.
4. Point `MONGODB_URI` of the API and the worker at the new cluster; deploy (the pre-deploy step runs
   the migrations, which are safe to run again).
5. Rebuild Redis' money counters from the restored data (next section), then bring the worker and
   API back.
6. Payments made after the restore moment are in Razorpay but not in the database: in the admin
   Finance centre → Payments, compare with the Razorpay dashboard for that window; Razorpay sends the
   webhooks again on request (Dashboard → Webhooks → the event → Resend).
7. Keep the old cluster for 7 days, then delete it.

## Rebuilding Redis

Redis is never the only copy of anything that matters. After Redis is lost, emptied or restored:

```bash
# On the API service (Render → api → Shell), after MongoDB is in its final state:
node dist/serving-rebuild.js
# serving counters rebuilt: 42 campaigns, 30 wallets
```

This sets every live campaign's total and today's spend, and every advertiser's spendable wallet,
from the ledger and the stored events that are not billed yet. Running it twice is harmless. The
serving snapshot (sites, units, ads) is in memory and rebuilds itself within 30 seconds. Rate-limit
windows and statistics counters start again from zero. Scheduled jobs (billing, rollups, the payout
day) are added again when the worker starts.

## Local drill

Run it before launch and every three months; write the date and the times here.

```bash
# Back up the local database
docker exec adspherio-mongo-1 mongodump --db adspherio --archive=/tmp/drill.gz --gzip
# Restore it under another name and compare the collection counts
docker exec adspherio-mongo-1 mongorestore --archive=/tmp/drill.gz --gzip \
  --nsFrom='adspherio.*' --nsTo='adspherio_restore.*' --drop
docker exec adspherio-mongo-1 mongosh --quiet --eval '
  const a = db.getSiblingDB("adspherio"), b = db.getSiblingDB("adspherio_restore");
  for (const c of a.getCollectionNames())
    if (a[c].countDocuments() !== b[c].countDocuments()) print("DIFFERENT", c);
  print("checked", a.getCollectionNames().length, "collections")'
# Rebuild Redis counters for the restored copy, in an empty Redis database
cd apps/api && MONGODB_URI='mongodb://localhost:27017/adspherio_restore?directConnection=true' \
  REDIS_URL='redis://localhost:6379/6' node --env-file=.env dist/serving-rebuild.js
# Clean up
docker exec adspherio-mongo-1 mongosh --quiet --eval 'db.getSiblingDB("adspherio_restore").dropDatabase()'
docker exec adspherio-redis-1 redis-cli -n 6 flushdb
```

| Date       | Backup size | Restore time | Collections equal | Redis rebuild         | By     |
| ---------- | ----------- | ------------ | ----------------- | --------------------- | ------ |
| 8 Dec 2026 | 2.6 MB      | 3 s          | 44 of 44          | 5 campaigns, 1 wallet | Claude |
