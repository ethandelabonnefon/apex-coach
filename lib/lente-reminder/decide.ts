/**
 * Rappel de la lente (version test « rappel-lente », nov. 2026) — logique pure.
 *
 * Demande d'Ethan : il a cru avoir oublié sa Lantus et veut, chaque soir à
 * 20 h (heure de SON téléphone), une notification « As-tu bien fait ta
 * lente ? » à laquelle il répond Oui ou Non.
 *
 * Déroulé d'un soir (heures locales du téléphone, le serveur est en UTC) :
 *   20 h 00   premier rappel ;
 *   sans réponse : relance toutes les 45 min, 4 notifications au plus
 *             (20 h 00, 20 h 45, 21 h 30, 22 h 15) ;
 *   « Non »   : relance 30 min après la réponse (« fais-la, puis réponds
 *             Oui »), dans la même limite de 4 notifications ;
 *   « Oui »   : plus rien ce soir-là ;
 *   23 h 00   sans « Oui », la date est enregistrée « oubliée ». Un « Oui »
 *             plus tard la corrige (la dernière réponse gagne).
 *
 * Il n'existait aucun journal des injections de lente : `insulinLogs` ne
 * contient que la rapide, et y verser la lente fausserait l'insuline active,
 * la validation des doses et l'analyse de la lente (qui y lit les bolus).
 * Ce journal-ci est donc à part, une entrée par soir.
 *
 * Pur : aucun import serveur, aucun import React.
 */

export type LenteStatus = "pending" | "done" | "not-yet" | "forgotten";
export type LenteVia = "notification" | "app" | "auto";

export interface LenteDay {
  /** Jour local du téléphone, `YYYY-MM-DD`. */
  date: string;
  status: LenteStatus;
  /** Notifications effectivement envoyées ce soir-là. */
  notifiedCount: number;
  lastNotifiedAt?: number;
  /** Instant de la dernière réponse (ou du passage en « oubliée »). */
  answeredAt?: number;
  via?: LenteVia;
}

export const LENTE_SCHEDULE = {
  reminderHour: 20,
  relanceEveryMin: 45,
  afterNoMin: 30,
  maxNotifications: 4,
  forgottenHour: 23,
} as const;

/** Nombre de soirs gardés dans le journal. */
export const MAX_LENTE_DAYS = 90;

const MIN = 60_000;

export type LenteDecision =
  | { action: "none"; reason: string }
  | { action: "notify"; kind: "first" | "relance" | "after-no" }
  | { action: "mark-forgotten" };

export function isLenteDate(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

export function emptyDay(date: string): LenteDay {
  return { date, status: "pending", notifiedCount: 0 };
}

/**
 * Que faire à cet instant pour le soir `local.day` ?
 * `local` = heure et jour du téléphone (cf. lib/local-time.ts).
 */
export function decideLente(
  day: LenteDay | undefined,
  nowMs: number,
  local: { hour: number; day: string },
): LenteDecision {
  if (local.hour < LENTE_SCHEDULE.reminderHour) return { action: "none", reason: "before_reminder" };

  const d = day && day.date === local.day ? day : emptyDay(local.day);
  if (d.status === "done") return { action: "none", reason: "answered_yes" };
  if (d.status === "forgotten") return { action: "none", reason: "already_forgotten" };

  if (local.hour >= LENTE_SCHEDULE.forgottenHour) return { action: "mark-forgotten" };

  if (d.notifiedCount >= LENTE_SCHEDULE.maxNotifications) {
    return { action: "none", reason: "max_notifications" };
  }

  const sinceLast = d.lastNotifiedAt ? nowMs - d.lastNotifiedAt : Infinity;

  if (d.status === "not-yet") {
    const sinceAnswer = d.answeredAt ? nowMs - d.answeredAt : Infinity;
    if (sinceAnswer >= LENTE_SCHEDULE.afterNoMin * MIN && sinceLast >= LENTE_SCHEDULE.afterNoMin * MIN) {
      return { action: "notify", kind: "after-no" };
    }
    return { action: "none", reason: "waiting_after_no" };
  }

  if (d.notifiedCount === 0) return { action: "notify", kind: "first" };
  if (sinceLast >= LENTE_SCHEDULE.relanceEveryMin * MIN) return { action: "notify", kind: "relance" };
  return { action: "none", reason: "waiting_relance" };
}

/** Remplace (ou ajoute) le soir `day.date`, trie du plus récent au plus ancien, plafonne. */
export function upsertDay(days: LenteDay[], day: LenteDay): LenteDay[] {
  return [day, ...days.filter((d) => d.date !== day.date)]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, MAX_LENTE_DAYS);
}

/**
 * Enregistre une réponse. La dernière réponse gagne : un « Oui » après
 * « oubliée » corrige le journal, un « Non » après « Oui » aussi (erreur de
 * doigt). Le compteur de notifications du soir est conservé.
 */
export function applyAnswer(
  days: LenteDay[],
  date: string,
  answer: "yes" | "no",
  via: LenteVia,
  nowMs: number,
): LenteDay[] {
  const prev = days.find((d) => d.date === date) ?? emptyDay(date);
  return upsertDay(days, {
    ...prev,
    status: answer === "yes" ? "done" : "not-yet",
    answeredAt: nowMs,
    via,
  });
}

/**
 * Les soirs passés restés sans « Oui » (pending / not-yet) deviennent
 * « oubliée ». Filet si le cron n'a pas tourné entre 23 h et minuit.
 * Un soir passé sans aucune notification ni réponse (cron arrêté toute la
 * soirée, rappel pas encore en service) n'est pas compté : on ne sait rien.
 */
export function closePastDays(days: LenteDay[], today: string, nowMs: number): LenteDay[] {
  let changed = false;
  const next = days.map((d) => {
    if (d.date >= today) return d;
    if (d.status !== "pending" && d.status !== "not-yet") return d;
    if (d.status === "pending" && d.notifiedCount === 0) return d;
    changed = true;
    return { ...d, status: "forgotten" as const, answeredAt: nowMs, via: "auto" as const };
  });
  return changed ? next : days;
}

export interface LentePushText {
  title: string;
  body: string;
}

/** Texte de la notification. `basalDose` = dose du profil, si connue. */
export function buildLentePush(
  kind: "first" | "relance" | "after-no",
  basalDose?: number,
): LentePushText {
  const dose = basalDose && basalDose > 0 ? `${basalDose} U` : null;
  if (kind === "after-no") {
    return {
      title: "Ta lente n'est pas encore faite",
      body: `Fais-la maintenant${dose ? ` (${dose})` : ""}, puis réponds Oui.`,
    };
  }
  if (kind === "relance") {
    return {
      title: "As-tu bien fait ta lente ?",
      body: "Pas encore de réponse ce soir. Touche pour répondre Oui ou Non.",
    };
  }
  return {
    title: "As-tu bien fait ta lente ?",
    body: `${dose ? `Dose prévue : ${dose}. ` : ""}Touche pour répondre Oui ou Non.`,
  };
}

/**
 * Fusion du journal local (store) et serveur (KV), soir par soir. Le serveur
 * est la référence (il écrit « oubliée » et les réponses venues de la
 * notification) ; une réponse locale plus récente — donnée hors réseau —
 * est gardée.
 */
export function mergeLenteDays(local: LenteDay[], server: LenteDay[]): LenteDay[] {
  let out = server.reduce<LenteDay[]>((acc, d) => upsertDay(acc, d), []);
  for (const l of local) {
    const s = server.find((d) => d.date === l.date);
    if (!s || (l.answeredAt ?? 0) > (s.answeredAt ?? 0)) out = upsertDay(out, l);
  }
  return out;
}
