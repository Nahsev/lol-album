// Todo lo que se puede ajustar del juego está en este archivo.

// copias: cuántas cartas existen de cada campeón en ese rango.
const RANGOS = [
  { nombre: "Hierro",      copias: 256, color: "#8a8583" },
  { nombre: "Bronce",      copias: 128, color: "#b0713a" },
  { nombre: "Plata",       copias: 64,  color: "#b8c4ce" },
  { nombre: "Oro",         copias: 32,  color: "#e3b341" },
  { nombre: "Platino",     copias: 16,  color: "#4fd1c5" },
  { nombre: "Esmeralda",   copias: 8,   color: "#1fbf75" },
  { nombre: "Diamante",    copias: 4,   color: "#57a6ff" },
  { nombre: "Master",      copias: 2,   color: "#b45ae0" },
  { nombre: "Grandmaster", copias: 1,   color: "#e84057" },
];

// Desgaste: cada carta nace con un float entre 0 y 1 que no cambia nunca.
// Cuanto más bajo, mejor conservada. "hasta" es el límite superior de cada tramo.
const DESGASTES = [
  { nombre: "Impecable",    hasta: 0.07 },
  { nombre: "Casi nueva",   hasta: 0.15 },
  { nombre: "Usada",        hasta: 0.38 },
  { nombre: "Desgastada",   hasta: 0.45 },
  { nombre: "Muy gastada",  hasta: 1.0001 },
];

module.exports = {
  RANGOS,
  DESGASTES,
  PACK_SIZE: 5,        // cartas por sobre
  PACK_PRICE: 100,     // monedas por un sobre comprado
  DAILY_COINS: 25,     // monedas del regalo diario
  START_COINS: 100,    // monedas al crear la cuenta
  MAX_PRICE: 1000000,  // precio máximo de una oferta
};
