-- INDEX-NULLS-ORDERING. The index was declared DESC NULLS LAST (drizzle/0032)
-- while `lastPublishedAt` asks for a bare ORDER BY seq DESC, which Postgres
-- reads as DESC NULLS FIRST. Those are different orderings even on a NOT NULL
-- column, so the index was used for its predicate and the plan sorted anyway.
-- Rebuilt to match the query. `tests/integration/publish-plan.test.ts` asserts
-- the absence of the Sort node rather than the presence of the index's name.
DROP INDEX "audit_event_published_idx";--> statement-breakpoint
CREATE INDEX "audit_event_published_idx" ON "audit_event" USING btree ("seq" DESC NULLS FIRST) WHERE "audit_event"."action" LIKE '%.published';