import { z } from 'zod';

/**
 * A slug as every editor accepts it: lower-case letters and digits in runs
 * joined by single hyphens. It is part of a URL and of an element id on the
 * portal (`#document-<slug>`), so nothing that needs escaping in either is
 * admitted. One schema, because a slug valid on one content type's form and
 * refused on another's is a rule nobody chose.
 */
export const slugField = z
	.string()
	.trim()
	.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
