// Atlas Domea — apre il pagamento Stripe per una prenotazione diretta.
// POST { checkin, checkout, adulti, bambini6_14?, bambini0_5?, nome, telefono, email?, note?, tipo: "acconto"|"intero", lingua?: "it"|"en" }
// Ricalcola prezzo e disponibilità lato server, blocca le date per 30 minuti
// e restituisce { url } della pagina di pagamento Stripe.

import { calcolaPreventivo, ErrorePrezzo } from "../_shared/prezzi.ts";
import { nottiNonDisponibili, oggiRoma } from "../_shared/date.ts";
import { CORS, intero, json } from "../_shared/http.ts";

const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const STRIPE_KEY = Deno.env.get("STRIPE_SECRET_KEY") ?? ""; // sk_test_… in prova, sk_live_… in produzione
const PAGINA = Deno.env.get("PAGINA_PRENOTA_URL") ?? "https://christiangalli1984.github.io/atlas-domea/";
const MINUTI_BLOCCO = 30; // minimo consentito da Stripe per la scadenza del Checkout

function fmtData(iso: string, en = false): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString(en ? "en-GB" : "it-IT", { day: "numeric", month: "long", year: "numeric" });
}

async function db(path: string, init: RequestInit) {
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json", Prefer: "return=representation",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`db ${res.status}: ${await res.text()}`);
  return res.json();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!STRIPE_KEY) return json(503, { error: "pagamenti_non_configurati" });

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json(400, { error: "bad_json" }); }

  const r = {
    checkin: String(b.checkin ?? ""), checkout: String(b.checkout ?? ""),
    adulti: intero(b.adulti, 2), bambini6_14: intero(b.bambini6_14), bambini0_5: intero(b.bambini0_5),
  };
  const nome = String(b.nome ?? "").trim().slice(0, 120);
  const telefono = String(b.telefono ?? "").trim().slice(0, 40);
  const email = String(b.email ?? "").trim().slice(0, 200) || null;
  const en = b.lingua === "en";
  const noteTesto = String(b.note ?? "").trim().slice(0, 1000);
  const note = en ? `[Ospite che parla inglese]${noteTesto ? " " + noteTesto : ""}` : (noteTesto || null);
  const tipo = b.tipo === "intero" ? "intero" : "acconto";
  const pagina = en ? new URL("/en/prenota/", PAGINA).href : PAGINA;

  if (nome.length < 2 || telefono.replace(/\D/g, "").length < 6) return json(400, { error: "contatti_mancanti" });
  if (r.checkin < oggiRoma()) return json(400, { error: "data_passata" });

  let p;
  try { p = calcolaPreventivo(r); } catch (e) {
    if (e instanceof ErrorePrezzo) return json(400, { error: e.message });
    throw e;
  }

  let occupate: string[];
  try { occupate = await nottiNonDisponibili(r.checkin, r.checkout); } catch (e) {
    console.error(e); return json(502, { error: "calendario_non_raggiungibile" });
  }
  if (occupate.length) return json(409, { error: "non_disponibile", nottiOccupate: occupate });

  const importo = tipo === "intero" ? p.totale : p.acconto;
  const scade = new Date(Date.now() + (MINUTI_BLOCCO + 1) * 60_000);

  const [riga] = await db("prenotazioni_sito", {
    method: "POST",
    body: JSON.stringify({
      checkin: r.checkin, checkout: r.checkout, adulti: r.adulti,
      bambini6_14: r.bambini6_14, bambini0_5: r.bambini0_5,
      nome, telefono, email, note, tipo_pagamento: tipo,
      totale: p.totale, importo, preventivo: p, scade_il: scade.toISOString(),
    }),
  });

  const ospiti = r.adulti + r.bambini6_14 + r.bambini0_5;
  const descrizione = en
    ? `${fmtData(r.checkin, true)} → ${fmtData(r.checkout, true)} · ${p.numeroNotti} ` +
      `${p.numeroNotti === 1 ? "night" : "nights"} · ${ospiti} ${ospiti === 1 ? "guest" : "guests"}` +
      (tipo === "acconto" ? ` · Deposit on €${p.totale}, balance €${p.saldo} on arrival` : " · Stay paid in full")
    : `${fmtData(r.checkin)} → ${fmtData(r.checkout)} · ${p.numeroNotti} ` +
      `${p.numeroNotti === 1 ? "notte" : "notti"} · ${ospiti} ${ospiti === 1 ? "ospite" : "ospiti"}` +
      (tipo === "acconto" ? ` · Acconto su ${p.totale} €, saldo ${p.saldo} € all'arrivo` : " · Soggiorno pagato per intero");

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
  f.set("line_items[0][price_data][unit_amount]", String(importo * 100));
  f.set("line_items[0][price_data][product_data][name]",
    en ? (tipo === "acconto" ? "Stay deposit · Domea House & Spa" : "Stay · Domea House & Spa")
       : (tipo === "acconto" ? "Acconto soggiorno · Domea House & Spa" : "Soggiorno · Domea House & Spa"));
  f.set("line_items[0][price_data][product_data][description]", descrizione);
  f.set("metadata[prenotazione_id]", riga.id);
  f.set("metadata[checkin]", r.checkin);
  f.set("metadata[checkout]", r.checkout);
  f.set("payment_intent_data[metadata][prenotazione_id]", riga.id);
  f.set("payment_intent_data[description]", `Domea ${r.checkin}→${r.checkout} · ${nome}`);
  f.set("custom_text[submit][message]", en
    ? "Your dates are held for you for 30 minutes. You'll receive confirmation from the Domea team."
    : "Le date restano bloccate per te per 30 minuti. Riceverai la conferma dal team Domea.");
  f.set("metadata[lingua]", en ? "en" : "it");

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

  await db(`prenotazioni_sito?id=eq.${riga.id}`, {
    method: "PATCH", body: JSON.stringify({ stripe_session_id: sessione.id }),
  });
  return json(200, { url: sessione.url, importo, totale: p.totale });
});
