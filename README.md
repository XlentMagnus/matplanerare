# 🍽 Matplanerare

Smart matplanerare som minimerar matsvinn — ingen AI, ren logik.

## Kom igång lokalt

```bash
npm install
cp .env.example .env   # sätt APP_USERNAME / APP_PASSWORD
npm start
```
Öppna sedan `http://localhost:3000` och logga in.

Utan `TURSO_DATABASE_URL` används den lokala filen `db/matplanerare.sqlite`.

## Inloggning
Enkel inloggning (lösenord sparas i klartext i tabellen `users` – avsett för eget bruk).
Användaren i `APP_USERNAME` / `APP_PASSWORD` skapas eller uppdateras automatiskt vid start.
Fler användare: lägg till rader i `users`-tabellen.
Sessioner sparas i tabellen `sessions` (cookie, giltig i 60 dagar).

## Driftsätta på Vercel
Vercel har inget beständigt filsystem, så databasen ligger i **Turso** (hostad SQLite/libSQL).

1. Skapa en Turso-databas, antingen via Vercel Marketplace (Storage → Turso) eller med `turso db create matplanerare`.
2. Sätt miljövariabler i Vercel-projektet:
   `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `APP_USERNAME`, `APP_PASSWORD`
3. (Valfritt) Flytta över din lokala data: lägg Turso-variablerna i `.env` och kör `npm run push-db`.
   Det ersätter recept, ingredienser och historik i Turso med innehållet från den lokala filen.
4. `vercel deploy --prod`

Tabellerna (och exempelrecept, om databasen är tom) skapas automatiskt vid första anropet.

## Hur det fungerar

1. **Sök & välj recept** från databasen
2. **Ange portioner** och bocka i vad du redan har hemma
3. Tryck **Analysera svinn**
4. Appen visar vad som blir över och **föreslår rätter** som använder upp resterna
5. Få en **klar inköpslista** utan onödiga halvpaket

## Stack
- Node.js + Express (körs som Vercel Function)
- SQLite via libSQL (lokal fil eller Turso)
- HTML + Tailwind CSS + Vanilla JS
