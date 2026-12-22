CREATE INDEX "audit_event_action_idx" ON "audit_event" USING btree ("action","seq");--> statement-breakpoint
CREATE INDEX "magic_link_request_idx" ON "magic_link" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "magic_link_requester_idx" ON "magic_link" USING btree ("requester_id");--> statement-breakpoint
CREATE INDEX "access_grant_request_idx" ON "access_grant" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "outbound_email_to_idx" ON "outbound_email" USING btree ("to");--> statement-breakpoint
CREATE INDEX "outbound_email_created_idx" ON "outbound_email" USING btree ("created_at");