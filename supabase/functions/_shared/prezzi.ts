// Atlas Domea — calcolo del prezzo di un soggiorno con le regole di Christian.
// Usato dal server (preventivo e pagamento): il prezzo mostrato e quello pagato
// vengono sempre da qui, mai dal browser.

export const LISTINO = {
  // Prezzo per 2 persone, per notte, in base al giorno della notte (0 = domenica).
  base: { 0: 250, 1: 220, 2: 220, 3: 220, 4: 220, 5: 290, 6: 290 } as Record<number, number>,
  // Adulto (o ragazzo dai 15 anni) in più, per notte.
  extraAdulto: { 0: 70, 1: 60, 2: 60, 3: 60, 4: 60, 5: 80, 6: 80 } as Record<number, number>,
  extraBambino: 40, // 6–14 anni, per notte; 0–5 anni gratis
  maxOspiti: 4, // adulti + bambini 6–14 (i bambini 0–5 non contano)
  festivita: 377, // altre notti festive, 2 persone (290 + 30%)
  sanValentino: 390, // notte del 14 febbraio, 2 persone
  capodanno: 450, // notte del 31 dicembre, 2 persone, prezzo fisso
  capodannoExtra: 80, // persona in più a Capodanno
  scontoBase: 0.20, // 2 notti
  scontoPasso: 0.05, // +5% per ogni notte dalla 3ª
  scontoMax: 0.40,
  acconto: 0.40,
};

// Notti festive (data della notte, MM-DD). Confermate da Christian il 30/12/2026.
export const NOTTI_FESTIVE_FISSE = [
  "01-01", "01-05", "04-24", "04-30", "06-01", "08-14", "08-15",
  "10-31", "12-07", "12-24", "12-25", "12-26",
];

export function pasqua(anno: number): Date {
  // Algoritmo di Gauss/Meeus per la domenica di Pasqua.
  const a = anno % 19, b = Math.floor(anno / 100), c = anno % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mese = Math.floor((h + l - 7 * m + 114) / 31), giorno = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(anno, mese - 1, giorno));
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function isNotteFestiva(data: string): boolean {
  if (data.slice(5) === "02-14") return true; // San Valentino, prezzo proprio
  if (NOTTI_FESTIVE_FISSE.includes(data.slice(5))) return true;
  const p = pasqua(Number(data.slice(0, 4)));
  const sabato = new Date(p); sabato.setUTCDate(p.getUTCDate() - 1);
  // Notti di Pasqua: sabato e domenica (vigilia di Pasquetta).
  return data === iso(sabato) || data === iso(p);
}

export type Richiesta = { checkin: string; checkout: string; adulti: number; bambini6_14?: number; bambini0_5?: number };

export type Notte = { data: string; tipo: "feriale" | "domenica" | "weekend" | "festiva" | "capodanno"; prezzo: number; scontabile: boolean };

export type Preventivo = {
  notti: Notte[];
  numeroNotti: number;
  subtotale: number;
  scontoPercentuale: number;
  sconto: number;
  totale: number;
  acconto: number;
  saldo: number;
};

export class ErrorePrezzo extends Error {}

export function calcolaPreventivo(r: Richiesta): Preventivo {
  const adulti = Math.floor(r.adulti);
  const b614 = Math.floor(r.bambini6_14 ?? 0);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.checkin) || !/^\d{4}-\d{2}-\d{2}$/.test(r.checkout)) throw new ErrorePrezzo("date_non_valide");
  if (adulti < 1) throw new ErrorePrezzo("almeno_un_adulto");
  if (adulti + b614 > LISTINO.maxOspiti) throw new ErrorePrezzo("troppi_ospiti");

  const notti: Notte[] = [];
  const d = new Date(`${r.checkin}T00:00:00Z`);
  const fine = new Date(`${r.checkout}T00:00:00Z`);
  if (!(d < fine)) throw new ErrorePrezzo("date_non_valide");

  // Gli ospiti oltre i primi 2: prima contano gli adulti, poi i bambini 6–14.
  const extraAdulti = Math.max(0, adulti - 2);
  const extraBambini = Math.max(0, Math.min(b614, adulti + b614 - 2 - extraAdulti));

  while (d < fine) {
    const data = iso(d);
    const g = d.getUTCDay();
    let n: Notte;
    if (data.slice(5) === "12-31") {
      const prezzo = LISTINO.capodanno + (extraAdulti + extraBambini) * LISTINO.capodannoExtra;
      n = { data, tipo: "capodanno", prezzo, scontabile: false };
    } else {
      const festiva = isNotteFestiva(data);
      const base = data.slice(5) === "02-14" ? LISTINO.sanValentino : festiva ? LISTINO.festivita : LISTINO.base[g];
      const prezzo = base + extraAdulti * LISTINO.extraAdulto[g] + extraBambini * LISTINO.extraBambino;
      const tipo = festiva ? "festiva" : g === 0 ? "domenica" : g >= 5 ? "weekend" : "feriale";
      n = { data, tipo, prezzo, scontabile: true };
    }
    notti.push(n);
    d.setUTCDate(d.getUTCDate() + 1);
  }

  const numeroNotti = notti.length;
  const perc = numeroNotti < 2 ? 0
    : Math.min(LISTINO.scontoMax, LISTINO.scontoBase + (numeroNotti - 2) * LISTINO.scontoPasso);
  const subtotale = notti.reduce((s, n) => s + n.prezzo, 0);
  const scontabile = notti.filter((n) => n.scontabile).reduce((s, n) => s + n.prezzo, 0);
  const sconto = Math.round(scontabile * perc);
  const totale = subtotale - sconto;
  const acconto = Math.round(totale * LISTINO.acconto);
  return { notti, numeroNotti, subtotale, scontoPercentuale: Math.round(perc * 100), sconto, totale, acconto, saldo: totale - acconto };
}
