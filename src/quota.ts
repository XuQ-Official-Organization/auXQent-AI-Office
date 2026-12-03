export interface DailyQuotaReservation {
  organizationId: string;
  providerKey: string;
  modelKey: string;
  usageDay: string;
  requestCount: number;
  inputUnits: number;
  outputUnits: number;
  hardLimit: number;
}

export interface QuotaDatabase {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
    };
  };
}

/**
 * Atomically reserves one request against a tenant/provider/model daily cap.
 * The hard limit is set on first use and is never silently raised by later calls.
 */
export async function reserveDailyRequest(
  db: QuotaDatabase,
  organizationId: string,
  providerKey: string,
  modelKey: string,
  hardLimit: number,
  now: Date = new Date(),
): Promise<DailyQuotaReservation | null> {
  if (!organizationId || !providerKey || !modelKey ||
      organizationId.length > 128 || providerKey.length > 64 || modelKey.length > 160) {
    throw new Error("Quota identity is invalid.");
  }
  if (!Number.isSafeInteger(hardLimit) || hardLimit < 0) {
    throw new Error("Quota hard limit must be a non-negative safe integer.");
  }
  if (!Number.isFinite(now.getTime())) throw new Error("Quota date is invalid.");

  const usageDay = now.toISOString().slice(0, 10);
  const sql = "INSERT INTO ai_quota_daily " +
    "(organization_id, provider_key, model_key, usage_day, request_count, hard_limit) " +
    "VALUES (?, ?, ?, ?, 1, ?) " +
    "ON CONFLICT(organization_id, provider_key, model_key, usage_day) " +
    "DO UPDATE SET request_count = ai_quota_daily.request_count + 1, " +
    "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
    "WHERE ai_quota_daily.request_count < ai_quota_daily.hard_limit " +
    "RETURNING organization_id AS organizationId, provider_key AS providerKey, " +
    "model_key AS modelKey, usage_day AS usageDay, request_count AS requestCount, " +
    "input_units AS inputUnits, output_units AS outputUnits, hard_limit AS hardLimit";

  return db.prepare(sql).bind(
    organizationId, providerKey, modelKey, usageDay, hardLimit,
  ).first<DailyQuotaReservation>();
}
