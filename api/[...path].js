const { Pool } = require("pg");
const { createApp } = require("../lib/app");
const { pgDb } = require("../lib/pgdb");
const { fetchChampions } = require("../lib/champions");

let app;

module.exports = (req, res) => {
  if (!app) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) {
      res.status(500).json({ error: "Falta conectar la base de datos (DATABASE_URL)." });
      return;
    }
    app = createApp({ db: pgDb(new Pool({ connectionString: url, max: 3 })), fetchChampions });
  }
  return app.handle(req, res);
};
