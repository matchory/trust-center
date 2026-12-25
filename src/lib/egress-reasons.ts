// No imports: the egress job loads this, and a message catalog would slow its cold start. The
// reasons are permanent: stored rows and audit events are matched against them.
export const OPERATOR_DISABLE_REASON = 'disabled by an operator';

export const GONE_DISABLE_REASON = 'the receiver answered 410 Gone';

export function staleDisableReason(hours: number): string {
	return `no delivery succeeded in ${hours} hours`;
}

export const STALE_DISABLE_REASON = /^no delivery succeeded in (\d+) hours$/;
