import type { DocumentTier, PortalSectionKey, PostureStatus } from '../content-types';

/* The home page's stand panel draws these, so they live outside `#lib/server`:
 * a component may not import a server module, not even for a type. The server
 * modules that build them import them from here. */

export interface PublicCertification {
	id: string;
	slug: string;
	framework: string;
	/** Null when the certification names no auditor; the panel then says nothing of one. */
	issuer: string | null;
	scope: string;
	scopeLocale: string;
	isScopeFallback: boolean;
	validFrom: Date | null;
	validUntil: Date | null;
	/** The current file of the linked certificate, if that document is public. */
	certificateFileId: string | null;
}

export interface PublicPostureStatement {
	id: string;
	slug: string;
	label: string;
	statement: string;
	status: PostureStatus;
	link:
		| { kind: 'document'; documentId: string; fileId: string | null; tier: DocumentTier }
		| { kind: 'section'; section: PortalSectionKey }
		| { kind: 'url'; url: string }
		| null;
	translationLocale: string;
	isTranslationFallback: boolean;
}
