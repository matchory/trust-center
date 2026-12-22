import type { UpdateKind } from '#lib/content-types.ts';
import { m } from '#lib/paraglide/messages.js';

const LABELS: Record<UpdateKind, () => string> = {
	document: () => m.update_kind_document(),
	subprocessor: () => m.update_kind_subprocessor(),
	certification: () => m.update_kind_certification(),
	advisory: () => m.update_kind_advisory()
};

const DESCRIPTIONS: Record<UpdateKind, () => string> = {
	document: () => m.portal_subscribe_kind_document(),
	subprocessor: () => m.portal_subscribe_kind_subprocessor(),
	certification: () => m.portal_subscribe_kind_certification(),
	advisory: () => m.portal_subscribe_kind_advisory()
};

export function updateKindLabel(kind: UpdateKind): string {
	return LABELS[kind]();
}

export function updateKindDescription(kind: UpdateKind): string {
	return DESCRIPTIONS[kind]();
}
