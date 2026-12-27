import { vi } from 'vitest';

/** Test files run side by side in one browser. Each gets its own database, so none deletes another's. */
vi.stubEnv('VITE_MAAL_DATABASE_ENVIRONMENT', `test-${crypto.randomUUID()}`);
