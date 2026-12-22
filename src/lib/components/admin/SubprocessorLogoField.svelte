<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { Globe, RotateCcw, Trash2 } from '@lucide/svelte';
	import { domainFromInput } from '#lib/domain.ts';
	import { VENDOR_LOGO_CONTENT_TYPES, VENDOR_LOGO_MAX_BYTES } from '#lib/content-types.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import VendorLogo from '#lib/components/VendorLogo.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * A subprocessor's website and logo (spec "Subprocessor logos"). The logo
	 * is looked for on the website this server asks, never the browser: the
	 * domain goes to the console's lookup, and what comes back is only shown
	 * here, marked unsaved, until the editor's save stores it through
	 * `subprocessors.set_logo`. A file the person chooses goes the same way.
	 *
	 * Every change is staged in the form: the file input carries the bytes,
	 * `logoSource` says where they came from, and `logoChange` is the string the
	 * save bar sees change (it does not read files). Removing is staged too, so
	 * discard brings the logo back and nothing is lost to a stray click.
	 *
	 * Entering a domain looks the logo up at once, unless a person chose the
	 * current logo: an uploaded logo outranks a fetched one, so only the button
	 * replaces it.
	 */
	let {
		formId,
		vendorName,
		domain,
		logo,
		lookupAction,
		form = null
	}: {
		formId: string;
		/** For the monogram when there is no logo. */
		vendorName: string;
		domain: string | null;
		logo: { url: string; source: 'uploaded' | 'fetched' } | null;
		/** The console's lookup endpoint, localized. */
		lookupAction: string;
		form?: { field?: string; message?: string } | null;
	} = $props();

	const id = $props.id();
	const LOGO_SIZE = `${VENDOR_LOGO_MAX_BYTES / 1024} KB`;
	const domainId = `${id}-domain`;
	const fileId = `${id}-file`;
	const statusId = `${id}-status`;

	type Staged =
		| { kind: 'file'; url: string; source: 'uploaded' | 'fetched'; from: string | null }
		| { kind: 'remove' }
		| null;

	let staged = $state<Staged>(null);
	let lookup = $state<
		'idle' | 'busy' | 'not-found' | 'domain' | 'rate-limited' | 'failed' | 'file-refused'
	>('idle');
	let looked = $state<string | null>(null);
	let interactive = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);
	let sourceInput = $state<HTMLInputElement | null>(null);
	let changeInput = $state<HTMLInputElement | null>(null);

	onMount(() => (interactive = true));

	function release() {
		if (staged?.kind === 'file') URL.revokeObjectURL(staged.url);
	}
	onDestroy(release);

	// A save that stored the logo (or removed it) changes what the page holds:
	// what was staged is what is stored now, so it is let go.
	$effect(() => {
		void logo?.url;
		untrack(() => {
			release();
			staged = null;
			lookup = 'idle';
		});
	});

	/** Tells the save bar, which listens on the document, that the logo changed. */
	function mark(value: string, source: 'uploaded' | 'fetched' = 'uploaded') {
		if (sourceInput) sourceInput.value = source;
		if (changeInput) {
			changeInput.value = value;
			changeInput.dispatchEvent(new Event('input', { bubbles: true }));
		}
	}

	// What the two inputs held before anything was staged, which is what an undo
	// goes back to. Not empty: after a save they hold that save's change, and the
	// save bar takes that as saved.
	let held = { change: '', source: 'uploaded' as 'uploaded' | 'fetched' };
	function hold() {
		if (staged) return;
		held = {
			change: changeInput?.value ?? '',
			source: sourceInput?.value === 'fetched' ? 'fetched' : 'uploaded'
		};
	}

	function stage(file: File, source: 'uploaded' | 'fetched', from: string | null) {
		hold();
		release();
		staged = { kind: 'file', url: URL.createObjectURL(file), source, from };
		mark(`${source}:${from ?? file.name}:${file.size}`, source);
	}

	function clearFile() {
		if (fileInput) fileInput.value = '';
	}

	const acceptable = (file: File) =>
		(VENDOR_LOGO_CONTENT_TYPES as readonly string[])
			.concat('image/vnd.microsoft.icon')
			.includes(file.type) && file.size <= VENDOR_LOGO_MAX_BYTES;

	function picked(input: HTMLInputElement) {
		const file = input.files?.[0];
		if (!file) return;
		forgetLookup();
		if (!acceptable(file)) {
			input.value = '';
			lookup = 'file-refused';
			return;
		}
		lookup = 'idle';
		stage(file, 'uploaded', null);
	}

	/**
	 * A lookup still out no longer has a say: a choice made while it ran is the
	 * person's, and its answer would replace the file they picked.
	 */
	const forgetLookup = () => (looked = null);

	async function fetchLogo(value: string) {
		looked = value;
		lookup = 'busy';
		let response: Response;
		try {
			response = await fetch(lookupAction, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ domain: value })
			});
		} catch {
			if (looked === value) lookup = 'failed';
			return;
		}
		// The person may have typed another domain meanwhile, whose lookup
		// decides, or chosen a file or removed the logo (`forgetLookup`).
		if (looked !== value) return;
		if (!response.ok) {
			lookup =
				response.status === 400
					? 'domain'
					: response.status === 404
						? 'not-found'
						: response.status === 429
							? 'rate-limited'
							: 'failed';
			return;
		}
		const blob = await response.blob();
		if (looked !== value) return;
		const file = new File([blob], `${value}-logo`, { type: blob.type });
		const transfer = new DataTransfer();
		transfer.items.add(file);
		if (fileInput) fileInput.files = transfer.files;
		lookup = 'idle';
		stage(file, 'fetched', value);
	}

	/** The domain field, which `Input` renders and does not hand out. */
	const domainField = () => document.getElementById(domainId) as HTMLInputElement | null;

	/** The domain as the field holds it, tidied of what a pasted address adds. */
	function settle() {
		const domainInput = domainField();
		if (!domainInput) return;
		const value = domainFromInput(domainInput.value);
		domainInput.value = value;
		const uploaded =
			(staged?.kind === 'file' && staged.source === 'uploaded') ||
			(!staged && logo?.source === 'uploaded');
		if (value && value !== looked && !uploaded) void fetchLogo(value);
	}

	function remove(event: MouseEvent) {
		// Without JavaScript the button submits the save with the removal; with
		// it, the removal waits for the save like every other change.
		event.preventDefault();
		forgetLookup();
		hold();
		release();
		clearFile();
		staged = { kind: 'remove' };
		lookup = 'idle';
		mark('remove');
	}

	function undo() {
		forgetLookup();
		release();
		clearFile();
		staged = null;
		mark(held.change, held.source);
	}

	const shown = $derived(
		staged?.kind === 'file' ? staged.url : staged?.kind === 'remove' ? null : (logo?.url ?? null)
	);

	const status = $derived.by(() => {
		if (lookup === 'busy') return m.admin_subprocessor_logo_looking({ domain: looked ?? '' });
		if (lookup === 'not-found')
			return m.admin_subprocessor_logo_not_found({ domain: looked ?? '' });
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
	const problem = $derived(
		['not-found', 'domain', 'rate-limited', 'failed', 'file-refused'].includes(lookup)
	);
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
		{#if interactive}
			<Button
				type="button"
				variant="secondary"
				data-testid="subprocessor-logo-lookup"
				disabled={lookup === 'busy'}
				onclick={() => {
					const domainInput = domainField();
					if (!domainInput) return;
					domainInput.value = domainFromInput(domainInput.value);
					if (domainInput.value) void fetchLogo(domainInput.value);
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
			<!-- `min-w-48`: on a phone the target wraps under the tile rather than
			     squeezing beside it until its label is cut off. -->
			<FileDropzone>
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
							accept={[...VENDOR_LOGO_CONTENT_TYPES, 'image/vnd.microsoft.icon'].join(',')}
							aria-describedby={[describedBy, statusId].filter(Boolean).join(' ')}
							onchange={(event) => picked(event.currentTarget)}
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

<input type="hidden" bind:this={sourceInput} name="logoSource" form={formId} value="uploaded" />
<input type="hidden" bind:this={changeInput} name="logoChange" form={formId} value="" />
