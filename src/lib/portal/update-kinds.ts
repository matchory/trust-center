import { UPDATE_KINDS, type PortalSectionKey, type UpdateKind } from '#lib/content-types.ts';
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

const TOPICS: Record<UpdateKind, () => string> = {
	document: () => m.portal_topic_document(),
	subprocessor: () => m.portal_topic_subprocessor(),
	certification: () => m.portal_topic_certification(),
	advisory: () => m.portal_topic_advisory()
};

export function offeredTopics(
	sections: readonly PortalSectionKey[],
	hasCertification: boolean
): UpdateKind[] {
	const shown: Record<UpdateKind, boolean> = {
		document: sections.includes('documents'),
		subprocessor: sections.includes('subprocessors'),
		certification: hasCertification,
		advisory: sections.includes('updates')
	};
	return UPDATE_KINDS.filter((kind) => shown[kind]);
}

export function updateKindTopic(kind: UpdateKind): string {
	return TOPICS[kind]();
}

export function updateKindLabel(kind: UpdateKind): string {
	return LABELS[kind]();
}

export function updateKindDescription(kind: UpdateKind): string {
	return DESCRIPTIONS[kind]();
}
