import { useEffect, useState } from "react";

interface SplashScreenProps {
  onComplete: () => void;
}

export function SplashScreen({ onComplete }: SplashScreenProps) {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const start = performance.now();
    const duration = 1800; // 1.8s smooth 0 -> 100%

    let frameId: number;
    const tick = (now: number) => {
      const elapsed = now - start;
      const pct = Math.min(100, Math.round((elapsed / duration) * 100));
      setProgress(pct);
      if (pct < 100) {
        frameId = requestAnimationFrame(tick);
      } else {
        setTimeout(onComplete, 250);
      }
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [onComplete]);

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        background: "linear-gradient(135deg, #eff6ff 0%, #dbeafe 45%, #e0e7ff 100%)",
      }}
    >
      {/* Centered Z Transit Logo */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "14px",
          marginBottom: "36px",
        }}
      >
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: "18px",
            background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
            boxShadow: "0 14px 30px rgba(37, 99, 235, 0.35)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#fff",
            fontSize: "34px",
            fontWeight: 900,
            letterSpacing: "-1px",
          }}
        >
          Z
        </div>
        <div>
          <div style={{ fontSize: "34px", fontWeight: 800, color: "#0f172a", letterSpacing: "-0.8px" }}>
            Z Transit
          </div>
          <div style={{ fontSize: "13px", fontWeight: 600, color: "#2563eb", letterSpacing: "0.08em" }}>
            INDIA BUS & LIVE GPS NETWORK
          </div>
        </div>
      </div>

      {/* 3D Bus Road Track */}
      <div style={{ width: "min(440px, 86vw)", position: "relative" }}>
        {/* Moving 3D-style Bus */}
        <div
          className="bus-3d-bounce"
          style={{
            position: "relative",
            left: `calc(${progress}% - 36px)`,
            width: "72px",
            height: "36px",
            marginBottom: "6px",
            transition: "left 40ms linear",
          }}
        >
          {/* 3D Bus Body */}
          <div
            style={{
              width: "100%",
              height: "100%",
              borderRadius: "10px 14px 6px 6px",
              background: "linear-gradient(180deg, #3b82f6 0%, #1d4ed8 100%)",
              boxShadow: "0 8px 16px rgba(29, 78, 216, 0.35), inset 0 2px 4px rgba(255,255,255,0.4)",
              border: "2px solid #1e40af",
              position: "relative",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-around",
              padding: "4px 6px 8px 6px",
            }}
          >
            {/* Windows */}
            <div style={{ width: "14px", height: "11px", background: "#dbeafe", borderRadius: "3px" }} />
            <div style={{ width: "14px", height: "11px", background: "#dbeafe", borderRadius: "3px" }} />
            <div style={{ width: "16px", height: "12px", background: "#93c5fd", borderRadius: "3px 6px 3px 3px" }} />
            {/* Headlight */}
            <div
              style={{
                position: "absolute",
                right: "-3px",
                bottom: "6px",
                width: "6px",
                height: "6px",
                borderRadius: "50%",
                background: "#fde047",
                boxShadow: "0 0 10px #fde047",
              }}
            />
            {/* Wheels */}
            <div
              style={{
                position: "absolute",
                left: "10px",
                bottom: "-6px",
                width: "12px",
                height: "12px",
                borderRadius: "50%",
                background: "#0f172a",
                border: "2px solid #94a3b8",
              }}
            />
            <div
              style={{
                position: "absolute",
                right: "10px",
                bottom: "-6px",
                width: "12px",
                height: "12px",
                borderRadius: "50%",
                background: "#0f172a",
                border: "2px solid #94a3b8",
              }}
            />
          </div>
        </div>

        {/* Road & Progress Bar */}
        <div
          style={{
            height: "14px",
            borderRadius: "999px",
            background: "#334155",
            overflow: "hidden",
            position: "relative",
            boxShadow: "inset 0 2px 4px rgba(0,0,0,0.4)",
          }}
        >
          <div
            style={{
              width: `${progress}%`,
              height: "100%",
              background: "linear-gradient(90deg, #2563eb, #10b981)",
              transition: "width 40ms linear",
            }}
          />
          <div
            className="road-stripes"
            style={{ position: "absolute", inset: "5px 0", pointerEvents: "none" }}
          />
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginTop: "10px",
            fontSize: "13px",
            fontWeight: 600,
            color: "#334155",
          }}
        >
          <span>Connecting to Chennai MTC &amp; Reclaim City...</span>
          <span style={{ color: "#2563eb", fontVariantNumeric: "tabular-nums" }}>{progress}%</span>
        </div>
      </div>
    </div>
  );
}
