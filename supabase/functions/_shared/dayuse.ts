// Atlas Domea — regole del Day use venduto online.
// Il prezzo e i giorni vendibili si decidono solo qui, mai nel browser.
// Approvate da Christian il 31/12/2026: lunedì–giovedì non festivi, su tutto
// il calendario, pagamento per intero. Tutto il resto su richiesta.

import { ErrorePrezzo, isNotteFestiva, pasqua } from "./prezzi.ts";

export const DAYUSE = {
  opzioni: {
    spa: { nome: "Day Spa", nomeEn: "Day Spa", prezzo: 120 },
    camera: { nome: "Day Spa con camera a baldacchino", nomeEn: "Day Spa with four-poster bedroom", prezzo: 160 },
  } as Record<string, { nome: string; nomeEn: string; prezzo: number }>,
  personaExtra: 60, // oltre le prime 2
  maxPersone: 4,
  giorniAnticipo: 179, // fin dove si paga online: abbassarlo per vendere solo sotto data
  giorniMostrati: 179, // quanto arriva il calendario della disponibilità
  giorniSettimana: [1, 2, 3, 4], // 0 = domenica
  // Gli ospiti della notte prima escono alle 10: alle 14 la Grotta è sempre pronta.
  orario: "14:00–18:00",
};

// Feste nazionali di giorno (le notti festive dei soggiorni si aggiungono a queste).
const FESTE = ["01-01", "01-06", "04-25", "05-01", "06-02", "08-15", "11-01", "12-08", "12-25", "12-26", "12-31"];

export function piuGiorni(data: string, n: number): string {
  const d = new Date(`${data}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function giornoVendibile(data: string): boolean {
  const d = new Date(`${data}T00:00:00Z`);
  if (!DAYUSE.giorniSettimana.includes(d.getUTCDay())) return false;
  if (FESTE.includes(data.slice(5)) || isNotteFestiva(data)) return false;
  const pasquetta = piuGiorni(pasqua(d.getUTCFullYear()).toISOString().slice(0, 10), 1);
  return data !== pasquetta;
}

// I giorni da domani in poi: di base solo quelli che si comprano online.
export function finestra(oggi: string, quanti = DAYUSE.giorniAnticipo): string[] {
  return Array.from({ length: quanti }, (_, i) => piuGiorni(oggi, i + 1));
}

export function calcolaDayUse(r: { giorno: string; opzione: string; persone: number; oggi: string }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.giorno)) throw new ErrorePrezzo("data_non_valida");
  if (!Object.hasOwn(DAYUSE.opzioni, r.opzione)) throw new ErrorePrezzo("opzione_non_valida");
  if (r.persone < 1) throw new ErrorePrezzo("almeno_un_adulto");
  if (r.persone > DAYUSE.maxPersone) throw new ErrorePrezzo("troppi_ospiti");
  if (!finestra(r.oggi).includes(r.giorno) || !giornoVendibile(r.giorno)) throw new ErrorePrezzo("giorno_su_richiesta");
  const o = DAYUSE.opzioni[r.opzione];
  const totale = o.prezzo + Math.max(0, r.persone - 2) * DAYUSE.personaExtra;
  return {
    tipo: "dayuse" as const, opzione: r.opzione, nomeOpzione: o.nome, orario: DAYUSE.orario,
    numeroNotti: 0, totale, acconto: totale, saldo: 0,
  };
}
