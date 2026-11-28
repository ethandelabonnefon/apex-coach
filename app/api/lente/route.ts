/**
 * /api/lente — journal du rappel de la lente.
 *
 * GET  ?tz=<IANA>   → { days, today } — l'app recopie le journal dans le store.
 * POST { date, answer: "yes" | "no", via?: "app" | "notification", timeZone? }
 *                   → enregistre la réponse ; un « Oui » coupe les relances
 *                     du soir. Appelé par la carte de l'app et par le service
 *                     worker (boutons de la notification, là où le système
 *                     les affiche).
 *
 * Pas d'authentification : app single-user, comme /api/reminders/*.
 */

import { NextRequest, NextResponse } from "next/server";
import { isValidTimeZone, localParts } from "@/lib/local-time";
import {
  getLenteState,
  isKvConfigured,
  recordLenteAnswer,
  rememberTimeZone,
} from "@/lib/lente-reminder/check";
import { isLenteDate } from "@/lib/lente-reminder/decide";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY_MS = 86_400_000;

export async function GET(req: NextRequest) {
  if (!isKvConfigured()) {
    return NextResponse.json({ ok: false, error: "kv_not_configured" }, { status: 503 });
  }
  const tz = new URL(req.url).searchParams.get("tz");
  if (isValidTimeZone(tz)) await rememberTimeZone(tz);
  const state = await getLenteState();
  const today = isValidTimeZone(tz) ? localParts(Date.now(), tz).day : undefined;
  return NextResponse.json({ ok: true, days: state.days, today });
}

export async function POST(req: NextRequest) {
  if (!isKvConfigured()) {
    return NextResponse.json({ ok: false, error: "kv_not_configured" }, { status: 503 });
  }

  let body: { date?: unknown; answer?: unknown; via?: unknown; timeZone?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const { date, answer } = body;
  if (!isLenteDate(date) || (answer !== "yes" && answer !== "no")) {
    return NextResponse.json({ ok: false, error: "invalid_body" }, { status: 400 });
  }
  // Garde-fou : on n'accepte qu'une date proche (hier, aujourd'hui, demain
  // selon le fuseau) — rien ne doit pouvoir réécrire un mois passé par erreur.
  const nowMs = Date.now();
  const dateMs = Date.parse(`${date}T12:00:00Z`);
  if (!Number.isFinite(dateMs) || Math.abs(dateMs - nowMs) > 2 * DAY_MS) {
    return NextResponse.json({ ok: false, error: "date_out_of_range" }, { status: 400 });
  }

  const via = body.via === "notification" ? "notification" : "app";
  const timeZone = isValidTimeZone(body.timeZone) ? body.timeZone : undefined;

  try {
    const state = await recordLenteAnswer(date, answer, via, timeZone, nowMs);
    return NextResponse.json({ ok: true, days: state.days });
  } catch (err) {
    console.error("[api/lente] record error:", err);
    return NextResponse.json({ ok: false, error: "kv_error" }, { status: 500 });
  }
}
