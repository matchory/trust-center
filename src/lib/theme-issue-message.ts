import { m } from '#lib/paraglide/messages.js';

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
