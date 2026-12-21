import type { GoogleFamily } from './google-fonts';

/**
 * The fifty most used Google Fonts families the picker can offer (by the
 * metadata's popularity rank; open-source, with an upright 400, not primarily
 * Chinese, Japanese or Korean, and not listed past the download limit: the
 * filter `familiesFrom` applies), as Google listed them on 2026-12-21. What
 * the picker offers when this server cannot have the live list. Regenerate
 * from `https://fonts.google.com/metadata/fonts` with that filter.
 */
export const FALLBACK_FAMILIES: GoogleFamily[] = [
	{
		family: 'Roboto',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Inter',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Open Sans',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Montserrat',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Poppins',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'Lato', category: 'Sans Serif', weights: [300, 400, 700], italics: [400, 700] },
	{ family: 'Arimo', category: 'Sans Serif', weights: [400, 500, 600, 700], italics: [400, 700] },
	{
		family: 'Roboto Condensed',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Roboto Mono',
		category: 'Monospace',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'Oswald', category: 'Sans Serif', weights: [300, 400, 500, 600, 700], italics: [] },
	{
		family: 'Noto Sans',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'DM Sans',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Playfair Display',
		category: 'Serif',
		weights: [400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Nunito',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Raleway',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Nunito Sans',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'Manrope', category: 'Sans Serif', weights: [300, 400, 500, 600, 700], italics: [] },
	{ family: 'Outfit', category: 'Sans Serif', weights: [300, 400, 500, 600, 700], italics: [] },
	{ family: 'Roboto Slab', category: 'Serif', weights: [300, 400, 500, 600, 700], italics: [] },
	{
		family: 'Plus Jakarta Sans',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Rubik',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Figtree',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'Bebas Neue', category: 'Sans Serif', weights: [400], italics: [] },
	{
		family: 'Kanit',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Archivo',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'Lora', category: 'Serif', weights: [400, 500, 600, 700], italics: [400, 700] },
	{
		family: 'JetBrains Mono',
		category: 'Monospace',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Work Sans',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'Ubuntu', category: 'Sans Serif', weights: [300, 400, 500, 700], italics: [400, 700] },
	{ family: 'Archivo Black', category: 'Sans Serif', weights: [400], italics: [] },
	{
		family: 'Prompt',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Barlow',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Saira',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'IBM Plex Sans',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Jost',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'Black Ops One', category: 'Display', weights: [400], italics: [] },
	{
		family: 'Cormorant Garamond',
		category: 'Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'Share Tech', category: 'Sans Serif', weights: [400], italics: [] },
	{
		family: 'Mulish',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'PT Sans', category: 'Sans Serif', weights: [400, 700], italics: [400, 700] },
	{
		family: 'Smooch Sans',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: []
	},
	{
		family: 'Source Sans 3',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{
		family: 'Space Grotesk',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: []
	},
	{ family: 'Quicksand', category: 'Sans Serif', weights: [300, 400, 500, 600, 700], italics: [] },
	{
		family: 'Barlow Condensed',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: [400, 700]
	},
	{ family: 'Fjalla One', category: 'Sans Serif', weights: [400], italics: [] },
	{
		family: 'Bricolage Grotesque',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: []
	},
	{ family: 'Anton', category: 'Sans Serif', weights: [400], italics: [] },
	{
		family: 'Google Sans Flex',
		category: 'Sans Serif',
		weights: [300, 400, 500, 600, 700],
		italics: []
	},
	{ family: 'PT Serif', category: 'Serif', weights: [400, 700], italics: [400, 700] }
];
