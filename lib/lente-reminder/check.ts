/**
 * Rappel de la lente — stockage KV + passage du cron.
 *
 * Greffé sur le cron `glucose-check` (cron-job.org, toutes les 5 min ; le
 * plan Vercel Hobby n'autorise qu'un cron par jour), comme les rappels de
 * split. Le journal vit en KV parce que le serveur doit y écrire seul
 * (« oubliée » à 23 h, réponse depuis le bouton de la notification) ; l'app
 * le recopie dans le store (`basalCheckins`) pour l'historique et la
 * sauvegarde.
 *
 * Schéma KV :
 *   "lente:checkins" → { days: LenteDay[], timeZone?: string }
 *
 * Fuseau : celui du téléphone, lu dans la sauvegarde du store, à défaut le
 * dernier envoyé par l'app à /api/lente. Sans fuseau, on se tait : supposer
 * l'UTC du serveur enverrait le rappel à 6 h du matin chez Ethan.
 *
 * ⚠️ Server only.
 */

import "server-only";
import { kv } from "@vercel/kv";
import { isValidTimeZone, localParts } from "@/lib/local-time";
import { getLatestBackup } from "@/lib/store-backup/store";
import { sendGlucosePush } from "@/lib/push/alerts";
import {
  applyAnswer,
  buildLentePush,
  closePastDays,
  decideLente,
  upsertDay,
  emptyDay,
  type LenteDay,
  type LenteVia,
} from "./decide";

const K_STATE = "lente:checkins";

export interface LenteState {
  days: LenteDay[];
  timeZone?: string;
}

export function isKvConfigured(): boolean {
  return Boolean(process.env.KV_REST_API_URL || process.env.KV_URL);
}

export async function getLenteState(): Promise<LenteState> {
  try {
    const s = await kv.get<LenteState>(K_STATE);
    return { days: Array.isArray(s?.days) ? s.days : [], timeZone: s?.timeZone };
  } catch (err) {
    console.error("[lente] get error:", err);
    return { days: [] };
  }
}

async function saveLenteState(state: LenteState): Promise<void> {
  await kv.set(K_STATE, state);
}

/** Retient le fuseau du téléphone (envoyé par l'app à chaque appel). */
export async function rememberTimeZone(timeZone: unknown): Promise<void> {
  if (!isValidTimeZone(timeZone)) return;
  const state = await getLenteState();
  if (state.timeZone === timeZone) return;
  await saveLenteState({ ...state, timeZone });
}

export async function recordLenteAnswer(
  date: string,
  answer: "yes" | "no",
  via: LenteVia,
  timeZone?: string,
  nowMs: number = Date.now(),
): Promise<LenteState> {
  const state = await getLenteState();
  const next: LenteState = {
    days: applyAnswer(state.days, date, answer, via, nowMs),
    timeZone: isValidTimeZone(timeZone) ? timeZone : state.timeZone,
  };
  await saveLenteState(next);
  return next;
}

export type LenteCheckResult = {
  ok: boolean;
  action: "skipped" | "none" | "notified" | "forgotten" | "error";
  reason?: string;
  date?: string;
};

export async function checkLenteAndRemind(nowMs: number = Date.now()): Promise<LenteCheckResult> {
  if (!isKvConfigured()) return { ok: false, action: "skipped", reason: "kv_not_configured" };

  const [state, backup] = await Promise.all([getLenteState(), getLatestBackup()]);
  const timeZone = isValidTimeZone(backup?.timeZone) ? backup!.timeZone! : state.timeZone;
  if (!isValidTimeZone(timeZone)) return { ok: true, action: "skipped", reason: "no_time_zone" };

  const local = localParts(nowMs, timeZone);
  let days = closePastDays(state.days, local.day, nowMs);
  const closedPast = days !== state.days;
  const today = days.find((d) => d.date === local.day);
  const decision = decideLente(today, nowMs, local);

  if (decision.action === "none") {
    if (closedPast) await saveLenteState({ ...state, days });
    return { ok: true, action: "none", reason: decision.reason, date: local.day };
  }

  const base = today ?? emptyDay(local.day);

  if (decision.action === "mark-forgotten") {
    days = upsertDay(days, { ...base, status: "forgotten", answeredAt: nowMs, via: "auto" });
    await saveLenteState({ ...state, days });
    return { ok: true, action: "forgotten", date: local.day };
  }

  const profile = (backup?.state as { profile?: { basalDose?: number } } | undefined)?.profile;
  const basalDose = Number(profile?.basalDose);
  const text = buildLentePush(decision.kind, Number.isFinite(basalDose) ? basalDose : undefined);
  const res = await sendGlucosePush({
    type: "lente",
    title: text.title,
    body: text.body,
    url: `/diabete?lente=${local.day}`,
    tag: `lente-${local.day}`,
    date: local.day,
  });

  if (res.sent || res.reason === "subscription_gone") {
    // Abonnement expiré : on compte quand même, pour ne pas retenter toutes
    // les 5 min ; l'app montrera la carte à la prochaine ouverture.
    days = upsertDay(days, {
      ...base,
      notifiedCount: base.notifiedCount + 1,
      lastNotifiedAt: nowMs,
    });
  }
  if (days !== state.days) await saveLenteState({ ...state, days });

  return res.sent
    ? { ok: true, action: "notified", reason: decision.kind, date: local.day }
    : { ok: false, action: "error", reason: res.reason, date: local.day };
}
