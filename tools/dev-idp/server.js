import Provider from 'oidc-provider';

const ISSUER = process.env.ISSUER ?? 'http://localhost:5556';
// Comma-separated so the same client registration can serve both `pnpm dev`
// (port 5173) and the Playwright e2e preview server (port 4173).
const REDIRECT_URIS = (
	process.env.REDIRECT_URIS ?? 'http://localhost:5173/auth/sso/callback'
).split(',');

const USERS = {
	'admin@example.test': {
		sub: 'admin',
		email: 'admin@example.test',
		name: 'Ada Admin',
		groups: ['trust-center-admins']
	},
	'approver@example.test': {
		sub: 'approver',
		email: 'approver@example.test',
		name: 'Arno Approver',
		groups: ['trust-center-approvers']
	},
	'contributor@example.test': {
		sub: 'contributor',
		email: 'contributor@example.test',
		name: 'Cleo Contributor',
		groups: ['trust-center-contributors']
	},
	'nobody@example.test': {
		sub: 'nobody',
		email: 'nobody@example.test',
		name: 'Nora Nobody',
		groups: []
	}
};

const BY_SUB = Object.fromEntries(Object.values(USERS).map((u) => [u.sub, u]));

// One numbered identity per Playwright parallel slot: `admin0`, `approver3`, …
// Signing in revokes every other live session for that staff member (see
// revokeAllStaffSessions — a deliberate security property), so two workers
// signing in as the same fixture account revoke each other mid-test. The suite
// gives each slot its own identity rather than giving up its parallelism.
const SLOT_ACCOUNT = /^(admin|approver|contributor)(\d+)$/;

const SLOT_ROLES = {
	admin: { name: 'Ada Admin', group: 'trust-center-admins' },
	approver: { name: 'Arno Approver', group: 'trust-center-approvers' },
	contributor: { name: 'Cleo Contributor', group: 'trust-center-contributors' }
};

function slotAccount(sub) {
	const match = SLOT_ACCOUNT.exec(sub);
	if (!match) return undefined;
	const [, role, slot] = match;

	return {
		sub,
		email: `${sub}@example.test`,
		name: `${SLOT_ROLES[role].name} ${slot}`,
		groups: [SLOT_ROLES[role].group]
	};
}

const provider = new Provider(ISSUER, {
	clients: [
		{
			client_id: 'trust-center',
			client_secret: 'dev-secret',
			redirect_uris: REDIRECT_URIS,
			grant_types: ['authorization_code'],
			response_types: ['code']
		}
	],
	pkce: { required: () => true },
	scopes: ['openid', 'email', 'profile', 'groups'],
	claims: {
		openid: ['sub'],
		email: ['email'],
		// Groups ride on `profile` because the app requests only standard scopes
		// by default, as Entra ID requires; `groups` stays for anyone asking for it.
		// `preferred_username` too, which is where Entra ID and Okta release the
		// sign-in name SCIM matches against (OIDC_USERNAME_CLAIM).
		profile: ['name', 'groups', 'preferred_username'],
		groups: ['groups']
	},
	// With the default conformIdTokenClaims:true, the authorization-code flow
	// restricts the ID token to `sub` and serves email/groups from userinfo only.
	// completeLogin() reads claims straight off the ID token, so disable it.
	conformIdTokenClaims: false,
	features: {
		devInteractions: { enabled: true }
	},
	async findAccount(_ctx, id) {
		// The login screen invites "any login", so a fixture's email address is
		// accepted too: every fixture's email is `{sub}@example.test`. An unknown
		// name leaves the provider with no account, which it reports only as a
		// bare server_error page.
		const sub = id.endsWith('@example.test') ? id.slice(0, -'@example.test'.length) : id;
		const user = BY_SUB[sub] ?? slotAccount(sub);
		if (!user) return undefined;
		return {
			accountId: id,
			async claims() {
				return {
					sub: user.sub,
					email: user.email,
					preferred_username: user.email,
					name: user.name,
					groups: user.groups
				};
			}
		};
	}
});

// The built-in dev interaction screen accepts any password; the login name
// selects which fixture account is returned.
provider.listen(5556, () => {
	console.log(`dev-idp listening on ${ISSUER}`);
});
