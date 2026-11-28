"use client";

import React, { useEffect, useState } from "react";

const PEE_DROPS = Array.from({ length: 70 }, (_, i) => ({
  id: i,
  left: `${(i * 17) % 100}%`,
  duration: `${0.55 + ((i * 13) % 45) / 100}s`,
  delay: `${((i * 7) % 100) / 100}s`,
}));

const DOODOO_ITEMS = Array.from({ length: 45 }, (_, i) => ({
  id: i,
  left: `${(i * 23) % 96}%`,
  duration: `${1.8 + ((i * 11) % 50) / 30}s`,
  delay: `${((i * 9) % 80) / 100}s`,
  size: `${22 + (i % 5) * 8}px`,
}));

const SPLATS = [
  { id: 1, top: "42%", left: "46%", size: "140px", emoji: "💩" },
  { id: 2, top: "35%", left: "55%", size: "75px", emoji: "🟤" },
  { id: 3, top: "52%", left: "41%", size: "85px", emoji: "🟤" },
  { id: 4, top: "38%", left: "38%", size: "65px", emoji: "💩" },
  { id: 5, top: "58%", left: "52%", size: "90px", emoji: "💩" },
  { id: 6, top: "25%", left: "48%", size: "55px", emoji: "🟤" },
];

const GOYDA_COLS = Array.from({ length: 24 }, (_, i) => ({
  id: i,
  delay: `${-(i * 0.08).toFixed(2)}s`,
}));

export function FxOverlay({
  pee,
  doodoo,
  megadoodoo,
  goyda,
}: {
  pee: boolean;
  doodoo: boolean;
  megadoodoo: boolean;
  goyda?: boolean;
}) {
  const [shaking, setShaking] = useState(false);

  useEffect(() => {
    if (megadoodoo) {
      // Trigger screen shake when the projectile hits (around 1.4s)
      const timer = setTimeout(() => {
        setShaking(true);
        setTimeout(() => setShaking(false), 700);
      }, 1200);
      return () => clearTimeout(timer);
    } else {
      setShaking(false);
    }
  }, [megadoodoo]);

  return (
    <>
      {shaking && <div className="pointer-events-none fixed inset-0 z-40 animate-screen-shake" />}

      {/* /pee yellow rain */}
      {pee && (
        <div data-testid="pee-rain-overlay" className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
          {PEE_DROPS.map((d) => (
            <div
              key={d.id}
              className="pee-drop"
              style={{
                left: d.left,
                animationDuration: d.duration,
                animationDelay: d.delay,
              }}
            />
          ))}
        </div>
      )}

      {/* /doodoo poop emoji rain */}
      {doodoo && (
        <div data-testid="doodoo-overlay" className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
          {DOODOO_ITEMS.map((d) => (
            <div
              key={d.id}
              className="doodoo-item"
              style={{
                left: d.left,
                animationDuration: d.duration,
                animationDelay: d.delay,
                fontSize: d.size,
              }}
            >
              💩
            </div>
          ))}
        </div>
      )}

      {/* /megadoodoo poop thrown at screen */}
      {megadoodoo && (
        <div data-testid="megadoodoo-overlay" className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
          {/* Incoming massive poop flying and slamming into screen */}
          <div className="megadoodoo-projectile">💩</div>

          {/* Splatters dripping down the glass after impact */}
          {SPLATS.map((s) => (
            <div
              key={s.id}
              className="megadoodoo-splat"
              style={{
                top: s.top,
                left: s.left,
                fontSize: s.size,
              }}
            >
              {s.emoji}
            </div>
          ))}
        </div>
      )}
      {/* /goyda waving fullscreen tricolor */}
      {goyda && (
        <div
          data-testid="goyda-overlay"
          className="goyda-flag-container pointer-events-none fixed inset-0 z-50 flex overflow-hidden"
        >
          {GOYDA_COLS.map((col) => (
            <div
              key={col.id}
              className="goyda-wave-strip relative flex-1 h-[110%] -top-[5%] flex flex-col"
              style={{ animationDelay: col.delay }}
            >
              <div className="flex-1 bg-white/95" />
              <div className="flex-1 bg-[#0039A6]/95" />
              <div className="flex-1 bg-[#D52B1E]/95" />
            </div>
          ))}
          <div className="goyda-sheen pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/30 to-transparent" />
        </div>
      )}
    </>
  );
}
