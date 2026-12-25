import { m } from '#lib/paraglide/messages.js';

export const FORM_ERRORS: Record<string, () => string> = {
	name: m.admin_integrations_error_name,
	url: m.admin_integrations_error_url,
	patterns: m.admin_integrations_error_patterns,
	signing_key: m.admin_egress_reason_signing_key_missing,
	restored: m.admin_integrations_error_restored
};
