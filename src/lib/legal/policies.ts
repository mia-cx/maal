import { browser } from '$app/env';
import { baseLocale, getLocale, type Locale } from '$lib/paraglide/runtime';
import type {
	LegalContentModule,
	LegalDocumentMeta,
	LegalPolicy,
	LegalPolicySlug,
	LegalPolicyVersion
} from './types';

const policySlugs = ['privacy', 'terms', 'cookies'] as const;

// A separate module ID lets the bundler drop the component when only its summary is needed.
const metadata = import.meta.glob<LegalDocumentMeta>('/src/legal-content/*/*.svx', {
	eager: true,
	import: 'meta',
	query: '?metadata'
});
const modules = import.meta.glob<LegalContentModule>('/src/legal-content/*/*.svx');

/** Policies take effect at midnight UTC. */
export const currentLegalDate = (): string => new Date().toISOString().slice(0, 10);

function isPolicySlug(value: string): value is LegalPolicySlug {
	return policySlugs.includes(value as LegalPolicySlug);
}

function path(slug: LegalPolicySlug, version: string, language: Locale) {
	return `/src/legal-content/${slug}/${version}${language === baseLocale ? '' : '.' + language}.svx`;
}

function documentFor(policy: LegalPolicySlug, version: string, locale: Locale): LegalPolicyVersion {
	const language = metadata[path(policy, version, locale)] ? locale : baseLocale;
	return {
		policy,
		version,
		language,
		archived: false,
		...metadata[path(policy, version, language)]!
	};
}

function byNewestEffectiveDate(a: LegalPolicyVersion, b: LegalPolicyVersion) {
	return b.effectiveDate.localeCompare(a.effectiveDate) || b.version.localeCompare(a.version);
}

/** Lists each edition once, using the original wherever a translation is missing. */
export function buildPolicy(slug: LegalPolicySlug, today = currentLegalDate()): LegalPolicy {
	const locale = getLocale();
	const policyVersions = Object.keys(metadata)
		.flatMap((key) => {
			const [, policy, version] =
				/\/legal-content\/([^/]+)\/(\d{4}-\d\d-\d\d)\.svx$/.exec(key) ?? [];
			return policy === slug && version ? [documentFor(slug, version, locale)] : [];
		})
		.sort(byNewestEffectiveDate);
	const current =
		policyVersions.find((version) => version.effectiveDate <= today) ?? policyVersions.at(0);

	if (!current) {
		throw new Error(`Missing legal content for ${slug}`);
	}

	return {
		slug,
		title: current.title,
		current,
		versions: policyVersions.map((version) => ({
			...version,
			archived: version.version !== current.version
		}))
	};
}

export function getPolicyList(today = currentLegalDate()): LegalPolicy[] {
	return policySlugs.map((slug) => buildPolicy(slug, today));
}

export function getPolicy(policy: string, today = currentLegalDate()): LegalPolicy | null {
	return isPolicySlug(policy) ? buildPolicy(policy, today) : null;
}

export function getPolicyVersion(
	policy: string,
	version: string,
	today = currentLegalDate()
): LegalPolicyVersion | null {
	return getPolicy(policy, today)?.versions.find((entry) => entry.version === version) ?? null;
}

/** Loads only the requested edition. Offline, the original is always available. */
export async function loadDocument(document: LegalPolicyVersion) {
	const { policy, version, language } = document;
	try {
		const content = await modules[path(policy, version, language)]!();
		return { document, content: content.default };
	} catch (error) {
		if (language === baseLocale || !browser || navigator.onLine) throw error;
		const original = documentFor(policy, version, baseLocale);
		const content = await modules[path(policy, version, baseLocale)]!();
		return { document: { ...original, archived: document.archived }, content: content.default };
	}
}

/** Formats the calendar date without shifting it into the reader’s time zone. */
export const legalDate = (date: string) =>
	new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long', timeZone: 'UTC' }).format(
		new Date(date)
	);
