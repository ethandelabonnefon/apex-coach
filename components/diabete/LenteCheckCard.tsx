"use client";

/**
 * « As-tu bien fait ta lente ? » — carte de réponse du rappel du soir.
 *
 * Visible à partir de 20 h (heure du téléphone) tant que le soir n'a pas de
 * « Oui », et aussi quand on arrive depuis la notification (`?lente=<date>`),
 * même après minuit. Sur iPhone, c'est le seul moyen de répondre : iOS
 * n'affiche pas les boutons des notifications web.
 *
 * La réponse part au serveur (qui coupe les relances sur un « Oui ») et
 * reste dans le store pour l'historique et la sauvegarde.
 */

import { useCallback, useEffect, useState } from "react";
import { Check, Syringe, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useStore } from "@/lib/store";
import { deviceTimeZone, localParts } from "@/lib/local-time";
import { LENTE_SCHEDULE, applyAnswer, emptyDay, isLenteDate, type LenteDay } from "@/lib/lente-reminder/decide";

function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${d.getHours()} h ${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function LenteCheckCard() {
  const checkins = useStore((s) => s.basalCheckins);
  const setBasalCheckin = useStore((s) => s.setBasalCheckin);
  const mergeBasalCheckins = useStore((s) => s.mergeBasalCheckins);
  const basalDose = useStore((s) => s.profile.basalDose);

  const [now, setNow] = useState(() => Date.now());
  const [linkedDate, setLinkedDate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Rendu serveur en UTC et store pas encore réhydraté : on n'affiche rien
  // avant le montage, sinon l'heure et le journal diffèrent (hydratation).
  const [mounted, setMounted] = useState(false);

  const sync = useCallback(async () => {
    try {
      const tz = deviceTimeZone();
      const res = await fetch(`/api/lente${tz ? `?tz=${encodeURIComponent(tz)}` : ""}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { days?: LenteDay[] };
      if (Array.isArray(data.days)) mergeBasalCheckins(data.days);
    } catch {
      // Hors réseau : le store suffit pour afficher la carte.
    }
  }, [mergeBasalCheckins]);

  useEffect(() => {
    const param = new URLSearchParams(window.location.search).get("lente");
    if (isLenteDate(param)) setLinkedDate(param);
    setMounted(true);
    sync();
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        setNow(Date.now());
        sync();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(tick);
    };
  }, [sync]);

  const local = localParts(now);
  const date = linkedDate ?? local.day;
  const entry = (checkins ?? []).find((d) => d.date === date) ?? emptyDay(date);
  const isTonight = date === local.day;

  const visible =
    mounted &&
    entry.status !== "done" && (linkedDate !== null || local.hour >= LENTE_SCHEDULE.reminderHour);
  if (!visible) return null;

  async function answer(a: "yes" | "no") {
    setError(null);
    setSending(true);
    const at = Date.now();
    const optimistic = applyAnswer([entry], date, a, "app", at)[0];
    setBasalCheckin(optimistic);
    try {
      const res = await fetch("/api/lente", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, answer: a, via: "app", timeZone: deviceTimeZone() }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { days?: LenteDay[] };
      if (Array.isArray(data.days)) mergeBasalCheckins(data.days);
      if (a === "yes" && linkedDate) {
        setLinkedDate(null);
        window.history.replaceState(null, "", window.location.pathname);
      }
    } catch {
      setError(
        "Réponse gardée sur le téléphone, mais pas reçue par le serveur : le rappel peut revenir. Réessaie quand tu as du réseau.",
      );
    } finally {
      setSending(false);
    }
  }

  const when = isTonight ? "ce soir" : "hier soir";
  let status: string;
  if (entry.status === "not-yet" && entry.answeredAt) {
    status = `Tu as répondu Non à ${hhmm(entry.answeredAt)}. Fais-la, puis touche Oui.`;
  } else if (entry.status === "forgotten") {
    status = `Marquée oubliée ${when}. Tu l'as faite finalement ?`;
  } else {
    status = `Lente ${when}${basalDose > 0 ? ` · ${basalDose} U prévues` : ""}.`;
  }

  return (
    <section className="panel mb-4 border border-accent-2/30">
      <div className="panel-hd">
        <div className="flex items-center gap-2">
          <Syringe className="w-4 h-4 text-diabete" />
          <h2>As-tu bien fait ta lente ?</h2>
        </div>
      </div>
      <p className="text-sm text-text-secondary mb-4">{status}</p>

      <div className="grid grid-cols-2 gap-2">
        <Button variant="primary" size="lg" disabled={sending} onClick={() => answer("yes")}>
          <Check className="w-4 h-4" />
          Oui
        </Button>
        <Button variant="secondary" size="lg" disabled={sending} onClick={() => answer("no")}>
          <X className="w-4 h-4" />
          Non
        </Button>
      </div>

      <p className="text-xs text-text-tertiary mt-3">
        Un doute ? Ne refais pas une dose entière au hasard : une lente en double, c&apos;est un risque
        d&apos;hypo pendant la nuit.
      </p>
      {error && <p className="text-xs text-warning mt-2">{error}</p>}
    </section>
  );
}
