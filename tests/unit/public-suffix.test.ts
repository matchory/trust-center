import { describe, expect, it } from 'vitest';
import { invalidFail } from '../../src/lib/server/admin/actions';
import { coversPublicSuffix } from '../../src/lib/server/access/public-suffix';
import { ruleFromForm, ruleSchema } from '../../src/lib/server/access/rules';

describe('coversPublicSuffix', () => {
	it.each([
		'*.co.uk',
		'*.github.io',
		'*.vercel.app',
		'*.xn--55qx5d.cn',
		'*.kawasaki.jp',
		' *.CO.UK '
	])('%s covers unrelated organizations', (pattern) =>
		expect(coversPublicSuffix(pattern)).toBe(true)
	);

	it.each([
		'*.acme.co.uk',
		'*.acme.github.io',
		'*.acme.example',
		'*.acme.local',
		'github.io',
		'co.uk'
	])('%s does not', (pattern) => expect(coversPublicSuffix(pattern)).toBe(false));
});

describe('the rule form', () => {
	const refusal = (pattern: string) => {
		const form = new FormData();
		form.set('pattern', pattern);
		form.set('action', 'review');
		const parsed = ruleSchema.safeParse(ruleFromForm(form));
		return parsed.success ? null : invalidFail(parsed.error, 'pattern').data;
	};

	it('says why a wildcard over a public suffix is refused', () => {
		expect(refusal('*.co.uk')).toEqual({ field: 'pattern', message: 'public-suffix' });
		expect(refusal('*.example')).toEqual({ field: 'pattern' });
		expect(refusal('*.acme.co.uk')).toBeNull();
	});
});
