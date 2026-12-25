# Grocery store integrations and paid default products

Research date: 2026-12-25

## Answer

1. No Dutch supermarket was found to offer a public API for lists or baskets.
2. One Dutch company already fills the gap. Food Influencers United (FIU, Haarlem) has an API that takes plain ingredient lines and returns a link to a filled Albert Heijn, Jumbo or PLUS basket. It is in beta, and access is by email. Its price is not public.
3. Affiliate programmes pay for orders without a basket integration: Picnic, PLUS and Albert Heijn have one. Jumbo reportedly cut its programme back to a chosen few.
4. Paid default products are a proven business. FIU sells them in the Netherlands and Jow in France. Rates are not public.
5. A paid default is legal in the EU and the Netherlands if the person clearly sees that it is paid. It may never add an extra product. A proposed EU law from November 2026 could tighten this.
6. The first step needs no deal: share the list as text, and link each item to the store's own search page.
7. For other countries, start with Instacart (US and Canada). Its terms ban showing prices from several stores on one screen, which conflicts with a price comparison there.

## How to read this

- **Confirmed**: read on the owner's own page, document or published file on the research date.
- **Reported**: a secondary source, or only a search engine's extract of a page.
- **Unknown**: not found. This never means "does not exist".

No store account was made, no store API was called, and no basket link was opened. Links that fill a basket are therefore described, not tested. This is not legal advice.

## 1. Dutch stores

### What each store offers

| Store        | Public API | Affiliate programme                                                                                                                                                                                    | Links into the app or site                                                                                                                                                          | Sharing a list                                                                                                        |
| ------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Albert Heijn | None found | Yes, on Partnerize. 1–4% of the net basket, up to €17.50 for a new customer, 7-day cookie ([directory](https://affi.io/m/albert-heijn-netherlands), reported)                                          | The app's [published link file](https://www.ah.nl/.well-known/apple-app-site-association) lists product, search, list, shared list and `/mijnlijst/add-multiple` pages (confirmed)  | Shared-list links exist (confirmed, same file)                                                                        |
| Jumbo        | None found | On TradeTracker. A partner email says it is being cut back to selected publishers ([forum, April 2026](https://affiliateheld.nl/community/onderwerp/affiliate-programmas-van-supermarkten/), reported) | A basket link exists on recipe sites, see below (reported)                                                                                                                          | In-app sharing (reported)                                                                                             |
| PLUS         | None found | Yes, on Awin, run by the agency FamilyBlend. 7-day cookie, rate not public ([PLUS](https://www.plus.nl/organisatie/affiliate), [Awin](https://ui.awin.com/merchant-profile/12479), confirmed)          | The app's [link file](https://www.plus.nl/.well-known/apple-app-site-association) lists product, search, recipe and basket pages (confirmed). No way to fill a basket is documented | List page exists in the app (confirmed, same file)                                                                    |
| Picnic       | None found | Yes, on Awin, 30-day cookie, see below ([Awin](https://ui.awin.com/merchant-profile/102995), confirmed)                                                                                                | The app's [link file](https://picnic.app/.well-known/apple-app-site-association) lists `/nl/recepten/*`, `/link/*` and `/qr/gtin/*` (confirmed). Their formats are undocumented     | Unknown                                                                                                               |
| Lidl         | None found | Yes, on Awin: up to 5%, 30-day cookie. The listed categories are all non-food ([Awin](https://ui.awin.com/merchant-profile/128189), confirmed)                                                         | The app's [link file](https://www.lidl.nl/.well-known/apple-app-site-association) lists product and search pages (confirmed)                                                        | List in [Lidl Plus](https://www.lidl.nl/c/lidl-plus/s10008463) (confirmed), shared within a household (reported)      |
| Aldi         | None found | Unknown                                                                                                                                                                                                | None found                                                                                                                                                                          | Yes, people edit one list together ([Aldi](https://www.aldi.nl/online-services/aldi-app.html), confirmed)             |
| Dirk         | None found | Unknown                                                                                                                                                                                                | Search page `dirk.nl/zoeken/producten/<term>` (reported)                                                                                                                            | Only by signing in to the same account on each phone ([Dirk](https://www.dirk.nl/meer/over-dirk/dirk-app), confirmed) |

Aldi and Dirk do not sell groceries online ([overview, November 2026](https://maaltijdkorting.nl/supermarkten-zonder-bezorging/), reported), and Lidl's web shop is non-food. For these three the goal is a good list in the aisle, not a filled basket.

No store documents a way for another app to hand it a list as text or a file (unknown).

### Picnic pays for recipes

Picnic's Dutch programme pays per event ([Awin](https://ui.awin.com/merchant-profile/102995), confirmed):

| Event                                | Payment        |
| ------------------------------------ | -------------- |
| First visit, new or returning person | €3             |
| Registers as a family                | €5             |
| First order                          | €12            |
| First order contains a recipe        | €5 extra       |
| Any later order containing a recipe  | €1, repeatable |

Germany has the same amounts with a 7-day cookie ([Awin](https://ui.awin.com/merchant-profile/116041), confirmed). Whether a recipe from another app can count as "a recipe" is unknown, and is the first question to ask Picnic.

### Links that fill a basket

| Store        | Link                                                      | Evidence                                                                                                                                                                                                  |
| ------------ | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Albert Heijn | `ah.nl/mijnlijst/add-multiple?p=<product>:<quantity>&p=…` | The path is in Albert Heijn's own app link file (confirmed). The parameters come from [other developers](https://github.com/mealie-recipes/mealie/discussions/7179) (reported)                            |
| Jumbo        | `jumbo.com/mandje/?add=[{"sku":"…","quantity":2}]`        | One developer read it from a recipe site's button ([pull request](https://github.com/Denieuwerentmeesters/receptenapp/pull/17), reported). It is unknown whether it works when the Jumbo app is installed |

Neither store documents these links for outside use, so they can change without notice. Both need the store's own product numbers, and collecting those numbers in bulk runs into the terms below.

In 2016 Albert Heijn opened an "add to list" button to recipe sites through its partner programme ([RetailTrends](https://retailtrends.nl/news/47234/ah-koppelt-boodschappenlijst-aan-receptensites), confirmed as an article). Whether it still exists is unknown.

### Food Influencers United: the existing Dutch route

FIU trades for Software for Good B.V. in Haarlem ([full documentation](https://foodinfluencersunited.com/llms-full.txt), confirmed). It handles the technical link and "de commerciële afwikkeling tussen alle partijen" ([press release, October 2025](https://www.emerce.nl/wire/albert-heijn-jumbo-zetten-dubbele-stap-koopknoppen-90-online-receptverkeer-lancering-social-platform-zesty), confirmed as FIU's own claim).

| Question               | Finding (all confirmed on FIU's pages)                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product                | "Any to Basket", for "menus, lists, newsletters and apps" ([creators page](https://foodinfluencersunited.com/nl/en/creators))                                    |
| Input                  | 1 to 100 ingredient lines as plain text, in Dutch, English, German or French ([links](https://foodinfluencersunited.com/docs/anyToBasket/links))                 |
| Output                 | A lasting link. The person picks a store and lands in a filled basket                                                                                            |
| Stores                 | The documentation names Albert Heijn, Jumbo and PLUS. The [brands page](https://foodinfluencersunited.com/nl/en/brands) says two: Albert Heijn and Jumbo         |
| Access                 | "API integration is currently in beta", by email to info@foodinfluencersunited.com ([access](https://foodinfluencersunited.com/docs/anyToBasket/authentication)) |
| Cost                   | A subscription, price not public. Links work before payment, limited to one visitor per minute                                                                   |
| Income                 | "You earn on every filled basket, and again when a partner brand is in it." No rates                                                                             |
| Paid products          | "Brand collaborations are optional"                                                                                                                              |
| Apps already connected | FIU says 11. SlimMandje and Avocadish appear on its brands page                                                                                                  |
| Limits                 | 60 management calls per minute. The key must stay on a server                                                                                                    |

FIU has expanded to Germany with REWE as first store ([June 2025](https://www.gfm-nachrichten.de/news/loesung-rezepte-warenkorb/), reported). Its site also offers France and the UK as countries, without naming stores.

Two things to settle before using it: the household's list leaves the device, so data roles need an agreement, and FIU chooses the products, so its paid placements would appear to Maal's users.

### What the stores' terms say

Read on 2026-12-25.

| Store            | Exact text                                                                                                                                                                                                                                                                                             | Source                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Albert Heijn     | "…dat het niet is toegestaan om zonder voorafgaande uitdrukkelijke toestemming de op de websites vermelde informatie openbaar te maken, te verveelvoudigen en/of te bewerken, behalve voor persoonlijk gebruik." The app may not be reverse engineered. No clause on robots or scraping was found      | [Terms, April 2026](https://static.ah.nl/binaries/ah/content/assets/ah-nl/core/legal/algemene-voorwaarden/alg-vw-b2c-ah-nl-2026-04-08-iv1036830.11036921.1.pdf), II.14 and III.1 (confirmed)                       |
| Jumbo            | No tools that "gericht zijn op het overnemen van enige via de Website en/of Applicaties toegankelijke gemaakte informatie", including tools "beschikbaar gesteld door derden", nor "via robots of op enigerlei andere wijze te spideren, scrapen, doorzoeken". Misuse can block the customer's account | [Terms, April 2025](https://www.jumbo.com/dam/service/algemene-voorwaarden/20250410_Algemene_en_aanvullende_voorwaarden_Jumbo_B2C.pdf), articles 9.3 and 11 (confirmed; whether a newer version exists is unknown) |
| Picnic           | The same kind of ban: "te spideren, te scrapen, te doorzoeken of op een vergelijkbare, niet door Picnic toegestane wijze te gebruiken". Misuse can block the account                                                                                                                                   | [Terms, December 2026](https://picnic.app/nl/algemene-voorwaarden/), part II, articles 15 and 16 (confirmed)                                                                                                       |
| PLUS             | Rights to the site and app are reserved. Full text could not be read                                                                                                                                                                                                                                   | [Account terms](https://www.plus.nl/voorwaarden/aanvullende-voorwaarden) (reported)                                                                                                                                |
| Lidl, Aldi, Dirk | Not found                                                                                                                                                                                                                                                                                              | Unknown                                                                                                                                                                                                            |

An app that signs in as the customer through a store's private API puts the customer's own account at risk under the Jumbo and Picnic terms.

The EU Court of Justice ruled in 2015 that a site can restrict reuse of its data by contract even where no copyright or database right protects that data ([Ryanair v PR Aviation, C-30/14](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62014CJ0030), confirmed). No Dutch ruling about supermarket data was found. This matters most for the planned price comparison.

### Who to contact

| Store        | Contact                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Albert Heijn | partnerprogramma@ah.nl ([forum, 2023](https://affiliateheld.nl/community/onderwerp/affiliate-met-albertheijn/), reported). Forum posts from 2023 and 2026 describe slow or missing replies |
| Jumbo        | retailmedia@jumbo.com, for brands that advertise ([Jumbo Retail Media](https://adverteren.jumbo.com/), reported). No contact for apps found                                                |
| PLUS         | [FamilyBlend](https://familyblend.nl/contact/), named by PLUS (confirmed)                                                                                                                  |
| Picnic       | partners@picnic.nl ([contact page](https://picnic.app/nl/contact/), confirmed)                                                                                                             |
| Lidl         | affiliate@lidl.com ([Awin](https://ui.awin.com/merchant-profile/128189), confirmed)                                                                                                        |
| Dirk         | klantenservice@dirk.nl (reported). No partnership contact found                                                                                                                            |
| Aldi         | None found                                                                                                                                                                                 |

## 2. International routes

| Route                                                                              | Countries                | What it does                                                                                                     | Cost and income                                                                                                                                                                                     | Can an indie app join?                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Instacart Developer Platform](https://docs.instacart.com/developer_platform_api/) | US and Canada (reported) | Turns a recipe or list into a shopping page                                                                      | No fee stated. Commission through Impact after approval, [rate not public](https://docs.instacart.com/developer_platform_api/guide/concepts/launch_activities/conversions_and_payments) (confirmed) | Yes, after a [review](https://docs.instacart.com/developer_platform_api/guide/concepts/launch_activities/approval_process) (confirmed). Requires US or Canadian residence or business registration (reported) |
| [Kroger](https://developer.kroger.com/reference/api/cart-api-public)               | US                       | Adds items to the customer's own cart after sign-in                                                              | 5,000 cart calls per day (reported)                                                                                                                                                                 | Yes for the public API, a contract for the partner API (reported)                                                                                                                                             |
| Walmart                                                                            | US                       | One link can fill a cart with many items (reported, [developer projects](https://github.com/drdray1/ex_walmart)) | About 1% on groceries, though sources range from 0 to 2% (reported)                                                                                                                                 | Yes, after approval (reported)                                                                                                                                                                                |
| Tesco                                                                              | UK                       | No open API found                                                                                                | Affiliate rates conflict between sources, and one listing is closed (reported)                                                                                                                      | Unknown                                                                                                                                                                                                       |
| REWE                                                                               | Germany                  | No open API found. FIU names it as a partner                                                                     | 8% new customers, 4% existing, half with a voucher, 30-day cookie ([Awin](https://ui.awin.com/merchant-profile/11652), confirmed)                                                                   | Affiliate: by application                                                                                                                                                                                     |
| Carrefour                                                                          | France                   | No open API found                                                                                                | Affiliate programme at [Kwanko](https://www.kwanko.com/fr/academy/affiliation/le-programme-daffiliation-carrefour-en-exclusivite-chez-kwanko/) since June 2025, rate not public (reported)          | Affiliate: by application                                                                                                                                                                                     |
| Mercadona                                                                          | Spain                    | No open API or affiliate programme found                                                                         | None found                                                                                                                                                                                          | No route found                                                                                                                                                                                                |

### One integration for several stores

| Provider                                                                         | Coverage                                                                   | Price                                                                                                                                      | Note                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Pepesto](https://www.pepesto.com/supermarkets/)                                 | 31 chains in 15 European countries, including Albert Heijn, Jumbo and PLUS | €29.90 credit pack or [€79 per month](https://www.pepesto.com/pricing/). Moving a person into a store app costs €0.60 or €0.30 per request | Open to anyone. Its [terms](https://www.pepesto.com/api-terms/) say: "We do not have retailer-specific agreements covering EU database rights". They put responsibility for a store's objection on the app (all confirmed) |
| [Northfork](https://northfork.ai/pricing)                                        | Claims 20,000+ stores in 25+ markets                                       | Monthly fee plus usage, by quote                                                                                                           | By demo. Tesco, Walmart and Sainsbury's are named, no Dutch store (confirmed as its own claim)                                                                                                                             |
| [Whisk, now Samsung Food](https://docs.whisk.com/resources/supported-retailers)  | US, UK, Germany, Australia                                                 | Unknown                                                                                                                                    | No Dutch store listed (confirmed)                                                                                                                                                                                          |
| [SideChef](https://www.sidechef.com/business/recipe-platform/sidechef-solutions) | US, UK, Germany                                                            | By quote                                                                                                                                   | Sales contact (confirmed)                                                                                                                                                                                                  |
| [Bring!](https://www.getbring.com/en/advertising/recipe-partners)                | Recipe partners in Germany, Austria and Switzerland                        | Not stated                                                                                                                                 | Adds ingredients to its list app, not to a store (confirmed)                                                                                                                                                               |

### Instacart conflicts with price comparison

Instacart's [developer terms](https://docs.instacart.com/developer_platform_api/guide/terms_and_policies/developer_terms), section 3.5 (confirmed), forbid an app to:

- "display priced items from multiple retailers on the same screen within any Application"
- "move, copy, compare, or transfer items from one retailer basket to another retailer basket within an Application"

An Instacart integration and a price comparison that uses Instacart's data cannot live together. Whether the first ban also reaches prices from other sources is a question for Instacart.

## 3. How others earn from this

| Company                      | Who pays                                | For what                                                                                                                                                                                                                                                                 | Public rates                                                                                                                                                                       |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Food Influencers United (NL) | Brands; the store side is not specified | "Preferred Partnership": the brand's product is the default for a matching ingredient. FIU [claims](https://foodinfluencersunited.com/nl/en/brands) 97% of people keep it (confirmed as its own claim)                                                                   | None                                                                                                                                                                               |
| Jow (France)                 | Stores, brands, users                   | Commission under 10% per order, sponsored recipes, and €0.99 per order. The three were [about equal in size](https://www.journaldunet.com/retail/1528101-hellofresh-jow-les-commis-le-panier-repas-continue-de-faire-des-adeptes/) around 2024 (confirmed as an article) | Campaigns started at €20,000–25,000 in [2022](https://www.mntd.fr/retail-media/jow--un-nouvel-acteur-du-retail-media-qui-ne-manque-pas-d-appetit-755661) (confirmed as an article) |
| Samsung Food                 | Stores, brands                          | Sponsored placements, and stores that pay to be the default store. It may take commission and shares combined trend reports ([store FAQ](https://support.samsungfood.com/hc/en-us/articles/360042277272-Retailer-FAQ), reported)                                         | None                                                                                                                                                                               |
| SideChef                     | Brands                                  | Sponsored ingredients. Goya's products were ["set as the default ingredients"](https://www.sidechef.com/business/food-advertising/shoppable-recipe-ads) (confirmed)                                                                                                      | None. Sold per view or per order                                                                                                                                                   |
| Northfork                    | Stores, publishers, brands              | Platform fees. Publishers earn from ["sponsored ingredients and carts"](https://northfork.ai/solutions/publishers) (confirmed)                                                                                                                                           | None                                                                                                                                                                               |
| Chicory (US)                 | Brands                                  | Ads in recipes, shared with [publishers](https://chicory.co/publishers) (confirmed)                                                                                                                                                                                      | None                                                                                                                                                                               |
| Cooklist (US)                | Stores                                  | Shopping software for stores such as Kroger (reported)                                                                                                                                                                                                                   | None                                                                                                                                                                               |
| AnyList                      | Users                                   | Subscription: $9.99 per person or $14.99 per household a year (reported). Income from store orders is unknown                                                                                                                                                            | Subscription only                                                                                                                                                                  |
| Mealime                      | Its owner, Albertsons                   | Bought in 2021 and [closed on 21 October 2026](https://www.mealime.com/closing) in favour of the owner's own planner (confirmed)                                                                                                                                         | None                                                                                                                                                                               |

Lessons for Maal:

- The default product is the valuable spot, because few people change it. For the same reason, it needs the clearest label.
- Brands buy reach. Jow's 2022 minimum was €20,000 per campaign, so direct brand sales suit a large audience. A small app gets there sooner through an intermediary.
- LSA [reported in 2026](https://www.lsa-conso.fr/e-commerce-carrefour-e-leclerc-jow-les-folles-opportunites-du-retail-media-sur-le-marche-de-l-epicerie-salee,464732) that brands can buy the basket slot at Jow (search extract only). Jow's [terms from March 2025](https://jow.fr/pages/misc/conditions-generales-dutilisation), article 6, list four criteria for the automatic choice, and payment is not among them (confirmed). Maal should not leave such a gap.

## 4. Paid default products: the rules

### What the law says today

| Rule                                                                                                                                                                                                                                                   | What it says                                                                                                                                                                                          | Meaning for a paid default                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dutch Civil Code [6:193d(3)](https://wetten.overheid.nl/BWBR0005289/), from the EU [Unfair Commercial Practices Directive](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02005L0029-20220528), article 7(2)                                | It is misleading not to show "het commerciële oogmerk, indien dit niet reeds duidelijk uit de context blijkt", if that can change a person's choice                                                   | Say that it is paid, where the choice is made                                                                                                                                                                                   |
| Civil Code 6:193g(x), from the directive's annex, point 11a                                                                                                                                                                                            | Always misleading: search results without clearly showing "dat het een betaalde reclame betreft of er een betaling is gedaan die specifiek was bedoeld om een hogere rangschikking […] te verkrijgen" | Applies to any product search in Maal. Whether matching an ingredient to a product is a "search" needs a lawyer. Label as if it is                                                                                              |
| Civil Code 6:193e(2), directive article 7(4a)                                                                                                                                                                                                          | For searches across several sellers, explain the main ranking factors and their weight, easily reached from the results                                                                               | Add a "how we choose products" page and link it from the list                                                                                                                                                                   |
| [E-Commerce Directive](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32000L0031), article 6(a) and (b)                                                                                                                                     | Advertising "shall be clearly identifiable as such", and so shall the party "on whose behalf" it is made                                                                                              | Name the brand that pays                                                                                                                                                                                                        |
| [Consumer Rights Directive](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02011L0083-20220528), article 22, as quoted in the [Commission's guidance](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX%3A52021XC1229%2805%29) | No extra payment inferred from "default options which the consumer is required to reject"                                                                                                             | A default may fill a line the person asked for. It may not add a line or a larger amount                                                                                                                                        |
| [Digital Services Act](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32022R2065), article 26                                                                                                                                               | Online platforms must mark each ad, say on whose behalf it is shown and who paid, and explain the targeting                                                                                           | Covers services that store users' content and spread it to the public. A private household planner does not appear to be one. Micro and small companies are exempt (article 19). Check again if Maal gets public recipe sharing |
| [Dutch Advertising Code](https://www.reclamecode.nl/nederlandse-reclame-code/algemeen-deel/), article 11.1                                                                                                                                             | "Reclame dient duidelijk als zodanig herkenbaar te zijn, door opmaak, presentatie, inhoud of anderszins"                                                                                              | The same duty, through self-regulation                                                                                                                                                                                          |

All rows are confirmed on the official texts, except that the Consumer Rights Directive was read through the Commission's quotation.

### What the Dutch consumer authority asks

From the Autoriteit Consument en Markt (ACM), [guideline on protecting online consumers, May 2024](https://www.acm.nl/system/files/documents/acm-leidraad-bescherming-online-consument.pdf) (confirmed):

- **Label**: a text that makes the payment clear, "Bijvoorbeeld 'advertentie' of 'betaalde positie'" (section 8.1). Paid results must look strongly different from the rest.
- **Who pays**: "Bij het product moet staan wie de betalende partij is" (5.1).
- **No false sort names**: do not call an order "relevance" when payment also counts (8.1). The same logic applies to "best match" or "recommended".
- **No extras**: "Vink bij een bestelling niet standaard extra opties of producten aan die de consumenten niet zelf actief gekozen hebben" (7.1).
- **Easy change**: people must be able to change a default without many steps (7.1).
- **Bad defaults**: a default that is less favourable to the consumer is likely to be an unfair practice (chapter 7).

"Gesponsord" is a weak label. ACM research found people understand it poorly and "betaalde positie" better (reported). The European Commission describes travel sites replacing "sponsored" with "the more telling labels 'Ad', 'Advert', 'Advertisement'" ([guidance](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX%3A52021XC1229%2805%29), section 4.2.3, confirmed). FIU's own example basket marks a paid product as "Partner", which is vaguer than ACM's examples.

For affiliate links on social media, the revised Dutch influencer code is reported to reject the single word "affiliate" or "commissie". A full sentence works, such as "Ik ontvang commissie voor de verkopen" ([lawyer's column, September 2026](https://www.vmt.nl/79196/tip-van-jouw-advocaat-update-reclamecode-social-media-influencer-marketing-dit-zijn-de-belangrijkste-wijzigingen), reported). Using the full sentence in Maal is the safe choice.

### Rulings

- The Commission's guidance cites a national court that found a price comparison site misleading because it did not identify a paid top position (confirmed, section 4.2.3).
- The Dutch advertising committee ruled against an unmarked Nuon advert at the top of an energy comparison site, case 2014/00726 (reported).
- No ruling about a paid default in a grocery list was found.

### What may change: the Digital Fairness Act

The Commission proposed it on 11 November 2026. It is not law, and would apply 12 months after entering into force ([proposal](https://commission.europa.eu/document/download/0575d59f-554f-4a9e-b54b-e6b717175809_en?filename=Proposal+for+a+Digital+Fairness+Act.pdf), confirmed). Its [annex](https://publications.europa.eu/resource/cellar/ce41d25c-de86-11f1-ba80-01aa75ed71a1.0001.02/DOC_2) bans in all cases:

> 55. Using default options which the consumer is required to reject or otherwise inferring the consent of the consumer to payment for an additional product, a different quantity of the product or a different product.

"A different product" could reach a paid brand that replaces what someone asked for. Whether it covers filling "pasta" with one brand, in an app where nobody pays, is open. Ask a lawyer before building a business on it.

### Not allowed, and Maal's own rules

Not allowed under the texts above:

- A paid default without a clear label on the item itself.
- Calling it "recommended", "best match" or "relevant" while payment decides.
- Adding a product or a larger amount.
- Hiding the explanation in the terms only.

Recommended rules for Maal, stricter than the law:

- Label every paid line "Advertentie · betaald door [merk]", in the list and in the basket preview.
- Show the unpaid choice next to it, one tap away, with both prices.
- A paid product only fills a line the household has left open.
- A paid product never overrides a household's own choice, diet, allergy or budget.
- One household switch turns paid products off.

### United States

The Federal Trade Commission (FTC) requires a "clear and prominent" disclosure and suggests "Ad" or "Advertisement". It calls "Promoted" ambiguous ([native advertising guide](https://www.ftc.gov/business-guidance/resources/native-advertising-guide-businesses), confirmed).

It is stricter on rankings. In its example of a review site that sells higher positions, a disclosure "would be inadequate because the payments actually determine the headphones' relative rankings" ([16 CFR 255.4, example 3](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-B/part-255), confirmed). In the US, never let payment influence anything presented as Maal's own ranking or advice.

## 5. The smallest first step without a deal

Build one thing for every store: a **Share list** button that sends the merged list as plain text through the phone's share menu, one item per line. It needs no store data, works offline and also covers shops not listed here.

Then add one link per item, opened by the person:

| Store        | First step                                                                            | Status of the link                                                                               |
| ------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Albert Heijn | Open the item in search, `ah.nl/zoeken?query=<item>`                                  | The search page opens in the app (confirmed in its link file). The parameter name is unconfirmed |
| Jumbo        | Open the item in search, `jumbo.com/producten/?searchType=keyword&searchTerms=<item>` | The pattern appears in Jumbo's [robots file](https://www.jumbo.com/robots.txt) (confirmed)       |
| PLUS         | Open the item in search, under `plus.nl/zoekresultaten`                               | The page opens in the app (confirmed in its link file). The parameter name is unknown            |
| Picnic       | Share as text. Apply to the Awin programme and ask how recipe links work              | No documented search link                                                                        |
| Lidl         | Share as text and tick off in Maal                                                    | A search page exists. Food is not sold online                                                    |
| Aldi         | Share as text and tick off in Maal                                                    | None found                                                                                       |
| Dirk         | Open `dirk.nl/zoeken/producten/<item>`, or tick off in Maal                           | Reported, one indexed page                                                                       |

Try each link by hand on an iPhone and an Android phone before release. Albert Heijn, Jumbo and Lidl ask search robots to stay off their search pages. That concerns crawlers, not a person tapping a link, but Maal's server should never fetch those pages.

Next step for Albert Heijn and Jumbo: a filled basket through FIU. The undocumented basket links are a fallback, and only with the store's permission.

## Open questions

**For FIU**

1. What does Any to Basket cost, and what does it pay per basket?
2. Can brand products be switched off per household, and how are they labelled?
3. Is PLUS live, and which countries follow?
4. Who is responsible for the personal data in a list, and how long is it kept?

**For Picnic**

5. Can an outside recipe or list be opened in the app, and does it count for the recipe payment?

**For a lawyer**

6. Is matching an ingredient to a product a "search result" under 6:193g(x)?
7. Would point 55 of the Digital Fairness Act cover a paid default on an open line?
8. May Maal use the undocumented basket links, and may a household save its own product links for them?
9. Which products should never be paid defaults, such as alcohol, baby formula or food aimed at children? This research did not cover those rules.
