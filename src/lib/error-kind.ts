export type ErrorKind = 'not-found' | 'forbidden' | 'refused' | 'fault';

export function errorKind(status: number): ErrorKind {
	if (status === 404) return 'not-found';
	if (status === 403) return 'forbidden';
	if (status >= 400 && status < 500) return 'refused';
	return 'fault';
}
