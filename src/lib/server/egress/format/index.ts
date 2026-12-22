import { formatGeneric } from './generic';
import { formatTeams } from './teams';
import type { EgressFormat } from '../../db/schema';
import type { EventModel } from '../model';

export { escapeMarkdown } from './escape';

export type Formatter = (model: EventModel) => { body: string; contentType: string };

interface FormatSpec {
	render: Formatter;
	signed: boolean;
}

const FORMATTERS: Record<EgressFormat, FormatSpec> = {
	generic: { render: formatGeneric, signed: true },
	teams: { render: formatTeams, signed: false }
};

export function formatEvent(
	format: EgressFormat,
	model: EventModel
): { body: string; contentType: string } {
	return FORMATTERS[format].render(model);
}

export function requiresSigning(format: EgressFormat): boolean {
	return FORMATTERS[format].signed;
}
