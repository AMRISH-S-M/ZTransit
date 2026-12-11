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
        }, 250);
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
          "radial-gradient(circle at 50% 32%, #ffffff 0%, #eff6ff 48%, #dbeafe 90%, #e0e7ff 100%)",
      }}
    >
      {/* Subtle architectural grid */}
      <div
        className="pointer-events-none absolute inset-0 opacity-35"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(37,99,235,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(37,99,235,0.08) 1px, transparent 1px)",
          backgroundSize: "44px 44px",
        }}
      />

      <div className="relative z-10 flex flex-col items-center px-6 text-center">
        {/* Big 3D ZTransit Wordmark Falling from Top to Center */}
        <div className="mb-3 select-none">
          <h1 className="ztransit-fall-3d font-display text-6xl sm:text-7xl md:text-8xl font-black tracking-tight text-slate-900">
            <span className="bg-gradient-to-br from-blue-600 via-indigo-600 to-cyan-500 bg-clip-text text-transparent">
              Z
            </span>
            <span className="text-slate-900">Transit</span>
          </h1>
        </div>

        <p className="mb-12 text-xs sm:text-sm font-bold uppercase tracking-[0.28em] text-blue-600">
          All-India Live Bus &amp; Journey Network
        </p>

        {/* Straight-Line 3D Bus Track (0% -> 100%, Road Moves Backwards) */}
        <div className="relative w-[min(560px,88vw)]">
          <div className="relative mb-0.5 h-24">
            {/* Bus moves strictly straight left-to-right (0% -> 100%) */}
            <div
              className="absolute bottom-0"
              style={{
                left: `calc(${progress}% - ${(progress / 100) * 140}px)`,
                width: "140px",
              }}
            >
              <svg
                viewBox="0 0 180 96"
                className="h-20 w-36 drop-shadow-[0_12px_16px_rgba(37,99,235,0.3)]"
                aria-label="ZTransit 3D Bus"
              >
                <defs>
                  <linearGradient id="splashBusSide" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#3b82f6" />
                    <stop offset="60%" stopColor="#2563eb" />
                    <stop offset="100%" stopColor="#1d4ed8" />
                  </linearGradient>
                  <linearGradient id="splashBusRoof" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#93c5fd" />
                    <stop offset="100%" stopColor="#60a5fa" />
                  </linearGradient>
                  <linearGradient id="splashGlass" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#e0f2fe" />
                    <stop offset="100%" stopColor="#7dd3fc" />
                  </linearGradient>
                  <linearGradient id="splashBeam" x1="0%" y1="50%" x2="100%" y2="50%">
                    <stop offset="0%" stopColor="rgba(253,224,71,0.8)" />
                    <stop offset="100%" stopColor="rgba(253,224,71,0)" />
                  </linearGradient>
                </defs>

                {/* Headlight Beam pointing straight forward */}
                <polygon points="154,60 180,48 180,76 154,68" fill="url(#splashBeam)" />

                {/* 3D Roof & AC Units */}
                <polygon points="28,14 140,14 152,22 20,22" fill="url(#splashBusRoof)" />
                <rect x="46" y="9" width="26" height="6" rx="3" fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1" />
                <rect x="92" y="9" width="24" height="6" rx="3" fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1" />

                {/* Main Bus Shell */}
                <path
                  d="M20,22 L152,22 Q162,22 164,34 L166,64 Q166,72 156,72 L22,72 Q16,72 16,64 L18,28 Q18,22 20,22 Z"
                  fill="url(#splashBusSide)"
                  stroke="#1e40af"
                  strokeWidth="2"
                />
                <path d="M18,54 L164,54 L164,61 L18,61 Z" fill="#10b981" />

                {/* LED Destination */}
                <rect x="116" y="25" width="34" height="7" rx="2" fill="#0f172a" />
                <text x="133" y="30.5" textAnchor="middle" fill="#34d399" fontSize="5" fontWeight="800" fontFamily="monospace">
                  ZTRANSIT
                </text>

                {/* Windows */}
                <rect x="26" y="29" width="22" height="19" rx="4" fill="url(#splashGlass)" />
                <rect x="52" y="29" width="24" height="19" rx="4" fill="url(#splashGlass)" />
                <rect x="80" y="29" width="24" height="19" rx="4" fill="url(#splashGlass)" />
                <rect x="108" y="34" width="22" height="15" rx="3" fill="url(#splashGlass)" />
                <path d="M134,34 L156,34 Q161,34 162,43 L162,49 L134,49 Z" fill="url(#splashGlass)" />

                {/* Headlight */}
                <circle cx="161" cy="63" r="4" fill="#fef08a" stroke="#f59e0b" strokeWidth="1" />

                {/* Wheels */}
                <g className="wheel-spin">
                  <circle cx="46" cy="73" r="11" fill="#0f172a" stroke="#cbd5e1" strokeWidth="2.5" />
                  <circle cx="46" cy="73" r="4.5" fill="#60a5fa" />
                  <line x1="46" y1="64" x2="46" y2="82" stroke="#94a3b8" strokeWidth="1.5" />
                  <line x1="37" y1="73" x2="55" y2="73" stroke="#94a3b8" strokeWidth="1.5" />
                </g>
                <g className="wheel-spin">
                  <circle cx="134" cy="73" r="11" fill="#0f172a" stroke="#cbd5e1" strokeWidth="2.5" />
                  <circle cx="134" cy="73" r="4.5" fill="#60a5fa" />
                  <line x1="134" y1="64" x2="134" y2="82" stroke="#94a3b8" strokeWidth="1.5" />
                  <line x1="125" y1="73" x2="143" y2="73" stroke="#94a3b8" strokeWidth="1.5" />
                </g>
              </svg>
            </div>
          </div>

          {/* Backward-Moving Roadway Progress Bar */}
          <div className="relative h-6 w-full overflow-hidden rounded-full bg-slate-800 shadow-[inset_0_3px_6px_rgba(0,0,0,0.45),0_10px_25px_rgba(15,23,42,0.18)]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-600 via-cyan-500 to-emerald-400"
              style={{ width: `${progress}%` }}
            />
            <div className="highway-scroll-back pointer-events-none absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2" />
          </div>

          <div className="mt-3.5 flex items-center justify-between text-xs sm:text-sm font-semibold text-slate-600">
            <span className="flex items-center gap-2">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
              Connecting All-India GTFS &amp; Live GPS Feeds...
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
