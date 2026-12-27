/**
 * `maal-v1` databases belong to pre-launch staging builds, whose version numbers are higher than
 * this one's. The app never opens or deletes them.
 */
export const getMaalDatabaseName = (environment: string): string => {
	const normalized = environment.trim();
	if (normalized.length === 0 || normalized.includes(':')) {
		throw new TypeError('The database environment must be a non-empty name without a colon.');
	}
	return `maal-v2:${normalized}`;
};

export const browserDatabaseEnvironment = (): string => {
	const configured = import.meta.env.VITE_MAAL_DATABASE_ENVIRONMENT?.trim();
	return configured || import.meta.env.MODE;
};
