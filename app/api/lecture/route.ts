/**
 * GET /api/lecture?jours=14 — accès en lecture seule pour un tiers (Muse).
 *
 * En-tête requis : `Authorization: Bearer <READ_ACCESS_KEY>` (ou `x-api-key`).
 * Renvoie injections, glucides et réponses sur la lente (cf.
 * lib/read-access/view.ts). Aucune écriture, aucun appel à Abbott.
 *
 * Couper l'accès : supprimer ou changer READ_ACCESS_KEY dans Vercel, puis
 * redéployer. Sans clé, la route refuse tout.
 */

import { NextRequest, NextResponse } from "next/server";
import { getLenteState } from "@/lib/lente-reminder/check";
import { buildReadView, isKeyValid, parseDays, readPresentedKey } from "@/lib/read-access/view";
import { getLatestBackup, isKvConfigured } from "@/lib/store-backup/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  if (!isKeyValid(readPresentedKey(req.headers), process.env.READ_ACCESS_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: HEADERS });
  }
  if (!isKvConfigured()) {
    return NextResponse.json({ error: "kv_not_configured" }, { status: 503, headers: HEADERS });
  }
  const [backup, lente] = await Promise.all([getLatestBackup(), getLenteState()]);
  if (!backup) {
    return NextResponse.json({ error: "no_backup" }, { status: 503, headers: HEADERS });
  }
  const days = parseDays(req.nextUrl.searchParams.get("jours"));
  return NextResponse.json(buildReadView(backup, lente.days, days, Date.now()), { headers: HEADERS });
}
