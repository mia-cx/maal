const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 60_000;
/** Then it isn't the connection, and the error should be reported. */
const MOST_FAILURES = 3;

/** Any answer will do. Once the offline worker is there, the code comes from the device. */
const serverAnswers = async (): Promise<boolean> => {
	if (navigator.serviceWorker?.controller) return true;
	try {
		await fetch('/_app/version.json', { method: 'HEAD', cache: 'no-store' });
		return true;
	} catch {
		return false;
	}
};

/** `online` alone is not enough: it can come before the network works, or never. */
const onlineOr = (milliseconds: number): Promise<void> =>
	new Promise((resolve) => {
		const go = () => {
			clearTimeout(timer);
			window.removeEventListener('online', go);
			resolve();
		};
		const timer = setTimeout(go, milliseconds);
		window.addEventListener('online', go);
	});

/**
 * Makes what loads code that the first screen left for later, however long the connection is gone.
 * Chromium never fetches a module again after one failure, not until a reload. So this asks the
 * server first, and only then imports. Make it once and keep it: code that is here needs no server.
 */
export const importOnline = <Module>(load: () => Promise<Module>): (() => Promise<Module>) => {
	let loaded: Promise<Module> | null = null;
	return () =>
		(loaded ??= importOnceOnline(load).catch((error) => {
			loaded = null;
			throw error;
		}));
};

const importOnceOnline = async <Module>(load: () => Promise<Module>): Promise<Module> => {
	let wait = FIRST_WAIT_MS;
	let failures = 0;
	while (true) {
		if (await serverAnswers()) {
			try {
				return await load();
			} catch (error) {
				failures += 1;
				if (failures === MOST_FAILURES) throw error;
			}
		}
		await onlineOr(wait);
		wait = Math.min(wait * 2, LONGEST_WAIT_MS);
	}
};
