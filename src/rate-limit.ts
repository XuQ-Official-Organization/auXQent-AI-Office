export interface RateLimitDatabase {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
    };
  };
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/**
 * Atomically applies a fixed-window write limit per organization/member.
 * A single row per member/bucket is updated transactionally by SQLite.
 */
export async function consumeMemberWriteLimit(
  db: RateLimitDatabase,
  organizationId: string,
  memberId: string,
  nowMs: number = Date.now(),
  limit = 30,
  windowMs = 60_000,
): Promise<RateLimitResult> {
  if (!organizationId || organizationId.length > 128 || !memberId || memberId.length > 128) {
    throw new Error("Rate-limit identity is invalid.");
  }
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 10_000 ||
      !Number.isSafeInteger(windowMs) || windowMs < 1_000 || windowMs > 3_600_000) {
    throw new Error("Rate-limit window or limit is invalid.");
  }
  const windowStart = Math.floor(nowMs / windowMs) * windowMs;
  const row = await db.prepare(
    "INSERT INTO api_rate_limits (organization_id, member_id, bucket, window_start_ms, request_count) " +
    "VALUES (?, ?, 'write', ?, 1) " +
    "ON CONFLICT(organization_id, member_id, bucket) DO UPDATE SET " +
    "window_start_ms = CASE WHEN api_rate_limits.window_start_ms < ? THEN excluded.window_start_ms ELSE api_rate_limits.window_start_ms END, " +
    "request_count = CASE WHEN api_rate_limits.window_start_ms < ? THEN 1 ELSE api_rate_limits.request_count + 1 END, " +
    "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
    "WHERE api_rate_limits.window_start_ms < ? OR api_rate_limits.request_count < ? " +
    "RETURNING request_count AS requestCount"
  ).bind(organizationId, memberId, windowStart, windowStart, windowStart, windowStart, limit)
    .first<{ requestCount: number }>();
  const allowed = row !== null;
  return {
    allowed,
    count: row?.requestCount ?? limit,
    retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - nowMs) / 1000)),
  };
}
