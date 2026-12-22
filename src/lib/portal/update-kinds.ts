import { UPDATE_KINDS, type PortalSectionKey, type UpdateKind } from '#lib/content-types.ts';
import { m } from '#lib/paraglide/messages.js';

/**
 * A label per kind rather than one interpolated message: a kind is a database
 * value, and rendering it inside German copy would leave an English word in the
 * sentence. Shared, because three portal pages name kinds — a fifth kind should
 * not be a three-file edit.
 */
const LABELS: Record<UpdateKind, () => string> = {
	document: () => m.update_kind_document(),
	subprocessor: () => m.update_kind_subprocessor(),
	certification: () => m.update_kind_certification(),
	advisory: () => m.update_kind_advisory()
};

/** What subscribing to a kind gets you, on the two pages that offer the choice. */
const DESCRIPTIONS: Record<UpdateKind, () => string> = {
	document: () => m.portal_subscribe_kind_document(),
	subprocessor: () => m.portal_subscribe_kind_subprocessor(),
	certification: () => m.portal_subscribe_kind_certification(),
	advisory: () => m.portal_subscribe_kind_advisory()
};

/**
 * A kind as a subscription topic: plural, because one subscribes to documents,
 * not to "Document", which is the label one update carries.
 */
const TOPICS: Record<UpdateKind, () => string> = {
	document: () => m.portal_topic_document(),
	subprocessor: () => m.portal_topic_subprocessor(),
	certification: () => m.portal_topic_certification(),
	advisory: () => m.portal_topic_advisory()
};

/**
 * The topics worth offering: those whose subject the portal shows. A portal
 * with no documents, subprocessors, certifications or updates otherwise offered
 * all four, and a subscriber to any of them would hear about nothing. An
 * advisory has no section of its own and is announced on the updates page.
 */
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

/** Called at render time, so it resolves per request like `PORTAL_SECTIONS`. */
export function updateKindLabel(kind: UpdateKind): string {
	return LABELS[kind]();
}

export function updateKindDescription(kind: UpdateKind): string {
	return DESCRIPTIONS[kind]();
}
