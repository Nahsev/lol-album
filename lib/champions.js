// Lista de campeones desde Data Dragon, el servicio público de Riot.
async function fetchChampions() {
  const base = "https://ddragon.leagueoflegends.com";
  const versions = await (await fetch(`${base}/api/versions.json`)).json();
  const res = await fetch(`${base}/cdn/${versions[0]}/data/es_AR/champion.json`);
  if (!res.ok) throw new Error(`Data Dragon respondió ${res.status}`);
  const { data } = await res.json();
  return Object.values(data).map(c => ({ id: c.id, name: c.name }));
}

module.exports = { fetchChampions };
