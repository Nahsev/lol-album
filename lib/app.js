const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const cfg = require("./config");

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const RANK_NAMES = cfg.RANGOS.map(r => r.nombre);
const COPIES = Object.fromEntries(cfg.RANGOS.map(r => [r.nombre, r.copias]));
const TODAY = "(now() AT TIME ZONE 'America/Argentina/Cordoba')::date";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  name text NOT NULL,
  pass_hash text NOT NULL,
  coins integer NOT NULL DEFAULT 0 CHECK (coins >= 0),
  last_daily date,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_name_key ON users (lower(name));
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Cartas que todavía no salieron de ningún sobre.
CREATE TABLE IF NOT EXISTS supply (
  champion text NOT NULL,
  champion_name text NOT NULL,
  rank text NOT NULL,
  remaining integer NOT NULL CHECK (remaining >= 0),
  PRIMARY KEY (champion, rank)
);
-- Cartas que ya existen. Cada una es única: tiene su número de copia y su float.
CREATE TABLE IF NOT EXISTS cards (
  id bigserial PRIMARY KEY,
  champion text NOT NULL,
  rank text NOT NULL,
  copy_no integer NOT NULL,
  wear double precision NOT NULL,
  owner_id integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (champion, rank, copy_no)
);
CREATE INDEX IF NOT EXISTS cards_owner_idx ON cards (owner_id);
CREATE TABLE IF NOT EXISTS listings (
  id bigserial PRIMARY KEY,
  card_id bigint NOT NULL UNIQUE REFERENCES cards(id),
  seller_id integer NOT NULL REFERENCES users(id),
  price integer NOT NULL CHECK (price > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

function wearName(w) {
  return cfg.DESGASTES.find(d => w < d.hasta).nombre;
}

function cardOut(c) {
  return {
    id: Number(c.id),
    champion: c.champion,
    name: c.champion_name,
    rank: c.rank,
    copyNo: c.copy_no,
    copies: COPIES[c.rank],
    float: Number(c.wear),
    wear: wearName(Number(c.wear)),
  };
}

function parseCookies(header) {
  const out = {};
  for (const part of (header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createApp({ db, fetchChampions }) {
  let ready = null;

  function init() {
    if (!ready) {
      ready = (async () => {
        await db.exec(SCHEMA);
        const [{ n }] = await db.query("SELECT count(*)::int AS n FROM supply");
        let champs = null;
        try { champs = await fetchChampions(); } catch (e) { if (n === 0) throw e; }
        if (champs && champs.length) {
          const values = [], params = [];
          for (const c of champs) for (const r of cfg.RANGOS) {
            const k = params.length;
            values.push(`($${k + 1}, $${k + 2}, $${k + 3}, $${k + 4})`);
            params.push(c.id, c.name, r.nombre, r.copias);
          }
          await db.query(
            `INSERT INTO supply (champion, champion_name, rank, remaining) VALUES ${values.join(",")} ON CONFLICT DO NOTHING`,
            params);
        }
      })().catch(e => { ready = null; throw e; });
    }
    return ready;
  }

  async function userFromRequest(req) {
    const sid = parseCookies(req.headers.cookie).sid;
    if (!sid) return null;
    const rows = await db.query(
      `SELECT u.id, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1`,
      [sha(sid)]);
    return rows[0] || null;
  }

  async function startSession(req, res, userId) {
    const token = crypto.randomBytes(32).toString("hex");
    await db.query("INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2)", [sha(token), userId]);
    const secure = (req.headers["x-forwarded-proto"] || "").includes("https") ? "; Secure" : "";
    res.setHeader("Set-Cookie",
      `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}${secure}`);
  }

  // Saca `n` cartas del mazo compartido y las crea con su número de copia y su float.
  async function drawPack(q, userId, n) {
    const rows = await q(
      "SELECT champion, champion_name, rank, remaining FROM supply WHERE remaining > 0 FOR UPDATE");
    let total = rows.reduce((s, r) => s + r.remaining, 0);
    const minted = [];
    for (let i = 0; i < n && total > 0; i++) {
      let r = crypto.randomInt(total);
      let row = null;
      for (const x of rows) {
        if (x.remaining <= 0) continue;
        if (r < x.remaining) { row = x; break; }
        r -= x.remaining;
      }
      const copyNo = COPIES[row.rank] - row.remaining + 1;
      row.remaining -= 1;
      total -= 1;
      minted.push({
        champion: row.champion,
        champion_name: row.champion_name,
        rank: row.rank,
        copy_no: copyNo,
        wear: crypto.randomInt(0, 1000000) / 1000000,
      });
    }
    for (const row of rows) {
      const used = minted.filter(c => c.champion === row.champion && c.rank === row.rank).length;
      if (used) {
        await q("UPDATE supply SET remaining = $3 WHERE champion = $1 AND rank = $2",
          [row.champion, row.rank, row.remaining]);
      }
    }
    if (!minted.length) return [];
    const values = [], params = [userId];
    for (const c of minted) {
      const k = params.length;
      values.push(`($${k + 1}, $${k + 2}, $${k + 3}, $${k + 4}, $1)`);
      params.push(c.champion, c.rank, c.copy_no, c.wear);
    }
    const ids = await q(
      `INSERT INTO cards (champion, rank, copy_no, wear, owner_id) VALUES ${values.join(",")} RETURNING id`,
      params);
    return minted.map((c, i) => cardOut({ ...c, id: ids[i].id }));
  }

  function needInt(v, min, max, msg) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, msg);
    return n;
  }

  const routes = {
    "GET /config": async () => ({
      ranks: cfg.RANGOS, wears: cfg.DESGASTES.map(d => ({ nombre: d.nombre, hasta: Math.min(d.hasta, 1) })),
      packSize: cfg.PACK_SIZE, packPrice: cfg.PACK_PRICE, dailyCoins: cfg.DAILY_COINS,
    }),

    "GET /champions": async () => {
      const rows = await db.query("SELECT DISTINCT champion AS id, champion_name AS name FROM supply ORDER BY champion_name");
      return { champions: rows };
    },

    "GET /stats": async () => {
      const rows = await db.query(
        "SELECT rank, sum(remaining)::int AS remaining, count(*)::int AS champions FROM supply GROUP BY rank");
      return {
        ranks: cfg.RANGOS.map(r => {
          const x = rows.find(y => y.rank === r.nombre);
          const champions = x ? x.champions : 0;
          return { rank: r.nombre, total: champions * r.copias, remaining: x ? x.remaining : 0 };
        }),
      };
    },

    "POST /register": async (req, res, { body }) => {
      const name = String(body.name || "").trim();
      const password = String(body.password || "");
      if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) throw new HttpError(400, "El nombre debe tener entre 3 y 20 letras, números o guiones bajos.");
      if (password.length < 6 || password.length > 100) throw new HttpError(400, "La contraseña debe tener al menos 6 caracteres.");
      const hash = await bcrypt.hash(password, 10);
      let user;
      try {
        [user] = await db.query(
          "INSERT INTO users (name, pass_hash, coins) VALUES ($1, $2, $3) RETURNING id", [name, hash, cfg.START_COINS]);
      } catch (e) {
        if (e.code === "23505" || /unique|duplicate/i.test(e.message)) throw new HttpError(409, "Ese nombre ya está en uso.");
        throw e;
      }
      await startSession(req, res, user.id);
      return { ok: true };
    },

    "POST /login": async (req, res, { body }) => {
      const [user] = await db.query("SELECT id, pass_hash FROM users WHERE lower(name) = lower($1)", [String(body.name || "")]);
      const ok = user && await bcrypt.compare(String(body.password || ""), user.pass_hash);
      if (!ok) throw new HttpError(401, "Nombre o contraseña incorrectos.");
      await startSession(req, res, user.id);
      return { ok: true };
    },

    "POST /logout": async (req, res) => {
      const sid = parseCookies(req.headers.cookie).sid;
      if (sid) await db.query("DELETE FROM sessions WHERE token_hash = $1", [sha(sid)]);
      res.setHeader("Set-Cookie", "sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
      return { ok: true };
    },

    "GET /me": async (req, res, { user }) => {
      if (!user) return { user: null };
      const [u] = await db.query(
        `SELECT name, coins, (last_daily IS NULL OR last_daily < ${TODAY}) AS can_claim FROM users WHERE id = $1`, [user.id]);
      return { user: { name: u.name, coins: u.coins, canClaim: u.can_claim } };
    },

    "GET /collection": async (req, res, { user }) => {
      need(user);
      const rows = await db.query(
        `SELECT c.id, c.champion, s.champion_name, c.rank, c.copy_no, c.wear,
                l.id AS listing_id, l.price
           FROM cards c
           JOIN supply s ON s.champion = c.champion AND s.rank = c.rank
           LEFT JOIN listings l ON l.card_id = c.id
          WHERE c.owner_id = $1
          ORDER BY c.champion, c.rank, c.wear`, [user.id]);
      return {
        cards: rows.map(r => ({ ...cardOut(r), listingId: r.listing_id ? Number(r.listing_id) : null, price: r.price ?? null })),
      };
    },

    "POST /daily": async (req, res, { user }) => {
      need(user);
      return db.tx(async q => {
        const [u] = await q(
          `UPDATE users SET last_daily = ${TODAY}, coins = coins + $2
            WHERE id = $1 AND (last_daily IS NULL OR last_daily < ${TODAY}) RETURNING coins`,
          [user.id, cfg.DAILY_COINS]);
        if (!u) throw new HttpError(409, "Ya abriste el sobre gratis de hoy. Volvé mañana.");
        const cards = await drawPack(q, user.id, cfg.PACK_SIZE);
        return { cards, coins: u.coins };
      });
    },

    "POST /packs/buy": async (req, res, { user }) => {
      need(user);
      return db.tx(async q => {
        const [u] = await q(
          "UPDATE users SET coins = coins - $2 WHERE id = $1 AND coins >= $2 RETURNING coins",
          [user.id, cfg.PACK_PRICE]);
        if (!u) throw new HttpError(402, "No te alcanzan las monedas.");
        const cards = await drawPack(q, user.id, cfg.PACK_SIZE);
        if (!cards.length) throw new HttpError(409, "Ya salieron todas las cartas del mazo.");
        return { cards, coins: u.coins };
      });
    },

    "GET /market": async (req, res, { user, query }) => {
      const rank = query.rank && RANK_NAMES.includes(query.rank) ? query.rank : null;
      const text = query.q ? String(query.q).slice(0, 40) : null;
      const rows = await db.query(
        `SELECT l.id AS listing_id, l.price, l.seller_id, u.name AS seller,
                c.id, c.champion, s.champion_name, c.rank, c.copy_no, c.wear
           FROM listings l
           JOIN cards c ON c.id = l.card_id
           JOIN users u ON u.id = l.seller_id
           JOIN supply s ON s.champion = c.champion AND s.rank = c.rank
          WHERE ($1::text IS NULL OR c.rank = $1)
            AND ($2::text IS NULL OR s.champion_name ILIKE '%' || $2 || '%')
          ORDER BY l.price, c.wear, l.id
          LIMIT 300`, [rank, text]);
      return {
        listings: rows.map(r => ({
          ...cardOut(r), listingId: Number(r.listing_id), price: r.price, seller: r.seller,
          mine: !!user && r.seller_id === user.id,
        })),
      };
    },

    "POST /market/list": async (req, res, { user, body }) => {
      need(user);
      const cardId = needInt(body.cardId, 1, Number.MAX_SAFE_INTEGER, "Carta inválida.");
      const price = needInt(body.price, 1, cfg.MAX_PRICE, `El precio tiene que ser un número entero entre 1 y ${cfg.MAX_PRICE}.`);
      return db.tx(async q => {
        const [card] = await q("SELECT id FROM cards WHERE id = $1 AND owner_id = $2 FOR UPDATE", [cardId, user.id]);
        if (!card) throw new HttpError(404, "Esa carta no es tuya.");
        const dup = await q("SELECT 1 FROM listings WHERE card_id = $1", [cardId]);
        if (dup.length) throw new HttpError(409, "Esa carta ya está a la venta.");
        const [l] = await q("INSERT INTO listings (card_id, seller_id, price) VALUES ($1, $2, $3) RETURNING id", [cardId, user.id, price]);
        return { listingId: Number(l.id) };
      });
    },

    "POST /market/cancel": async (req, res, { user, body }) => {
      need(user);
      const id = needInt(body.listingId, 1, Number.MAX_SAFE_INTEGER, "Oferta inválida.");
      const rows = await db.query("DELETE FROM listings WHERE id = $1 AND seller_id = $2 RETURNING id", [id, user.id]);
      if (!rows.length) throw new HttpError(404, "Esa oferta ya no existe.");
      return { ok: true };
    },

    "POST /market/buy": async (req, res, { user, body }) => {
      need(user);
      const id = needInt(body.listingId, 1, Number.MAX_SAFE_INTEGER, "Oferta inválida.");
      return db.tx(async q => {
        const [l] = await q("DELETE FROM listings WHERE id = $1 RETURNING card_id, seller_id, price", [id]);
        if (!l) throw new HttpError(404, "Esa carta ya se vendió o se retiró.");
        if (l.seller_id === user.id) throw new HttpError(400, "No podés comprar tu propia carta.");
        const [b] = await q("UPDATE users SET coins = coins - $2 WHERE id = $1 AND coins >= $2 RETURNING coins", [user.id, l.price]);
        if (!b) throw new HttpError(402, "No te alcanzan las monedas.");
        await q("UPDATE users SET coins = coins + $2 WHERE id = $1", [l.seller_id, l.price]);
        const moved = await q("UPDATE cards SET owner_id = $2 WHERE id = $1 AND owner_id = $3 RETURNING id", [l.card_id, user.id, l.seller_id]);
        if (!moved.length) throw new HttpError(409, "La carta cambió de dueño. Probá de nuevo.");
        return { coins: b.coins };
      });
    },
  };

  function need(user) {
    if (!user) throw new HttpError(401, "Tenés que iniciar sesión.");
  }

  async function handle(req, res) {
    res.setHeader("Cache-Control", "no-store");
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
      const route = routes[`${req.method} ${path}`];
      if (!route) throw new HttpError(404, "No existe.");
      await init();
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const query = Object.fromEntries(url.searchParams);
      const user = await userFromRequest(req);
      const out = await route(req, res, { user, body, query });
      res.status(200).json(out);
    } catch (e) {
      if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
      console.error(e);
      res.status(500).json({ error: "Algo salió mal en el servidor." });
    }
  }

  return { handle, init };
}

module.exports = { createApp };
