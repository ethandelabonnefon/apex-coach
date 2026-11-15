"use client";

/**
 * Mon protocole — affichage (nov. 2026).
 *
 * Cinq réglages, dans l'ordre où ils se valident : la lente, puis les
 * quatre ratios. Pour chacun : un état, le nombre de preuves réunies, et ce
 * qu'il reste à faire. Le calcul est dans `lib/protocol.ts` ; ce composant
 * ne fait qu'afficher, et n'écrit rien.
 */

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { Protocol, ProtocolStep, StepStatus } from "@/lib/protocol";

const STATUS: Record<StepStatus, { led: string; pill: string; text: string }> = {
  validated: { led: "green", pill: "green", text: "Validé" },
  adjust: { led: "red", pill: "amber", text: "À ajuster" },
  testing: { led: "cobalt", pill: "cobalt", text: "En cours" },
  observing: { led: "amber", pill: "", text: "Observation" },
  waiting: { led: "steel", pill: "", text: "En attente" },
};

function Dots({ have, need }: { have: number; need: number }) {
  return (
    <span className="inline-flex items-center gap-1" aria-label={`${have} sur ${need}`}>
      {Array.from({ length: need }, (_, i) => (
        <span
          key={i}
          className="inline-block w-1.5 h-1.5 rounded-full"
          style={{ background: i < have ? "var(--text-primary)" : "var(--border-strong)" }}
        />
      ))}
    </span>
  );
}

function StepRow({
  step,
  index,
  open,
  focused,
  onToggle,
}: {
  step: ProtocolStep;
  index: number;
  open: boolean;
  focused: boolean;
  onToggle: () => void;
}) {
  const s = STATUS[step.status];
  return (
    <div className="border-t border-border-subtle first:border-t-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-start gap-3 py-3 text-left cursor-pointer select-none"
        style={{ touchAction: "manipulation" }}
      >
        <span className="num text-xs text-text-tertiary w-4 mt-0.5 shrink-0">{index + 1}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold text-text-primary">{step.label}</span>
            <span className={`pill ${s.pill}`}>
              <span className={`led ${s.led}`} style={{ width: 6, height: 6, boxShadow: "none" }} />
              {s.text}
            </span>
            {focused && <span className="pill ink">en cours</span>}
          </span>
          <span className="block text-xs text-text-secondary mt-1 leading-snug">{step.headline}</span>
          {step.status !== "validated" && step.status !== "waiting" && (
            <span className="flex items-center gap-2 mt-1.5">
              <Dots have={step.progress.have} need={step.progress.need} />
              <span className="num text-[11px] text-text-tertiary">
                {step.progress.have}/{step.progress.need}
              </span>
            </span>
          )}
        </span>
        <ChevronDown
          className={`w-4 h-4 mt-1 shrink-0 text-text-tertiary transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div className="pb-4 pl-7 space-y-2">
          <ul className="space-y-1.5">
            {step.evidence.map((e, i) => (
              <li key={i} className="text-xs text-text-secondary leading-relaxed">
                {e}
              </li>
            ))}
          </ul>
          {step.nextAction && (
            <div className="info">
              <div>
                <b>Pour avancer</b>
                <p>{step.nextAction}</p>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function ProtocolPanel({ protocol }: { protocol: Protocol }) {
  // L'étape à travailler est ouverte d'office ; un clic en ouvre une autre.
  const [openKey, setOpenKey] = useState<string | null>(protocol.focus);

  return (
    <section id="protocole" className="panel mt-4 scroll-mt-4" aria-label="Mon protocole">
      <div className="panel-hd">
        <h2>Mon protocole</h2>
        <span className="eyebrow">
          {protocol.validatedCount}/{protocol.steps.length} validés
        </span>
      </div>
      <p className="text-xs text-text-secondary leading-relaxed mb-1">{protocol.summary}</p>
      <div>
        {protocol.steps.map((step, i) => (
          <StepRow
            key={step.key}
            step={step}
            index={i}
            open={openKey === step.key}
            focused={protocol.focus === step.key}
            onToggle={() => setOpenKey(openKey === step.key ? null : step.key)}
          />
        ))}
      </div>
      <p className="text-[11px] text-text-tertiary leading-relaxed mt-2">
        « Validé » = vérifié sur plusieurs jours, dans des conditions propres, sans une seule hypo.
        Ce n&apos;est pas une garantie : une maladie, un changement de rythme ou d&apos;activité
        peut tout déplacer, et l&apos;app te le dira. Montre ce tableau à ton diabétologue.
      </p>
    </section>
  );
}
