import { overwriteGetLocale } from '$lib/paraglide/runtime';

/** Outside a browser and a request there is no language. The texts in unit tests are English. */
overwriteGetLocale(() => 'en');
