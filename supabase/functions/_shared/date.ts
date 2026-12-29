// Atlas Domea — notti occupate: calendari (funzione "disponibilita") + prenotazioni
// del sito già pagate o in corso di pagamento.

const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

export function nottiTra(checkin: string, checkout: string): string[] {
  const out: string[] = [];
  const d = new Date(`${checkin}T00:00:00Z`);
  const fine = new Date(`${checkout}T00:00:00Z`);
  while (d < fine) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}

export function oggiRoma(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Rome" });
}

async function nottiDaiCalendari(): Promise<{ occupate: Set<string>; libere: Set<string> }> {
  const res = await fetch(`${SB_URL}/functions/v1/disponibilita?format=json`, {
    headers: { "Cache-Control": "no-cache" },
  });
  if (!res.ok) throw new Error(`disponibilita ${res.status}`);
  const data = await res.json() as { nights: { date: string; free: boolean }[] };
  const occupate = new Set<string>(), libere = new Set<string>();
  for (const n of data.nights) (n.free ? libere : occupate).add(n.date);
  return { occupate, libere };
}

async function nottiDalSito(): Promise<Set<string>> {
  const adesso = new Date().toISOString();
  const url = `${SB_URL}/rest/v1/prenotazioni_sito?select=checkin,checkout,stato,scade_il` +
    `&or=(stato.eq.pagata,and(stato.eq.in_attesa,scade_il.gt.${encodeURIComponent(adesso)}))`;
  const res = await fetch(url, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } });
  if (!res.ok) throw new Error(`prenotazioni_sito ${res.status}`);
  const righe = await res.json() as { checkin: string; checkout: string }[];
  const out = new Set<string>();
  for (const r of righe) for (const n of nottiTra(r.checkin, r.checkout)) out.add(n);
  return out;
}

// Restituisce le notti richieste che NON sono prenotabili (occupate, o fuori
// dall'orizzonte del calendario: meglio rifiutare che vendere al buio).
export async function nottiNonDisponibili(checkin: string, checkout: string): Promise<string[]> {
  const [cal, sito] = await Promise.all([nottiDaiCalendari(), nottiDalSito()]);
  return nottiTra(checkin, checkout).filter((n) => cal.occupate.has(n) || !cal.libere.has(n) || sito.has(n));
}
