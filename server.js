const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const { initDb, db } = require('./db/database');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_COOKIE = 'mp_session';
const SESSION_MAX_AGE_DAYS = 60;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Initiera databasen en gång per instans (fungerar även i serverless på Vercel)
let dbReady;
function ensureDb() {
  if (!dbReady) dbReady = initDb().then(() => console.log('Databas redo')).catch(err => { dbReady = null; throw err; });
  return dbReady;
}
app.use(async (req, res, next) => {
  try { await ensureDb(); next(); } catch (err) { next(err); }
});

// --- Auth ---
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function setSessionCookie(res, token, maxAgeSec) {
  const secure = process.env.VERCEL || process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`);
}

async function currentUser(req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  return db.get(`
    SELECT u.id, u.username FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.created_at > datetime('now', ?)
  `, [token, `-${SESSION_MAX_AGE_DAYS} days`]);
}

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body || {};
  const user = await db.get(`SELECT id, username FROM users WHERE username = ? AND password = ?`, [username || '', password || '']);
  if (!user) return res.status(401).json({ error: 'Fel användarnamn eller lösenord' });
  const token = crypto.randomBytes(32).toString('hex');
  await db.run(`INSERT INTO sessions (token, user_id) VALUES (?, ?)`, [token, user.id]);
  setSessionCookie(res, token, SESSION_MAX_AGE_DAYS * 24 * 3600);
  res.json({ username: user.username });
});

app.post('/api/logout', async (req, res) => {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) await db.run(`DELETE FROM sessions WHERE token = ?`, [token]);
  setSessionCookie(res, '', 0);
  res.json({ message: 'Utloggad' });
});

app.get('/api/me', async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'Inte inloggad' });
  res.json({ username: user.username });
});

// Alla övriga /api-anrop kräver inloggning
app.use('/api', async (req, res, next) => {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'Inte inloggad' });
  req.user = user;
  next();
});

// --- Recept ---
const RECIPE_INGS_SQL = `
  SELECT i.name, i.unit, i.package_size, i.package_unit, ri.amount
  FROM recipe_ingredients ri
  JOIN ingredients i ON i.id = ri.ingredient_id
  WHERE ri.recipe_id = ?
`;

app.get('/api/recipes', async (req, res) => {
  const q = req.query.q ? `%${req.query.q}%` : '%';
  const recipes = await db.all(`SELECT * FROM recipes WHERE name LIKE ? ORDER BY name`, [q]);
  const result = await Promise.all(recipes.map(async r => ({ ...r, ingredients: await db.all(RECIPE_INGS_SQL, [r.id]) })));
  res.json(result);
});

async function saveRecipeIngredients(recipeId, ingredients) {
  for (const { name: ingName, unit, amount, package_size, package_unit } of ingredients) {
    let ing = await db.get(`SELECT id FROM ingredients WHERE name = ?`, [ingName]);
    if (!ing) {
      const r = await db.run(`INSERT INTO ingredients (name, unit, package_size, package_unit) VALUES (?,?,?,?)`, [ingName, unit, package_size || null, package_unit || unit]);
      ing = { id: r.lastInsertRowid };
    }
    await db.run(`INSERT INTO recipe_ingredients (recipe_id, ingredient_id, amount) VALUES (?,?,?)`, [recipeId, ing.id, amount]);
  }
}

app.post('/api/recipes', async (req, res) => {
  const { name, servings, description, ingredients } = req.body;
  if (!name || !ingredients?.length) return res.status(400).json({ error: 'Namn och ingredienser krävs' });

  const recipe = await db.run(`INSERT INTO recipes (name, servings, description) VALUES (?,?,?)`, [name, servings || 4, description || '']);
  const recipeId = recipe.lastInsertRowid;
  await saveRecipeIngredients(recipeId, ingredients);

  res.json({ id: recipeId, message: 'Recept sparat!' });
});

app.put('/api/recipes/:id', async (req, res) => {
  const { id } = req.params;
  const { name, servings, description, ingredients } = req.body;
  if (!name || !ingredients?.length) return res.status(400).json({ error: 'Namn och ingredienser krävs' });

  const existing = await db.get(`SELECT id FROM recipes WHERE id = ?`, [id]);
  if (!existing) return res.status(404).json({ error: 'Recept hittades inte' });

  await db.run(`UPDATE recipes SET name = ?, servings = ?, description = ? WHERE id = ?`, [name, servings || 4, description || '', id]);
  await db.run(`DELETE FROM recipe_ingredients WHERE recipe_id = ?`, [id]);
  await saveRecipeIngredients(id, ingredients);

  res.json({ id: Number(id), message: 'Recept uppdaterat!' });
});

app.delete('/api/recipes/:id', async (req, res) => {
  const { id } = req.params;
  const existing = await db.get(`SELECT id FROM recipes WHERE id = ?`, [id]);
  if (!existing) return res.status(404).json({ error: 'Recept hittades inte' });

  await db.run(`DELETE FROM recipe_ingredients WHERE recipe_id = ?`, [id]);
  await db.run(`DELETE FROM recipes WHERE id = ?`, [id]);

  res.json({ message: 'Recept borttaget' });
});

// --- Ingrediens-parser ---
app.post('/api/parse-ingredients', (req, res) => {
  const { text } = req.body;
  if (!text) return res.status(400).json({ error: 'Ingen text' });

  const UNITS = ['kg','g','l','dl','cl','ml','msk','tsk','krm','st','förp','förpackning','paket','burk','knippe','klyfta','näve','skiva','skivor','port','portion','portioner'];
  const UNIT_ALIASES = {
    'portioner':'port','portion':'port','förpackning':'förp','paket':'förp',
    'skivor':'skiva','klyftor':'klyfta'
  };
  const SKIP_WORDS = new Set(['salt','peppar','svartpeppar','vitpeppar','vatten','ev','efter','smak','efter smak','lite','ca','cirka','några','valfritt','valfri']);

  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const parsed = [];
  const skipped = [];

  lines.forEach(line => {
    // Normalisera: ta bort bindestreck i siffror som "2 1/2" → "2.5"
    let l = line
      .replace(/(\d+)\s+(\d+)\/(\d+)/g, (_, w, n, d) => (parseFloat(w) + parseFloat(n)/parseFloat(d)).toFixed(2))
      .replace(/(\d+)\/(\d+)/g, (_, n, d) => (parseFloat(n)/parseFloat(d)).toFixed(2))
      .replace(/,/g, '.');

    // Matcha: [antal] [enhet] [namn]  — enhet kan sitta ihop med antal eller namn
    const pattern = new RegExp(
      `^([\\d.]+)?\\s*(${UNITS.join('|')})\\.?\\s+(.+)$`, 'i'
    );
    const patternNoUnit = /^([\d.]+)\s+(.+)$/i;

    let match = l.match(pattern);
    if (match) {
      let [, amt, unit, name] = match;
      unit = unit.toLowerCase();
      unit = UNIT_ALIASES[unit] || unit;
      name = cleanName(name);
      if (!name) return;
      if (SKIP_WORDS.has(name.toLowerCase())) { skipped.push(line); return; }
      parsed.push({ name: capitalize(name), amount: parseFloat(amt) || 1, unit });
      return;
    }

    // Försök utan enhet: "1 gul lök"
    match = l.match(patternNoUnit);
    if (match) {
      let [, amt, name] = match;
      // Kolla om första ordet i namn är en enhet (t.ex "550 g falukorv")
      const firstWord = name.split(/\s+/)[0].toLowerCase().replace(/\.$/, '');
      if (UNITS.includes(firstWord)) {
        const unit = UNIT_ALIASES[firstWord] || firstWord;
        name = name.split(/\s+/).slice(1).join(' ');
        name = cleanName(name);
        if (!name) return;
        if (SKIP_WORDS.has(name.toLowerCase())) { skipped.push(line); return; }
        parsed.push({ name: capitalize(name), amount: parseFloat(amt) || 1, unit });
        return;
      }
      name = cleanName(name);
      if (!name) return;
      if (SKIP_WORDS.has(name.toLowerCase())) { skipped.push(line); return; }
      parsed.push({ name: capitalize(name), amount: parseFloat(amt) || 1, unit: 'st' });
      return;
    }

    // Bara ett namn (t.ex. "salt") → skippa om i SKIP_WORDS annars lägg till som 1 st
    const name = cleanName(l);
    if (!name) return;
    if (SKIP_WORDS.has(name.toLowerCase())) { skipped.push(line); return; }
    parsed.push({ name: capitalize(name), amount: 1, unit: 'st' });
  });

  res.json({ parsed, skipped });
});

function cleanName(s) {
  return s
    .replace(/^(eller|och|ca\.?|cirka|ev\.?)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

// --- Svinn-analys ---
app.post('/api/analyze', async (req, res) => {
  const { recipeIds, persons, pantry } = req.body;
  // persons = önskade portioner, standard 4
  const scale = (persons || 4) / 4;

  // Summera alla ingredienser i planen
  const needed = {}; // { ingName: { amount, unit, package_size, package_unit } }

  for (const id of recipeIds || []) {
    const ings = await db.all(RECIPE_INGS_SQL, [id]);
    ings.forEach(ing => {
      if (!needed[ing.name]) {
        needed[ing.name] = { amount: 0, unit: ing.unit, package_size: ing.package_size, package_unit: ing.package_unit };
      }
      needed[ing.name].amount += ing.amount * scale;
    });
  }

  // Dra av pantry
  const pantrySet = new Set((pantry || []).map(p => p.toLowerCase().trim()));
  const shoppingList = [];
  const leftovers = []; // ingredienser med svinn

  Object.entries(needed).forEach(([name, data]) => {
    if (pantrySet.has(name.toLowerCase())) return; // har hemma

    const pkgSize = data.package_size;
    const needed_amt = data.amount;

    if (pkgSize && pkgSize > 0) {
      const packages = Math.ceil(needed_amt / pkgSize);
      const bought = packages * pkgSize;
      const leftover = bought - needed_amt;
      const leftoverPct = leftover / bought;

      shoppingList.push({
        name, amount: needed_amt, unit: data.unit,
        packages, package_size: pkgSize, package_unit: data.package_unit,
        leftover: parseFloat(leftover.toFixed(2)),
        leftoverPct: parseFloat(leftoverPct.toFixed(2))
      });

      if (leftover > 0.01 && leftoverPct > 0.15) {
        leftovers.push({ name, leftover, unit: data.package_unit || data.unit, leftoverPct });
      }
    } else {
      shoppingList.push({ name, amount: needed_amt, unit: data.unit, packages: 1, leftover: 0, leftoverPct: 0 });
    }
  });

  // Hitta rätter som använder upp svinn-ingredienser
  const suggestions = [];
  const usedRecipeIds = new Set((recipeIds || []).map(Number));

  if (leftovers.length > 0) {
    const allRecipes = await db.all(`SELECT * FROM recipes`);
    const allIngs = await db.all(`
      SELECT ri.recipe_id, i.name FROM recipe_ingredients ri
      JOIN ingredients i ON i.id = ri.ingredient_id
    `);
    const ingsByRecipe = {};
    allIngs.forEach(r => (ingsByRecipe[r.recipe_id] ||= []).push(r.name.toLowerCase()));

    allRecipes.forEach(recipe => {
      if (usedRecipeIds.has(Number(recipe.id))) return;

      const recipeIngNames = ingsByRecipe[recipe.id] || [];
      const matches = leftovers.filter(l => recipeIngNames.includes(l.name.toLowerCase()));

      if (matches.length > 0) {
        suggestions.push({
          recipe,
          usesUp: matches.map(m => ({
            name: m.name,
            leftover: m.leftover,
            unit: m.unit
          })),
          score: matches.length
        });
      }
    });

    suggestions.sort((a, b) => b.score - a.score);
  }

  res.json({
    shoppingList,
    leftovers,
    suggestions: suggestions.slice(0, 4),
    hasWaste: leftovers.length > 0
  });
});

// --- Inhandlingshistorik ---
app.post('/api/shopping-history', async (req, res) => {
  const { persons, meals, other, extraItems, label } = req.body;
  if (!meals?.length && !other?.length && !extraItems?.length) {
    return res.status(400).json({ error: 'Inget att spara' });
  }
  const recipeNames = (meals || []).map(m => m.recipeName).join(', ');
  const data = JSON.stringify({ meals: meals || [], other: other || [], extraItems: extraItems || [] });
  const r = await db.run(`INSERT INTO shopping_history (persons, recipe_names, data, label) VALUES (?,?,?,?)`, [persons || 4, recipeNames, data, label || '']);
  res.json({ id: r.lastInsertRowid, message: 'Inhandling sparad!' });
});

app.get('/api/shopping-history', async (req, res) => {
  const rows = await db.all(`SELECT id, created_at, persons, recipe_names, label FROM shopping_history ORDER BY created_at DESC`);
  res.json(rows);
});

app.get('/api/shopping-history/:id', async (req, res) => {
  const row = await db.get(`SELECT * FROM shopping_history WHERE id = ?`, [req.params.id]);
  if (!row) return res.status(404).json({ error: 'Hittades inte' });
  res.json({ ...row, ...JSON.parse(row.data) });
});

app.patch('/api/shopping-history/:id/checked', async (req, res) => {
  const { checked } = req.body;
  const row = await db.get(`SELECT * FROM shopping_history WHERE id = ?`, [req.params.id]);
  if (!row) return res.status(404).json({ error: 'Hittades inte' });
  const data = JSON.parse(row.data);
  data.checked = Array.isArray(checked) ? checked : [];
  await db.run(`UPDATE shopping_history SET data = ? WHERE id = ?`, [JSON.stringify(data), req.params.id]);
  res.json({ message: 'Uppdaterad' });
});

app.delete('/api/shopping-history/:id', async (req, res) => {
  const row = await db.get(`SELECT id FROM shopping_history WHERE id = ?`, [req.params.id]);
  if (!row) return res.status(404).json({ error: 'Hittades inte' });
  await db.run(`DELETE FROM shopping_history WHERE id = ?`, [req.params.id]);
  res.json({ message: 'Borttagen' });
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Serverfel' });
});

// Lokalt: starta servern. På Vercel exporteras appen och körs som en funktion.
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Matplanerare körs på http://localhost:${PORT}`);
  });
}

module.exports = app;
