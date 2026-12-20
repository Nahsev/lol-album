// Prueba de punta a punta con una base Postgres real (PGlite) y 3 campeones de mentira.
const http = require("http");
const assert = require("assert/strict");
const { PGlite } = require("@electric-sql/pglite");
const { createApp } = require("../lib/app");
const cfg = require("../lib/config");

const CHAMPS = [
  { id: "Ahri", name: "Ahri" },
  { id: "Caitlyn", name: "Caitlyn" },
  { id: "Aatrox", name: "Aatrox" },
];
const PER_CHAMP = cfg.RANGOS.reduce((s, r) => s + r.copias, 0); // 511
const TOTAL = PER_CHAMP * CHAMPS.length;

async function main() {
  const pg = new PGlite();
  const db = {
    query: async (sql, p = []) => (await pg.query(sql, p)).rows,
    exec: sql => pg.exec(sql),
    tx: fn => pg.transaction(tx => fn(async (sql, p = []) => (await tx.query(sql, p)).rows)),
  };
  const app = createApp({ db, fetchChampions: async () => CHAMPS });

  // Imita lo que Vercel le agrega a req y res.
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => (raw += c));
    req.on("end", () => {
      try { req.body = raw ? JSON.parse(raw) : undefined; } catch { req.body = undefined; }
      res.status = code => { res.statusCode = code; return res; };
      res.json = obj => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(obj)); };
      app.handle(req, res);
    });
  });
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;

  class Client {
    cookie = "";
    async call(method, path, body) {
      const res = await fetch(base + "/api" + path, {
        method,
        headers: { "Content-Type": "application/json", cookie: this.cookie },
        body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
      });
      const set = res.headers.get("set-cookie");
      if (set) this.cookie = set.split(";")[0];
      return { status: res.status, data: await res.json() };
    }
    get(p) { return this.call("GET", p); }
    post(p, b) { return this.call("POST", p, b); }
  }

  async function invariants(label) {
    const [{ s }] = await db.query("SELECT coalesce(sum(remaining),0)::int AS s FROM supply");
    const [{ c }] = await db.query("SELECT count(*)::int AS c FROM cards");
    assert.equal(s + c, TOTAL, `${label}: cartas sin salir + cartas creadas debe ser ${TOTAL}`);
    const bad = await db.query("SELECT 1 FROM cards WHERE wear < 0 OR wear >= 1");
    assert.equal(bad.length, 0, `${label}: float fuera de rango`);
    const [{ k }] = await db.query("SELECT coalesce(sum(coins),0)::int AS k FROM users");
    return k;
  }

  let step = 0;
  const ok = msg => console.log(`ok ${++step} - ${msg}`);

  // Cuentas
  const ana = new Client(), beto = new Client();
  let r = await ana.post("/register", { name: "ana", password: "secreta1" });
  assert.equal(r.status, 200); ok("registro");
  r = await new Client().post("/register", { name: "ANA", password: "otra123" });
  assert.equal(r.status, 409); ok("nombre repetido (sin importar mayúsculas)");
  r = await new Client().post("/register", { name: "x", password: "123456" });
  assert.equal(r.status, 400); ok("nombre inválido");
  r = await new Client().post("/login", { name: "ana", password: "mala" });
  assert.equal(r.status, 401); ok("contraseña incorrecta");
  r = await beto.post("/register", { name: "beto", password: "secreta2" });
  assert.equal(r.status, 200);
  r = await new Client().get("/collection");
  assert.equal(r.status, 401); ok("sin sesión no se ve la colección");
  r = await ana.get("/me");
  assert.equal(r.data.user.name, "ana");
  assert.equal(r.data.user.coins, cfg.START_COINS);
  assert.equal(r.data.user.canClaim, true); ok("perfil con monedas iniciales");

  // Sobre diario
  r = await ana.post("/daily");
  assert.equal(r.status, 200);
  assert.equal(r.data.cards.length, cfg.PACK_SIZE);
  assert.equal(r.data.coins, cfg.START_COINS + cfg.DAILY_COINS);
  for (const c of r.data.cards) {
    assert.ok(c.float >= 0 && c.float < 1);
    assert.ok(c.copyNo >= 1 && c.copyNo <= c.copies);
    assert.ok(["Impecable", "Casi nueva", "Usada", "Desgastada", "Muy gastada"].includes(c.wear));
  }
  ok("sobre diario: 5 cartas únicas con float y monedas");
  r = await ana.post("/daily");
  assert.equal(r.status, 409); ok("no se puede abrir dos sobres diarios");
  await invariants("después del diario");

  // Comprar sobre
  r = await ana.post("/packs/buy");
  assert.equal(r.status, 200);
  assert.equal(r.data.coins, cfg.START_COINS + cfg.DAILY_COINS - cfg.PACK_PRICE);
  r = await ana.post("/packs/buy");
  assert.equal(r.status, 402); ok("comprar sobre descuenta monedas y falla sin saldo");
  await invariants("después de comprar");

  // Mercado
  r = await ana.get("/collection");
  const mine = r.data.cards;
  assert.equal(mine.length, cfg.PACK_SIZE * 2);
  const card = mine[0];
  r = await beto.post("/market/list", { cardId: card.id, price: 10 });
  assert.equal(r.status, 404); ok("no se puede vender una carta ajena");
  r = await ana.post("/market/list", { cardId: card.id, price: 0 });
  assert.equal(r.status, 400);
  r = await ana.post("/market/list", { cardId: card.id, price: 1.5 });
  assert.equal(r.status, 400); ok("precio inválido");
  r = await ana.post("/market/list", { cardId: card.id, price: 30 });
  assert.equal(r.status, 200);
  const listingId = r.data.listingId;
  r = await ana.post("/market/list", { cardId: card.id, price: 40 });
  assert.equal(r.status, 409); ok("no se puede poner dos veces la misma carta");
  r = await new Client().get("/market");
  assert.equal(r.data.listings.length, 1);
  assert.equal(r.data.listings[0].float, card.float);
  assert.equal(r.data.listings[0].copyNo, card.copyNo); ok("el mercado se ve sin iniciar sesión, con float y número de copia");
  r = await ana.post("/market/buy", { listingId });
  assert.equal(r.status, 400); ok("no se puede comprar la propia carta");
  r = await ana.get("/market");
  assert.equal(r.data.listings[0].mine, true);

  // Beto compra: primero sin monedas suficientes
  await db.query("UPDATE users SET coins = 5 WHERE lower(name) = 'beto'");
  r = await beto.post("/market/buy", { listingId });
  assert.equal(r.status, 402);
  r = await new Client().get("/market");
  assert.equal(r.data.listings.length, 1); ok("sin saldo la compra falla y la oferta sigue");
  await db.query("UPDATE users SET coins = 100 WHERE lower(name) = 'beto'");
  const coinsBefore = await invariants("antes de la venta");
  const anaBefore = (await ana.get("/me")).data.user.coins;
  r = await beto.post("/market/buy", { listingId });
  assert.equal(r.status, 200);
  assert.equal(r.data.coins, 70);
  assert.equal((await ana.get("/me")).data.user.coins, anaBefore + 30);
  assert.equal(await invariants("después de la venta"), coinsBefore); ok("venta: monedas se transfieren sin crear ni perder");
  r = await beto.get("/collection");
  assert.equal(r.data.cards.length, 1);
  assert.equal(r.data.cards[0].id, card.id);
  assert.equal(r.data.cards[0].float, card.float); ok("la carta pasa a Beto con el mismo float");
  r = await beto.post("/market/buy", { listingId });
  assert.equal(r.status, 404); ok("no se compra dos veces la misma oferta");

  // Retirar oferta
  const other = mine[1];
  r = await ana.post("/market/list", { cardId: other.id, price: 50 });
  const lid2 = r.data.listingId;
  r = await beto.post("/market/cancel", { listingId: lid2 });
  assert.equal(r.status, 404);
  r = await ana.post("/market/cancel", { listingId: lid2 });
  assert.equal(r.status, 200);
  r = await ana.post("/market/cancel", { listingId: lid2 });
  assert.equal(r.status, 404); ok("retirar una oferta (solo el dueño)");

  // Compras simultáneas de la misma oferta
  r = await ana.post("/market/list", { cardId: other.id, price: 1 });
  const lid3 = r.data.listingId;
  const carlos = new Client(), dani = new Client();
  await carlos.post("/register", { name: "carlos", password: "secreta3" });
  await dani.post("/register", { name: "dani", password: "secreta4" });
  const [a, b] = await Promise.all([carlos.post("/market/buy", { listingId: lid3 }), dani.post("/market/buy", { listingId: lid3 })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 404]); ok("dos compradores a la vez: solo uno se lleva la carta");
  await invariants("después de la carrera");

  // Se agota el mazo
  await db.query("UPDATE users SET coins = 1000000000 WHERE lower(name) = 'ana'");
  let opened = 0;
  for (;;) {
    r = await ana.post("/packs/buy");
    if (r.status !== 200) break;
    opened += r.data.cards.length;
  }
  assert.equal(r.status, 409);
  const [{ n }] = await db.query("SELECT count(*)::int AS n FROM cards");
  assert.equal(n, TOTAL); ok(`el mazo se agota: existen exactamente ${TOTAL} cartas`);
  assert.equal(await invariants("mazo agotado") > 0, true);
  const gm = await db.query("SELECT champion, count(*)::int AS n FROM cards WHERE rank = 'Grandmaster' GROUP BY champion");
  assert.equal(gm.length, CHAMPS.length);
  assert.ok(gm.every(g => g.n === 1)); ok("hay una sola Grandmaster por campeón");
  const dup = await db.query("SELECT champion, rank, copy_no FROM cards GROUP BY 1,2,3 HAVING count(*) > 1");
  assert.equal(dup.length, 0); ok("no hay dos cartas con el mismo número de copia");
  const [{ e }] = await db.query("SELECT count(DISTINCT wear)::int AS e FROM cards");
  assert.ok(e > TOTAL * 0.99); ok(`floats casi todos distintos (${e} de ${TOTAL})`);
  const [{ c: coinsAfterFail }] = await db.query("SELECT coins AS c FROM users WHERE lower(name)='ana'");
  assert.ok(coinsAfterFail > 0);

  // Estadísticas
  r = await new Client().get("/stats");
  assert.ok(r.data.ranks.every(x => x.remaining === 0)); ok("estadísticas de escasez");

  console.log(`\nTodo bien: ${step} comprobaciones, ${opened} cartas abiertas en el último tramo.`);
  server.close();
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
