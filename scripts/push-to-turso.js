// Kopierar all data från den lokala SQLite-filen till Turso-databasen.
// Kör: TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... npm run push-db
// OBS: ersätter allt innehåll i recipes/ingredients/recipe_ingredients/shopping_history i Turso.
const path = require('path');
const { createClient } = require('@libsql/client');

if (!process.env.TURSO_DATABASE_URL) {
  console.error('Sätt TURSO_DATABASE_URL och TURSO_AUTH_TOKEN först.');
  process.exit(1);
}

const local = createClient({ url: `file:${path.join(__dirname, '..', 'db', 'matplanerare.sqlite')}` });
const { initDb } = require('../db/database');
const remote = require('../db/database').db.client;

const TABLES = ['ingredients', 'recipes', 'recipe_ingredients', 'shopping_history'];

(async () => {
  await initDb(); // skapar tabeller i Turso om de saknas
  const stmts = TABLES.slice().reverse().map(t => `DELETE FROM ${t}`);
  for (const table of TABLES) {
    const { rows, columns } = await local.execute(`SELECT * FROM ${table}`);
    const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`;
    rows.forEach(r => stmts.push({ sql, args: columns.map(c => r[c]) }));
    console.log(`${table}: ${rows.length} rader`);
  }
  await remote.batch(stmts, 'write');
  console.log('Klart! Lokal data finns nu i Turso.');
})().catch(err => { console.error(err); process.exit(1); });
