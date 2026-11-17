import { useEffect, useRef } from "react";
import {
  createMarketPath,
  extendMarketPath,
  lineYAt,
  resolveMarketConfig,
  shiftMarketPath,
  trendSlope,
  trendY,
  type MarketConfig,
  type MarketPath,
  type MarketPoint,
} from "../lib/market";
import {
  TICKERS,
  TICKER_INK,
  createTickerCursor,
  nextTicker,
  type FormattedTicker,
  type TickerSpec,
} from "../lib/tickers";

const CELL = 64;
const MAJOR_EVERY = 4;
const ROW_SPACING = 56;

const TICKER_FONT_PX = 32;
const TICKER_FONT = `${TICKER_FONT_PX}px Silkscreen`;
const SPAWN_S = 9;
const FADE_IN_S = 0.4;
const FADE_OUT_PX = 72;
/** Viewport fraction where a ticker's left edge starts fading out. */
const FADE_AT = 0.44;
const LANES = [56, 112, 168] as const;

type PaintedTicker = {
  x: number;
  y: number;
  alpha: number;
  label: string;
  change: string;
  color: string;
};

type LiveTicker = {
  label: string;
  change: string;
  color: string;
  x0: number;
  y0: number;
  sx0: number;
  sy0: number;
  born: number;
  width: number;
};

function rowMod(index: number): number {
  return ((index % MAJOR_EVERY) + MAJOR_EVERY) % MAJOR_EVERY;
}

function paintTickers(ctx: CanvasRenderingContext2D, tickers: readonly PaintedTicker[]) {
  if (tickers.length === 0) return;
  ctx.save();
  ctx.font = TICKER_FONT;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  for (const ticker of tickers) {
    if (ticker.alpha <= 0) continue;
    const x = Math.round(ticker.x);
    const y = Math.round(ticker.y);
    ctx.globalAlpha = ticker.alpha;
    ctx.fillStyle = TICKER_INK;
    ctx.fillText(ticker.label, x, y);
    const offset = ctx.measureText(`${ticker.label} `).width;
    ctx.fillStyle = ticker.color;
    ctx.fillText(ticker.change, Math.round(x + offset), y);
  }
  ctx.restore();
}

function paint(
  ctx: CanvasRenderingContext2D,
  path: MarketPath,
  width: number,
  height: number,
  scrollX: number,
  scrollY: number,
  config: MarketConfig,
  chroma = 1.5,
  tickers: readonly PaintedTicker[] = [],
) {
  ctx.clearRect(0, 0, width, height);
  if (width < 2 || height < 2) return;

  const phase = ((scrollX % CELL) + CELL) % CELL;
  const base = Math.floor(scrollX / CELL);
  const cols = Math.ceil(width / CELL) + 2;

  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < cols; i += 1) {
    if ((base + i) % MAJOR_EVERY === 0) continue;
    const x = -phase + i * CELL;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  ctx.strokeStyle = "rgba(118, 158, 232, 0.16)";
  ctx.stroke();

  ctx.beginPath();
  for (let i = 0; i < cols; i += 1) {
    if ((base + i) % MAJOR_EVERY !== 0) continue;
    const x = -phase + i * CELL;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  ctx.strokeStyle = "rgba(156, 190, 255, 0.3)";
  ctx.stroke();

  const vanishX = -width * 1.15;
  const vanishY = height * 0.4;
  const span = width - vanishX;
  const phaseY = ((scrollY % ROW_SPACING) + ROW_SPACING) % ROW_SPACING;
  const baseY = Math.floor(scrollY / ROW_SPACING);
  const rows = Math.ceil(height / ROW_SPACING) + 3;
  const yRightOf = (i: number) => phaseY + i * ROW_SPACING;
  const worldRow = (i: number) => i - baseY;

  ctx.beginPath();
  for (let i = -2; i < rows; i += 1) {
    if (rowMod(worldRow(i)) === 0) continue;
    const yRight = yRightOf(i);
    const yLeft = vanishY + (yRight - vanishY) * ((0 - vanishX) / span);
    ctx.moveTo(0, yLeft);
    ctx.lineTo(width, yRight);
  }
  ctx.strokeStyle = "rgba(118, 158, 232, 0.13)";
  ctx.stroke();

  ctx.beginPath();
  for (let i = -2; i < rows; i += 1) {
    if (rowMod(worldRow(i)) !== 0) continue;
    const yRight = yRightOf(i);
    const yLeft = vanishY + (yRight - vanishY) * ((0 - vanishX) / span);
    ctx.moveTo(0, yLeft);
    ctx.lineTo(width, yRight);
  }
  ctx.strokeStyle = "rgba(156, 190, 255, 0.22)";
  ctx.stroke();

  if (config.showTrendLine) {
    ctx.beginPath();
    ctx.moveTo(0, trendY(0, width, height, config));
    ctx.lineTo(width, trendY(width, width, height, config));
    ctx.setLineDash([5, 7]);
    ctx.strokeStyle = "rgba(255, 244, 220, 0.4)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const points = path.points;
  const first = points[0];
  if (first && points.length >= 2) {
    const line = new Path2D();
    const yOf = (point: MarketPoint) => trendY(point.x, width, height, config) - point.d;
    line.moveTo(first.x, yOf(first));
    for (let i = 1; i < points.length; i += 1) {
      const point = points[i];
      if (point) line.lineTo(point.x, yOf(point));
    }

    ctx.lineJoin = "miter";
    ctx.miterLimit = 6;
    ctx.lineCap = "butt";
    ctx.strokeStyle = "rgba(70, 255, 130, 0.12)";
    ctx.lineWidth = 18;
    ctx.stroke(line);
    ctx.strokeStyle = "rgba(90, 255, 145, 0.4)";
    ctx.lineWidth = 6;
    ctx.stroke(line);
    ctx.save();
    ctx.translate(-chroma, 0);
    ctx.strokeStyle = "rgba(255, 70, 110, 0.28)";
    ctx.lineWidth = 2;
    ctx.stroke(line);
    ctx.restore();
    ctx.save();
    ctx.translate(chroma, 0);
    ctx.strokeStyle = "rgba(70, 210, 255, 0.28)";
    ctx.lineWidth = 2;
    ctx.stroke(line);
    ctx.restore();
    ctx.strokeStyle = "#62ff78";
    ctx.lineWidth = 2;
    ctx.stroke(line);
  }

  paintTickers(ctx, tickers);
}

export function MarketBackdrop({
  config,
  tickers = TICKERS,
}: {
  config?: Partial<MarketConfig>;
  tickers?: readonly TickerSpec[];
} = {}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const market = resolveMarketConfig(config);
    const path = createMarketPath(
      canvas.clientWidth || window.innerWidth,
      Math.random,
      market,
      canvas.clientHeight || undefined,
    );
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let raf = 0;
    let running = false;
    let last = 0;
    let elapsed = 0;
    let scrollX = CELL * 0.35;
    let scrollY = ROW_SPACING * 0.35;
    let width = 0;
    let height = 0;
    let fontReady = false;
    let frozen = false;
    let sinceSpawn = SPAWN_S;
    let lane = 0;
    const live: LiveTicker[] = [];
    const cursor = createTickerCursor();

    const fit = () => {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const nextW = Math.max(1, Math.round(width * dpr));
      const nextH = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      extendMarketPath(path, width, height);
    };

    const measureTicker = (label: string, change: string) => {
      ctx.save();
      ctx.font = TICKER_FONT;
      const textWidth = ctx.measureText(`${label} ${change}`).width;
      ctx.restore();
      return textWidth;
    };

    const place = (label: string, change: string, color: string, x: number, born: number, laneIndex: number) => {
      const textWidth = measureTicker(label, change);
      const laneOffset = LANES[laneIndex % LANES.length] ?? LANES[0];
      const sampleX = Math.min(Math.max(0, x), Math.max(0, width - 1));
      live.push({
        label,
        change,
        color,
        x0: x,
        y0: lineYAt(path, sampleX, width, height, market) - laneOffset,
        sx0: scrollX,
        sy0: scrollY,
        born,
        width: textWidth,
      });
    };

    const spawn = (born: number) => {
      if (!fontReady || tickers.length === 0 || width < 2) return false;
      const formatted = nextTicker(tickers, cursor);
      const textWidth = measureTicker(formatted.label, formatted.change);
      const x = Math.max(width * 0.62, width - textWidth - 28);
      place(formatted.label, formatted.change, formatted.color, x, born, lane);
      lane += 1;
      return true;
    };

    const layoutStatic = () => {
      live.length = 0;
      cursor.index = 0;
      lane = 0;
      frozen = true;
      if (!fontReady || tickers.length === 0 || width < 2) return;
      const count = Math.min(3, tickers.length);
      const items: FormattedTicker[] = [];
      for (let i = 0; i < count; i += 1) items.push(nextTicker(tickers, cursor));
      const widths = items.map((item) => measureTicker(item.label, item.change));
      const gap = 32;
      const total = widths.reduce((sum, textWidth) => sum + textWidth, 0) + gap * Math.max(0, count - 1);
      let x = Math.max(width * 0.5, width - 28 - total);
      for (let i = 0; i < count; i += 1) {
        const item = items[i];
        if (!item) continue;
        place(item.label, item.change, item.color, x, elapsed, i);
        x += (widths[i] ?? 0) + gap;
      }
    };

    const screenX = (ticker: LiveTicker) => ticker.x0 - (scrollX - ticker.sx0);

    const cull = () => {
      if (frozen) return;
      const gone = width * FADE_AT - FADE_OUT_PX;
      for (let i = live.length - 1; i >= 0; i -= 1) {
        const ticker = live[i];
        if (ticker && screenX(ticker) <= gone) live.splice(i, 1);
      }
    };

    const project = (): PaintedTicker[] => {
      if (!fontReady) return [];
      const fadeStart = width * FADE_AT;
      const painted: PaintedTicker[] = [];
      for (const ticker of live) {
        const x = screenX(ticker);
        const y = ticker.y0 + (scrollY - ticker.sy0);
        let alpha = 1;
        if (!frozen) {
          const age = elapsed - ticker.born;
          if (age < FADE_IN_S) alpha = Math.max(0, age / FADE_IN_S);
          if (x < fadeStart) alpha *= Math.max(0, (x - (fadeStart - FADE_OUT_PX)) / FADE_OUT_PX);
        }
        if (alpha <= 0) continue;
        painted.push({
          x,
          y,
          alpha,
          label: ticker.label,
          change: ticker.change,
          color: ticker.color,
        });
      }
      return painted;
    };

    const paintFrame = () => paint(ctx, path, width, height, scrollX, scrollY, market, 1.5, project());

    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, last === 0 ? 0 : (now - last) / 1000);
      last = now;
      elapsed += dt;
      const moved = market.speed * dt;
      scrollX += moved;
      scrollY += moved * trendSlope(market);
      shiftMarketPath(path, moved);
      extendMarketPath(path, width, height);
      sinceSpawn += dt;
      if (sinceSpawn >= SPAWN_S) {
        if (spawn(elapsed)) sinceSpawn = 0;
        else sinceSpawn = SPAWN_S;
      }
      cull();
      paint(
        ctx,
        path,
        width,
        height,
        scrollX,
        scrollY,
        market,
        1.5 + Math.sin(elapsed * 0.65) * 0.5,
        project(),
      );
      if (running) raf = requestAnimationFrame(frame);
    };

    const start = () => {
      if (running || reduce.matches || document.hidden || market.speed <= 0) return;
      if (frozen) {
        live.length = 0;
        cursor.index = 0;
        lane = 0;
        sinceSpawn = SPAWN_S;
        frozen = false;
      }
      running = true;
      last = 0;
      raf = requestAnimationFrame(frame);
    };

    const drawStatic = () => {
      stop();
      fit();
      layoutStatic();
      paintFrame();
    };

    const onVisibility = () => {
      if (document.hidden) stop();
      else if (!reduce.matches) start();
    };

    const onReduce = () => {
      if (reduce.matches) drawStatic();
      else start();
    };

    const onResize = () => {
      fit();
      if (running) return;
      if (frozen) layoutStatic();
      paintFrame();
    };

    const onFont = () => {
      fontReady = true;
      if (running) sinceSpawn = SPAWN_S;
      else {
        layoutStatic();
        paintFrame();
      }
    };

    let cancelled = false;
    const observer = new ResizeObserver(onResize);
    observer.observe(canvas);
    document.addEventListener("visibilitychange", onVisibility);
    reduce.addEventListener("change", onReduce);
    void document.fonts?.load(TICKER_FONT).then(
      () => {
        if (!cancelled) onFont();
      },
      () => {
        if (!cancelled) onFont();
      },
    );

    fit();
    if (reduce.matches || document.hidden || market.speed <= 0) drawStatic();
    else start();

    return () => {
      cancelled = true;
      stop();
      live.length = 0;
      cursor.index = 0;
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      reduce.removeEventListener("change", onReduce);
    };
  }, [config, tickers]);

  return <canvas ref={ref} className="market-backdrop" aria-hidden="true" />;
}
