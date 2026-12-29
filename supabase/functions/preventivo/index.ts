// Atlas Domea — preventivo: prezzo esatto + disponibilità per date e ospiti.
// POST { checkin, checkout, adulti, bambini6_14?, bambini0_5? }

import { calcolaPreventivo, ErrorePrezzo } from "../_shared/prezzi.ts";
import { nottiNonDisponibili, oggiRoma } from "../_shared/date.ts";
import { CORS, intero, json } from "../_shared/http.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json(400, { error: "bad_json" }); }

  const richiesta = {
    checkin: String(b.checkin ?? ""),
    checkout: String(b.checkout ?? ""),
    adulti: intero(b.adulti, 2),
    bambini6_14: intero(b.bambini6_14),
    bambini0_5: intero(b.bambini0_5),
  };
  if (richiesta.checkin < oggiRoma()) return json(400, { error: "data_passata" });

  let preventivo;
  try {
    preventivo = calcolaPreventivo(richiesta);
  } catch (e) {
    if (e instanceof ErrorePrezzo) return json(400, { error: e.message });
    throw e;
  }

  try {
    const occupate = await nottiNonDisponibili(richiesta.checkin, richiesta.checkout);
    return json(200, { disponibile: occupate.length === 0, nottiOccupate: occupate, preventivo });
  } catch (e) {
    console.error(e);
    return json(502, { error: "calendario_non_raggiungibile" });
  }
});
