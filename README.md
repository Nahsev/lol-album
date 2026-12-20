# Álbum de Figuritas de LoL

Álbum de cartas de campeones de League of Legends con mercado entre jugadores.

- Cada campeón tiene 511 cartas, repartidas por rango (Hierro 256 hasta Grandmaster 1).
- Todas las cartas son únicas: tienen número de copia y un float de desgaste que no cambia.
- Hay un solo mazo para todos los jugadores. Cuando una carta sale de un sobre, no vuelve a salir.
- Las monedas son solo del juego y no valen dinero real.

## Ajustes

Todo lo que se puede cambiar (copias por rango, precio del sobre, monedas diarias, tramos de desgaste) está en `lib/config.js`.

## Poner en marcha en Vercel

1. En Vercel, importá este repositorio (`Add New > Project`).
2. En la pestaña **Storage** del proyecto, agregá una base de datos **Neon** (Postgres). Vercel carga solo la variable `DATABASE_URL`.
3. Volvé a desplegar. La primera visita crea las tablas y reparte el mazo con la lista de campeones de Data Dragon.

## Probar el servidor

```
npm install
npm test
```

Las pruebas usan una base Postgres local en memoria (PGlite) y no necesitan internet.

## Pendiente

- Iniciar sesión con la cuenta de Riot (Riot Sign On).
- Ganar monedas por partidas ganadas.

Los dos necesitan una API key de producción aprobada por Riot.

---

Álbum de Figuritas was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.
