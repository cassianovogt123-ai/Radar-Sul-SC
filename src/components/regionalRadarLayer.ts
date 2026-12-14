// Radares de outras regiões (RS, PR, Argentina, Paraguai…) via RainViewer, que junta radares
// oficiais do mundo todo (uso pessoal gratuito, até o zoom 7, só a paleta "Universal Blue",
// que o app repinta com as cores do radar de Chapecó).
// Fica POR BAIXO do radar de Chapecó e é recortada dentro do círculo de alcance dele:
// lá dentro vale só o nosso radar, com os quadradinhos de ~600 m e o efeito do feixe.
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { getText } from './SatelliteView';
import { every } from '../utils/refresh';

const INDEX = 'https://api.rainviewer.com/public/weather-maps.json';
const MAX_ZOOM = 7; // limite do plano gratuito; acima disso o Leaflet amplia os quadradinhos
const REFRESH_MS = 2 * 60000;

// Paleta "Universal Blue" do RainViewer (chuva), de 10 a 65 dBZ (tabela oficial da API)
const UB = 'cec087 d2c48b d6c88f dacc93 ded097 88ddee 6cd1eb 51c5e8 36bae5 1baee2 00a3e0 009ad5 0091ca 0088bf 007fb4 0077aa 0070a3 00699c 006295 005b8e 005588 005180 004e78 004a70 004768 ffee00 ffe000 ffd200 ffc500 ffb700 ffaa00 ff9f00 ff9500 ff8b00 ff8100 ff4400 f23600 e62800 d91b00 cd0d00 c10000 a80000 8f0000 760000 5d0000 ffaaff ff9fff ff95ff ff8bff ff81ff ff77ff ff6cff ff62ff ff58ff ff4eff ffffff'
  .split(' ')
  .map((h, i) => ({ dbz: 10 + i, r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) }));
// Cores no estilo do radar de Chapecó (Defesa Civil SC), as mesmas faixas que o app lê em echoAnalyzer
const SC_STEPS: Array<[number, [number, number, number]]> = [
  [60, [210, 0, 210]],
  [55, [230, 0, 0]],
  [50, [255, 120, 0]],
  [45, [255, 210, 0]],
  [40, [180, 230, 0]],
  [35, [100, 200, 0]],
  [30, [71, 141, 1]],
  [25, [0, 80, 220]],
  [20, [44, 123, 224]],
  [15, [90, 170, 210]],
]; // abaixo de 15 dBZ o RainViewer pinta de bege: some, como o cinza do radar de Chapecó
const colorCache = new Map<number, [number, number, number] | null>();
/** Cor do RainViewer -> mesma intensidade com a cor do radar de Chapecó (null = sem chuva). */
function toScColor(r: number, g: number, b: number): [number, number, number] | null {
  const key = (r << 16) | (g << 8) | b;
  let out = colorCache.get(key);
  if (out !== undefined) return out;
  let best = UB[0];
  let bestD = Infinity;
  for (const c of UB) {
    const d = (c.r - r) ** 2 + (c.g - g) ** 2 + (c.b - b) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  out = SC_STEPS.find(([min]) => best.dbz >= min)?.[1] ?? null;
  colorCache.set(key, out);
  return out;
}
/** Pinta o quadradinho com as cores do radar de Chapecó, para a chuva não mudar de cor na borda do círculo. */
function recolor(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 40) {
      d[i + 3] = 0; // tons cinzentos abaixo de 10 dBZ: não é chuva
      continue;
    }
    const c = toScColor(d[i], d[i + 1], d[i + 2]);
    if (!c) {
      d[i + 3] = 0;
      continue;
    }
    d[i] = c[0];
    d[i + 1] = c[1];
    d[i + 2] = c[2];
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

const RegionalLayer = L.GridLayer.extend({
  createTile(this: any, coords: L.Coords, done: L.DoneCallback) {
    const size = this.getTileSize();
    const canvas = L.DomUtil.create('canvas', 'radar-pixelated') as HTMLCanvasElement;
    canvas.width = size.x;
    canvas.height = size.y;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const ctx = canvas.getContext('2d')!;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0);
      try {
        recolor(ctx, size.x, size.y);
      } catch {
        /* sem acesso aos pixels: fica com as cores originais */
      }
      // recorta o alcance de Chapecó (elipse em pixels deste nível de zoom)
      const { center, rangeKm } = this.options;
      const map: L.Map = this._map;
      const origin = coords.scaleBy(size);
      const c = map.project(center, coords.z).subtract(origin);
      const n = map.project([center[0] + rangeKm / 111.2, center[1]], coords.z).subtract(origin);
      const e = map.project([center[0], center[1] + rangeKm / (111.32 * Math.cos((center[0] * Math.PI) / 180))], coords.z).subtract(origin);
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, Math.abs(e.x - c.x), Math.abs(c.y - n.y), 0, 0, Math.PI * 2);
      ctx.fill();
      done(undefined, canvas);
    };
    img.onerror = () => done(undefined, canvas); // tile vazio: sem chuva ou fora da cobertura
    // 0_0 = sem suavização, sem cor de neve: mantém o aspecto quadriculado
    img.src = `${this.options.host}${this.options.path}/256/${coords.z}/${coords.x}/${coords.y}/2/0_0.png`;
    return canvas;
  },
});

/** Liga a camada regional; devolve o horário da imagem mostrada (ou null). */
export function useRegionalRadarLayer(
  map: L.Map | null,
  enabled: boolean,
  center: [number, number],
  rangeKm: number,
  opacity: number
): number | null {
  const [latest, setLatest] = useState<number | null>(null);
  const layerRef = useRef<L.GridLayer | null>(null);
  const opacityRef = useRef(opacity);
  opacityRef.current = opacity;
  useEffect(() => {
    layerRef.current?.setOpacity(opacity);
  }, [opacity]);
  useEffect(() => {
    if (!map || !enabled) {
      setLatest(null);
      return;
    }
    let layer: L.GridLayer | null = null;
    let alive = true;
    const load = async () => {
      try {
        const json = JSON.parse(await getText(INDEX));
        const last = json?.radar?.past?.[json.radar.past.length - 1];
        if (!alive || !json?.host || !last?.path) return;
        const next = new (RegionalLayer as any)({
          host: json.host,
          path: last.path,
          center,
          rangeKm,
          maxNativeZoom: MAX_ZOOM,
          opacity: opacityRef.current,
          zIndex: 150, // abaixo do radar de Chapecó (200)
        }) as L.GridLayer;
        next.addTo(map);
        if (layer) map.removeLayer(layer);
        layer = next;
        layerRef.current = next;
        setLatest(last.time * 1000);
      } catch {
        // fonte fora do ar: tira a imagem antiga para não parecer atual
        if (layer) map.removeLayer(layer);
        layer = null;
        if (alive) setLatest(null);
      }
    };
    load();
    const stop = every(load, REFRESH_MS);
    return () => {
      alive = false;
      stop();
      if (layer) map.removeLayer(layer);
    };
  }, [map, enabled, center, rangeKm]);
  return latest;
}
