-- A workspace's billing period can start on any day 1–31 (was 1–28): the control plane now renews on the purchase date.
-- Days past the end of a short month are clamped when the period is computed (periodOf), not stored. The 0040 check was
-- unnamed, so Postgres named it tenant_limits_period_anchor_day_check.
ALTER TABLE "tenant_limits" DROP CONSTRAINT IF EXISTS "tenant_limits_period_anchor_day_check";
--> statement-breakpoint
ALTER TABLE "tenant_limits" ADD CONSTRAINT "tenant_limits_period_anchor_day_check" CHECK ("period_anchor_day" BETWEEN 1 AND 31);
