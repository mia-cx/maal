# Grocery price and discount index

Research date: 2026-12-25. All pages, terms and laws were read on this date.

## Answer

1. **Yes for discounts, from one supplier, with conditions.** PrijsProfeet's free API covers weekly offers for six of the seven stores (not Picnic) and allows commercial use with a visible credit.
2. **Yes for a week's cost, but only partly.** Its paid plan adds regular prices for Albert Heijn, Jumbo, Plus, Dirk and Aldi. It has none for Lidl, and Picnic is not in its list.
3. **No store offers an official public price feed that I could find.** Every multi-store source collects prices from shop websites, apps or leaflets.
4. **Do not build on Checkjebon.** This is the main open dataset. Its Albert Heijn and Plus prices have not changed since at least 3 December 2025.
5. **Do not collect prices from the shops ourselves.** Picnic's terms forbid it, Albert Heijn's restrict reuse, and EU law leaves the outcome to a judge.
6. **Cloudflare costs almost nothing.** About 113,000 prices a day fits inside the Workers Paid allowance. The data licence is the real cost.
7. **Smallest version:** a private price book. A household saves the prices it pays, and Maal totals the week from those. Add weekly offers second.

Labels: **[C]** confirmed in a primary source. **[R]** reported by a secondary source, a search extract, or a vendor about itself. **[U]** unknown. This is not legal advice.

The links to EUR-Lex and wetten.overheid.nl open the readable versions. I read the same texts through the official
machine endpoints of the EU Publications Office and the Dutch government.

## 1. Sources for the Netherlands

### Official feeds

- **[R]** PrijsProfeet states that no Dutch or Belgian supermarket offers an official public API ([README](https://github.com/PrijsProfeet/supermarkt-api)). It sells an alternative, so it is not neutral.
- **[U]** Private feeds for partners or affiliates may exist. I found no public page describing one.

### Sources compared

| Source                                                                        | Coverage of the seven stores                     | Freshness                               | Licence                                                                                                                                                   | Cost                                                                                               | Conditional offers                                                                        |
| ----------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [PrijsProfeet Free](https://github.com/PrijsProfeet/supermarkt-api)           | Offers for all except Picnic [R]                 | Nightly [R]                             | [Own terms](https://github.com/PrijsProfeet/supermarkt-api/blob/main/voorwaarden/api-voorwaarden.en.md); commercial use with a credit on every screen [C] | €0 [C]                                                                                             | Yes: 1+1, multi-buy, member price, card needed. No personal offers seen in the fields [C] |
| PrijsProfeet Pro                                                              | Adds regular prices, except Lidl and Picnic [R]  | Nightly [R]                             | Same terms, no credit needed [C]                                                                                                                          | [€49 a month](https://www.prijsprofeet.nl/en/api) [R]                                              | Same                                                                                      |
| PrijsProfeet Business                                                         | Adds regular price history [C]                   | Nightly [R]                             | Same terms, one-year contract [C]                                                                                                                         | [€299 a month](https://github.com/PrijsProfeet/supermarkt-api/blob/main/CHANGELOG.md) [C]          | Same                                                                                      |
| [Checkjebon](https://github.com/supermarkt/checkjebon)                        | No Picnic; Aldi empty [C]                        | Stopped 12 December 2026; see below [C] | MIT [C]                                                                                                                                                   | €0                                                                                                 | No offer fields [C]                                                                       |
| [Zenodo 19220002](https://zenodo.org/records/19220002)                        | Albert Heijn, Jumbo, Plus, Lidl [C]              | One snapshot, March 2026 [C]            | CC BY 4.0 [C]                                                                                                                                             | €0                                                                                                 | Not stated                                                                                |
| [Open Prices](https://prices.openfoodfacts.org/about)                         | 534 Dutch prices in total [C]                    | When a volunteer adds one               | ODbL [R]                                                                                                                                                  | €0                                                                                                 | Not checked                                                                               |
| [Pepesto](https://www.pepesto.com/supermarkets/)                              | Albert Heijn, Jumbo, Plus [C]                    | On request                              | [Terms](https://www.pepesto.com/api-terms/): keep product data 7 days at most [C]                                                                         | [From €79 a month, six months minimum](https://www.pepesto.com/pricing/); €4.80 per full store [C] | Promotions endpoint; detail not checked                                                   |
| [Apify, "griffie"](https://apify.com/griffie/albert-heijn-jumbo-dirk-scraper) | Albert Heijn, Jumbo, Dirk, Aldi; Lidl partly [R] | On request                              | User must comply with the shops' terms [C]                                                                                                                | From $1 per 1,000 products [C]                                                                     | Yes, including Bonus and Lidl Plus [R]                                                    |

PrijsProfeet's website blocks automated reading. I read the terms and specification from its public GitHub repository instead. The €49 price comes from a search extract that was about ten weeks old.

### Checkjebon is stale

I compared the file of 12 December 2026 with older copies from the project's own history. **[C]**

| Store        | Products | Price changes since 3 Dec 2025 | Price changes since 15 Sep 2026 |
| ------------ | -------- | ------------------------------ | ------------------------------- |
| Albert Heijn | 16,173   | 0                              | 0                               |
| Plus         | 16,129   | 0                              | 0                               |
| Dirk         | 7,438    | 786                            | 0                               |
| Jumbo        | 15,443   | 5,666 of 9,336 shared products | 3,408 of 12,910                 |
| Lidl         | 23,725   | 5,246 of 17,847                | 3,082 of 22,070                 |
| Aldi         | 0        | n/a                            | n/a                             |

- Users reported the same problem in [issue 24](https://github.com/supermarkt/checkjebon/issues/24) and [issue 26](https://github.com/supermarkt/checkjebon/issues/26). Neither had an answer from the maintainers.
- The file carries no date per price, so an app cannot detect this.
- The MIT licence covers the project's own rights. It cannot grant rights that belong to the shops.

### What PrijsProfeet's terms mean for Maal

Version 1.21, 23 December 2026. The [Dutch text](https://github.com/PrijsProfeet/supermarkt-api/blob/main/voorwaarden/api-voorwaarden.md) prevails. **[C]**

| Term                                                                                                  | Effect on a local-first app                                                         |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| "do not cache price data for longer than 24 hours" for prices shown as current                        | An offline device must show the date it saw a price, or hide the price              |
| "delete the data obtained through the API within 14 days" after a plan ends                           | Copies on people's devices need an expiry date                                      |
| No passing on the data as a file, feed or API                                                         | Leave it out of portable archives and MCP exports                                   |
| Fetching running offers in full is allowed; "walking through the catalogue product by product" is not | An offers copy is fine. A daily copy of all regular prices needs written permission |
| Liability is limited to 12 months of fees, and excluded on Free                                       | The shops' legal risk stays with Maal                                               |
| "no ties with the chains" (article 6)                                                                 | This is not a licence from the shops                                                |

The seller is a sole proprietorship. Its public repository dates from August 2026. Treat it as a supplier that may disappear.

PrijsProfeet also has a [beta endpoint](https://github.com/PrijsProfeet/supermarkt-api#receptregels-naar-schapproducten) that takes recipe lines and returns a product and total per store. It reports how many lines it found, which is the honest way to show a total. **[C]**

### Leaflets

- **[R]** Folderz says chains and brands deliver leaflets to it ([Folderz](https://www.folderz.nl/categorieen/supermarkt)). Reclamefolder receives them [through Publitas](https://www.publitas.com/integrations/reclamefolder/).
- **[U]** I found no public price or data licence for either.
- A leaflet lists offers only. It cannot price a full week of meals.

## 2. Product data

### From "flour" to a product

| Source                                                                                                                 | What it gives                                                 | Dutch coverage                                                    | Licence and cost                                                       |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [Open Food Facts](https://world.openfoodfacts.org/terms-of-use)                                                        | Barcode, name, brand, size, categories                        | 118,297 products sold in the Netherlands; 248 marked complete [C] | ODbL: credit, and share derived databases under the same licence [C]   |
| [GS1 Basic Product Data API](https://www.gs1.nl/kennisbank/data-services/beschikbare-apis/basic-product-data-out-api/) | Barcode, brand, description, image, category, net content [C] | Store brands: [U]                                                 | Free to 180,000 calls a year, then €5,202; GS1 membership required [C] |
| PrijsProfeet                                                                                                           | Barcode, size, unit price, own category [C]                   | Aldi publishes no barcode [C]                                     | See section 1                                                          |

Open Food Facts is thin on store tags. It tags 2,110 products to Albert Heijn, 1,029 to Jumbo, 325 to Lidl, 137 to Plus and 94 to Dirk. The brand tag "Jumbo" has 9,020. My queries for the Aldi store tag and Albert Heijn brand tags got no answer, so those counts are unknown. **[C]**

A workable link, using Maal's existing catalog:

1. A **food** ("wheat flour") stays the global catalog entry.
2. A **product** has a barcode, brand and net content, and points to one food.
3. A **price** belongs to a product, a store and a date.
4. Compare price per kilo, litre or piece. Use Maal's food weights to turn "2 cups" into grams.

Two traps:

- A barcode is not always one pack. Albert Heijn lists a bottle and its six-pack under the same barcode ([specification](https://github.com/PrijsProfeet/supermarkt-api/blob/main/openapi.json)). **[C]**
- Store brands have different barcodes in each chain, so barcodes cannot match them. Matching has to run through the food.

Mixing Open Food Facts data into Maal's catalog may trigger its share-alike duty. Keep it in a separate table until a lawyer confirms.

### What stores must show

- Shops must show the selling price and the unit price ([Directive 98/6, article 3](https://eur-lex.europa.eu/eli/dir/1998/6/oj)). Dutch law repeats this in the [Besluit prijsaanduiding producten, article 3](https://wetten.overheid.nl/BWBR0015104/), with exceptions. **[C]**
- An advertisement that states a price must follow the same rules (article 5). **[C]**
- A "was" price must be the lowest price of at least the previous 30 days (article 5a). Fresh fruit, vegetables, dairy, meat and fish are among the exceptions ([Staatscourant 2022, 34183](https://zoek.officielebekendmakingen.nl/stcrt-2022-34183.html)). **[C]**

These rules oblige shops to inform shoppers. They do not oblige shops to supply data to others.

## 3. The law on collecting prices

### Database right

[Directive 96/9, article 7](https://eur-lex.europa.eu/eli/dir/1996/9/oj) protects a database that took a "substantial investment in either the obtaining, verification or presentation of the contents". It also forbids "repeated and systematic extraction" of small parts when that conflicts with normal use. The Dutch version is the [Databankenwet](https://wetten.overheid.nl/BWBR0010591/). **[C]**

| Ruling                                                                                                                      | What it says                                                                                                                                                                 | Meaning for a price index                                                                    |
| --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [British Horseracing Board, C-203/02](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62002CJ0203), par. 31 to 36 | Money spent creating data does not count. Separate investment in collecting, checking or presenting it can                                                                   | A shop sets its own prices, which weakens its claim. Its product catalogue may still qualify |
| [Innoweb v Wegener, C-202/12](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62012CJ0202)                        | A site that passes searches to another site's search engine in real time, with similar functions and ordering, reuses a substantial part                                     | Do not search shop sites live for users                                                      |
| [Ryanair v PR Aviation, C-30/14](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62014CJ0030)                     | If a database has no protection, the directive does not stop its owner from limiting use by contract                                                                         | Winning on database right does not beat the website terms                                    |
| [CV-Online Latvia, C-762/19](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62019CJ0762), par. 41 to 47          | Copying can be forbidden where it is "a risk to the possibility of redeeming that investment". Courts must also weigh the value of aggregators, including price transparency | The best argument for a comparison site, but a judge decides case by case                    |

In the Dutch Ryanair case, the Supreme Court assumed that PR Aviation had ticked a box accepting the terms ([ECLI:NL:HR:2014:88](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:HR:2014:88), 3.1). Whether merely visiting a shop's site binds a visitor is a question for a lawyer. **[C]**

### Store terms

| Store            | What the text says                                                                                                                                                                                                                                                                                                  | Status |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Albert Heijn     | Without permission, no one may publish, copy or edit the information on the website, "behalve voor persoonlijk gebruik" ([terms, part II, article 14](https://static.ah.nl/binaries/ah/content/assets/ah-nl/core/legal/alg-vw-b2c-ah-nl-2026-08-05ii1057000.11057002.1.pdf)). The website blocked automated reading | [C]    |
| Picnic           | Forbids tools made to "spideren" or "scrapen", and repeated small extractions ([terms, September 2024, article 12](https://d2jxuf8ovdiw8x.cloudfront.net/uploads/sites/18/2024/10/Picnic-algemene-voorwaarden-Deel-II-Sep-2024.pdf)). A newer version may exist                                                     | [C]    |
| Jumbo            | [Terms of August 2025](https://www.jumbo.com/dam/service/jumbo-extra/20250826-Algemene-en-aanvullende-voorwaarden-Jumbo-B2C.pdf) mention "een substantieel gedeelte van de inhoud". The site did not answer, so I have not read the clause                                                                          | [R]    |
| Plus             | General copyright clause; no scraping clause in the extracts ([terms](https://www.plus.nl/voorwaarden/algemene-voorwaarden))                                                                                                                                                                                        | [R]    |
| Lidl, Aldi, Dirk | No clause found                                                                                                                                                                                                                                                                                                     | [U]    |

Dirk's robots.txt allows everything, and those of Lidl and Aldi block only some paths. A robots file is not a licence. **[C]**

### Dutch cases

- I found **no Dutch ruling on collecting supermarket prices**. **[U]**
- A 2026 ruling banned a wholesaler from collecting a rival's prices [behind a customer login](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:RBZWB:2026:2359). Each breach costs €10,000, up to €100,000. The judge separated this from the public website. Never use a customer login to collect prices. **[C]**

Two cases show what a fair supermarket comparison needs. Both were between shops. **[C]**

| Case                                                                                                | Lesson                                                                                                                                |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [Albert Heijn v Edah, 2003](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:RBAMS:2003:AN9389) | Name the exact products, sizes and dates. A saving on this basket is fine to state. "Always cheaper" is not                           |
| [Albert Heijn v Dirk, 2012](https://deeplink.rechtspraak.nl/uitspraak?id=ECLI:NL:RBAMS:2012:BV2530) | Check borrowed prices. Do not compare organic with ordinary. Leave a missing product out of both totals. Use prices from the same day |

### Rules for a comparison feature

- Comparative advertising must compare like with like, objectively, on verifiable features ([Directive 2006/114, article 4](https://eur-lex.europa.eu/eli/dir/2006/114/oj)). Whether an independent app counts as an advertiser here is a question for a lawyer. **[C]**
- Undisclosed payment for a higher place in search results is always unfair ([Directive 2005/29, annex I, 11a](https://eur-lex.europa.eu/eli/dir/2005/29/2022-05-28)). **[C]**
- The Dutch regulator's [guideline of May 2024, chapter 8](https://www.acm.nl/system/files/documents/acm-leidraad-bescherming-online-consument.pdf) says to: **[C]**
  - explain the main ranking factors next to the results;
  - label paid places, for example "betaalde positie";
  - follow the user's own sorting and filters;
  - never leave out relevant results.

For Maal this means: show the date, the products and "18 of 22 ingredients found" beside every total, and never sell a position.

## 4. The conflict with partnerships

| Example                                                                                                                    | Works with shops                                                                                                                                                        | Compares prices                             | What it shows                                                               |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------- |
| [Trolley (UK)](https://www.trolley.co.uk/terms/)                                                                           | Its terms allow commission from listed shops. Its [revenue page](https://www.trolley.co.uk/help-guide/how-do-you-generate-revenue/3660) names Awin, eBay and Amazon [C] | Yes                                         | Doing both is possible through affiliate links, not shop contracts          |
| [Bring! (Switzerland)](https://www.bringlabs.com/en/retail)                                                                | Sells offer placement to Lidl, ALDI, REWE, Migros and others [C]                                                                                                        | Not mentioned on its page for retailers [C] | Shops pay to have their offers matched to a shopping list                   |
| [Jow (France)](https://happyparrain.com/magasins-compatibles-jow-liste/)                                                   | Fills baskets at seven chains [R]                                                                                                                                       | [U]                                         | A meal planner can work with many rival chains                              |
| [mySupermarket (UK)](https://www.moneysavingexpert.com/news/2020/02/mysupermarket-site-and-app-set-to-close-on-sun-1-mar/) | Sent users to shops to pay [R]                                                                                                                                          | Yes                                         | Closed in 2020 for "other business areas". No evidence that shops forced it |
| [Spaartje (Netherlands)](https://spaartje.com/)                                                                            | None stated. It says it uses only public information [C]                                                                                                                | 13 chains, including all seven here [C]     | A rival already does this without announced deals                           |

- I found **no example** of a Dutch shop ending a partnership, or sending a legal demand, over price comparison. Absence from public sources proves little. **[U]**
- Austrian comparison sites told their regulator that unclear law, shop terms and possible blocking were their main obstacles ([BWB paper, 2023](https://www.bwb.gv.at/fileadmin/user_upload/Fokuspapier_Preisvergleichsplattformen_Sept_2023_barrierefrei_14.09.2023.pdf)). **[C]**

My reading, not a finding: matching offers to a plan helps a shop sell, while ranking whole baskets makes it lose. Offers are therefore the safer first public feature. A shop could also make "no comparison" a contract term, so decide what Maal will refuse before the first talk.

## 5. Other countries

| Country | What exists                                                                                                                                                                                                                                                                                                                               | Usable by Maal                   |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Croatia | Shops publish price lists as XML or CSV. The [2025 decision](https://narodne-novine.nn.hr/clanci/sluzbeni/2025_05_75_979.html) required barcodes, unit prices, offers and access for automated tools [C]. A [new rule](https://cms.law/en/hrv/legal-updates/new-croatian-price-transparency-measures) replaced it on 17 November 2026 [R] | **Best EU candidate**            |
| Israel  | Large chains publish prices and promotions per branch, updated within an hour. Free commercial reuse ([explainer](https://comuni.co.il/en/price-transparency)) [R]. The official page did not load                                                                                                                                        | **Best data overall**            |
| Latvia  | Chains above €400 million turnover send basic food prices daily. The data is [public and meant for comparison tools](https://www.em.gov.lv/en/article/cabinet-ministers-approves-regulations-food-price-transparency-and-monitoring) [C]                                                                                                  | Good, basic foods only           |
| Hungary | [Árfigyelő](https://kartell.gvh.hu/arfigyelo), a state comparison site with daily, previous and loyalty prices [C]                                                                                                                                                                                                                        | No download or licence found [U] |
| Greece  | [PosoKanei](https://www.euronews.com/business/2026/06/18/greeces-posokanei-app-lets-shoppers-compare-supermarket-prices-in-real-time), ten chains, about 10,000 products [R]                                                                                                                                                              | No open data found [U]           |
| Austria | Plans for price reporting; no adopted law found ([foodwatch](https://www.foodwatch.org/at/mitmachen/petitionen/preistransparenz)) [R]                                                                                                                                                                                                     | Not now                          |
| Spain   | A [2023 request for daily open prices](https://datos.gob.es/es/solicitud-de-datos/precios-diarios-actualizados-de-los-supermercados) exists; no duty found [R]                                                                                                                                                                            | Not now                          |
| France  | Open data for [fuel](https://transport.data.gouv.fr/datasets/prix-des-carburants-en-france-flux-instantane-v2-amelioree), nothing found for groceries [R]                                                                                                                                                                                 | Not now                          |
| Germany | Contrast: fuel stations report price changes to the regulator within five minutes, and [approved consumer services](https://www.gesetze-im-internet.de/gwb/__47k.html) receive them [R]                                                                                                                                                   | Fuel only                        |

I found no Dutch proposal to make shops publish prices. The regulator's [grocery study of 16 December 2026](https://www.acm.nl/nl/publicaties/acm-publiceert-marktonderzoek-naar-de-prijzen-van-levensmiddelen) reportedly warns that frequent and personal discounts make shops harder to compare. **[R]**

## 6. Size and cost of a daily index

### Products

| Store        | Products          | Basis                                                                                                |
| ------------ | ----------------- | ---------------------------------------------------------------------------------------------------- |
| Albert Heijn | 34,500            | [Apify vendor](https://apify.com/griffie/albert-heijn-jumbo-dirk-scraper) [R]; Checkjebon has 16,173 |
| Jumbo        | 17,500            | Apify vendor [R]                                                                                     |
| Plus         | 16,100            | Checkjebon [C], old                                                                                  |
| Dirk         | 7,500             | Apify vendor [R]                                                                                     |
| Aldi         | 3,600             | Apify vendor [R]                                                                                     |
| Lidl         | 23,700            | Checkjebon [C], includes non-food                                                                    |
| Picnic       | 10,000            | **My assumption**                                                                                    |
| **Total**    | **about 113,000** |                                                                                                      |

### Cloudflare

I measured row sizes in a local SQLite file filled with Checkjebon's 107,498 products: 172 bytes per product with two indexes, and 13.4 bytes per daily price. D1 uses SQLite, but its real sizes may differ.

| Item                           | Amount                             | [D1](https://developers.cloudflare.com/d1/platform/pricing/) or [R2](https://developers.cloudflare.com/r2/pricing/) list price | Cost                                     |
| ------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Daily price rows               | 113,000 a day, 3.4 million a month | 50 million writes included, then $1.00 per million                                                                             | $0, or $3.40 if the allowance is used up |
| One year of daily prices in D1 | 0.55 GB                            | 5 GB included, then $0.75 per GB-month                                                                                         | $0, or $0.41 a month                     |
| Product table                  | 20 MB                              | Same                                                                                                                           | $0                                       |
| Compressed daily file in R2    | 2.4 MB a day, 0.9 GB a year        | 10 GB free, then $0.015 per GB-month                                                                                           | $0                                       |

A D1 database [cannot exceed 10 GB](https://developers.cloudflare.com/d1/platform/limits/). Storing only price changes makes this a non-issue: PrijsProfeet reports that about 0.2% of regular prices change per day.

### Data

| Source            | Monthly cost                                              | Note                                                                                              |
| ----------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| PrijsProfeet Free | €0                                                        | Offers only                                                                                       |
| PrijsProfeet Pro  | €49 excluding VAT [R]                                     | Five stores, about 790 calls for a full copy at 100 rows each. A daily full copy needs permission |
| Pepesto           | About €430 for daily copies of three stores               | 3 stores x 30 days x €4.80                                                                        |
| Apify             | About $3,400 at $1 per 1,000, if every store were covered | 113,000 products x 30 days                                                                        |

## 7. Smallest legal and useful version

| Option                                      | Legal position                                                                        | Useful from                   | Weakness                                             |
| ------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------- |
| **A. Private price book**                   | Strongest. People note prices they saw or paid, for personal use                      | After a few shops for staples | Typing effort; empty at first                        |
| **B. Weekly offers from PrijsProfeet Free** | Licensed by the supplier, not by the shops                                            | Day one                       | No regular prices, no Picnic, credit on every screen |
| **C. Receipt scanning**                     | Personal data: receipts can hold card and payment details, and show what someone eats | After one receipt             | Short product names are hard to match                |
| **D. Shared community prices**              | Weaker. Many small contributions can add up to a substantial part                     | When many people take part    | Needs moderation and dates                           |

**Recommendation: A first, then B.**

1. **Price book.** Ticking off a grocery item offers one optional field: the price. Maal stores product, size, store and date on the device. The week then reads "€41.20 at Jumbo, 18 of 22 items, prices from the last 30 days". It works offline, in every country, with no supplier.
2. **Offers.** Match this week's offers to the planned ingredients. Show the store, dates and conditions, such as "Bonuskaart needed" or "when you buy 2". Do not rank stores by total.
3. **Later.** Regular prices through a paid plan, once people use the first two and a lawyer has reviewed the plan.

If receipts come later, read them on the device and discard the image.

## Questions for a lawyer

1. Does a Dutch web shop's product and price list qualify for database right, given that the shop sets the prices?
2. Do a shop's website terms bind Maal if it only buys data from a supplier who visited the site?
3. If a shop objects, is Maal liable for showing data licensed from PrijsProfeet?
4. Do comparative advertising rules apply to an app that sells no groceries?
5. When do household prices, shared between households, become a substantial part of a shop's database?
6. Does linking Open Food Facts products to Maal's catalog make the catalog a derived database under ODbL?

## Not verified

- Terms of Lidl, Aldi and Dirk, and the full Jumbo clause.
- PrijsProfeet's measured coverage per store, and its current Pro price.
- Whether prices differ between branches of the same chain. PrijsProfeet reports prices per chain.
- How accurate any supplier is against real shelves. Test with receipts before showing totals.
- Picnic's number of products, and any lawful source for its prices.
