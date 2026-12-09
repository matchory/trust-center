<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * Shown wherever the portal would promise a link by email, on a deployment
	 * with no `SMTP_URL`. Mail is then queued and never sent, so "a link is on
	 * its way" would be untrue; this says so, and offers the operator's contact
	 * address when there is one.
	 */
	let { contactEmail }: { contactEmail: string | null } = $props();

	const MARK = '\u0001';
	let contact = $derived(
		m.portal_mail_off_contact({ email: MARK }).split(MARK) as [string, string]
	);
</script>

<p data-testid="mail-off" role="note" class="max-w-[62ch] p-small text-ink-muted">
	{m.portal_mail_off()}
	{#if contactEmail}
		{contact[0]}<a href="mailto:{contactEmail}" class="p-link">{contactEmail}</a>{contact[1]}
	{/if}
</p>
