import { useEffect, useState } from "react";

interface SplashScreenProps {
  onComplete: () => void;
}

export function SplashScreen({ onComplete }: SplashScreenProps) {
  const [progress, setProgress] = useState(0);
  const [fadeOut, setFadeOut] = useState(false);

  useEffect(() => {
    const start = performance.now();
    const duration = 2600;

    let frameId: number;
    const tick = (now: number) => {
      const elapsed = now - start;
      const raw = Math.min(1, elapsed / duration);
      // Smooth ease-out curve so it accelerates crisply toward 100%
      const eased = 1 - Math.pow(1 - raw, 2.2);
      const pct = Math.min(100, Math.round(eased * 100));
      setProgress(pct);
      if (pct < 100) {
        frameId = requestAnimationFrame(tick);
      } else {
        setTimeout(() => {
          setFadeOut(true);
          setTimeout(onComplete, 350);
        }, 300);
      }
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [onComplete]);

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden transition-opacity duration-350 ${
        fadeOut ? "opacity-0 pointer-events-none" : "opacity-100"
      }`}
      style={{
        background:
          "radial-gradient(circle at 50% 30%, #ffffff 0%, #eff6ff 45%, #dbeafe 85%, #e0e7ff 100%)",
      }}
    >
      {/* Subtle animated architectural grid backdrop */}
      <div
        className="pointer-events-none absolute inset-0 opacity-35"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(37,99,235,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(37,99,235,0.08) 1px, transparent 1px)",
          backgroundSize: "44px 44px",
        }}
      />

      {/* Skip button */}
      <button
        type="button"
        onClick={onComplete}
        className="absolute top-6 right-6 z-20 rounded-full border border-slate-200 bg-white/80 px-4 py-1.5 text-xs font-semibold text-slate-600 shadow-sm backdrop-blur transition hover:bg-white hover:text-blue-600 cursor-pointer"
      >
        Skip Intro →
      </button>

      {/* Center Stage */}
      <div className="relative z-10 flex flex-col items-center px-6 text-center">
        {/* Big 3D Falling ZTransit Wordmark */}
        <div className="mb-3 select-none">
          <h1 className="ztransit-3d-fall font-display text-6xl sm:text-7xl md:text-8xl font-black tracking-tight text-slate-900">
            <span className="bg-gradient-to-br from-blue-600 via-indigo-600 to-cyan-500 bg-clip-text text-transparent">
              Z
            </span>
            <span className="text-slate-900">Transit</span>
          </h1>
        </div>

        <p className="mb-10 text-xs sm:text-sm font-bold uppercase tracking-[0.28em] text-blue-600/90">
          Chennai MTC &amp; India Live Bus Intelligence
        </p>

        {/* Innovative 3D Bus Track */}
        <div className="relative w-[min(540px,88vw)]">
          {/* Percentage Floating Pill above Bus */}
          <div
            className="relative mb-1 h-24"
          >
            <div
              className="bus-float-3d absolute bottom-0 flex flex-col items-center"
              style={{
                left: `clamp(0px, calc(${progress}% - 68px), calc(100% - 136px))`,
                width: "136px",
              }}
            >
              {/* Unique 3D Perspective Bus SVG */}
              <svg
                viewBox="0 0 180 96"
                className="h-20 w-36 drop-shadow-[0_14px_18px_rgba(37,99,235,0.32)]"
                aria-label="ZTransit 3D Bus"
              >
                <defs>
                  <linearGradient id="busSide" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#3b82f6" />
                    <stop offset="55%" stopColor="#2563eb" />
                    <stop offset="100%" stopColor="#1d4ed8" />
                  </linearGradient>
                  <linearGradient id="busRoof" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#93c5fd" />
                    <stop offset="100%" stopColor="#60a5fa" />
                  </linearGradient>
                  <linearGradient id="glassGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#e0f2fe" />
                    <stop offset="100%" stopColor="#7dd3fc" />
                  </linearGradient>
                  <linearGradient id="headBeam" x1="0%" y1="50%" x2="100%" y2="50%">
                    <stop offset="0%" stopColor="rgba(253,224,71,0.75)" />
                    <stop offset="100%" stopColor="rgba(253,224,71,0)" />
                  </linearGradient>
                </defs>

                {/* Headlight beam */}
                <polygon points="154,60 180,48 180,76 154,68" fill="url(#headBeam)" />

                {/* Motion speed trails */}
                <rect x="2" y="34" width="16" height="3" rx="1.5" fill="#60a5fa" opacity="0.7" />
                <rect x="6" y="44" width="12" height="2.5" rx="1.25" fill="#38bdf8" opacity="0.55" />
                <rect x="0" y="54" width="18" height="3" rx="1.5" fill="#818cf8" opacity="0.6" />

                {/* 3D Roof bevel + AC pods */}
                <polygon points="30,14 140,14 152,22 22,22" fill="url(#busRoof)" />
                <rect x="48" y="9" width="26" height="6" rx="3" fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1" />
                <rect x="92" y="9" width="24" height="6" rx="3" fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1" />

                {/* Main 3D Bus Body */}
                <path
                  d="M22,22 L152,22 Q162,22 164,34 L166,64 Q166,72 156,72 L24,72 Q18,72 18,64 L20,28 Q20,22 22,22 Z"
                  fill="url(#busSide)"
                  stroke="#1e40af"
                  strokeWidth="2"
                />

                {/* Lower emerald/cyan ZTransit accent stripe */}
                <path d="M20,54 L164,54 L164,61 L20,61 Z" fill="#10b981" />

                {/* Destination LED Header */}
                <rect x="116" y="25" width="34" height="7" rx="2" fill="#0f172a" />
                <text x="133" y="30.5" textAnchor="middle" fill="#34d399" fontSize="5" fontWeight="800" fontFamily="monospace">
                  Z-TRANSIT
                </text>

                {/* Panoramic Side Windows */}
                <rect x="28" y="29" width="22" height="19" rx="4" fill="url(#glassGrad)" />
                <rect x="54" y="29" width="24" height="19" rx="4" fill="url(#glassGrad)" />
                <rect x="82" y="29" width="24" height="19" rx="4" fill="url(#glassGrad)" />
                <rect x="110" y="34" width="22" height="15" rx="3" fill="url(#glassGrad)" />

                {/* Curved Front Windshield */}
                <path d="M136,34 L156,34 Q161,34 162,43 L162,49 L136,49 Z" fill="url(#glassGrad)" />

                {/* Headlight */}
                <circle cx="161" cy="63" r="4" fill="#fef08a" stroke="#f59e0b" strokeWidth="1" />

                {/* Rear Wheel with spinning rim */}
                <g className="wheel-spin">
                  <circle cx="48" cy="73" r="11" fill="#0f172a" stroke="#cbd5e1" strokeWidth="2.5" />
                  <circle cx="48" cy="73" r="4.5" fill="#60a5fa" />
                  <line x1="48" y1="64" x2="48" y2="82" stroke="#94a3b8" strokeWidth="1.5" />
                  <line x1="39" y1="73" x2="57" y2="73" stroke="#94a3b8" strokeWidth="1.5" />
                </g>

                {/* Front Wheel with spinning rim */}
                <g className="wheel-spin">
                  <circle cx="134" cy="73" r="11" fill="#0f172a" stroke="#cbd5e1" strokeWidth="2.5" />
                  <circle cx="134" cy="73" r="4.5" fill="#60a5fa" />
                  <line x1="134" y1="64" x2="134" y2="82" stroke="#94a3b8" strokeWidth="1.5" />
                  <line x1="125" y1="73" x2="143" y2="73" stroke="#94a3b8" strokeWidth="1.5" />
                </g>
              </svg>
            </div>
          </div>

          {/* 3D Roadway Progress Track */}
          <div className="relative h-5 w-full overflow-hidden rounded-full bg-slate-800 shadow-[inset_0_3px_6px_rgba(0,0,0,0.45),0_10px_25px_rgba(15,23,42,0.18)]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-600 via-cyan-500 to-emerald-400 transition-[width] duration-75"
              style={{ width: `${progress}%` }}
            />
            <div className="highway-dashes pointer-events-none absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2" />
          </div>

          {/* Progress Telemetry Footer */}
          <div className="mt-3.5 flex items-center justify-between text-xs sm:text-sm font-semibold text-slate-600">
            <span className="flex items-center gap-2">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
              Loading live Chennai MTC &amp; GTFS feeds...
            </span>
            <span className="font-display text-base font-extrabold text-blue-600 tabular-nums">
              {progress}%
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
