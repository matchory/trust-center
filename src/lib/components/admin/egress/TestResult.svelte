<script lang="ts">
	import { testSendFailure } from '#lib/admin/failure-reasons.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { DeliveryErrorReason } from '#lib/server/db/schema/egress.ts';

	let { result }: { result: { statusCode: number | null; reason: DeliveryErrorReason | null } } =
		$props();
</script>

<Badge tone={result.reason === null ? 'ok' : 'danger'} data-testid="endpoint-test-result">
	{result.reason === null
		? m.admin_integrations_test_ok({ status: result.statusCode ?? 0 })
		: testSendFailure(result.reason, result.statusCode)}
</Badge>
