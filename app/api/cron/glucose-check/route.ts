/**
 * GET /api/cron/glucose-check
 *
 * Endpoint cron — appelé automatiquement par Vercel Cron toutes les 5 min
 * (voir vercel.json). Ne doit PAS être appelable publiquement : protégé par
 * un header `authorization: Bearer <CRON_SECRET>`.
 *
 * Vercel Cron ajoute automatiquement ce header si tu configures `authorization`
 * dans ton `vercel.json` (ou Vercel utilise sa propre signature — selon la
 * doc actuelle Vercel passe un header Bearer avec le CRON_SECRET défini dans
 * les env vars, si présent).
 *
 * En plus, on accepte l'appel manuel via `?secret=<CRON_SECRET>` pour pouvoir
 * le déclencher à la main pour debug.
 */

import { NextRequest, NextResponse } from "next/server";
import { PUSH_CONFIG } from "@/lib/push/config";
import { checkGlucoseAndAlert } from "@/lib/push/alerts";
import { checkRemindersAndAlert } from "@/lib/reminders/check";
import { checkBasalAndAlert } from "@/lib/basal-watch/check";
import { checkLenteAndRemind } from "@/lib/lente-reminder/check";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30; // sec — LibreLink fetch + KV + web-push < 5s en régime normal

function isAuthorized(req: NextRequest): boolean {
  const expected = PUSH_CONFIG.cronSecret;
  if (!expected) return false; // sécurité : si pas de secret, on refuse tout

  const auth = req.headers.get("authorization");
  if (auth === `Bearer ${expected}`) return true;

  // Fallback : query param pour debug manuel
  const url = new URL(req.url);
  if (url.searchParams.get("secret") === expected) return true;

  return false;
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json(
      {
        error: "unauthorized",
        message:
          "Missing or invalid CRON_SECRET. Set it in Vercel env vars and pass via Authorization header or ?secret= query.",
      },
      { status: 401 },
    );
  }

  // 1. Check glycémie (hypo/hyper push)
  const glucoseResult = await checkGlucoseAndAlert();

  // 2. Check rappels dûs (split-dose + confirmation de repas — piggyback :
  //    Hobby tier = 1 cron/jour, on réutilise donc ce cron qui tourne
  //    toutes les 5 min). Latence max 5 min vs triggerAt = acceptable, ces
  //    rappels attendent déjà 2-3h avant déclenchement.
  let reminderResult;
  try {
    reminderResult = await checkRemindersAndAlert();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown";
    console.error("[cron/glucose-check] reminder-check error:", msg);
    reminderResult = { ok: false, checked: 0, fired: 0, errors: [msg] };
  }

  // 3. Veille de la lente (même cron, pour la même raison). Se limite
  //    elle-même à une analyse toutes les 3 h ; les autres passages ne
  //    coûtent qu'une lecture KV.
  let basalResult;
  try {
    basalResult = await checkBasalAndAlert();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown";
    console.error("[cron/glucose-check] basal-watch error:", msg);
    basalResult = { ok: false, action: "error", reason: msg };
  }

  // 4. Rappel du soir « As-tu bien fait ta lente ? » (même cron, même
  //    raison). 20 h à l'heure du téléphone, relances, « oubliée » à 23 h.
  let lenteResult;
  try {
    lenteResult = await checkLenteAndRemind();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown";
    console.error("[cron/glucose-check] lente-reminder error:", msg);
    lenteResult = { ok: false, action: "error", reason: msg };
  }

  return NextResponse.json({
    glucose: glucoseResult,
    reminders: reminderResult,
    basal: basalResult,
    lente: lenteResult,
  });
}
