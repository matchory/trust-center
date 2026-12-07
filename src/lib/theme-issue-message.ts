import { m } from '#lib/paraglide/messages.js';

/**
 * Shared by the settings action (which refuses a save with it) and the page
 * (which warns with it about a theme stored before the rules existed), so one
 * reason reads the same in both places. Typed on the reason strings rather than
 * on `ThemeIssue`, which lives in a server module.
 */
export function themeIssueMessage(
	reason: 'action-contrast' | 'surface-too-dark' | 'ink-contrast'
): string {
	switch (reason) {
		case 'action-contrast':
			return m.admin_branding_issue_action_contrast();
		case 'surface-too-dark':
			return m.admin_branding_issue_surface_too_dark();
		case 'ink-contrast':
			return m.admin_branding_issue_ink_contrast();
	}
}
