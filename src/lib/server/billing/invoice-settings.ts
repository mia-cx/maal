import * as m from '$lib/paraglide/messages.js';
import type { Locale } from '$lib/paraglide/runtime.js';

/** Stripe calls Norwegian Bokmål "nb". Maal uses "no" for the same language. */
export const stripeLocale = (locale: Locale) => (locale === 'no' ? 'nb' : locale);

/** Stripe prints the customer's footer on invoices, including the first one after a trial. */
export const invoiceSettings = (locale: Locale, origin: string) => ({
	preferred_locales: [stripeLocale(locale)],
	invoice_settings: {
		footer: m.billing_invoice_footer(
			{
				cancel: m.billing_cancel_plan({}, { locale }),
				withdraw: m.billing_withdraw({}, { locale }),
				email: 'support@maal.is',
				seller: 'mia.cx (Maal), Carel Beukerhof 22I, 6866 DJ Heelsum, NL',
				terms: `${origin}/legal/terms`
			},
			{ locale }
		)
	}
});
