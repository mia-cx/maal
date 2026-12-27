import { browserDatabaseEnvironment, getMaalDatabaseName } from './database-name.js';

const answerTo = <Value>(request: IDBRequest<Value>): Promise<Value> =>
	new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});

/**
 * Whether the active profile is signed in here. For public pages, so it reads the two records itself:
 * Dexie and the schemas take a small computer longer to start than the rest of the homepage. It never
 * makes a database, and rejects without one.
 */
export const isSignedInOnThisDevice = async (): Promise<boolean> => {
	const opening = indexedDB.open(getMaalDatabaseName(browserDatabaseEnvironment()));
	// Without a version, only a database that doesn't exist yet asks for this. Aborting leaves none.
	opening.onupgradeneeded = () => opening.transaction?.abort();
	const database = await answerTo(opening);
	try {
		const records = database.transaction(['uiState', 'profiles']);
		const active = await answerTo(records.objectStore('uiState').get('activeProfileId'));
		if (typeof active?.value !== 'string') return false;
		const profile = await answerTo(records.objectStore('profiles').get(active.value));
		return profile?.authState === 'authenticated';
	} finally {
		database.close();
	}
};
