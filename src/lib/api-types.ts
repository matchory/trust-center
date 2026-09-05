/**
 * What a token may do. Two, and deliberately not more: these are the two things
 * the inbound API does (spec §3.4). Here rather than in `server/` because the
 * admin mint form renders one checkbox per capability, and a component may not
 * import a server module.
 */
export const API_CAPABILITIES = ['activity:read', 'facts:write'] as const;
export type ApiCapability = (typeof API_CAPABILITIES)[number];
