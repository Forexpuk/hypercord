import React, { useSyncExternalStore } from "react";
import { WidgetFrameDrawing } from "./WidgetDrawing";
import type { PresentationFacts } from "./widget-presentation";
import type { WidgetPresentationView } from "./widget-presentation-session";

// The caller owns the session lifetime and supplies only normalized facts.
// This generic host view does not issue approvals or expose package actions.
export function ManagedWidgetPresentation({session, facts, label, moduleId, mobile=false}: {
  session: WidgetPresentationView;
  facts: PresentationFacts;
  label: string;
  moduleId?: string;
  mobile?: boolean;
}) {
  useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const selection = session.select(facts);
  if (!selection) return null;
  const {motion,badge}=selection.frame;
  const title=badge ? label+" · Требует внимания" : label;
  return <button type="button" aria-label={label} title={title} aria-description={badge ? "Требует внимания" : undefined} disabled={!session.canOpen()}
    className={moduleId ? (mobile ? "managed-widget-button" : "icon managed-widget-button") : undefined}
    data-widget-motion={motion}
    data-widget-badge={badge ? "true" : "false"}
    data-managed-widget={moduleId}
    onClick={() => { session.open(); }}>
    <span className="managed-widget-drawing">
      <WidgetFrameDrawing selection={selection} />
      {badge && <span className="managed-widget-badge" aria-hidden="true"/>}
    </span>
    {mobile && <span>{label}</span>}
  </button>;
}
