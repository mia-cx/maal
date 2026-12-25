import { linkedErrorsIntegration, type ErrorEvent } from '@sentry/browser';

/** The files Maal builds. Everything else, such as a browser extension, is not ours to report. */
const OWN_FILE = /(?:^|\/)(_app\/immutable\/[\w./-]+\.js|worker\.js)$/;

/**
 * Builds the only thing Sentry may get: which kind of error, where in our code, and in which
 * version. It copies the fields it names, so anything the SDK adds later stays out.
 *
 * Messages stay out too. A failed database query repeats the values it was given, and a parse error
 * repeats the text it read, so a message can hold a recipe, an allergy or an email address.
 */
export const cleanReport = (event: ErrorEvent): ErrorEvent | null => {
	const errors = event.exception?.values?.map(({ type, mechanism, stacktrace }) => ({
		type,
		mechanism: mechanism && { type: mechanism.type, handled: mechanism.handled },
		stacktrace: {
			frames: stacktrace?.frames?.flatMap(({ filename, function: name, lineno, colno }) => {
				const file = filename?.match(OWN_FILE)?.[1];
				return file
					? { filename: `app:///${file}`, function: name, lineno, colno, in_app: true }
					: [];
			})
		}
	}));
	if (!errors?.some(({ stacktrace }) => stacktrace.frames?.length)) return null;
	return {
		type: undefined,
		event_id: event.event_id,
		timestamp: event.timestamp,
		platform: event.platform,
		level: event.level,
		environment: event.environment,
		release: event.release,
		transaction: event.transaction,
		sdk: event.sdk,
		// Sentry fills an absent place with the city it finds for the sender's IP address.
		user: { geo: {} },
		exception: { values: errors }
	};
};

/** What the browser and the Worker share: errors only, and nothing about the person. */
export const reportOptions = {
	integrations: [linkedErrorsIntegration()],
	sendClientReports: false,
	dataCollection: { userInfo: false },
	beforeSend: cleanReport
};
