import type { DocumentTier, PortalSectionKey, PostureStatus } from '../content-types';

export interface PublicCertification {
	id: string;
	slug: string;
	framework: string;
	issuer: string | null;
	scope: string;
	scopeLocale: string;
	isScopeFallback: boolean;
	validFrom: Date | null;
	validUntil: Date | null;
	certificateFileId: string | null;
	/** The certificate's language, when it is not the visitor's. */
	certificateFallbackLocale: string | null;
}

export interface PublicPostureStatement {
	id: string;
	slug: string;
	label: string;
	statement: string;
	status: PostureStatus;
	link:
		| {
				kind: 'document';
				documentId: string;
				fileId: string | null;
				fileFallbackLocale: string | null;
				tier: DocumentTier;
		  }
		| { kind: 'section'; section: PortalSectionKey }
		| { kind: 'url'; url: string }
		| null;
	translationLocale: string;
	isTranslationFallback: boolean;
}
