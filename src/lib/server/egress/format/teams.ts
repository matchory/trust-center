import { escapeMarkdown } from './escape';
import type { EventModel } from '../model';

function factValue(value: unknown): string {
	if (value === null || value === undefined) return '—';
	if (Array.isArray(value)) return value.map((entry) => String(entry)).join(', ');
	if (typeof value === 'object') return JSON.stringify(value);
	return String(value);
}

/** Kept at 1.4: a newer card fails to render on some Teams clients. */
export function formatTeams(model: EventModel): { body: string; contentType: string } {
	const facts = Object.entries(model.data).map(([title, value]) => ({
		title: escapeMarkdown(title),
		value: escapeMarkdown(factValue(value))
	}));

	const card: Record<string, unknown> = {
		type: 'AdaptiveCard',
		$schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
		version: '1.4',
		body: [
			{ type: 'TextBlock', text: escapeMarkdown(model.summary), wrap: true, weight: 'Bolder' },
			{
				type: 'TextBlock',
				text: escapeMarkdown(model.action),
				wrap: true,
				isSubtle: true,
				spacing: 'None'
			},
			{ type: 'FactSet', facts }
		]
	};

	if (model.link !== null) {
		// Not escaped: escaping would break the URL, and it is built by us, never from input.
		card.actions = [{ type: 'Action.OpenUrl', title: 'Open in trust center', url: model.link }];
	}

	return {
		contentType: 'application/json',
		body: JSON.stringify({
			type: 'message',
			attachments: [
				{
					contentType: 'application/vnd.microsoft.card.adaptive',
					contentUrl: null,
					content: card
				}
			]
		})
	};
}
