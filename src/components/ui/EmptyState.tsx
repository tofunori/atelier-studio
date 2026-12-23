// EmptyState (plan 016) — l'état vide de toute surface : centré, sans cadre ni
// pastille d'icône ; un titre, une phrase, au plus deux boutons à leur taille.
import React from "react";
import { cx } from "./internal";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../shadcn/empty";

export function EmptyState(props: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  const { title, description, actions, className } = props;
  return (
    <Empty className={cx("ui-empty", className)}>
      <EmptyHeader>
        <EmptyTitle className="title">{title}</EmptyTitle>
        {description != null && <EmptyDescription className="desc">{description}</EmptyDescription>}
      </EmptyHeader>
      {actions != null && <EmptyContent className="actions">{actions}</EmptyContent>}
    </Empty>
  );
}
