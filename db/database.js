const path = require('path');
const { createClient } = require('@libsql/client');

// På Vercel: sätt TURSO_DATABASE_URL + TURSO_AUTH_TOKEN (hostad SQLite via Turso/libSQL).
// Lokalt: faller tillbaka på en vanlig SQLite-fil i db/.
// Vercels Turso-integration kan lägga till prefixade variabler (t.ex. MATPLANERARE_DEV_TURSO_DATABASE_URL)
// för en andra databas. Finns sådana används de före de vanliga TURSO_* (dev-databasen i Preview).
function tursoConfig() {
  const prefixedKey = Object.keys(process.env).find(k => k.endsWith('_TURSO_DATABASE_URL') && process.env[k]);
  if (prefixedKey) {
    const prefix = prefixedKey.slice(0, -'TURSO_DATABASE_URL'.length);
    return { url: process.env[prefixedKey], authToken: process.env[`${prefix}TURSO_AUTH_TOKEN`], source: prefixedKey };
  }
  return { url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN, source: 'TURSO_DATABASE_URL' };
}

const turso = tursoConfig();
if (process.env.VERCEL && !turso.url) {
  throw new Error('TURSO_DATABASE_URL saknas i Vercel-miljön (Settings → Environment Variables)');
}
const url = turso.url || `file:${path.join(__dirname, 'matplanerare.sqlite')}`;
const authToken = turso.authToken;
if (turso.url) console.log(`Databas: Turso via ${turso.source}`);

const client = createClient({ url, authToken });

// Litet hjälplager så att server.js kan skriva db.all/get/run
const db = {
  client,
  async all(sql, params = []) {
    const r = await client.execute({ sql, args: params });
    return r.rows.map(row => ({ ...row }));
  },
  async get(sql, params = []) {
    const rows = await db.all(sql, params);
    return rows[0];
  },
  async run(sql, params = []) {
    const r = await client.execute({ sql, args: params });
    return { lastInsertRowid: r.lastInsertRowid != null ? Number(r.lastInsertRowid) : null, changes: r.rowsAffected };
  }
};

async function initDb() {
  await client.batch([
    `CREATE TABLE IF NOT EXISTS recipes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      servings INTEGER DEFAULT 4,
      description TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS ingredients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      unit TEXT NOT NULL,
      package_size REAL,
      package_unit TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS recipe_ingredients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipe_id INTEGER,
      ingredient_id INTEGER,
      amount REAL NOT NULL,
      FOREIGN KEY(recipe_id) REFERENCES recipes(id),
      FOREIGN KEY(ingredient_id) REFERENCES ingredients(id)
    )`,
    `CREATE TABLE IF NOT EXISTS shopping_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT (datetime('now')),
      persons INTEGER,
      recipe_names TEXT,
      data TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY(user_id) REFERENCES users(id)
    )`
  ], 'write');

  const historyCols = await db.all(`PRAGMA table_info(shopping_history)`);
  if (!historyCols.some(c => c.name === 'label')) {
    await db.run(`ALTER TABLE shopping_history ADD COLUMN label TEXT`);
  }

  // Skapa/uppdatera inloggning från miljövariabler (APP_USERNAME / APP_PASSWORD)
  const { APP_USERNAME, APP_PASSWORD } = process.env;
  if (APP_USERNAME && APP_PASSWORD) {
    await db.run(
      `INSERT INTO users (username, password) VALUES (?, ?)
       ON CONFLICT(username) DO UPDATE SET password = excluded.password`,
      [APP_USERNAME, APP_PASSWORD]
    );
  }

  await seedData();
  return db;
}

async function addRecipe(name, servings, desc, ingList) {
  const { lastInsertRowid: rid } = await db.run(`INSERT INTO recipes (name, servings, description) VALUES (?,?,?)`, [name, servings, desc]);
  for (const [ingName, amount] of ingList) {
    const ing = await db.get(`SELECT id FROM ingredients WHERE name = ?`, [ingName]);
    if (ing) await db.run(`INSERT INTO recipe_ingredients (recipe_id, ingredient_id, amount) VALUES (?,?,?)`, [rid, ing.id, amount]);
  }
}

async function seedData() {
  const { count } = await db.get('SELECT COUNT(*) AS count FROM recipes');
  if (Number(count) > 0) return;

  const ings = [
    ['Gul lök','st',1,'st'],['Vitlök','klyfta',1,'klyfta'],['Purjolök','st',1,'st'],
    ['Morot','st',1,'st'],['Potatis','g',1000,'g'],['Grädde','dl',3,'dl'],
    ['Crème fraîche','dl',2,'dl'],['Smör','g',500,'g'],['Olivolja','msk',100,'msk'],
    ['Pasta','g',500,'g'],['Ris','dl',5,'dl'],['Kycklingfilé','g',400,'g'],
    ['Köttfärs','g',500,'g'],['Bacon','g',140,'g'],['Parmesanost','g',100,'g'],
    ['Ägg','st',6,'st'],['Tomatpuré','msk',6,'msk'],['Krossade tomater','dl',8,'dl'],
    ['Kycklingbuljong','dl',1,'dl'],['Spenat','g',200,'g'],['Champinjoner','g',500,'g'],
    ['Paprika','st',1,'st'],['Kokosmjölk','dl',4,'dl'],['Curry','tsk',20,'tsk'],
    ['Rödlök','st',1,'st'],['Salladslök','knippe',1,'knippe'],['Penne','g',500,'g'],
  ];
  await client.batch(ings.map(args => ({
    sql: `INSERT OR IGNORE INTO ingredients (name,unit,package_size,package_unit) VALUES (?,?,?,?)`, args
  })), 'write');

  await addRecipe('Pasta Carbonara',4,'Klassisk italiensk pasta',[['Pasta',400],['Bacon',140],['Ägg',4],['Parmesanost',80],['Vitlök',2]]);
  await addRecipe('Kycklinggryta med grädde',4,'Krämig kycklinggryta',[['Kycklingfilé',600],['Grädde',2],['Gul lök',1],['Champinjoner',250],['Kycklingbuljong',2],['Smör',30]]);
  await addRecipe('Köttfärssås med pasta',4,'Enkel bolognese',[['Köttfärs',500],['Krossade tomater',4],['Tomatpuré',2],['Gul lök',1],['Vitlök',3],['Morot',2],['Pasta',400]]);
  await addRecipe('Potatissoppa',4,'Värmande soppa',[['Potatis',800],['Purjolök',1],['Grädde',1],['Kycklingbuljong',3],['Smör',20],['Gul lök',1]]);
  await addRecipe('Kycklingcurry',4,'Thaiinspirerad curry',[['Kycklingfilé',500],['Kokosmjölk',4],['Curry',2],['Gul lök',1],['Vitlök',2],['Paprika',1],['Ris',3]]);
  await addRecipe('Stekt ris med grönsaker',4,'Asiatisk klassiker',[['Ris',3],['Ägg',3],['Salladslök',1],['Spenat',100],['Champinjoner',200],['Olivolja',3]]);
  await addRecipe('Pasta med spenat och grädde',4,'Vegetarisk favorit',[['Pasta',400],['Spenat',200],['Grädde',2],['Vitlök',3],['Parmesanost',60],['Smör',20]]);
  await addRecipe('Tacos med köttfärs',4,'Fredagsmys',[['Köttfärs',500],['Rödlök',1],['Paprika',2],['Tomatpuré',2],['Curry',1]]);
  await addRecipe('Laxsoppa',4,'Krämig fisksoppa',[['Potatis',500],['Purjolök',1],['Grädde',2],['Morot',2],['Kycklingbuljong',3],['Smör',20]]);
  await addRecipe('Risotto med champinjoner',4,'Krämig risotto',[['Ris',4],['Champinjoner',400],['Gul lök',1],['Vitlök',2],['Grädde',1],['Parmesanost',80],['Smör',40]]);
  await addRecipe('Pasta Penne Arrabbiata',4,'Kryddig tomatsås',[['Penne',400],['Krossade tomater',4],['Vitlök',4],['Tomatpuré',2],['Olivolja',3]]);
  await addRecipe('Lökgratäng',4,'Fransk klassiker',[['Gul lök',4],['Smör',50],['Grädde',2],['Parmesanost',100]]);
}

module.exports = { initDb, db };
