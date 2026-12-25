import type { MaalDatabase } from '$lib/client/local/database.js';
import * as m from '$lib/paraglide/messages';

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

/** What an archive is missing: damaged records, and pictures that did not fit or are not here yet. */
export interface LeftOut {
	readonly records: number;
	readonly pictures: number;
}

/** Saves the profile's archive. Returns what it had to leave out. */
export const downloadPortableArchive = async (
	database: MaalDatabase,
	profileId: string
): Promise<LeftOut> => {
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new TypeError('The export profile is no longer available.');
	let records = 0;
	let pictures = 0;
	const blob = await exportPortableArchive(database, profileId, {
		onLeftOut: (count) => (records = count),
		onPicturesLeftOut: (count) => (pictures = count)
	});
	downloadBlob(blob, portableArchiveFileName(profile.displayName));
	return { records, pictures };
};

/** What the person reads after an export, including what it left out. */
export const exportedMessage = ({ records, pictures }: LeftOut): string =>
	[
		m.data_archive_ready(),
		records === 1 ? m.data_one_record_left_out() : '',
		records > 1 ? m.data_records_left_out({ count: records }) : '',
		pictures === 1 ? m.data_one_picture_left_out() : '',
		pictures > 1 ? m.data_pictures_left_out({ count: pictures }) : ''
	]
		.filter(Boolean)
		.join(' ');
