import type { MaalDatabase } from '$lib/client/local/database.js';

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
	const ready = 'Your local archive is ready.';
	if (leftOut === 0) return ready;
	return leftOut === 1
		? `${ready} 1 record is left out because of damage.`
		: `${ready} ${leftOut} records are left out because of damage.`;
};
