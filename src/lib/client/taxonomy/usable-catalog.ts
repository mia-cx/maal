import { catalogViewer } from '$lib/client/local/catalog-usage.js';
import type { CatalogRow } from '$lib/domain/taxonomy/schema.js';

/**
 * Keeps the catalog rows someone can pick: what is in production, and the rows in review that
 * `catalogViewer` lets them pick. A correction is left out, because it changes another row.
 */
export const usableRows = (
	...viewer: Parameters<typeof catalogViewer>
): (<T extends CatalogRow>(rows: readonly T[]) => T[]) => {
	const canPick = catalogViewer(...viewer);
	return (rows) =>
		rows.filter(
			(row) =>
				row.deletedAt === null &&
				row.correctsId === null &&
				(row.status === 'in_production' || canPick(row))
		);
};
