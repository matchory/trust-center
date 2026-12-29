import type { ScopeTier } from '../../../access-types';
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

export const ERASED_TEXT =
	'This message named a person whose data has since been erased. Its content was removed.';

const MAX_VALUE = 500;

const TIER_SCOPES: Record<ScopeTier, string> = {
	request: 'Everything available on request',
	nda: 'Everything under an agreement'
};

export interface RequestedScope {
	tiers: ScopeTier[];
	documents: { id: string; slug: string; title: string; tier: string }[];
}

function requestedFact(requested: RequestedScope): { title: string; value: string }[] {
	const items = [
		...requested.tiers.map((tier) => TIER_SCOPES[tier]),
		...requested.documents.map((document) => oneLine(document.title))
	];
	if (items.length === 0) return [];

	const shown: string[] = [];
	for (const item of items) {
		if ([...shown, item].join(', ').length > MAX_VALUE) break;
		shown.push(item);
	}
	const left = items.length - shown.length;
	return [
		{
			title: 'Requested',
			value: left === 0 ? shown.join(', ') : [...shown, `and ${left} more`].join(', ')
		}
	];
}

// Writing direction controls can show a text in another order than it was typed in.
const DIRECTION = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A typed line break could pass for another fact. */
export const oneLine = (value: string) => value.replace(DIRECTION, '').replace(/\s+/g, ' ').trim();

/** Ids and internal keys stay out: a message is read by people. */
export function messageFacts(model: EventModel): { title: string; value: string }[] {
	const facts = FACTS.flatMap(([key, title]) => {
		const value = model.data[key];
		if (value === null || value === undefined || value === '') return [];
		if (typeof value === 'object') return [];

		// Cut by character, as half an emoji could remain otherwise.
		const characters = Array.from(oneLine(String(value)));
		if (characters.length === 0) return [];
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

	const { requested } = model.data as { requested?: RequestedScope };
	return requested ? [...requestedFact(requested), ...facts] : facts;
}
