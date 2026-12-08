/**
 * What a token may do: the two things the inbound API does (spec §3.4), plus
 * `scim:write` for the IdP's SCIM client. That one is a third capability rather
 * than a separate credential type because it needs everything a token already
 * has — one-time reveal, expiry, revocation, a rate limit, and an `api-token`
 * audit actor — and none of it is worth building twice. It does not widen the
 * other two: a SCIM token reads no activity and asserts no facts.
 *
 * Here rather than in `server/` because the admin mint form renders one
 * checkbox per capability, and a component may not import a server module.
 */
export const API_CAPABILITIES = ['activity:read', 'facts:write', 'scim:write'] as const;
export type ApiCapability = (typeof API_CAPABILITIES)[number];
