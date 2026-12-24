<script lang="ts">
	import { reviewFreshness } from '#lib/answers/state.ts';
	import { reviewPart } from '#lib/answers/state-parts.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import OwnerField from './OwnerField.svelte';

	let {
		item,
		owners,
		formId,
		testId,
		ownerHint,
		locale,
		dirty,
		form
	}: {
		item: {
			ownerStaffId: string | null;
			reviewIntervalDays: number | null;
			reviewedAt: Date | null;
			updatedAt: Date;
		};
		owners: readonly { id: string; name: string }[];
		formId: string;
		testId: string;
		ownerHint: string | null;
		locale: string;
		dirty: boolean;
		form: { field?: string } | null;
	} = $props();

	const hintId = $props.id();

	const state = $derived(
		reviewPart(
			item.reviewIntervalDays === null
				? 'fresh'
				: reviewFreshness(item.reviewedAt, item.reviewIntervalDays, new Date()),
			item.reviewedAt,
			locale
		)
	);
</script>

<Panel title={m.admin_review_title()}>
	<div class="grid gap-4">
		<OwnerField
			{owners}
			value={item.ownerStaffId}
			{formId}
			testId="{testId}-owner"
			hint={ownerHint}
			refused={form?.field === 'ownerStaffId'}
		/>

		<Field
			label={m.admin_review_interval()}
			hint={m.admin_review_interval_hint()}
			error={form?.field === 'reviewIntervalDays' ? m.admin_error_review_interval() : null}
		>
			<Input
				data-testid="{testId}-review-interval"
				name="reviewIntervalDays"
				form={formId}
				type="number"
				inputmode="numeric"
				min="1"
				max="1095"
				value={item.reviewIntervalDays ?? ''}
				class="w-32"
			/>
		</Field>

		<div class="grid gap-3 text-sm">
			<p data-testid="{testId}-review-state" class="first-letter:uppercase">{state}</p>
			<ConfirmAction
				action="?/markReviewed"
				label={m.admin_mark_reviewed()}
				sentence={m.admin_mark_reviewed_confirm()}
				confirmLabel={m.admin_mark_reviewed_yes()}
				testId="{testId}-mark-reviewed"
				tone="neutral"
				disabled={dirty}
				describedBy={dirty ? hintId : undefined}
			>
				{#snippet fields()}
					<input type="hidden" name="expectedUpdatedAt" value={item.updatedAt.toISOString()} />
				{/snippet}
			</ConfirmAction>
			{#if dirty}
				<p id={hintId} class="text-ink-muted">{m.admin_review_save_first()}</p>
			{/if}
		</div>
	</div>
</Panel>
