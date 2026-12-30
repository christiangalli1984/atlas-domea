// Atlas Domea — scrive le prenotazioni del sito sul Google Calendar "Domea"
// passando dal piccolo script Google (apps-script/Codice.gs) che gira
// nell'account di Christian. Servono due secret: GCAL_URL e GCAL_TOKEN.

const GCAL_URL = Deno.env.get("GCAL_URL") ?? "";
const GCAL_TOKEN = Deno.env.get("GCAL_TOKEN") ?? "";

export function calendarioConfigurato(): boolean {
  return Boolean(GCAL_URL && GCAL_TOKEN);
}

// Evento giorno-intero dal check-in al check-out (escluso), come le altre
// prenotazioni del calendario Domea: la pagina disponibilità lo conta subito.
export async function creaEvento(e: { titolo: string; descrizione: string; checkin: string; checkout: string; idPrivato: string }): Promise<string> {
  const res = await fetch(GCAL_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain" }, // Apps Script accetta il corpo così com'è
    body: JSON.stringify({
      token: GCAL_TOKEN, id: e.idPrivato, titolo: e.titolo, descrizione: e.descrizione,
      checkin: e.checkin, checkout: e.checkout,
    }),
    redirect: "follow",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) throw new Error(`calendario ${res.status}: ${JSON.stringify(data)}`);
  return data.id;
}

// Toglie dal calendario l'evento di una prenotazione del sito annullata.
// Lo script cerca l'evento per codice prenotazione: gli altri non vengono toccati.
export async function cancellaEvento(e: { checkin: string; checkout: string; idPrivato: string }): Promise<void> {
  const res = await fetch(GCAL_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({
      token: GCAL_TOKEN, azione: "cancella", id: e.idPrivato, checkin: e.checkin, checkout: e.checkout,
    }),
    redirect: "follow",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.cancellati === undefined) throw new Error(`calendario ${res.status}: ${JSON.stringify(data)}`);
}
