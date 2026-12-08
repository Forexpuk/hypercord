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
  return <button type="button" aria-label={label} title={label} disabled={!session.canOpen()}
    className={moduleId && !mobile ? "icon managed-widget-button" : undefined}
    data-managed-widget={moduleId}
    onClick={() => { session.open(); }}>
    <WidgetFrameDrawing selection={selection} />
    {mobile && <span>{label}</span>}
  </button>;
}
