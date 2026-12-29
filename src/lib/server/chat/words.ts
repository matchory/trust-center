import type { LinkOutcome } from './accounts';
import type { ClickOutcome } from './decide';

export const CLICK_ANSWERS: Record<Exclude<ClickOutcome, 'unlinked'>, string> = {
	approved: 'You approved this request.',
	denied: 'You denied this request.',
	refused:
		'Your account in the trust center does not allow this. If you are an approver, sign in there again and repeat the click.',
	closed: 'This message no longer accepts decisions. Decide in the trust center.',
	already_decided: 'This request has already been decided.',
	needs_console:
		'This request cannot be approved from here, for example because it needs an agreement. Decide it in the trust center.'
};

export const connectedAs = (name: string) => `You are connected as ${name}.`;

export function linkAnswer(outcome: LinkOutcome): string {
	if (outcome.ok) {
		return `${connectedAs(outcome.name)} Close this window and click the button again.`;
	}
	return outcome.reason === 'throttled'
		? 'Too many attempts. Try again in ten minutes.'
		: 'This code is wrong or has expired. Get a new one in the trust center.';
}
