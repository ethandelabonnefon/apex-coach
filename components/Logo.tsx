import Image from "next/image";

/**
 * Logo Onde — une goutte traversée par une vague (décembre 2026).
 *
 * Le dessin vient de `public/icons/onde-icon.svg`, fourni tel quel : ne pas
 * le redessiner ici. On affiche la version avec fond (et non la version
 * transparente) parce que le haut de la goutte est blanc : sans fond, il
 * disparaît sur le thème clair.
 *
 * Usage :
 *   <Logo size={28} />                                  → icône seule
 *   <Logo size={28} withWordmark />                     → icône + "Onde"
 *   <Logo size={28} withWordmark tagline="Diabète T1" /> → + sous-titre
 */

interface LogoProps {
  /** Taille en px (carré). Défaut 28. */
  size?: number;
  /** Afficher le nom "Onde" à droite. */
  withWordmark?: boolean;
  /** Sous-titre sous le nom (ex : "Diabète T1"). */
  tagline?: string;
  /** Classe additionnelle sur le conteneur. */
  className?: string;
}

export default function Logo({
  size = 28,
  withWordmark = false,
  tagline,
  className = "",
}: LogoProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      {/* Nom écrit à côté → image décorative pour les lecteurs d'écran. */}
      <LogoMark size={size} alt={withWordmark ? "" : "Onde"} />
      {withWordmark && (
        <span className="flex flex-col leading-none">
          <span
            className="font-display text-sm font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            Onde
          </span>
          {tagline && (
            <span className="label mt-0.5" style={{ fontSize: "9px" }}>
              {tagline}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

/** Icône seule, coins arrondis comme sur l'écran d'accueil iOS (~22 %). */
export function LogoMark({ size = 28, alt = "Onde" }: { size?: number; alt?: string }) {
  return (
    <Image
      src="/icons/onde-icon.svg"
      alt={alt}
      width={size}
      height={size}
      unoptimized
      className="shrink-0"
      style={{ borderRadius: Math.round(size * 0.22) }}
    />
  );
}
