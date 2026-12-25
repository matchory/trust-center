<script lang="ts">
	import { notificationTopicLabel } from '#lib/admin/words.ts';
	import EndpointFormError from '#lib/components/admin/egress/EndpointFormError.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { TOPIC_KEYS } from '#lib/notification-topics.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		name,
		channel,
		topics,
		field
	}: {
		name: string;
		channel: string;
		topics: readonly string[];
		field: string | null | undefined;
	} = $props();

	const ERRORS: Record<string, () => string> = {
		name: m.admin_integrations_error_name,
		channel: m.admin_channels_error_channel,
		credentials: m.admin_channels_error_credentials,
		topics: m.admin_channels_error_topics,
		restored: m.admin_integrations_error_restored
	};
</script>

<Field label={m.admin_integrations_name()}>
	<Input data-testid="channel-name" name="name" value={name} required />
</Field>

<Field label={m.admin_channels_link()} hint={m.admin_channels_link_hint()}>
	<Input data-testid="channel-link" name="channel" value={channel} required />
</Field>

<fieldset class="grid gap-2">
	<legend class="mb-2 text-sm font-medium">{m.admin_channels_topics()}</legend>
	{#each TOPIC_KEYS as topic (topic)}
		<label class="flex items-start gap-2 text-sm">
			<input
				type="checkbox"
				name="topics"
				value={topic}
				defaultChecked={topics.includes(topic)}
				data-testid="channel-topic-{topic}"
				class="mt-0.5 shrink-0"
			/>
			{notificationTopicLabel(topic)}
		</label>
	{/each}
</fieldset>

<EndpointFormError {field} messages={ERRORS} testId="channel-error" />
