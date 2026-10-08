import { neon } from "@neondatabase/serverless";
import { ensureSosSchema } from "./sosStorage.js";
import { sosError } from "./sosValidation.js";

// Explicitly approved by the user on 2026-10-09. Changing this requires new approval.
export const SOS_GPS_RETENTION_POLICY = Object.freeze({
  days: 30,
  approvedOn: "2026-10-09",
  closedSos: "indefinite",
  batchSize: 5000
});

// Both modes use exactly the same eligibility rules. No DELETE exists in dry-run SQL.
// $1 is an optional internal scope, used for isolated synthetic integration tests.
export function retentionStatement(dryRun: boolean): string {
  const policy = SOS_GPS_RETENTION_POLICY;
  return `
    WITH boundary AS (
      SELECT transaction_timestamp() AS server_time,
        transaction_timestamp() - interval '${policy.days * 24} hours' AS cutoff
    ), candidates AS MATERIALIZED (
      SELECT l.trip_id,l.user_type,l.user_id,l.sample_id,l.received_at,l.captured_at
      FROM crm_sos_locations l
      JOIN crm_sos_trips t ON t.id=l.trip_id CROSS JOIN boundary b
      WHERE ($1::text[] IS NULL OR l.trip_id=ANY($1::text[]))
        AND l.captured_at < b.cutoff AND l.received_at < b.cutoff
        AND t.updated_at < b.cutoff
        AND lower(t.payload->>'status') IN ('completed','cancelled','canceled','closed','ended')
        AND NOT EXISTS (
          SELECT 1 FROM crm_sos_alerts a WHERE a.trip_id=l.trip_id AND (
            a.status <> 'resolved' OR a.resolved_at IS NULL OR a.resolved_at >= b.cutoff
            OR jsonb_typeof(a.resolved_locations) IS DISTINCT FROM 'object'
          )
        )
      ORDER BY l.received_at,l.captured_at,l.trip_id,l.user_type,l.user_id,l.sample_id
      LIMIT ${policy.batchSize + 1}
    ), selected AS MATERIALIZED (
      SELECT * FROM candidates
      ORDER BY received_at,captured_at,trip_id,user_type,user_id,sample_id
      LIMIT ${policy.batchSize}
    )${dryRun ? "" : `, deleted AS (
      DELETE FROM crm_sos_locations l USING selected s
      WHERE l.trip_id=s.trip_id AND l.user_type=s.user_type
        AND l.user_id=s.user_id AND l.sample_id=s.sample_id
      RETURNING 1
    )`}
    SELECT b.server_time,b.cutoff,
      (SELECT count(*) FROM selected)::int AS eligible_in_batch,
      ${dryRun ? "0" : "(SELECT count(*) FROM deleted)::int"} AS deleted_count,
      (SELECT count(*) FROM candidates) > ${policy.batchSize} AS has_more
    FROM boundary b`;
}

export async function runSosGpsRetention(
  options: { dryRun?: boolean; tripIds?: string[] } = {}
) {
  const dryRun = options.dryRun !== false;
  if (!process.env.EXTERNAL_DATABASE_URL) sosError(503, "SOS storage is not configured");
  if (options.tripIds && (!options.tripIds.length || options.tripIds.some(id => !id)))
    sosError(400, "An explicit cleanup scope must not be empty");
  await ensureSosSchema();
  const sql = neon(process.env.EXTERNAL_DATABASE_URL!);
  const rows = await sql.transaction([
    sql.query("SET LOCAL lock_timeout = '2s'"),
    sql.query("SET LOCAL statement_timeout = '5s'"),
    // Serializes concurrent cleanup and trip/SOS/GPS writes, including FK inserts.
    // A subsequent READ COMMITTED statement sees all writes completed before the lock.
    // On contention/timeout everything rolls back; no unprotected fallback deletion.
    sql.query("LOCK TABLE crm_sos_trips, crm_sos_alerts, crm_sos_locations IN SHARE ROW EXCLUSIVE MODE"),
    sql.query(retentionStatement(dryRun), [options.tripIds || null])
  ], { isolationLevel: "ReadCommitted" });
  const result = rows[3][0];
  return {
    dryRun,
    policy: SOS_GPS_RETENTION_POLICY,
    serverTime: new Date(result.server_time).toISOString(),
    cutoff: new Date(result.cutoff).toISOString(),
    eligibleInBatch: Number(result.eligible_in_batch),
    deleted: Number(result.deleted_count),
    hasMore: Boolean(result.has_more)
  };
}

// Drain ordinary daily volumes rather than limiting the whole day's cleanup to
// one batch. Each batch releases locks so emergency writes can proceed between them.
export async function runScheduledSosGpsRetention(
  options: { dryRun?: boolean } = {},
  run: typeof runSosGpsRetention = runSosGpsRetention
) {
  const deadline = Date.now() + 20_000;
  let result = await run(options);
  let batches = 1;
  let deleted = result.deleted;
  while (!result.dryRun && result.hasMore && Date.now() < deadline && batches < 100) {
    result = await run(options);
    deleted += result.deleted;
    batches++;
  }
  return { ...result, deleted, batches };
}
