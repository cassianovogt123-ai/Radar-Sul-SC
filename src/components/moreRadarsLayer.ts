// Mais radares no mapa, além de Chapecó e do RainViewer (todos abertos, sem cadastro nem chave):
// - Mosaico SC da Defesa Civil (Chapecó + Lontras + Araranguá), mesma API do radar principal
// - Mundo: composto de radares da América do Norte (MSC GeoMet, Canadá) e NEXRAD dos EUA (IEM, Iowa State)
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { fetchMosaicoSC } from '../services/radarDirect';

// limites do mosaico no SIFAP (mesmos do server.ts)
const COMP_BOUNDS: L.LatLngBoundsExpression = [
  [-33.8163446, -58.0651279],
  [-24.7653703, -46.4999942],
];
const REFRESH_MS = 5 * 60000;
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

/** Mosaico SC por baixo do radar de Chapecó; devolve o horário da imagem (ou null). */
export function useMosaicoSCLayer(map: L.Map | null, enabled: boolean, opacity: number): number | null {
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
        const next = L.imageOverlay(scan.imageUrl, COMP_BOUNDS, {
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
    const id = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(id);
      drop();
    };
  }, [map, enabled]);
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
    const wms = (url: string, layers: string) =>
      L.tileLayer.wms(url, { layers, format: 'image/png', transparent: true, version: '1.3.0', opacity, zIndex: 145 });
    const layers = [
      wms('https://geo.weather.gc.ca/geomet', 'RADAR_1KM_RRAI'),
      wms('https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q.cgi', 'nexrad-n0q-900913'),
    ];
    const group = L.layerGroup(layers).addTo(map);
    groupRef.current = group;
    // força buscar a imagem nova (os servidores devolvem sempre a mais recente)
    const id = setInterval(() => layers.forEach((l) => l.setParams({ t: Date.now() } as any)), REFRESH_MS);
    return () => {
      clearInterval(id);
      map.removeLayer(group);
      groupRef.current = null;
    };
  }, [map, enabled]);
}
