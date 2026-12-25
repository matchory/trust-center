export const NOTIFICATION_TOPICS = {
	requests_waiting: ['access_request.pending'],
	requests_decided: [
		'access_request.approved',
		'access_request.denied',
		'access_request.info_requested',
		'access_request.closed'
	],
	access: [
		'access_grant.invited',
		'access_grant.activated',
		'access_grant.revoked',
		'access_grant.closed',
		'access_grant.agreement_waived'
	],
	agreements: ['nda_acceptance.recorded'],
	downloads: ['document.downloaded'],
	expiry: [
		'certification.expiring',
		'certification.expired',
		'document.expiring',
		'document.expired'
	],
	reviews: [
		'certification.review_due',
		'control.review_due',
		'document.review_due',
		'subprocessor.review_due'
	]
} as const satisfies Record<string, readonly string[]>;

export type NotificationTopic = keyof typeof NOTIFICATION_TOPICS;

export const TOPIC_KEYS = Object.keys(NOTIFICATION_TOPICS) as NotificationTopic[];

export function isTopic(value: string): value is NotificationTopic {
	return Object.hasOwn(NOTIFICATION_TOPICS, value);
}
