// Nuvens do satélite GOES-19 (infravermelho, banda 13) por baixo do radar, no mesmo mapa.
// Em cinza: o GIBS pinta as nuvens frias de verde/amarelo/vermelho, que no radar parecem chuva.
// Como a aba Satélite: NASA GIBS primeiro (sem limite de uso), RealEarth só de reserva.
import { useEffect, useState } from 'react';
import L from 'leaflet';
import { SourceId, fetchReadyTimes, nativeZoom, tileUrl } from './SatelliteView';
import { every } from '../utils/refresh';

const STALE_MS = 60 * 60000;

export function useSatelliteOverlay(map: L.Map | null, enabled: boolean): number | null {
  const [latest, setLatest] = useState<number | null>(null);
  useEffect(() => {
    if (!map || !enabled) {
      setLatest(null);
      return;
    }
    let layer: L.TileLayer | null = null;
    let alive = true;
    let shown = 0;
    const load = async () => {
      try {
        let src: SourceId = 'gibs';
        let times = await fetchReadyTimes('gibs', 'ir').catch(() => [] as number[]);
        if (!times.length || Date.now() - times[times.length - 1] > STALE_MS) {
          src = 'realearth';
          times = await fetchReadyTimes('realearth', 'ir');
        }
        const t = times[times.length - 1];
        if (!alive) return;
        if (!t || Date.now() - t > STALE_MS) throw new Error('sem imagem recente');
        if (t === shown) return; // mesma imagem: não pede os quadradinhos de novo
        const next = L.tileLayer(tileUrl(src, 'ir', t), {
          maxNativeZoom: nativeZoom(src, 'ir'),
          opacity: 0.55,
          zIndex: 120,
          className: 'nuvens-cinza',
        }).addTo(map);
        if (layer) map.removeLayer(layer);
        layer = next;
        shown = t;
        setLatest(t);
      } catch {
        if (layer) map.removeLayer(layer);
        layer = null;
        shown = 0;
        if (alive) setLatest(null);
      }
    };
    load();
    const stop = every(load, 2 * 60000);
    return () => {
      alive = false;
      stop();
      if (layer) map.removeLayer(layer);
    };
  }, [map, enabled]);
  return latest;
}
