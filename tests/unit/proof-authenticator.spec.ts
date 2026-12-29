import { expect, test } from 'vitest';

import { totpCode } from '../../scripts/lib/proof-authenticator.ts';

test('shows the codes that RFC 6238 lists for its example secret', () => {
	// Appendix B, SHA-1, cut from eight digits to six. The secret is "12345678901234567890".
	const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
	const codeAt = (seconds: number) => totpCode(secret, Math.floor(seconds / 30));

	expect(codeAt(59)).toBe('287082');
	expect(codeAt(1_111_111_109)).toBe('081804');
	expect(codeAt(20_000_000_000)).toBe('353130');
});
