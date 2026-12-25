import type { MaalDatabase } from '$lib/client/local/database.js';
import * as m from '$lib/paraglide/messages.js';

import { exportPortableArchive } from './archive.js';

const safeFilePart = (value: string): string =>
	value
		.normalize('NFKD')
		.replace(/[^a-zA-Z0-9_-]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.toLocaleLowerCase('en-US') || 'profile';

export const portableArchiveFileName = (displayName: string, createdAt = new Date()): string =>
	`maal-${safeFilePart(displayName)}-${createdAt.toISOString().slice(0, 10)}.zip`;

export const downloadBlob = (blob: Blob, fileName: string): void => {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = fileName;
	anchor.hidden = true;
	document.body.appendChild(anchor);
	anchor.click();
	anchor.remove();
	setTimeout(() => URL.revokeObjectURL(url), 0);
};

/** Saves the profile's archive. Returns how many damaged records it had to leave out. */
export const downloadPortableArchive = async (
	database: MaalDatabase,
	profileId: string
): Promise<number> => {
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new TypeError('The export profile is no longer available.');
	let leftOut = 0;
	const blob = await exportPortableArchive(database, profileId, {
		onLeftOut: (count) => {
			leftOut = count;
		}
	});
	downloadBlob(blob, portableArchiveFileName(profile.displayName));
	return leftOut;
};

/** What the person reads after an export, including how many damaged records it left out. */
export const exportedMessage = (leftOut: number): string => {
	const ready = m.data_exported();
	if (leftOut === 0) return ready;
	return `${ready} ${leftOut === 1 ? m.data_record_left_out() : m.data_records_left_out({ count: leftOut })}`;
};
