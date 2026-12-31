// Atlas Domea — Day use prenotabile dal sito.
// GET  → { orario, opzioni, personaExtra, maxPersone, giorni: [{ data, stato }] }
//        stato: "libero" | "occupato" | "su_richiesta" | "non_disponibile"
// POST { giorno, opzione: "spa"|"camera", persone, nome, telefono, email?, note?, lingua? }
//      → { url } della pagina di pagamento Stripe.
// Nel database è una prenotazione dal giorno al giorno dopo: così blocca la notte
// come i soggiorni, e rimborsi e calendario usano la stessa strada.

import { ErrorePrezzo } from "../_shared/prezzi.ts";
import { calcolaDayUse, DAYUSE, finestra, giornoVendibile, piuGiorni } from "../_shared/dayuse.ts";
import { nottiNonDisponibili, oggiRoma } from "../_shared/date.ts";
import { CORS, intero, json } from "../_shared/http.ts";

const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const STRIPE_KEY = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const SITO = Deno.env.get("SITO_URL") ?? "https://domeahouseandspa.it";
const MINUTI_BLOCCO = 30;

async function db(path: string, init: RequestInit) {
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json", Prefer: "return=representation",
    },
  });
  if (!res.ok) throw new Error(`db ${res.status}: ${await res.text()}`);
  return res.json();
}

async function elenco(): Promise<Response> {
  const oggi = oggiRoma();
  const giorni = finestra(oggi, DAYUSE.giorniMostrati);
  const online = finestra(oggi).filter(giornoVendibile);
  let occupati: string[];
  try { occupati = await nottiNonDisponibili(giorni[0], piuGiorni(giorni[giorni.length - 1], 1)); } catch (e) {
    console.error(e); return json(502, { error: "calendario_non_raggiungibile" });
  }
  return json(200, {
    orario: DAYUSE.orario, opzioni: DAYUSE.opzioni, personaExtra: DAYUSE.personaExtra, maxPersone: DAYUSE.maxPersone,
    giorni: giorni.map((data) => ({
      data, stato: occupati.includes(data) ? "occupato" : online.includes(data) ? "libero"
        : new Date(`${data}T00:00:00Z`).getUTCDay() === 6 ? "non_disponibile" : "su_richiesta", // il sabato la Day Spa non si fa
    })),
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method === "GET") return elenco();
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!STRIPE_KEY) return json(503, { error: "pagamenti_non_configurati" });

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json(400, { error: "bad_json" }); }

  const giorno = String(b.giorno ?? "");
  const persone = intero(b.persone, 2);
  const nome = String(b.nome ?? "").trim().slice(0, 120);
  const telefono = String(b.telefono ?? "").trim().slice(0, 40);
  const email = String(b.email ?? "").trim().slice(0, 200) || null;
  const en = b.lingua === "en";
  const testo = String(b.note ?? "").trim().slice(0, 1000);
  const note = en ? `[Ospite che parla inglese]${testo ? " " + testo : ""}` : (testo || null);
  if (nome.length < 2 || telefono.replace(/\D/g, "").length < 6) return json(400, { error: "contatti_mancanti" });

  let p;
  try { p = calcolaDayUse({ giorno, opzione: String(b.opzione ?? ""), persone, oggi: oggiRoma() }); } catch (e) {
    if (e instanceof ErrorePrezzo) return json(400, { error: e.message });
    throw e;
  }
  const fine = piuGiorni(giorno, 1);
  try {
    if ((await nottiNonDisponibili(giorno, fine)).length) return json(409, { error: "non_disponibile" });
  } catch (e) {
    console.error(e); return json(502, { error: "calendario_non_raggiungibile" });
  }

  const scade = new Date(Date.now() + (MINUTI_BLOCCO + 1) * 60_000);
  const [riga] = await db("prenotazioni_sito", {
    method: "POST",
    body: JSON.stringify({
      checkin: giorno, checkout: fine, adulti: persone, bambini6_14: 0, bambini0_5: 0,
      nome, telefono, email, note, tipo_pagamento: "intero",
      totale: p.totale, importo: p.totale, preventivo: p, scade_il: scade.toISOString(),
    }),
  });

  const data = new Date(`${giorno}T12:00:00Z`).toLocaleDateString(en ? "en-GB" : "it-IT",
    { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const quanti = en ? `${persone} ${persone === 1 ? "guest" : "guests"}` : `${persone} ${persone === 1 ? "persona" : "persone"}`;
  const pagina = `${SITO}${en ? "/en" : ""}/day-spa/prenota/`;

  const f = new URLSearchParams();
  f.set("mode", "payment");
  f.set("locale", en ? "en" : "it");
  f.set("client_reference_id", riga.id);
  f.set("expires_at", String(Math.floor(scade.getTime() / 1000) - 30));
  f.set("success_url", `${pagina}?prenotazione=ok`);
  f.set("cancel_url", `${pagina}?prenotazione=annullata`);
  f.set("phone_number_collection[enabled]", "true");
  if (email) f.set("customer_email", email);
  f.set("line_items[0][quantity]", "1");
  f.set("line_items[0][price_data][currency]", "eur");
  f.set("line_items[0][price_data][unit_amount]", String(p.totale * 100));
  f.set("line_items[0][price_data][product_data][name]",
    `${en ? DAYUSE.opzioni[p.opzione].nomeEn : p.nomeOpzione} · Domea House & Spa`);
  f.set("line_items[0][price_data][product_data][description]",
    en ? `${data} · ${p.orario} · ${quanti} · No overnight stay` : `${data} · ore ${p.orario} · ${quanti} · Senza pernottamento`);
  f.set("metadata[prenotazione_id]", riga.id);
  f.set("metadata[tipo]", "dayuse");
  f.set("metadata[lingua]", en ? "en" : "it");
  f.set("payment_intent_data[metadata][prenotazione_id]", riga.id);
  f.set("payment_intent_data[description]", `Domea DAY USE ${giorno} · ${nome}`);
  f.set("custom_text[submit][message]", en
    ? "Your day is held for you for 30 minutes."
    : "Il giorno resta bloccato per te per 30 minuti.");

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${STRIPE_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: f,
  });
  const sessione = await res.json();
  if (!res.ok) {
    console.error("stripe", sessione);
    await db(`prenotazioni_sito?id=eq.${riga.id}`, { method: "PATCH", body: JSON.stringify({ stato: "annullata" }) });
    return json(502, { error: "stripe_errore" });
  }
  await db(`prenotazioni_sito?id=eq.${riga.id}`, { method: "PATCH", body: JSON.stringify({ stripe_session_id: sessione.id }) });
  return json(200, { url: sessione.url, totale: p.totale });
});
