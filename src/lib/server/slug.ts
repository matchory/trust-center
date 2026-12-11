import { z } from 'zod';

/**
 * A slug as every editor accepts it: lower-case letters and digits in runs
 * joined by single hyphens. It is part of a URL and of an element id on the
 * portal (`#document-<slug>`), so nothing that needs escaping in either is
 * admitted. One schema, because a slug valid on one content type's form and
 * refused on another's is a rule nobody chose.
 *
 * Bounded, because a slug is also what names a record in the sentence a person
 * confirms an agent's request by, and in every list: 200 characters is far
 * past any slug a person would type and short enough to read.
 */
export const slugField = z
	.string()
	.trim()
	.max(200)
	.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
