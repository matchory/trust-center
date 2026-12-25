import type { EventModel } from '../model';

const FACTS: readonly (readonly [key: string, title: string])[] = [
	['name', 'Name'],
	['email', 'Email'],
	['company', 'Company'],
	['companyDomain', 'Domain'],
	['justification', 'Reason given'],
	['title', 'Document'],
	['template', 'Agreement'],
	['version', 'Version'],
	['termDays', 'Term in days'],
	['expiresAt', 'Expires'],
	['reason', 'Reason'],
	['validUntil', 'Valid until'],
	['dueOn', 'Review due']
];

const MAX_VALUE = 500;

/** Ids and internal keys stay out: a message is read by people. */
export function messageFacts(model: EventModel): { title: string; value: string }[] {
	return FACTS.flatMap(([key, title]) => {
		const value = model.data[key];
		if (value === null || value === undefined || value === '') return [];
		if (typeof value === 'object') return [];

		// By character: cut by length, half an emoji could remain.
		const characters = Array.from(String(value));
		return [
			{
				title,
				value:
					characters.length > MAX_VALUE
						? `${characters.slice(0, MAX_VALUE).join('')}…`
						: characters.join('')
			}
		];
	});
}
