import { m } from '#lib/paraglide/messages.js';

/**
 * How the console words a 403, by the code the refusal carries. A refusal with
 * a code says what the person can do about it (a role, a form issued to
 * someone else, a disabled account must not read as a page permission); one
 * without says only that the account is not allowed, since an operation's
 * refusal does not say which of its rules refused.
 */
export function consoleRefusal(code: App.Error['code']): { title: string; body: string } {
	switch (code) {
		case 'role':
			return { title: m.admin_error_forbidden_title(), body: m.admin_error_role_body() };
		case 'consent-not-yours':
			return {
				title: m.admin_error_forbidden_title(),
				body: m.admin_error_consent_not_yours_body()
			};
		case 'account-disabled':
			return {
				title: m.admin_error_account_disabled_title(),
				body: m.admin_error_account_disabled_body()
			};
		default:
			return { title: m.admin_error_forbidden_title(), body: m.admin_error_forbidden_body() };
	}
}
