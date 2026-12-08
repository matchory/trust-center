import { m } from '#lib/paraglide/messages.js';
import type { DeliveryErrorReason } from '#lib/server/db/schema/egress.ts';
import type { ShipmentErrorReason } from '#lib/server/db/schema/auditsink.ts';

/*
 * A failure reason rendered as a sentence **and** its token (issue #12). The
 * token is the lookup key `docs/self-hosting.md` documents each set under, and
 * it reads the same in every locale, so a German and an English operator search
 * the same table; the sentence spares them that lookup for the common cases.
 *
 * Here rather than beside the sets in `#lib/server/**` because a component
 * renders it, and a component may never import a server module. Typed as
 * exhaustive `Record`s over the sets' own types, so a reason added to either set
 * fails `pnpm check` here instead of rendering nothing.
 */

const DELIVERY: Record<DeliveryErrorReason, () => string> = {
	http_status: m.admin_egress_reason_http_status,
	redirect_refused: m.admin_egress_reason_redirect_refused,
	destination_denied: m.admin_egress_reason_destination_denied,
	timeout: m.admin_egress_reason_timeout,
	network: m.admin_egress_reason_network,
	signing_key_missing: m.admin_egress_reason_signing_key_missing,
	url: m.admin_egress_reason_url,
	egress_disabled: m.admin_egress_reason_egress_disabled
};

const SHIPMENT: Record<ShipmentErrorReason, () => string> = {
	config: m.admin_auditsink_reason_config,
	tls: m.admin_auditsink_reason_tls,
	timeout: m.admin_auditsink_reason_timeout,
	network: m.admin_auditsink_reason_network,
	auth: m.admin_auditsink_reason_auth,
	permission: m.admin_auditsink_reason_permission,
	not_found: m.admin_auditsink_reason_not_found,
	http_status: m.admin_auditsink_reason_http_status
};

export function testSendFailure(reason: DeliveryErrorReason, statusCode: number | null): string {
	const explanation = DELIVERY[reason]();

	return statusCode === null
		? m.admin_integrations_test_failed({ explanation, reason })
		: m.admin_integrations_test_failed_status({ explanation, reason, status: statusCode });
}

export function sinkLastError(reason: ShipmentErrorReason, statusCode: number | null): string {
	const explanation = SHIPMENT[reason]();

	return statusCode === null
		? m.admin_auditsink_last_error({ explanation, reason })
		: m.admin_auditsink_last_error_status({ explanation, reason, status: statusCode });
}
