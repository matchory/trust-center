import Provider from 'oidc-provider';

const ISSUER = process.env.ISSUER ?? 'http://localhost:5556';
// Any port: each e2e run listens on free ones. A development provider only, never a pattern to copy.
const LOCAL_CALLBACK = /^http:\/\/localhost:\d+\/auth\/sso\/callback$/;
const APP_CALLBACK = process.env.APP_ORIGIN && `${process.env.APP_ORIGIN}/auth/sso/callback`;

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

// One identity per Playwright slot: signing in revokes that person's other sessions, so workers
// sharing an account would sign each other out.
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
			redirect_uris: ['http://localhost:5173/auth/sso/callback'],
			grant_types: ['authorization_code'],
			response_types: ['code']
		}
	],
	pkce: { required: () => true },
	scopes: ['openid', 'email', 'profile', 'groups'],
	claims: {
		openid: ['sub'],
		email: ['email'],
		// On `profile` because the app requests only standard scopes, as Entra ID requires.
		profile: ['name', 'groups', 'preferred_username'],
		groups: ['groups']
	},
	// Without this the ID token carries only `sub`, and the app reads its claims from the ID token.
	conformIdTokenClaims: false,
	features: {
		devInteractions: { enabled: true }
	},
	async findAccount(_ctx, id) {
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

provider.Client.prototype.redirectUriAllowed = (uri) =>
	LOCAL_CALLBACK.test(uri) || uri === APP_CALLBACK;

// Behind a TLS proxy the provider must read the forwarded scheme, or its cookies are refused.
provider.proxy = ISSUER.startsWith('https://');

provider.listen(5556, () => {
	console.log(`dev-idp listening on ${ISSUER}`);
});
