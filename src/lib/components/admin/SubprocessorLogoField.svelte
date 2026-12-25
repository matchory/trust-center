<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import Globe from '@lucide/svelte/icons/globe';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { kept } from '#lib/admin/kept.svelte.ts';
	import { domainFromInput } from '#lib/domain.ts';
	import { VENDOR_LOGO_CONTENT_TYPES, VENDOR_LOGO_MAX_BYTES } from '#lib/content-types.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import VendorLogo from '#lib/components/VendorLogo.svelte';
	import { hydration } from '#lib/hydration.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	/** The save bar does not read files: `logoChange` tells it, and the server, of a staged logo. */
	let {
		formId,
		vendorName,
		domain,
		logo,
		lookupAction,
		form = null
	}: {
		formId: string;
		vendorName: string;
		domain: string | null;
		logo: { url: string; source: 'uploaded' | 'fetched' } | null;
		lookupAction: string;
		form?: { field?: string; message?: string } | null;
	} = $props();

	const id = $props.id();
	const LOGO_SIZE = `${VENDOR_LOGO_MAX_BYTES / 1024} KB`;
	const ACCEPTED: readonly string[] = [...VENDOR_LOGO_CONTENT_TYPES, 'image/vnd.microsoft.icon'];
	const domainId = `${id}-domain`;
	const fileId = `${id}-file`;
	const statusId = `${id}-status`;

	type Source = 'uploaded' | 'fetched';
	type Staged =
		| { kind: 'file'; url: string; source: Source; from: string | null; mark: string }
		| { kind: 'remove'; mark: 'remove' }
		| null;

	const choice = kept<{ logo: typeof logo; staged: Staged }>(() => ({ logo, staged: null }));
	const staged = $derived(choice.current.staged);
	let lookup = $state<
		'idle' | 'busy' | 'not-found' | 'domain' | 'rate-limited' | 'failed' | 'file-refused'
	>('idle');
	let looked = $state<string | null>(null);
	let domainInput: HTMLInputElement;
	let fileInput: HTMLInputElement;
	let changeInput: HTMLInputElement;
	let dropzone: FileDropzone;

	// The first effect, so that a file chosen before hydration is not cleared by the next.
	onMount(() => {
		if (fileInput.files?.length) picked();
	});

	$effect(() => {
		if (staged?.kind !== 'file') {
			// Also after a save, or the next one would send the file again.
			fileInput.value = '';
			dropzone.refresh();
			return;
		}
		const { url } = staged;
		return () => URL.revokeObjectURL(url);
	});

	// A refusal or an empty search does not outlive a reload; a search still running does.
	let drawn = false;
	$effect(() => {
		void logo;
		if (drawn && untrack(() => lookup) !== 'busy') lookup = 'idle';
		drawn = true;
	});

	function forgetLookup() {
		looked = null;
		lookup = 'idle';
	}

	async function choose(next: Staged) {
		choice.current = { logo, staged: next };
		await tick();
		changeInput.dispatchEvent(new Event('input', { bubbles: true }));
	}

	const stage = (file: File, source: Source, from: string | null) =>
		choose({
			kind: 'file',
			url: URL.createObjectURL(file),
			source,
			from,
			mark: `${source}:${from ?? file.name}:${file.size}`
		});

	function picked() {
		forgetLookup();
		const file = fileInput.files?.[0];
		if (file && ACCEPTED.includes(file.type) && file.size <= VENDOR_LOGO_MAX_BYTES) {
			void stage(file, 'uploaded', null);
			return;
		}
		if (file) lookup = 'file-refused';
		fileInput.value = '';
		if (staged?.kind === 'file') void choose(null);
	}

	const LOOKUP_REFUSED: Record<number, typeof lookup> = {
		400: 'domain',
		404: 'not-found',
		429: 'rate-limited'
	};

	/** Another site's logo must not stay staged when this one has none. */
	function forgetFetched(value: string) {
		if (staged?.kind === 'file' && staged.from && staged.from !== value) void choose(null);
	}

	async function lookUp(value: string) {
		forgetFetched(value);
		looked = value;
		lookup = 'busy';
		const response = await fetch(lookupAction, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ domain: value })
		}).catch(() => null);
		const blob = response?.ok ? await response.blob().catch(() => null) : null;
		// Superseded by another domain, a chosen file or a removal, or the editor is gone.
		if (looked !== value || !fileInput) return;
		if (!blob) {
			lookup = LOOKUP_REFUSED[response?.status ?? 0] ?? 'failed';
			return;
		}
		const file = new File([blob], `${value}-logo`, { type: blob.type });
		const transfer = new DataTransfer();
		transfer.items.add(file);
		fileInput.files = transfer.files;
		dropzone.refresh();
		lookup = 'idle';
		void stage(file, 'fetched', value);
	}

	function typedDomain(): string {
		const domain = domainFromInput(domainInput.value);
		if (domain !== domainInput.value) {
			domainInput.value = domain;
			domainInput.dispatchEvent(new Event('input', { bubbles: true }));
		}
		return domain;
	}

	function settle() {
		const value = typedDomain();
		if (!value) {
			forgetFetched(value);
			forgetLookup();
			return;
		}
		const source = staged ? staged.kind === 'file' && staged.source : logo?.source;
		if (value !== looked && source !== 'uploaded') void lookUp(value);
	}

	function remove(event: MouseEvent) {
		// Without JavaScript the button submits the removal itself.
		event.preventDefault();
		forgetLookup();
		void choose({ kind: 'remove', mark: 'remove' });
	}

	function undo() {
		forgetLookup();
		void choose(null);
	}

	const shown = $derived(
		staged?.kind === 'file' ? staged.url : staged?.kind === 'remove' ? null : (logo?.url ?? null)
	);

	const status = $derived.by(() => {
		if (lookup === 'busy') return m.admin_subprocessor_logo_looking({ domain: looked ?? '' });
		if (lookup === 'not-found') {
			const none = m.admin_subprocessor_logo_not_found({ domain: looked ?? '' });
			return shown ? `${none} ${m.admin_subprocessor_logo_kept()}` : none;
		}
		if (lookup === 'domain') return m.admin_subprocessor_domain_invalid();
		if (lookup === 'rate-limited') return m.admin_subprocessor_logo_rate_limited();
		if (lookup === 'failed') return m.admin_subprocessor_logo_failed({ domain: looked ?? '' });
		if (lookup === 'file-refused') return m.admin_subprocessor_logo_refused({ size: LOGO_SIZE });
		if (staged?.kind === 'file') {
			return staged.from
				? m.admin_subprocessor_logo_staged_fetched({ domain: staged.from })
				: m.admin_subprocessor_logo_staged_uploaded();
		}
		if (staged?.kind === 'remove') return m.admin_subprocessor_logo_staged_removed();
		if (!logo) return m.admin_subprocessor_no_logo();
		return logo.source === 'fetched'
			? m.admin_subprocessor_logo_from_website()
			: m.admin_subprocessor_logo_uploaded();
	});
	const problem = $derived(lookup !== 'idle' && lookup !== 'busy');
</script>

<Field
	label={m.admin_subprocessor_domain()}
	for={domainId}
	hint={m.admin_subprocessor_domain_hint()}
	error={form?.field === 'domain' ? m.admin_subprocessor_domain_invalid() : null}
>
	<div class="flex flex-wrap items-center gap-2">
		<Input
			id={domainId}
			{@attach (node) => {
				domainInput = node;
			}}
			name="domain"
			form={formId}
			value={domain ?? ''}
			placeholder="acme.example"
			autocomplete="off"
			spellcheck={false}
			data-testid="subprocessor-domain"
			class="min-w-48 flex-1"
			invalid={form?.field === 'domain'}
			onchange={settle}
		/>
		{#if hydration.done}
			<Button
				type="button"
				variant="secondary"
				data-testid="subprocessor-logo-lookup"
				disabled={lookup === 'busy'}
				onclick={() => {
					const value = typedDomain();
					if (value) void lookUp(value);
				}}
			>
				<Globe size={16} aria-hidden="true" />
				{m.admin_subprocessor_logo_lookup()}
			</Button>
		{/if}
	</div>
</Field>

<Field
	label={m.admin_logo()}
	for={fileId}
	error={form?.field === 'logo' ? m.admin_subprocessor_logo_refused({ size: LOGO_SIZE }) : null}
>
	<div class="flex flex-wrap items-stretch gap-3">
		<div class="grid w-40 shrink-0 content-start gap-2">
			<div
				data-testid="subprocessor-logo-preview"
				data-pending={staged ? 'true' : undefined}
				class="flex h-24 items-center justify-center rounded-md border {staged
					? 'border-dashed border-accent'
					: 'border-line'} bg-panel-muted"
			>
				<VendorLogo url={shown} name={vendorName} class="size-16! text-lg!" />
			</div>
			<p
				id={statusId}
				role="status"
				data-testid="subprocessor-logo-status"
				class="text-sm {problem ? 'text-danger' : 'text-ink-muted'}"
			>
				{status}
			</p>
		</div>

		<div class="grid min-w-48 flex-1 content-start gap-2">
			<FileDropzone bind:this={dropzone}>
				<span>{m.admin_subprocessor_logo_upload()}</span>
				<FieldControl>
					{#snippet children(describedBy)}
						<input
							id={fileId}
							bind:this={fileInput}
							type="file"
							name="logo"
							form={formId}
							data-testid="subprocessor-logo-file"
							accept={ACCEPTED.join(',')}
							aria-describedby={[describedBy, statusId].filter(Boolean).join(' ')}
							onchange={picked}
							class="w-full min-w-0"
						/>
					{/snippet}
				</FieldControl>
			</FileDropzone>
			<span class="text-sm text-ink-muted">
				{m.admin_subprocessor_logo_types({ size: LOGO_SIZE })}
			</span>

			<div class="flex flex-wrap gap-2">
				{#if staged}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						data-testid="subprocessor-logo-undo"
						onclick={undo}
					>
						<RotateCcw size={14} aria-hidden="true" />
						{m.admin_subprocessor_logo_undo()}
					</Button>
				{:else if logo}
					<Button
						type="submit"
						variant="danger"
						size="sm"
						form={formId}
						name="logoChange"
						value="remove"
						data-testid="subprocessor-logo-remove"
						onclick={remove}
					>
						<Trash2 size={14} aria-hidden="true" />
						{m.admin_subprocessor_logo_remove()}
					</Button>
				{/if}
			</div>
		</div>
	</div>
</Field>

<input
	type="hidden"
	bind:this={changeInput}
	name="logoChange"
	form={formId}
	value={staged?.mark ?? ''}
/>
