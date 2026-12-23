import type { PortalSectionKey } from './sections.ts';
import type { offeredTopics } from './update-kinds.ts';

export interface PortalShell {
	sections: PortalSectionKey[];
	topics: ReturnType<typeof offeredTopics>;
	hasGatedDocuments: boolean;
	mailOff: boolean;
}
