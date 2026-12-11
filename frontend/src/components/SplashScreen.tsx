import { useEffect, useState } from "react";

interface SplashScreenProps {
  onComplete: () => void;
}

export function SplashScreen({ onComplete }: SplashScreenProps) {
  const [progress, setProgress] = useState(0);
  const [fadeOut, setFadeOut] = useState(false);

  useEffect(() => {
    const start = performance.now();
    const duration = 2700;
    let frameId: number;
    let done = false;

    const tick = (now: number) => {
      const elapsed = Math.max(0, now - start);
      const pct = Math.max(0, Math.min(100, Math.round((elapsed / duration) * 100)));
      setProgress(pct);
      if (pct < 100) {
        frameId = requestAnimationFrame(tick);
      } else if (!done) {
        done = true;
        setTimeout(() => {
          setFadeOut(true);
          setTimeout(onComplete, 320);
        }, 260);
      }
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [onComplete]);

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden transition-opacity duration-300 ${
        fadeOut ? "opacity-0 pointer-events-none" : "opacity-100"
      }`}
      style={{
        background:
          "radial-gradient(ellipse at 50% 25%, #ffffff 0%, #f0f7ff 45%, #dbeafe 85%, #e2e8f0 100%)",
      }}
    >
      {/* Crisp Architectural Perspective Grid & Distant Horizon */}
      <div
        className="pointer-events-none absolute inset-0 opacity-40"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(37,99,235,0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(37,99,235,0.07) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />

      <div className="relative z-10 flex w-full max-w-2xl flex-col items-center px-6 text-center">
        {/* Redesigned 3D ZTransit Emblem + Wordmark Falling from Top to Center */}
        <div className="ztransit-fall-3d mb-3 flex flex-col items-center select-none">
          <div className="flex items-center justify-center gap-3 sm:gap-4">
            {/* 3D Sculpted Z-Shield Crest */}
            <div className="relative flex h-16 w-16 sm:h-20 sm:w-20 items-center justify-center rounded-2xl sm:rounded-3xl bg-gradient-to-br from-blue-600 via-indigo-600 to-cyan-500 p-[2px] shadow-[0_12px_28px_rgba(37,99,235,0.38),0_5px_0_#1e3a8a]">
              <div className="flex h-full w-full items-center justify-center rounded-[14px] sm:rounded-[22px] bg-gradient-to-b from-slate-900 via-blue-950 to-slate-900">
                <svg viewBox="0 0 64 64" className="h-11 w-11 sm:h-14 sm:w-14" aria-hidden="true">
                  <defs>
                    <linearGradient id="zBoltGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#38bdf8" />
                      <stop offset="50%" stopColor="#60a5fa" />
                      <stop offset="100%" stopColor="#34d399" />
                    </linearGradient>
                  </defs>
                  {/* Highway Z ribbon */}
                  <path
                    d="M14 15 H49 L25 36 H50 L46 49 H14 L38 28 H14 Z"
                    fill="url(#zBoltGrad)"
                  />
                  {/* Center dashed road accent inside Z diagonal */}
                  <line x1="25" y1="41" x2="43" y2="23" stroke="#ffffff" strokeWidth="2.2" strokeDasharray="4 3" strokeLinecap="round" />
                </svg>
              </div>
            </div>

            <h1 className="font-display text-5xl sm:text-7xl font-black tracking-tight text-slate-900 ztransit-3d-text">
              <span className="bg-gradient-to-b from-blue-600 to-indigo-700 bg-clip-text text-transparent">
                Z
              </span>
              <span className="text-slate-900">Transit</span>
            </h1>
          </div>
        </div>

        <div className="mb-10 inline-flex items-center gap-2 rounded-full border border-blue-200/80 bg-white/85 px-4 py-1 text-[11px] sm:text-xs font-extrabold uppercase tracking-[0.26em] text-blue-700 shadow-xs backdrop-blur">
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          All-India Smart Transit &amp; Live GPS Network
        </div>

        {/* Realistic Express Coach Bus Moving Once 0% -> 100% Directly Touching the Road */}
        <div className="relative w-[min(640px,92vw)]">
          {/* Bus Layer — tires end at exact y=112 of viewBox with -mb-[1.5px] so tires grip tarmac with 0 gap */}
          <div className="relative h-28 sm:h-32 w-full">
            <div
              className="absolute bottom-0 z-10 -mb-[1.5px]"
              style={{
                left: `calc(${progress}% - ${(progress / 100) * 236}px)`,
                width: "236px",
              }}
            >
              <svg
                viewBox="0 0 260 112"
                preserveAspectRatio="xMidYMax meet"
                className="h-28 sm:h-32 w-full overflow-visible"
                aria-label="ZTransit Realistic Express Bus"
              >
                <defs>
                  {/* Realistic Metallic Coach Shell */}
                  <linearGradient id="coachShell" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#ffffff" />
                    <stop offset="32%" stopColor="#f1f5f9" />
                    <stop offset="68%" stopColor="#cbd5e1" />
                    <stop offset="100%" stopColor="#94a3b8" />
                  </linearGradient>
                  {/* Cobalt-BlueTransit Skirt & Accent */}
                  <linearGradient id="coachNavy" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#1e3a8a" />
                    <stop offset="55%" stopColor="#2563eb" />
                    <stop offset="100%" stopColor="#0284c7" />
                  </linearGradient>
                  {/* Tinted Panoramic Glass */}
                  <linearGradient id="coachGlass" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#0f172a" />
                    <stop offset="35%" stopColor="#1e293b" />
                    <stop offset="100%" stopColor="#334155" />
                  </linearGradient>
                  <linearGradient id="glassGlint" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="rgba(224,242,254,0.45)" />
                    <stop offset="45%" stopColor="rgba(224,242,254,0.06)" />
                    <stop offset="100%" stopColor="rgba(56,189,248,0.22)" />
                  </linearGradient>
                  {/* Twin Headlight Beam */}
                  <linearGradient id="realBeam" x1="0%" y1="50%" x2="100%" y2="50%">
                    <stop offset="0%" stopColor="rgba(254,240,138,0.85)" />
                    <stop offset="100%" stopColor="rgba(254,240,138,0)" />
                  </linearGradient>
                </defs>

                {/* Ground Tire Contact Shadow on Asphalt */}
                <ellipse cx="130" cy="111.5" rx="112" ry="3.2" fill="rgba(15,23,42,0.55)" />

                {/* Headlight Light Cone */}
                <polygon points="246,79 296,65 296,100 246,88" fill="url(#realBeam)" />

                {/* Twin Roof HVAC Conditioner Units (realistic curved pods) */}
                <rect x="44" y="6" width="54" height="9" rx="4" fill="#cbd5e1" stroke="#64748b" strokeWidth="1.2" />
                <rect x="52" y="8" width="16" height="4" rx="1.5" fill="#94a3b8" />
                <rect x="74" y="8" width="16" height="4" rx="1.5" fill="#94a3b8" />
                <rect x="132" y="6" width="54" height="9" rx="4" fill="#cbd5e1" stroke="#64748b" strokeWidth="1.2" />
                <rect x="140" y="8" width="16" height="4" rx="1.5" fill="#94a3b8" />
                <rect x="162" y="8" width="16" height="4" rx="1.5" fill="#94a3b8" />

                {/* Subtle Roof Rail Bevel */}
                <path d="M18,15 L224,15 Q236,15 241,24 L14,24 Z" fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1" />

                {/* Main Original Bus Coach Body */}
                <path
                  d="M12,21 Q12,15 19,15 L224,15 Q237,15 242,27 L249,64 L249,91 Q249,97 241,97 L15,97 Q9,97 9,90 L9,28 Q9,21 12,21 Z"
                  fill="url(#coachShell)"
                  stroke="#334155"
                  strokeWidth="1.6"
                />

                {/* Lower Skirt Blue & Emerald Transit Livery Band */}
                <path
                  d="M9.5,64 L248.5,64 L249,91 Q249,97 241,97 L15,97 Q9,97 9.5,90 Z"
                  fill="url(#coachNavy)"
                />
                {/* Crisp Highway Racing Ribbon */}
                <polygon points="10,61 248,61 248,66 10,66" fill="#10b981" />
                <polygon points="10,66 248,66 248,68 10,68" fill="#ffffff" opacity="0.85" />

                {/* Subtle Fluted Side Panel Seams & Engine Compartment Louvres */}
                <line x1="12" y1="74" x2="40" y2="74" stroke="#1e293b" strokeWidth="1" opacity="0.55" />
                <line x1="12" y1="78" x2="40" y2="78" stroke="#1e293b" strokeWidth="1" opacity="0.55" />
                <line x1="12" y1="82" x2="40" y2="82" stroke="#1e293b" strokeWidth="1" opacity="0.55" />
                <rect x="94" y="71" width="84" height="20" rx="2" fill="none" stroke="#1e3a8a" strokeWidth="1" opacity="0.5" />
                <line x1="136" y1="71" x2="136" y2="91" stroke="#1e3a8a" strokeWidth="1" opacity="0.5" />

                {/* Continuous Dark Glass Passenger Window Band */}
                <path
                  d="M16,25 L214,25 L218,58 L14,58 Q12,58 12,54 L13,29 Q13,25 16,25 Z"
                  fill="url(#coachGlass)"
                  stroke="#1e293b"
                  strokeWidth="1.2"
                />
                {/* Window Reflection Glint */}
                <path d="M18,27 L212,27 L214,42 L16,42 Z" fill="url(#glassGlint)" />

                {/* Individual Coach Window Mullions (pillars + tiny passenger silhouettes) */}
                {[50, 88, 126, 164, 198].map((wx) => (
                  <g key={wx}>
                    <rect x={wx} y="25" width="3.2" height="33" fill="#0f172a" />
                    <circle cx={wx - 16} cy="45" r="3.6" fill="#475569" opacity="0.65" />
                    <path d={`M${wx - 22},57 Q${wx - 16},49 ${wx - 10},57 Z`} fill="#475569" opacity="0.65" />
                  </g>
                ))}

                {/* Front Panoramic Sloped Windshield */}
                <path
                  d="M222,23 L236,23 Q241,25 245,42 L247,59 L223,59 Z"
                  fill="url(#coachGlass)"
                  stroke="#0f172a"
                  strokeWidth="1.4"
                />
                <path d="M225,25 L236,25 Q240,28 242,40 L226,40 Z" fill="url(#glassGlint)" />

                {/* Digital Amber/Emerald Destination LED Matrix Board inside upper front */}
                <rect x="200" y="18" width="35" height="6.2" rx="1.5" fill="#020617" />
                <text x="217.5" y="22.8" textAnchor="middle" fill="#34d399" fontSize="4.3" fontWeight="800" fontFamily="monospace">
                  ZTRANSIT
                </text>

                {/* Front Hydraulic Door + Chrome Frame */}
                <rect x="201" y="28" width="18" height="63" rx="2" fill="none" stroke="#94a3b8" strokeWidth="1.2" />
                <rect x="203" y="30" width="14" height="32" rx="1.5" fill="#1e293b" opacity="0.85" />
                <line x1="210" y1="30" x2="210" y2="91" stroke="#0f172a" strokeWidth="1" />

                {/* Extended Front Side-View Mirror on Chrome Stalk */}
                <path d="M241,27 L251,24 L252,38 L249,38" fill="none" stroke="#1e293b" strokeWidth="2" strokeLinecap="round" />
                <rect x="249" y="25" width="4.5" height="12" rx="1.5" fill="#0f172a" stroke="#cbd5e1" strokeWidth="0.8" />

                {/* Chrome Brand Lettering on Skirt */}
                <text x="136" y="84" textAnchor="middle" fill="#ffffff" fontSize="8.5" fontWeight="900" fontFamily="Space Grotesk, Inter, sans-serif" letterSpacing="1.8">
                  ZTRANSIT EXPRESS
                </text>

                {/* Front LED Headlights, Corner Indicator & Bumper Grille */}
                <path d="M243,78 L249,78 L249,85 L242,85 Q240,81.5 243,78 Z" fill="#fef08a" stroke="#f59e0b" strokeWidth="1" />
                <circle cx="245" cy="90" r="2.2" fill="#e0f2fe" />
                <rect x="245" y="87" width="4" height="6" rx="1" fill="#1e293b" />
                {/* Rear Red LED Tail Light & Amber Marker */}
                <rect x="9" y="75" width="4" height="12" rx="1" fill="#ef4444" />
                <rect x="9" y="69" width="3.5" height="4" rx="1" fill="#f59e0b" />

                {/* Deep Cutout Wheel Arches */}
                <path d="M35,97 A20,20 0 0,1 75,97 Z" fill="#0f172a" />
                <path d="M167,97 A20,20 0 0,1 207,97 Z" fill="#0f172a" />

                {/* Rear Drive Wheel (center y=97.5, radius=14.5 -> touches EXACT y=112.0!) */}
                <g className="wheel-spin">
                  <circle cx="55" cy="97.5" r="14.5" fill="#0f172a" stroke="#334155" strokeWidth="1.5" />
                  <circle cx="55" cy="97.5" r="9.2" fill="#cbd5e1" stroke="#64748b" strokeWidth="1.2" />
                  <circle cx="55" cy="97.5" r="3.4" fill="#1e3a8a" />
                  <line x1="55" y1="88.5" x2="55" y2="106.5" stroke="#475569" strokeWidth="1.8" />
                  <line x1="46" y1="97.5" x2="64" y2="97.5" stroke="#475569" strokeWidth="1.8" />
                  <line x1="48.5" y1="91" x2="61.5" y2="104" stroke="#64748b" strokeWidth="1.2" />
                  <line x1="61.5" y1="91" x2="48.5" y2="104" stroke="#64748b" strokeWidth="1.2" />
                </g>

                {/* Front Steer Wheel (center y=97.5, radius=14.5 -> touches EXACT y=112.0!) */}
                <g className="wheel-spin">
                  <circle cx="187" cy="97.5" r="14.5" fill="#0f172a" stroke="#334155" strokeWidth="1.5" />
                  <circle cx="187" cy="97.5" r="9.2" fill="#cbd5e1" stroke="#64748b" strokeWidth="1.2" />
                  <circle cx="187" cy="97.5" r="3.4" fill="#1e3a8a" />
                  <line x1="187" y1="88.5" x2="187" y2="106.5" stroke="#475569" strokeWidth="1.8" />
                  <line x1="178" y1="97.5" x2="196" y2="97.5" stroke="#475569" strokeWidth="1.8" />
                  <line x1="180.5" y1="91" x2="193.5" y2="104" stroke="#64748b" strokeWidth="1.2" />
                  <line x1="193.5" y1="91" x2="180.5" y2="104" stroke="#64748b" strokeWidth="1.2" />
                </g>
              </svg>
            </div>
          </div>

          {/* Flush Tarmac Asphalt Roadway directly under the bus tires (road scrolls backwards) */}
          <div className="relative h-8 w-full overflow-hidden rounded-full border-t-2 border-slate-500 bg-gradient-to-b from-slate-800 via-slate-900 to-slate-950 shadow-[0_14px_30px_rgba(15,23,42,0.28)]">
            {/* Progress tarmac energizer fill */}
            <div
              className="h-full bg-gradient-to-r from-blue-600/85 via-cyan-500/80 to-emerald-400/85 transition-none"
              style={{ width: `${progress}%` }}
            />
            {/* Backward-scrolling highway lane markings */}
            <div className="highway-scroll-back pointer-events-none absolute inset-x-0 top-1/2 h-[3.5px] -translate-y-1/2" />
          </div>

          <div className="mt-4 flex items-center justify-between text-xs sm:text-sm font-semibold text-slate-600">
            <span className="flex items-center gap-2">
              <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-emerald-500 ring-4 ring-emerald-500/20" />
              Loading All-India Districts, Schedules &amp; Live GPS...
            </span>
            <span className="font-display text-lg font-black text-blue-600 tabular-nums">
              {progress}%
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
