import type { PortalSectionKey } from './sections.ts';
import type { offeredTopics } from './update-kinds.ts';

/** What the portal's header and footer need beyond the branding (`portalShell`). */
export interface PortalShell {
	sections: PortalSectionKey[];
	topics: ReturnType<typeof offeredTopics>;
	hasGatedDocuments: boolean;
	mailOff: boolean;
}
