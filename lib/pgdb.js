// Conexión a Postgres con la interfaz mínima que usa lib/app.js.
function pgDb(pool) {
  return {
    async query(sql, params = []) {
      return (await pool.query(sql, params)).rows;
    },
    async exec(sql) {
      await pool.query(sql);
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(async (sql, params = []) => (await client.query(sql, params)).rows);
        await client.query("COMMIT");
        return out;
      } catch (e) {
        try { await client.query("ROLLBACK"); } catch {}
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

module.exports = { pgDb };
