// Mais radares no mapa, além de Chapecó e do RainViewer (todos abertos, sem cadastro nem chave):
// - Mosaico SC da Defesa Civil (Chapecó + Lontras + Araranguá), mesma API do radar principal
// - Mundo: composto de radares da América do Norte (MSC GeoMet, Canadá) e NEXRAD dos EUA (IEM, Iowa State)
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { fetchMosaicoSC } from '../services/radarDirect';
import { every } from '../utils/refresh';

// limites do mosaico no SIFAP (mesmos do server.ts)
const COMP_BOUNDS: L.LatLngBoundsExpression = [
  [-33.8163446, -58.0651279],
  [-24.7653703, -46.4999942],
];
const REFRESH_MS = 2 * 60000;
const STALE_MS = 60 * 60000;

/** Liga/desliga com a escolha guardada no aparelho (começa desligado). */
export function useSavedToggle(key: string): [boolean, () => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setOn((v) => {
      try {
        localStorage.setItem(key, v ? '0' : '1');
      } catch {
        /* sem armazenamento: vale só nesta sessão */
      }
      return !v;
    });
  return [on, toggle];
}

/** Tira do mosaico o círculo de alcance de Chapecó: lá dentro vale só o radar principal (sem chuva dobrada). */
function cutChapecoRange(src: string, center: [number, number], rangeKm: number): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const w = (canvas.width = img.naturalWidth);
        const h = (canvas.height = img.naturalHeight);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const [[s, west], [n, east]] = COMP_BOUNDS as [[number, number], [number, number]];
        const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
        const y = (lat: number) => ((merc(n) - merc(lat)) / (merc(n) - merc(s))) * h; // o Leaflet estica a imagem em Mercator
        const x = (lon: number) => ((lon - west) / (east - west)) * w;
        const dLat = rangeKm / 111.2;
        const dLon = rangeKm / (111.32 * Math.cos((center[0] * Math.PI) / 180));
        ctx.globalCompositeOperation = 'destination-out';
        ctx.beginPath();
        ctx.ellipse(x(center[1]), y(center[0]), x(center[1] + dLon) - x(center[1]), (y(center[0] - dLat) - y(center[0] + dLat)) / 2, 0, 0, Math.PI * 2);
        ctx.fill();
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(src); // imagem de outro endereço (versão web): fica inteira
      }
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

/** Mosaico SC por baixo do radar de Chapecó; devolve o horário da imagem (ou null). */
export function useMosaicoSCLayer(
  map: L.Map | null,
  enabled: boolean,
  opacity: number,
  center: [number, number],
  rangeKm: number
): number | null {
  const [latest, setLatest] = useState<number | null>(null);
  const layerRef = useRef<L.ImageOverlay | null>(null);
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
    let alive = true;
    const drop = () => {
      if (layerRef.current) map.removeLayer(layerRef.current);
      layerRef.current = null;
    };
    const load = async () => {
      try {
        const scan = await fetchMosaicoSC();
        if (!alive) return;
        if (Date.now() - scan.timestamp > STALE_MS) throw new Error('mosaico desatualizado');
        const url = await cutChapecoRange(scan.imageUrl, center, rangeKm);
        if (!alive) return;
        const next = L.imageOverlay(url, COMP_BOUNDS, {
          opacity: opacityRef.current,
          zIndex: 140, // abaixo do radar de Chapecó (200)
          interactive: false,
          className: 'radar-pixelated',
        }).addTo(map);
        drop();
        layerRef.current = next;
        setLatest(scan.timestamp);
      } catch {
        // fora do ar ou velho: tira a imagem antiga para não parecer atual
        drop();
        if (alive) setLatest(null);
      }
    };
    load();
    const stop = every(load, REFRESH_MS);
    return () => {
      alive = false;
      stop();
      drop();
    };
  }, [map, enabled, center, rangeKm]);
  return latest;
}

/** Radares da América do Norte (só aparecem quando o mapa é levado até lá). */
export function useWorldRadarLayers(map: L.Map | null, enabled: boolean, opacity: number): void {
  const groupRef = useRef<L.LayerGroup | null>(null);
  useEffect(() => {
    groupRef.current?.eachLayer((l) => (l as L.TileLayer.WMS).setOpacity(opacity));
  }, [opacity]);
  useEffect(() => {
    if (!map || !enabled) return;
    // bounds: só pede imagem onde há radar, para não gastar internet com o mapa aqui no Sul
    const wms = (url: string, layers: string, bounds: L.LatLngBoundsExpression) =>
      L.tileLayer.wms(url, { layers, format: 'image/png', transparent: true, version: '1.3.0', opacity, zIndex: 145, bounds });
    const layers = [
      wms('https://geo.weather.gc.ca/geomet', 'RADAR_1KM_RRAI', [[16.9, -170.4], [67.2, -50]]),
      wms('https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q.cgi', 'nexrad-n0q-900913', [[13, -180], [72, -64]]),
    ];
    const group = L.layerGroup(layers).addTo(map);
    groupRef.current = group;
    // força buscar a imagem nova (os servidores devolvem sempre a mais recente)
    const stop = every(() => layers.forEach((l) => l.setParams({ t: Date.now() } as any)), REFRESH_MS);
    return () => {
      stop();
      map.removeLayer(group);
      groupRef.current = null;
    };
  }, [map, enabled]);
}
