// La liste des calculs, la même pour ceux que l'on suit et pour les jobs
// Slurm : des groupes titrés, une rangée (la marque, le nom et d'où il vient,
// l'état et le temps), puis les faits d'un calcul ouvert. Le bouton d'une
// rangée et ce qu'il ouvre restent à la surface, qui lui donne .run-line.
import type { ReactNode } from "react";
import { cx } from "../ui/internal";
import { RunMark, type RunTone } from "./RunMark";
import "./RunList.css";

export function RunGroup({ title, action, children }: {
  title: string;
  /** Ce que l'on fait du groupe entier, au bout de son titre. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="run-group">
      <div className="run-group-head"><h3>{title}</h3>{action}</div>
      {children}
    </section>
  );
}

/** La marque, le nom et d'où il vient : le début de toute rangée. */
export function RunIdentity({ tone, part, name, meta }: {
  tone: RunTone;
  part?: number | null;
  name: string;
  meta: ReactNode;
}) {
  return (
    <>
      <RunMark tone={tone} part={part} />
      <span className="run-line-identity">
        <strong title={name}>{name}</strong>
        <span className="run-line-meta">{meta}</span>
      </span>
    </>
  );
}

export function RunLine({ word, time, ...identity }: {
  tone: RunTone;
  part?: number | null;
  name: string;
  meta: ReactNode;
  word: string;
  time: string;
}) {
  return (
    <>
      <RunIdentity {...identity} />
      <span className="run-line-times" data-tone={identity.tone}>
        <b>{word}</b>
        <small>{time}</small>
      </span>
    </>
  );
}

export function RunFacts({ children }: { children: ReactNode }) {
  return <dl className="run-facts">{children}</dl>;
}

/** Un libellé éteint, une valeur que l'on peut copier. */
export function RunFact({ label, mono, full, children }: {
  label: string;
  /** Une commande, un chemin, un identifiant. */
  mono?: boolean;
  /** Prend toute la largeur au lieu d'une demi-ligne. */
  full?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cx("run-fact", full && "is-full")}>
      <dt>{label}</dt>
      <dd className={mono ? "is-mono" : undefined}>{children || "—"}</dd>
    </div>
  );
}
