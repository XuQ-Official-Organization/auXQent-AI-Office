import type { Env } from "../types";
import { getAnalyticsOverview, type AnalyticsOverview } from "./analytics-service";

export interface AnalyticsSnapshot {
  id: string;
  captured_at: string;
  metrics: AnalyticsOverview;
}

export async function captureAnalyticsSnapshot(env: Env, ownerId: string): Promise<AnalyticsSnapshot> {
  const metrics = await getAnalyticsOverview(env, ownerId);
  const serialized = JSON.stringify(metrics);
  if (new TextEncoder().encode(serialized).byteLength > 65_536) {
    throw new Error("analytics_snapshot_too_large");
  }
  const id = crypto.randomUUID();
  const result = await env.DB.prepare(
    "INSERT INTO analytics_snapshots (id, owner_id, metrics_json) VALUES (?, ?, ?)"
  ).bind(id, ownerId, serialized).run();
  if ((result.meta?.changes ?? 0) !== 1) throw new Error("analytics_snapshot_failed");
  const row = await env.DB.prepare(
    "SELECT captured_at FROM analytics_snapshots WHERE id = ? AND owner_id = ?"
  ).bind(id, ownerId).first<{ captured_at: string }>();
  if (!row) throw new Error("analytics_snapshot_failed");
  return { id, captured_at: row.captured_at, metrics };
}

export async function listAnalyticsSnapshots(env: Env, ownerId: string): Promise<AnalyticsSnapshot[]> {
  const rows = await env.DB.prepare(
    "SELECT id, captured_at, metrics_json FROM analytics_snapshots WHERE owner_id = ? ORDER BY captured_at DESC LIMIT 90"
  ).bind(ownerId).all<{ id: string; captured_at: string; metrics_json: string }>();
  return rows.results.flatMap((row) => {
    try {
      const metrics = JSON.parse(row.metrics_json) as AnalyticsOverview;
      if (!metrics || typeof metrics !== "object" || !metrics.totals || typeof metrics.totals.tasks !== "number") return [];
      return [{ id: row.id, captured_at: row.captured_at, metrics }];
    } catch {
      return [];
    }
  });
}
