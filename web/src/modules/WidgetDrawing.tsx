import React from "react";
import { selectWidgetFrame, type DrawingNode, type PresentationFacts, type WidgetPresentation } from "./widget-presentation";

function draw(n: DrawingNode, index: number): React.ReactNode {
  return React.createElement(n.tag, {key: index, ...n.attrs}, n.children?.map(draw));
}

// Only an object branded by the bounded parser can be drawn. No module ID
// dispatch, HTML, external resource, script, style or event-handler input.
export function WidgetDrawing({presentation, facts}: {
  presentation: WidgetPresentation;
  facts: PresentationFacts;
}) {
  const frame = selectWidgetFrame(presentation, facts);
  return <svg {...presentation.size} className="drop-shadow" aria-hidden="true">
    {frame.nodes.map(draw)}
  </svg>;
}
