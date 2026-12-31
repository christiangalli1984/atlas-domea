// Atlas Domea — Stripe avvisa qui quando un pagamento del sito va a buon fine.
// Conferma la prenotazione, la scrive sul Google Calendar "Domea" (così sparisce
// subito dal calendario del sito) e la lascia pronta da bloccare su Vikey.

import { calendarioConfigurato, cancellaEvento, creaEvento } from "../_shared/gcal.ts";

const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const WEBHOOK_SECRET = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? ""; // whsec_…
const TOLLERANZA_S = 300;

async function firmaValida(payload: string, header: string): Promise<boolean> {
  const parti = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = Number(parti.t);
  const firme = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!t || !firme.length || Math.abs(Date.now() / 1000 - t) > TOLLERANZA_S) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  const atteso = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return firme.some((f) => f.length === atteso.length && [...f].every((c, i) => c === atteso[i]));
}

async function db(path: string, init: RequestInit = {}) {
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

function fmt(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("it-IT", { day: "numeric", month: "short" });
}

async function confermaPagamento(sessione: Record<string, any>) {
  const id = sessione.metadata?.prenotazione_id ?? sessione.client_reference_id;
  if (!id) return;
  const [p] = await db(`prenotazioni_sito?id=eq.${id}&select=*`);
  if (!p || p.stato === "pagata" || p.stato === "annullata") return; // già gestita: Stripe può ripetere l'avviso

  const telefono = sessione.customer_details?.phone || p.telefono;
  const email = sessione.customer_details?.email || p.email;
  await db(`prenotazioni_sito?id=eq.${id}`, {
    method: "PATCH",
    body: JSON.stringify({
      stato: "pagata", pagata_il: new Date().toISOString(),
      stripe_payment_intent: sessione.payment_intent ?? null, telefono, email,
    }),
  });

  if (!calendarioConfigurato()) return;
  const ospiti = p.adulti + p.bambini6_14 + p.bambini0_5;
  const day = p.preventivo.tipo === "dayuse" ? p.preventivo : null;
  const titolo = day
    ? `SITO DAY USE X${ospiti} ${p.nome} ${p.totale}€ ore ${day.orario} — DA BLOCCARE SU VIKEY`
    : `SITO X${ospiti} ${p.nome} ${p.totale}€ — DA BLOCCARE SU VIKEY`;
  const descrizione = [
    day ? `DAY USE dal sito, pagato con Stripe.` : `Prenotazione diretta dal sito, pagata con Stripe.`,
    day ? `${fmt(p.checkin)} · ore ${day.orario} · ${day.nomeOpzione} · NON dormono`
      : `Dal ${fmt(p.checkin)} al ${fmt(p.checkout)} · ${p.preventivo.numeroNotti} notti`,
    `Ospiti: ${p.adulti} adulti` + (p.bambini6_14 ? `, ${p.bambini6_14} bambini 6–14` : "") +
      (p.bambini0_5 ? `, ${p.bambini0_5} bambini 0–5` : ""),
    `Totale ${p.totale} € · pagato online ${p.importo} € (${p.tipo_pagamento})` +
      (p.tipo_pagamento === "acconto" ? ` · saldo all'arrivo ${p.totale - p.importo} €` : ""),
    `Telefono: ${telefono}` + (email ? ` · Email: ${email}` : ""),
    p.note ? `Note: ${p.note}` : "",
    `Stripe: ${sessione.payment_intent ?? sessione.id}`,
  ].filter(Boolean).join("\n");
  try {
    const eventId = await creaEvento({ titolo, descrizione, checkin: p.checkin, checkout: p.checkout, idPrivato: id });
    await db(`prenotazioni_sito?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ calendar_event_id: eventId }) });
  } catch (e) {
    // Il pagamento resta confermato e le date restano bloccate dal database;
    // l'evento si può creare a mano. Lo segnaliamo nei log.
    console.error("calendario:", e);
  }
}

// Rimborso TOTALE: la prenotazione è annullata e le date tornano libere sul sito.
// Un rimborso parziale non libera nulla: può essere solo uno sconto o un extra.
async function annullaRimborsata(charge: Record<string, any>) {
  const id = charge.metadata?.prenotazione_id;
  if (!id || charge.refunded !== true) return;
  const [p] = await db(`prenotazioni_sito?id=eq.${id}&select=*`);
  if (!p) return;
  if (p.stato !== "annullata") {
    await db(`prenotazioni_sito?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ stato: "annullata" }) });
  }
  // Se fallisce, l'errore fa ritentare Stripe: l'operazione è ripetibile.
  if (calendarioConfigurato()) await cancellaEvento({ checkin: p.checkin, checkout: p.checkout, idPrivato: id });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  const payload = await req.text();
  if (!WEBHOOK_SECRET || !(await firmaValida(payload, req.headers.get("stripe-signature") ?? ""))) {
    return new Response("firma non valida", { status: 400 });
  }
  const evento = JSON.parse(payload);
  const sessione = evento.data?.object ?? {};
  try {
    if (evento.type === "checkout.session.completed" && sessione.payment_status === "paid") {
      await confermaPagamento(sessione);
    } else if (evento.type === "checkout.session.async_payment_succeeded") {
      await confermaPagamento(sessione);
    } else if (evento.type === "charge.refunded") {
      await annullaRimborsata(sessione);
    } else if (evento.type === "checkout.session.expired" || evento.type === "checkout.session.async_payment_failed") {
      const id = sessione.metadata?.prenotazione_id ?? sessione.client_reference_id;
      if (id) await db(`prenotazioni_sito?id=eq.${id}&stato=eq.in_attesa`, { method: "PATCH", body: JSON.stringify({ stato: "scaduta" }) });
    }
  } catch (e) {
    console.error(e);
    return new Response("errore", { status: 500 }); // Stripe ritenterà
  }
  return new Response("ok");
});
