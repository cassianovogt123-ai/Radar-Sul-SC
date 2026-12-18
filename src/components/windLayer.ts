// Animação do vento (estilo Windy): risquinhos que andam na direção e na velocidade do vento real.
// Dados: Open-Meteo (vento na altitude escolhida, valor atual) numa grade de 8×8 pontos sobre a região,
// interpolada entre os pontos. Desenho num canvas por cima do mapa, sem mexer nas outras camadas.
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { every } from '../utils/refresh';

const N = 8; // pontos por lado da grade
const BOX = { s: -31.5, n: -23.5, w: -58.5, e: -48.5 }; // Oeste SC + RS/PR/Misiones/Paraguai
const REFRESH_MS = 60 * 60 * 1000; // o "agora" do Open-Meteo muda a cada 15 min; 1 h basta e poupa a cota grátis

// Altitudes oferecidas: 10 m do chão e níveis de pressão (altura aproximada no rótulo).
// scale: no alto o vento é bem mais forte; divide a velocidade do desenho para não virar borrão.
export const WIND_LEVELS = [
  { id: '10m', label: 'Chão', title: '10 m do chão', scale: 1 },
  { id: '850hPa', label: '1,5 km', title: '850 hPa (~1,5 km)', scale: 1.5 },
  { id: '700hPa', label: '3 km', title: '700 hPa (~3 km)', scale: 2 },
  { id: '500hPa', label: '5,5 km', title: '500 hPa (~5,5 km)', scale: 2.5 },
  { id: '250hPa', label: '10 km', title: '250 hPa (~10 km, corrente de jato)', scale: 4 },
] as const;
export type WindLevel = (typeof WIND_LEVELS)[number]['id'];

/** De onde o vento vem, em 8 pontos (N, NE, L, SE, S, SO, O, NO). */
export function windFrom(u: number, v: number): string {
  const deg = ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360;
  return ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'][Math.round(deg / 45) % 8];
}

export interface WindGrid {
  u: Float32Array; // km/h para leste
  v: Float32Array; // km/h para norte
  at: number;
}

const lat = (i: number) => BOX.s + ((BOX.n - BOX.s) * i) / (N - 1);
const lon = (j: number) => BOX.w + ((BOX.e - BOX.w) * j) / (N - 1);

// grade já baixada por altitude: trocar de altitude e voltar não gasta a cota grátis de novo
const cache = new Map<string, WindGrid>();

export async function fetchWindGrid(level: WindLevel = '10m'): Promise<WindGrid> {
  const hit = cache.get(level);
  if (hit && Date.now() - hit.at < 15 * 60 * 1000) return hit;
  const lats: string[] = [];
  const lons: string[] = [];
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      lats.push(lat(i).toFixed(2));
      lons.push(lon(j).toFixed(2));
    }
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lats.join(',')}&longitude=${lons.join(',')}` +
    `&current=wind_speed_${level},wind_direction_${level}&wind_speed_unit=kmh&timezone=UTC`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const json = await res.json();
  const list = Array.isArray(json) ? json : [json];
  const u = new Float32Array(N * N);
  const v = new Float32Array(N * N);
  list.forEach((p: any, k: number) => {
    const s = Number(p?.current?.[`wind_speed_${level}`]) || 0;
    // direção = de onde o vento VEM; o risquinho anda para o lado oposto
    const d = ((Number(p?.current?.[`wind_direction_${level}`]) || 0) * Math.PI) / 180;
    u[k] = -s * Math.sin(d);
    v[k] = -s * Math.cos(d);
  });
  const g = { u, v, at: Date.now() };
  cache.set(level, g);
  return g;
}

/** Vento interpolado (km/h, leste e norte) num ponto; null fora da grade. */
export function windAt(g: WindGrid, la: number, lo: number): [number, number] | null {
  const fi = ((la - BOX.s) / (BOX.n - BOX.s)) * (N - 1);
  const fj = ((lo - BOX.w) / (BOX.e - BOX.w)) * (N - 1);
  if (fi < 0 || fj < 0 || fi > N - 1 || fj > N - 1) return null;
  const i = Math.min(N - 2, Math.floor(fi));
  const j = Math.min(N - 2, Math.floor(fj));
  const a = fi - i;
  const b = fj - j;
  const mix = (f: Float32Array) =>
    f[i * N + j] * (1 - a) * (1 - b) + f[i * N + j + 1] * (1 - a) * b + f[(i + 1) * N + j] * a * (1 - b) + f[(i + 1) * N + j + 1] * a * b;
  return [mix(g.u), mix(g.v)];
}

/** Liga a animação; devolve a hora dos dados e o vento no centro do mapa (ex.: "do NE, 25 km/h"). */
export function useWindLayer(
  map: L.Map | null,
  enabled: boolean,
  lightMap = false,
  level: WindLevel = '10m',
): { at: number | null; center: string | null } {
  const [at, setAt] = useState<number | null>(null);
  const [center, setCenter] = useState<string | null>(null);
  const scale = WIND_LEVELS.find((l) => l.id === level)?.scale ?? 1;
  // mapa claro (Ruas, Relevo): risquinhos escuros; mapa escuro/satélite: claros. Trocar não reinicia a animação.
  const lightRef = useRef(lightMap);
  lightRef.current = lightMap;

  useEffect(() => {
    if (!map || !enabled) {
      setAt(null);
      setCenter(null);
      return;
    }
    const box = map.getContainer();
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:440';
    box.appendChild(canvas);
    const ctx = canvas.getContext('2d')!;
    let grid: WindGrid | null = null;
    let raf = 0;
    let alive = true;
    let w = 0;
    let h = 0;
    let dpr = 1;
    type P = { x: number; y: number; age: number };
    let parts: P[] = [];

    const spawn = (p: P) => {
      p.x = Math.random() * w;
      p.y = Math.random() * h;
      p.age = Math.floor(Math.random() * 80);
    };
    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = box.clientWidth;
      h = box.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // ~1 risquinho a cada 650 px² de tela
      parts = Array.from({ length: Math.min(2500, Math.round((w * h) / 650)) }, () => {
        const p = { x: 0, y: 0, age: 0 };
        spawn(p);
        return p;
      });
    };
    const clear = () => ctx.clearRect(0, 0, w, h);

    const frame = () => {
      if (!alive) return;
      raf = requestAnimationFrame(frame);
      if (!grid || document.hidden) return;
      // rastro: apaga um pouco o quadro anterior em vez de limpar tudo
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = 'rgba(0,0,0,0.86)';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineWidth = lightRef.current ? 1.4 : 1;
      for (const p of parts) {
        const ll = map.containerPointToLatLng([p.x, p.y]);
        const wv = windAt(grid, ll.lat, ll.lng);
        if (!wv || p.age++ > 90) {
          spawn(p);
          continue;
        }
        const speed = Math.hypot(wv[0], wv[1]);
        // no chão 0,04 px por km/h a cada quadro: 25 km/h ≈ 1 px/quadro (~60 px/s); no alto, dividido por scale
        const nx = p.x + (wv[0] * 0.04) / scale;
        const ny = p.y - (wv[1] * 0.04) / scale;
        // mais forte (para aquela altitude) = mais claro e mais amarelado
        const t = Math.min(1, speed / (60 * scale));
        ctx.strokeStyle = lightRef.current
          ? // azul-marinho (fraco) → vermelho-escuro (forte)
            `rgba(${Math.round(30 + 150 * t)},${Math.round(41 - 15 * t)},${Math.round(90 - 60 * t)},${0.6 + 0.35 * t})`
          : `rgba(255,${Math.round(255 - 70 * t)},${Math.round(255 - 200 * t)},${0.45 + 0.45 * t})`;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(nx, ny);
        ctx.stroke();
        p.x = nx;
        p.y = ny;
        if (nx < 0 || ny < 0 || nx > w || ny > h) spawn(p);
      }
    };

    const updateCenter = () => {
      const c = map.getCenter();
      const wv = grid && windAt(grid, c.lat, c.lng);
      setCenter(wv ? `do ${windFrom(wv[0], wv[1])}, ${Math.round(Math.hypot(wv[0], wv[1]))} km/h` : null);
    };
    const load = () =>
      fetchWindGrid(level)
        .then((g) => {
          if (!alive) return;
          grid = g;
          setAt(g.at);
          updateCenter();
        })
        .catch(() => {
          // sem dados: não anima vento antigo/inventado
          grid = null;
          clear();
          if (alive) {
            setAt(null);
            setCenter(null);
          }
        });

    resize();
    load();
    const stop = every(load, REFRESH_MS);
    // ao mexer o mapa os risquinhos antigos ficariam no lugar errado: limpa e recomeça
    map.on('movestart zoomstart', clear);
    map.on('moveend', updateCenter);
    map.on('resize', resize);
    raf = requestAnimationFrame(frame);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      stop();
      map.off('movestart zoomstart', clear);
      map.off('moveend', updateCenter);
      map.off('resize', resize);
      canvas.remove();
    };
  }, [map, enabled, level, scale]);

  return { at, center };
}
