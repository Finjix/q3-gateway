import { useEffect, useRef } from 'react';

// A static point surface sized to its container. No animation loop or motion.
export function Landscape() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const draw = () => {
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      if (!w || !h) return;
      const ratio = Math.min(devicePixelRatio || 1, 2);
      canvas.width = w * ratio;
      canvas.height = h * ratio;
      ctx.scale(ratio, ratio);
      const spacing = Math.max(5, Math.min(8, w / 186));
      const n = Math.ceil(w / spacing);
      const rows = Math.round(Math.min(110, Math.max(64, h / 3.6)));
      // Extend the nearest rows past the edge to keep the wave continuous.
      for (let j = 0; j <= rows * 1.27; j++) {
        const z = j / rows,
          step = spacing * (0.62 + 0.87 * z),
          size = 0.62 + 1.46 * z * z;
        const green = Math.round(244 - 132 * Math.min(z, 1) ** 2);
        ctx.fillStyle =
          'rgb(' + Math.floor(45 * Math.max(0, 1 - z)) + ' ' + green + ' ' + Math.round(green * 0.57) + ')';
        ctx.globalAlpha = Math.min(0.95, 0.21 + z * 1.6);
        ctx.beginPath();
        for (let i = -n; i <= n; i++) {
          const x = 0.5 + ((i + 0.45 * Math.sin(z * 7)) * step) / w;
          if (x < -0.01 || x > 1.01) continue;
          const t = x * 6.28;
          const y =
            0.32 +
            z * 0.82 +
            0.2 * Math.sin(t - 1.65 + z * 4.5) +
            0.105 * Math.sin(2 * t - 2.2 - z * 5.9) +
            0.042 * Math.cos(t * 3 + z * 1.5);
          const radius = size * (0.87 + 0.2 * Math.cos(2 * t + z * 5));
          ctx.moveTo(x * w + radius, h * y);
          ctx.arc(x * w, h * y, radius, 0, 2 * Math.PI);
        }
        ctx.fill();
      }
    };
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  return <canvas aria-hidden ref={ref} className="landscape" />;
}
