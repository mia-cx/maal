# Texts and translations

Every text someone can read in the app stands in `messages/<language>.json`, in all ten languages, with the same
keys in the same order. The English file says what a text means.

## How a text sounds

- As a native speaker would say it in an app: short, everyday words, no literal translation from English.
- Informal: _je_, _du_, _tú_, _tu_. French uses _vous_, like the homepage.
- No text decides someone's gender. German says _Wer kocht_, not _Koch_. Spanish says _Gestión_, not _Gestor_.
- "My Menu" is a name and stays English, like "Maal".
- Quotes follow the language: ‘nl’, „de“, ”sv”, »da«, «no», «es», « fr », «it», «pt».
- A number and its unit stay on one line: write `\u00a0` between them, as in `{size}\u00a0MB`.
- Dates, week names, lists and durations come from the browser (`Intl`), not from a message. Foods and units come
  from the catalog, in the household's language.
- A `{name}` in a sentence can be a title, a count or a noun with an article. Where that would need another case or
  a contraction, put it at the end, after a colon.

An error for a person is a `ReadableError`, or gets its text where it is shown. Other errors speak to developers, in
English, and never reach the screen (`src/lib/readable-error.ts`).

## One word for one thing

Where a text means the home people live in, not the household in the app, use the everyday word: _hjem_, _casa_.

| English        | nl                | de               | sv            | da             | no             | es                 | fr                   | it                   | pt                   |
| -------------- | ----------------- | ---------------- | ------------- | -------------- | -------------- | ------------------ | -------------------- | -------------------- | -------------------- |
| meal           | maaltijd          | Mahlzeit         | måltid        | måltid         | måltid         | comida             | repas                | pasto                | refeição             |
| meal plan      | maaltijdplan      | Essensplan       | matplan       | madplan        | måltidsplan    | plan de comidas    | planning             | piano dei pasti      | plano de refeições   |
| recipe         | recept            | Rezept           | recept        | opskrift       | oppskrift      | receta             | recette              | ricetta              | receita              |
| step           | stap              | Schritt          | steg          | trin           | trinn          | paso               | étape                | passaggio            | passo                |
| food           | product           | Lebensmittel     | livsmedel     | madvare        | matvare        | alimento           | aliment              | alimento             | alimento             |
| unit           | eenheid           | Einheit          | enhet         | enhed          | enhet          | unidad             | unité                | unità                | unidade              |
| check-in       | check-in          | Check-in         | incheckning   | check-in       | innsjekking    | registro           | bilan                | resoconto            | registo              |
| household      | huishouden        | Haushalt         | hushåll       | husstand       | husstand       | hogar              | foyer                | casa                 | casa                 |
| member         | lid               | Mitglied         | medlem        | medlem         | medlem         | miembro            | membre               | membro               | membro               |
| manager        | beheerder         | Verwaltung       | ansvarig      | ansvarlig      | ansvarlig      | gestión            | gestion              | gestione             | gestão               |
| appliances     | keukenapparatuur  | Küchengeräte     | köksapparater | køkkenudstyr   | kjøkkenutstyr  | aparatos de cocina | appareils de cuisine | apparecchi da cucina | aparelhos de cozinha |
| device         | apparaat          | Gerät            | enhet         | enhed          | enhet          | dispositivo        | appareil             | dispositivo          | dispositivo          |
| sign in        | inloggen          | anmelden         | logga in      | log ind        | logg inn       | iniciar sesión     | se connecter         | accedere             | iniciar sessão       |
| settings       | instellingen      | Einstellungen    | inställningar | indstillinger  | innstillinger  | ajustes            | réglages             | impostazioni         | definições           |
| subscription   | abonnement        | Abo              | abonnemang    | abonnement     | abonnement     | suscripción        | abonnement           | abbonamento          | subscrição           |
| trial          | proefperiode      | Probezeitraum    | provperiod    | prøveperiode   | prøveperiode   | prueba             | essai                | prova                | período experimental |
| billing        | betaling          | Abrechnung       | betalning     | betaling       | betaling       | facturación        | facturation          | fatturazione         | faturação            |
| sync           | synchroniseren    | synchronisieren  | synka         | synkronisere   | synkronisere   | sincronizar        | synchroniser         | sincronizzare        | sincronizar          |
| MCP key        | MCP-sleutel       | MCP-Schlüssel    | MCP-nyckel    | MCP-nøgle      | MCP-nøkkel     | clave MCP          | clé MCP              | chiave MCP           | chave MCP            |
| revoke         | intrekken         | zurückziehen     | återkalla     | trække tilbage | trekke tilbake | anular             | annuler              | annullare            | anular               |
| archive (file) | archief           | Archiv           | arkiv         | arkiv          | arkiv          | copia              | archive              | archivio             | cópia                |
| recover        | herstellen        | wiederherstellen | återställa    | gendanne       | gjenopprette   | recuperar          | récupérer            | recuperare           | recuperar            |
| pantry         | voorraadkast      | Vorratsschrank   | skafferi      | spisekammer    | matskap        | despensa           | garde-manger         | dispensa             | despensa             |
| grocery list   | boodschappenlijst | Einkaufsliste    | inköpslista   | indkøbsliste   | handleliste    | lista de la compra | liste de courses     | lista della spesa    | lista de compras     |
| delete         | verwijderen       | löschen          | ta bort       | slette         | slette         | eliminar           | supprimer            | eliminare            | eliminar             |
