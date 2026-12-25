import { Either, Schema } from 'effect';

import { LocalDecodeError } from '$lib/domain/contracts/errors.js';
import { UtcInstantSchema } from '$lib/domain/contracts/primitives.js';

export interface DecodedRows<A, Row> {
	readonly decoded: A[];
	/** The rows that did not match the schema, exactly as stored. */
	readonly damaged: Row[];
}

/** Decodes stored rows one by one, so a damaged row never hides the rest. */
export const decodeRows = <A, I, Row>(
	schema: Schema.Schema<A, I>,
	rows: readonly Row[]
): DecodedRows<A, Row> => {
	const decode = Schema.decodeUnknownEither(schema);
	const decoded: A[] = [];
	const damaged: Row[] = [];
	for (const row of rows) {
		const result = decode(row);
		if (Either.isRight(result)) decoded.push(result.right);
		else damaged.push(row);
	}
	return { decoded, damaged };
};

const isInstant = Schema.is(UtcInstantSchema);

/** True when a stored row, damaged or not, is known to be deleted. A damaged `deletedAt` is not proof. */
export const isDeletedRow = ({ deletedAt }: { readonly deletedAt?: unknown }): boolean =>
	isInstant(deletedAt);

/**
 * Runs a decoder on one stored record and returns null when the record is damaged. Sync skips such
 * a record and leaves it on the device, where a later app version may still read it.
 */
export const decodedOrNull = <A>(decode: () => A): A | null => {
	try {
		return decode();
	} catch (error) {
		if (error instanceof LocalDecodeError) return null;
		throw error;
	}
};
