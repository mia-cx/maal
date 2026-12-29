# How Maal connects to each Dutch store

Research date: 2026-12-29, for [#346](https://github.com/mia-cx/maal/issues/346). It builds on [store integrations](grocery-store-integrations.md) and the [price index](grocery-price-index.md), both of 25 December 2026.

## Answer

1. **Filled baskets for Albert Heijn, Jumbo and PLUS:** through Food Influencers United (FIU). PLUS joined on 15 December 2026. It needs an email, and the price is not public.
2. **Offers for every store except Picnic:** through PrijsProfeet's free plan. It costs nothing and needs a visible credit.
3. **Regular prices for every large store except Lidl and Picnic:** through PrijsProfeet Pro, reported at €49 a month for all users together.
4. **Lidl, ALDI, Dirk, Vomar and DekaMarkt sell no groceries online.** Maal's own list in the aisle is the connection.
5. **Picnic has no allowed route yet.** Its terms ban tools that read the app. Ask Picnic.
6. **Price comparison sites mostly collect prices themselves.** None names a deal with a store.
7. **Dutch courts have been milder on collecting public data than the earlier study said**, but no ruling covers supermarkets.
8. **Never ask for a customer's store login.** It puts their account at risk and breaks often.

## How to read this

- **[C] Confirmed**: read in the owner's own page, document, source code or ruling.
- **[R] Reported**: from someone else, or only from a search engine's extract.
- **[U] Unknown**: not found. This never means "does not exist".

No account was made, no store API was called and no basket link was opened. Links that fill a basket are described, not tested. This is not legal advice.

### What changed since 25 December

| Subject               | Now                                                                                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PLUS                  | Connected to FIU since [15 December 2026](https://fonkmagazine.com/artikelen/marketing/plus-klanten-kunnen-online-recepten-met-twee-kliks-in-winkelmandje-zetten-79931.html) [R]. FIU's [supermarkets page](https://foodinfluencersunited.com/nl/en/supermarkets) still says two stores [C] |
| PrijsProfeet matching | Pricing a list of ingredients [left beta on 26 December](https://github.com/PrijsProfeet/supermarkt-api/blob/main/CHANGELOG.md). Pro and Business only [C]                                                                                                                                  |
| PrijsProfeet terms    | [Version 1.24](https://github.com/PrijsProfeet/supermarkt-api/blob/main/voorwaarden/api-voorwaarden.md), 29 December 2026 [C]                                                                                                                                                               |
| Dirk                  | Its [terms](https://www.dirk.nl/algemene-voorwaarden) do ban scraping. The earlier study found no clause [C]                                                                                                                                                                                |
| Checkjebon            | Still not updated since [12 December](https://github.com/supermarkt/checkjebon/issues/26) [C]                                                                                                                                                                                               |
| Coop                  | [Merged into PLUS](https://nltimes.nl/2025/07/19/last-coop-store-set-close-brand-fades-plus-merger); the last store closed in July 2025 [R]                                                                                                                                                 |
| Albert Heijn          | A [cyberattack](https://www.ttm.nl/it/ahold-delhaize-doet-aangifte-na-cyberaanval-ah-herstelt-digitale-diensten/180080/) took its site and app down from 11 to 18 October 2026 [R]. Every connection needs a fallback to plain text                                                         |

## 1. Where price comparison sites get their data

| Site                                                                          | Stores             | Route                                      | Evidence                                                                                                                                                                                              |
| ----------------------------------------------------------------------------- | ------------------ | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Boodschappenvergelijk](https://boodschappenvergelijk.nl/zo-vergelijken-wij/) | 13, no Picnic      | Own collection, Checkjebon and one leaflet | "Een deel van de gewone prijzen komt uit de open dataset van Checkjebon" [C]                                                                                                                          |
| [Spaartje](https://spaartje.com/)                                             | 13, with Picnic    | Own collection                             | "openbaar toegankelijke bronnen: supermarktwebsites, folders en apps" [C]                                                                                                                             |
| [Supermarktscanner](https://www.supermarktscanner.nl/hoe-verzamelen-wij-data) | 8 named            | Own collection, and feeds it does not name | "officiële data-koppelingen" and "geautomatiseerde datacollectie" [C]. Who supplies the feeds: [U]                                                                                                    |
| [Voordly](https://voordly.com/goedkoopste-supermarkt)                         | 7                  | Own collection                             | "Prijzen worden 's nachts opnieuw opgehaald" [C]                                                                                                                                                      |
| [Bonchecker](https://bonchecker.nl/werkwijze)                                 | 17 with drugstores | Own collection, old Supermarktscanner data | "We verzamelen online productinformatie van Nederlandse winkels" [C]                                                                                                                                  |
| [Mandje](https://mijnmandje.nl/blog/beste-boodschappen-apps-nederland)        | 10, no Picnic      | Own nightly reading of leaflets and prices | "elke nacht leest die de folders en prijzen […] in" [C]                                                                                                                                               |
| [Allesupers](https://allesupers.nl/terms)                                     | 9, no Lidl         | Own collection                             | "We verzamelen, normaliseren en vergelijken". It claims a database right of its own and bans scraping of its site [C]                                                                                 |
| [ZoGoedkoop](https://www.zogoedkoop.nl/over-ons)                              | 15, with Picnic    | Own collection, method not stated          | "Wij verzamelen dagelijks de prijzen" [C]                                                                                                                                                             |
| [Voordeelr](https://www.voordeelr.nl/)                                        | 12, no Picnic      | Scraping                                   | Its FAQ says so [R]                                                                                                                                                                                   |
| [Boodschappie](https://boodschappie.nl/en/)                                   | 7, with Picnic     | [U]                                        | Only says prices are "updated every night" [C]                                                                                                                                                        |
| [PrijsProfeet](https://github.com/PrijsProfeet/supermarkt-api)                | 20 in NL           | Own collection and feeds; sells the result | "from public sources and from feeds made available to us […] We do not log in anywhere" ([article 9](https://github.com/PrijsProfeet/supermarkt-api/blob/main/voorwaarden/api-voorwaarden.en.md)) [C] |

Most of these sites have not said that a store gave permission, and some say they have no ties at all. I found no report of a store that sued or blocked one of them. [U]

**Which routes can Maal take?**

| Route               | Can Maal use it?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buy from a supplier | **Yes, recommended**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Affiliate feed      | Not for prices. Albert Heijn's feed reportedly holds [only 15 top offers a week](https://affi.io/m/albert-heijn-netherlands) [R]. Picnic says it "cannot yet offer […] price feeds", though they are "on our roadmap" ([Awin](https://ui.awin.com/merchant-profile/102995)) [C]. PLUS's [Awin page](https://ui.awin.com/merchant-profile/12479) mentions none [C]. Nothing was found at Daisycon [U]. Jumbo [dropped most partners](https://affiliateheld.nl/community/onderwerp/affiliate-programmas-van-supermarkten/) on TradeTracker [R] |
| Leaflet feed        | Not found. Stores send leaflets to [Publitas](https://www.publitas.com/integrations/reclamefolder/), which passes them to sites such as Reclamefolder [R]. No licence for others was found [U]                                                                                                                                                                                                                                                                                                                                               |
| Collect ourselves   | Technically yes. Legally open for some stores, against the terms of others. See [the law](#4-the-law-on-collecting-prices)                                                                                                                                                                                                                                                                                                                                                                                                                   |

## 2. Routes per store

### Recommended

| Store        | Sending a list                                                                          | Prices and offers                                           |
| ------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Albert Heijn | FIU basket. Until then, text and a search link per item                                 | PrijsProfeet: offers free, regular prices with Pro          |
| Jumbo        | FIU basket. Until then, text and a search link per item                                 | Same                                                        |
| PLUS         | FIU basket. Until then, text                                                            | Same                                                        |
| Lidl         | Maal's list in the aisle                                                                | Offers only. Lidl does not publish most regular food prices |
| ALDI         | Maal's list in the aisle                                                                | Offers free, regular prices with Pro. No barcodes           |
| Picnic       | Text now. Ask Picnic for a real connection                                              | None now. Ask Picnic                                        |
| Dirk         | Maal's list in the aisle                                                                | Offers free, regular prices with Pro                        |
| DekaMarkt    | Maal's list in the aisle                                                                | Same as Dirk                                                |
| Vomar        | Maal's list in the aisle                                                                | Same as Dirk, without barcodes on offers                    |
| Hoogvliet    | Text. It has a web shop, so ask FIU if it is planned                                    | Same as Dirk                                                |
| SPAR         | Text. Web shop per store                                                                | Offers from the leaflet, regular prices with Pro            |
| Poiesz       | Text. Web shop                                                                          | Offers free, regular prices with Pro                        |
| Ekoplaza     | Text. Web shop                                                                          | Offers free, regular prices with Pro                        |
| Nettorama    | Maal's list in the aisle                                                                | Offers from the leaflet only                                |
| Crisp        | Text. Its [terms](https://crisp.nl/voorwaarden/algemeen) ban tools like Picnic's do [R] | None found                                                  |

Coverage comes from PrijsProfeet's [README, changelog and specification](https://github.com/PrijsProfeet/supermarkt-api) [C]. That Dirk, Vomar and DekaMarkt have no web shop comes from a [study of November 2026](https://github.com/helmerzNL/MealieShopper/blob/main/docs/onderzoek-supermarkten.md) [R].

For Lidl and Picnic, a household can still note what it paid, as the [earlier study](grocery-price-index.md) proposed. That needs no supplier.

**Pasting a list into a store's app does not split it.** One developer pasted three lines into the Albert Heijn, Jumbo and Picnic apps on 24 December 2026, and [no app made separate items](https://github.com/Davidsoff/sous/blob/main/docs/research/supermarket-shopping-lists.md) [R]. "Share list" is therefore for messages, notes and housemates, not a store connection.

### Lists: every route found

| Route                                                                                             | Stores            | What it does                                                                                                                                                                                                                                                                                                                                                 | Cost                                              | Risk of breaking                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **FIU "Any to Basket"**                                                                           | AH, Jumbo, PLUS   | Takes 1 to 100 text lines, returns a link. The person lands in a filled basket and needs no login in Maal ([docs](https://foodinfluencersunited.com/llms-full.txt)) [C]                                                                                                                                                                                      | Subscription, price [U]                           | Low for Maal: FIU keeps it working. It is in beta and one small company                                                                                                                             |
| **Albert Heijn partner button**                                                                   | AH                | Albert Heijn's own ["add-to-list widget"](https://nieuws.ah.nl/albert-heijn-stelt-add-to-list-widget-open-voor-externe-receptenwebsites/) for recipe sites, opened in 2016 [C]. An undated [partner guide](https://docplayer.nl/183179467-Voorwoord-beste-partner.html) describes building the button by hand [R, the page did not open]. Still offered: [U] | Free; pays commission                             | Medium. Applicants [report months without an answer](https://affiliateheld.nl/community/onderwerp/affiliate-programmas-van-supermarkten/) [R]                                                       |
| **Albert Heijn link**                                                                             | AH                | `ah.nl/mijnlijst/add-multiple?p=<product>:<count>`. [Many projects](https://github.com/karsb23/mealie-ah) use it [C]. Undocumented. Sources disagree on whether it fills the basket or the list                                                                                                                                                              | Free                                              | Medium. One project reports that on iPhone the app opens and [adds nothing](https://github.com/Davidsoff/sous/blob/main/docs/research/supermarket-shopping-lists.md); another phone test worked [R] |
| **Jumbo link**                                                                                    | Jumbo             | `jumbo.com/mandje/?add=[{"sku":…,"quantity":…}]`, [in use by two projects](https://github.com/briembra/slimmandje-recepten/blob/HEAD/lib/jumbo-list.ts) [C]. Undocumented, little proof that it works                                                                                                                                                        | Free                                              | High                                                                                                                                                                                                |
| **Search link per item**                                                                          | AH, Jumbo         | Opens the store's search for one item                                                                                                                                                                                                                                                                                                                        | Free                                              | Low                                                                                                                                                                                                 |
| **[Pepesto](https://www.pepesto.com/pricing/)**                                                   | AH, Jumbo, PLUS   | Moves a basket to a store's site or app                                                                                                                                                                                                                                                                                                                      | €0.60 to €1.20 per list, half on the €79 plan [C] | Medium. Too dear for a free feature                                                                                                                                                                 |
| **[Bring!](https://sites.google.com/getbring.com/bring-import-dev-guide/web-to-app-integration)** | None directly     | Sends a public recipe page to the Bring! list app [C]                                                                                                                                                                                                                                                                                                        | No price stated                                   | Low. It would put a household's list on a public page, so not recommended                                                                                                                           |
| **Signing in as the customer**                                                                    | AH, Jumbo, Picnic | Full access to list or basket                                                                                                                                                                                                                                                                                                                                | Free                                              | Very high, and **against the terms**. See below                                                                                                                                                     |

The Albert Heijn and Jumbo links need the store's own product numbers. PrijsProfeet returns "the retailer's own SKU identifier" per product [C], which probably fits [U]. This is the fallback if FIU says no.

### Prices: every route found

| Route                                                                | Stores                                             | Cost                                                                                                                      | Terms                                                                                |
| -------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **PrijsProfeet Free**                                                | Offers for 20 chains, not Picnic                   | €0                                                                                                                        | Commercial use allowed, with a linked credit on every screen that shows the data [C] |
| **PrijsProfeet Pro**                                                 | Adds regular prices and matching, not Lidl, Picnic | €49 a month excluding VAT, from an extract of [October](https://www.prijsprofeet.nl/en/api) [R]. 14-day trial, tests only | No credit needed. No copying of the whole database, no passing the data on [C]       |
| **[Superscanner](https://superscanner.nl/supermarkten/)**            | At least 7 Dutch chains including **Picnic**       | By quote                                                                                                                  | Made for retailers. Whether an app may show the data: [U]                            |
| **[Pepesto](https://www.pepesto.com/pricing/)**                      | AH, Jumbo, PLUS                                    | €79 a month for at least six months; €4.80 per full store [C]                                                             | Puts the store's objections on the app (earlier study)                               |
| **[Apify](https://apify.com/harvestedge/dutch-supermarkets-all-11)** | 11 chains, not Picnic                              | $5 per 1,000 results [R]                                                                                                  | A scraper for hire. The legal risk stays with Maal                                   |
| **Checkjebon**                                                       | 12 chains                                          | €0                                                                                                                        | MIT, but stale. Do not use                                                           |
| **Collect ourselves**                                                | All                                                | Hosting and constant repair                                                                                               | Depends on the store, see below                                                      |

### The apps' own APIs, as open source projects use them

All of these copy a store's private app or website API. None has the store's permission.

| Store                          | Project and licence                                                                                                                        | Last commit              | Signs in as the customer?                                  | How often it broke                                                                                                                                                                                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AH                             | [appie-go](https://github.com/gwillem/appie-go), AGPL-3.0                                                                                  | 23 Dec 2026              | For lists and orders. Product search works without         | Four repairs in 2026: login [June](https://github.com/gwillem/appie-go/issues/26) (fixed in August) and [November](https://github.com/gwillem/appie-go/issues/34), [product details](https://github.com/gwillem/appie-go/pull/35), [lists](https://github.com/gwillem/appie-go/pull/42) [C] |
| Jumbo                          | [jumbo-mcp](https://github.com/CAPeddle/jumbo-mcp), MIT; [jumbo-cli](https://github.com/DanielOostdam-Create/jumbo-cli), AGPL-3.0          | 6 Dec 2026; 27 Mar 2026  | Yes                                                        | The older mobile API [stopped working](https://github.com/bartmachielsen/SupermarktConnector/issues) several times and is now gone [R]                                                                                                                                                      |
| Picnic                         | [picnic-api](https://github.com/MRVDH/picnic-api), MIT; [python-picnic-api](https://github.com/codesalatdev/python-picnic-api), Apache-2.0 | 29 Dec 2026; 28 Dec 2026 | Yes, with email, password and a text code. Also for prices | At least six format changes between 20 October and 23 December 2026. One user was [blocked for 11 hours](https://github.com/MRVDH/picnic-api/issues/91) after a busy day [C]                                                                                                                |
| Lidl                           | [lidl-plus](https://github.com/Andre0512/lidl-plus), MIT; [lidlplus-api](https://github.com/zsobix/lidlplus-api), GPL-3.0                  | 14 Aug 2024; 11 Aug 2026 | Yes. Receipts and coupons, **no shopping list**            | Login has been [broken since 2024](https://github.com/Andre0512/lidl-plus/issues/24) in the first project [C]                                                                                                                                                                               |
| ALDI, Dirk, DekaMarkt          | [go-supermarket-koopjes](https://github.com/ltpitt/go-supermarket-koopjes), no licence found                                               | 21 Nov 2026              | No. Reads offers from public pages                         | Too new to say. It leaves out Jumbo, PLUS and Vomar as too fragile [C]                                                                                                                                                                                                                      |
| PLUS                           | [plus-wrapper](https://github.com/RinseV/plus-wrapper)                                                                                     | [U]                      | [U]                                                        | "No longer works as of November 2023" [R]                                                                                                                                                                                                                                                   |
| Hoogvliet, SPAR, Vomar, Poiesz | No client that fills a basket was found                                                                                                    |                          |                                                            | [U]                                                                                                                                                                                                                                                                                         |

AGPL and GPL code can't go into Maal without taking over that licence.

## 3. What the terms say

All read on 2026-12-29 unless noted.

| Store                                                                                                                                             | In their own words                                                                                                                                                                                                   | If the store objects                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [Albert Heijn](https://static.ah.nl/binaries/ah/content/assets/ah-nl/core/legal/alg-vw-b2c-ah-nl-2026-08-05ii1057000.11057002.1.pdf), August 2026 | "Uw Account is uitsluitend voor eigen gebruik. U dient er zelf voor te zorgen dat derden geen toegang krijgen tot uw Account" (article 10). Reuse only "voor persoonlijk gebruik" (14). No scraping clause found [C] | Can block the account (articles 40 and 43)                                |
| [Jumbo](https://www.jumbo.com/dam/service/algemene-voorwaarden/20250410_Algemene_en_aanvullende_voorwaarden_Jumbo_B2C.pdf), April 2025            | No tools "via robots of op enigerlei andere wijze te spideren, scrapen, doorzoeken" (9.3). From the earlier study; Jumbo's site did not answer this time                                                             | Can block the account (article 11)                                        |
| [Picnic](https://picnic.app/nl/algemene-voorwaarden/), 14 December 2026                                                                           | No tools "die erop gericht zijn door Picnic toegankelijk gemaakte informatie over te nemen, te spideren, te scrapen, te doorzoeken" (15). No reverse engineering of the app [C]                                      | Can block or delete the account, and blacklist after repeated misuse (16) |
| [Dirk](https://www.dirk.nl/algemene-voorwaarden), undated                                                                                         | No tools "gericht […] op het overnemen van enige via de Website en de App toegankelijk gemaakte informatie", nor to "spideren, scrapen, doorzoeken" [C]                                                              | Can block or delete a Mijn Dirk account                                   |
| [PLUS](https://www.plus.nl/voorwaarden/aanvullende-voorwaarden), undated                                                                          | Copying needs permission, "behalve voor persoonlijk huishoudelijk gebruik" (5.1). Nothing on automated tools [C]                                                                                                     | No clause on blocking found                                               |
| [Hoogvliet](https://www.hoogvliet.com/algemene-voorwaarden), undated                                                                              | No copying or publishing without permission, "behalve voor persoonlijk gebruik" [C]                                                                                                                                  | Not found                                                                 |
| [ALDI app](https://www.aldi.nl/online-services/aldi-app/algemene-voorwaarden.html), undated                                                       | "uitsluitend voor persoonlijk gebruik" (3.1) and "niet voor commerciële doeleinden" (3.3). These cover the Scan & Go app. Website terms: [U]                                                                         | Can block access (2.5)                                                    |
| [Lidl Plus](https://www.lidl.nl/static/assets/Deelnamevoorwaarden-Lidl-Plus-April-2026-2169180.pdf), April 2026                                   | "Deelname is alleen toegestaan voor privégebruik" (article 2). "Het is verboden om andere personen toegang te geven tot uw account" (3) [C]. Nothing on scraping found. Website terms on reuse: [U]                  | Can end the membership                                                    |
| SPAR, Vomar, DekaMarkt, Poiesz                                                                                                                    | No clause on reuse found in the pages that opened                                                                                                                                                                    | [U]                                                                       |

## 4. The law on collecting prices

This is not legal advice. A lawyer should check it before Maal collects anything itself.

### Fairly settled

- **Database right protects the work of collecting, not of creating.** A database counts only with a "substantiële investering" in collecting, checking or presenting data. Money spent creating the data doesn't count. The Amsterdam court [repeated this on 20 October 2026](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:GHAMS:2026:2977), when news publishers lost that part of their case. They did win on copyright. [C]
- **An owner may restrict an unprotected database by contract** ([Ryanair v PR Aviation, C-30/14](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62014CJ0030)). [C]
- **That needs a contract first.** The same case went back to the Hague court. It ruled in [2018](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:GHDHA:2018:61) that visiting a site automatically, with the terms linked on the page, does not mean accepting them. It judged under Irish law and added that this "onder Nederlands recht niet anders zou zijn" (96). The Supreme Court [left it standing in 2019](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:HR:2019:1445), without giving reasons. [C]
- **An account changes that.** Whoever signs up or orders has accepted the terms. This is why reading Picnic is the weakest case: it reportedly shows prices [only after signing in](https://boodschappenvergelijk.nl/) [R].
- **Using someone else's login to see prices is unlawful.** A provisional ruling of March 2026 treats it as [computer trespass, a crime](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:RBZWB:2026:2359), at €10,000 per breach. It concerned a competitor in a closed portal, not a customer who gave permission. [C]
- **The Data Act doesn't help.** [Article 43](https://eur-lex.europa.eu/eli/reg/2023/2854/oj) removes database right only for data from connected products, such as sensors. Recital 112 says other databases keep it. Shop prices are not such data, which is my reading. [C]

### Not settled

- **Does a store's price list have database right?** Two rulings point to no:
  - The Amsterdam court found in [2012](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:GHAMS:2012:BW0096) that Ryanair's flight data was mainly its own sales channel (4.13). [C]
  - The Arnhem court allowed a site to [copy estate agents' listings every night](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:GHARN:2006:AY0089) in 2006. That was a provisional ruling, and the site copied little and linked back. [C]

  One points the other way: the Supreme Court held in [2002](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:HR:2002:AD9138) that a database that is a by-product of the main business can still be protected. [C]

- **If it does, may Maal copy it?** [CV-Online Latvia, C-762/19](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62019CJ0762) says the owner can forbid it only where it is "a risk to the possibility of redeeming that investment". Courts must also weigh that comparison services help competition and price transparency (41 to 47). A judge decides per case. [C]
- **Do an app's hidden addresses count as public?** No ruling found. [U]
- **Photos and descriptions** can have copyright, even where prices don't. Maal should show neither.
- **Is Maal liable for data it buys?** PrijsProfeet's terms leave this open and limit its own liability to what was paid. [C]

**My reading:** collecting prices from public pages is easier to defend than the earlier study suggested. It is still a poor choice: €49 a month costs less than keeping a dozen scrapers alive, and far less than one letter from a store's lawyer.

## 5. Matching a list line to a product

"900 g rice" is linked to a food in Maal's catalog, so Maal knows its Dutch name and amount.

| Step                                    | Who does it                                                                                                                                                                                                                                                                                          |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Turn the line into Dutch: "900 g rijst" | Maal. PrijsProfeet reads only Dutch for Dutch stores [C]. FIU reads Dutch, English, German and French [C]                                                                                                                                                                                            |
| Find the product per store              | PrijsProfeet's [ingredient matching](https://github.com/PrijsProfeet/supermarkt-api/blob/main/docs/receptregels.md) returns the best product, two alternatives, the number of packs and the price. It picked the right main product in 94.5% of its own blind test [C, the seller's own measurement] |
| Compare fairly                          | On unit price per kilo, litre or piece, which it returns [C]                                                                                                                                                                                                                                         |
| Same brand product at another store     | On barcode. Reported coverage: AH 95%, Jumbo 99%, PLUS 100%, Dirk 99%, ALDI and Vomar none [R]                                                                                                                                                                                                       |
| Store brands                            | Never on barcode, as each chain has its own. The food links them                                                                                                                                                                                                                                     |
| Put it in a basket                      | FIU chooses the products itself. **So the basket can differ from the product and price Maal showed**                                                                                                                                                                                                 |

Rules that follow:

- Match foods, not free text. A line without a known food gets no price.
- Always show how many lines were found next to a total: "18 of 22".
- Compare barcode **and** pack size. Albert Heijn uses one barcode for a bottle and its six-pack [C].
- Don't trust "gluten free" or "vegan" labels for allergies. PrijsProfeet derives them automatically and calls them "indicative, not guaranteed" [C].

## 6. What to build, in order

### Level 1: works today, without asking anyone

| Step                                                                                                                       | Needs from Mia                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1. **Share list** and ticking off in the aisle, for every store. Part of [#345](https://github.com/mia-cx/maal/issues/345) | Nothing                                                                                            |
| 2. **This week's offers** next to matching list lines, for every store except Picnic                                       | A free PrijsProfeet key, and a yes to "Aanbiedingen via PrijsProfeet" with a link on those screens |
| 3. **Search link per item** for Albert Heijn and Jumbo, until step 4 works                                                 | A few taps on an iPhone and an Android phone                                                       |

### Level 2: needs a deal or a paid supplier

| Step                                                                   | Needs from Mia                                                    |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 4. **Filled basket** at Albert Heijn, Jumbo and PLUS through FIU       | Send the email below, then decide on its price and on paid brands |
| 5. **Regular prices** and the cost of a list, through PrijsProfeet Pro | Send the email below, then about €49 a month                      |
| 6. **Picnic**, for lists and prices                                    | Send the email below, and an Awin account for the commission      |
| 7. **Albert Heijn's own button**, only if FIU says no                  | An application to its partner programme                           |

### Level 3: technically possible, but against the store's terms

**Don't build these.**

- Signing in as the customer at Albert Heijn, Jumbo or Picnic. Albert Heijn's terms forbid giving others access to an account. Jumbo's and Picnic's ban the tools themselves.
- Reading prices from Jumbo, Picnic, Dirk or Crisp with our own collector.
- Getting around a store's bot protection, for any store.

**In between:** collecting offers ourselves from Albert Heijn, PLUS, Hoogvliet, ALDI or Lidl. Their terms restrict reuse or say nothing that was found, and the law is open. The undocumented Albert Heijn and Jumbo basket links belong here too. Not needed while levels 1 and 2 work.

### Decisions for Mia

1. **May FIU put paid brands in a household's basket?** Maal's own rule is a visible "Gesponsord door [merk]" label and one switch that turns it off. FIU's paid products follow FIU's rules. Recommended: only with brands switched off, or with Maal's label.
2. **Start paying for regular prices now, or after offers prove useful?** Recommended: after.
3. **Rule out store logins for good?** Recommended: yes.

## 7. The shape in Maal

Two small seams, because the party that fills baskets and the party that knows prices are different companies.

```ts
/** What Maal can do with one store. Data, not a class per store. */
type Store = {
	id: 'albert-heijn' | 'jumbo' | 'plus' | 'lidl' | 'aldi' | 'picnic' /* … */;
	list: 'basket' | 'search' | 'aisle';
	prices: 'regular' | 'offers' | 'none';
};

/** Fills a basket. FIU is the only implementation at first. */
type BasketFiller = (store: Store['id'], lines: string[]) => Promise<URL>;

/** Reads one night of prices for the catalog's foods. PrijsProfeet at first. */
type PriceSource = (foods: CatalogFood[]) => Promise<StorePrices[]>;
```

### Prices: one small file per store, every night

1. The Worker already runs a job every night. After PrijsProfeet's update (ready around 07:05), a second one fetches prices **for Maal's own catalog, not for households**.
2. With Pro, 488 foods in three common amounts is 1,464 lines: 30 requests of 50 lines. The limit is 10,000 lines a day [C]. On the free plan, the job fetches the running offers and matches them to foods by name.
3. It writes one file per store to R2 and replaces it each night. No price table in D1 and no history. A file should stay around a few hundred kilobytes (my estimate, not measured).
4. A device downloads only the files of the stores a household chose, then does all matching and adding up itself, also offline.

This costs the same for ten households as for a hundred thousand: at 1,000 households, about 5 cents each a month. Cloudflare's part stays within the allowance the [earlier study](grocery-price-index.md) worked out.

PrijsProfeet's terms add three rules [C]:

- Show a price as current for at most 24 hours. After that, show its date.
- Delete everything within 14 days after the plan ends, so each file carries an expiry date that devices respect.
- Keep prices out of exports and MCP. Get written permission for the files the app downloads, because the terms forbid passing the data on.

### Baskets: only when someone taps

1. The person taps "Albert Heijn". The device sends the store and the open lines to the Worker: "900 g rijst", no names, meals, notes or household ID.
2. The Worker holds FIU's key, asks for a link and returns it. It stores and logs nothing. FIU allows 60 of these requests a minute for all of Maal [C].
3. The store opens with a filled basket. The person checks and pays there.
4. If anything fails, Maal offers the list as text. This is also the answer when a store is down.

### What each request reveals

| Action        | Who learns what                                                                                                                                                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Share list    | Nobody but the person it is sent to                                                                                                                                                                                                       |
| Seeing prices | Maal's server sees which store's file is fetched. PrijsProfeet sees nothing about any household                                                                                                                                           |
| Search link   | The store sees that one item                                                                                                                                                                                                              |
| Filled basket | FIU sees the list, and the person's IP address when they open the link. A list can hint at an allergy or illness. FIU's links are made to last, and [no way to delete one](https://foodinfluencersunited.com/llms-full.txt) is documented |

The privacy policy must name FIU before baskets launch.

## 8. Emails for Mia to send

### Food Influencers United, info@foodinfluencersunited.com

> **Onderwerp: Any to Basket voor een app met boodschappenlijsten**
>
> Hoi,
>
> Ik maak Maal, een weekplanner voor huishoudens. De app maakt een boodschappenlijst van wat mensen gaan koken. Ik wil ze die lijst met één tik in hun mandje bij Albert Heijn, Jumbo of PLUS laten zetten, en daar lijkt Any to Basket precies voor gemaakt. Deze functie wordt gratis voor iedereen.
>
> Ik heb een paar vragen:
>
> 1. Wat kost het, en wat verdient een app per gevuld mandje?
> 2. Bij ons maakt elk huishouden steeds een nieuwe lijst, geen vast recept. Past dat, en is de limiet van 60 verzoeken per minuut te verhogen?
> 3. Kunnen merkproducten waarvoor betaald is uit, per app of per huishouden? En hoe zijn ze herkenbaar?
> 4. Kan een link na een dag verlopen of verwijderd worden? Een lijst kan iets zeggen over iemands gezondheid.
> 5. Wie is verantwoordelijk voor die gegevens, en hebben jullie daar een overeenkomst voor?
> 6. Kunnen wij zelf een product meesturen, bijvoorbeeld op barcode, zodat het mandje klopt met wat wij laten zien?
> 7. Werkt het ook als de app van de supermarkt op de telefoon staat?
> 8. Komen er winkels bij, zoals Picnic of Hoogvliet?
>
> Mag ik toegang tot de bèta om het te proberen?
>
> Groet,
> Mia

### PrijsProfeet, info@prijsprofeet.nl

> **Onderwerp: Mag dit met Pro? Prijzen in een weekplanner**
>
> Hoi,
>
> Ik maak Maal, een weekplanner met een boodschappenlijst. Ik wil beginnen met jullie aanbiedingen op het gratis plan, met bronvermelding, en later met Pro de gewone prijzen laten zien. Ik wil zeker weten dat mijn opzet binnen de voorwaarden past:
>
> 1. Elke nacht vraagt onze server via `/match/ingredients` de prijzen op van de ongeveer 500 ingrediënten in onze app, in een paar hoeveelheden. Dat zijn zo'n 1.500 regels. Is dat normaal gebruik?
> 2. De app werkt ook zonder internet. Daarom haalt elk toestel per winkel een klein bestand op met alleen die prijzen, met de datum erbij en een vervaldatum. Mag dat, ook als iemand geen account heeft?
> 3. Klopt het dat Pro nog € 49 per maand kost?
> 4. Is het artikelnummer in `shelf_id` hetzelfde nummer als in de webwinkel van de keten?
> 5. Heeft een supermarkt ooit bezwaar gemaakt, en wat betekent dat dan voor jullie afnemers?
> 6. Staat Picnic op de planning?
>
> Groet,
> Mia

### Picnic, partners@picnic.nl

> **Onderwerp: Weekmenu's uit een andere app in het Picnic-mandje**
>
> Hoi,
>
> Ik maak Maal, een weekplanner voor huishoudens. Mensen plannen hun maaltijden en krijgen daar een boodschappenlijst bij. Een deel van hen bestelt bij Picnic en typt die lijst nu over.
>
> Ik zou dat graag goed regelen, met jullie toestemming en zonder ooit om iemands inloggegevens te vragen:
>
> 1. Kan een app een lijst of recept openen in de Picnic-app, bijvoorbeeld met een link?
> 2. Telt zo'n recept mee voor de receptvergoeding in jullie Awin-programma?
> 3. Jullie schrijven daar dat prijsfeeds op de planning staan. Wanneer, en mogen wij meedoen aan een proef?
>
> Ik laat graag zien hoe het eruitziet.
>
> Groet,
> Mia

### Albert Heijn, partnerprogramma@ah.nl, only if FIU says no

The address comes from [forum posts](https://affiliateheld.nl/community/onderwerp/affiliate-met-albertheijn/) of 2023, where people also report no reply [R].

> **Onderwerp: Koopknop voor een app met weekmenu's**
>
> Hoi,
>
> Ik maak Maal, een weekplanner met een boodschappenlijst. Ik wil mensen hun lijst met één tik in hun mandje bij Albert Heijn laten zetten.
>
> 1. Bestaat de koopknop voor receptensites nog, en mag een app hem gebruiken?
> 2. Mogen wij daarvoor links maken naar `ah.nl/mijnlijst/add-multiple`? Werken die ook als de AH-app geïnstalleerd is?
> 3. Is er een productfeed met artikelnummers en prijzen, en mogen wij die prijzen tonen naast die van andere winkels?
>
> Groet,
> Mia

## 9. Not found out

- What FIU costs and pays, and whether paid brands can be switched off.
- PrijsProfeet's current Pro price and its exact coverage per store. Its website refuses automated reading.
- Whether any basket link works on an iPhone and on Android with the store's app installed. This needs a person with an account.
- Whether Albert Heijn still gives out its button and feeds to new partners.
- Who supplies the "official" feeds that Supermarktscanner mentions.
- How ZoGoedkoop and Boodschappie get Picnic's prices.
- The current terms of Jumbo, and any website terms of Vomar, DekaMarkt, Poiesz, Lidl and ALDI on reuse.
