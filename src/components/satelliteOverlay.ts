// Nuvens do satélite GOES-19 (infravermelho, banda 13) por baixo do radar, no mesmo mapa.
// Mesma fonte e mesmo horário da aba Satélite (SSEC RealEarth): a imagem mais nova já completa sobre a região.
import { useEffect, useState } from 'react';
import L from 'leaflet';
import { REALEARTH, fetchReadyTimes, realEarthStamp } from './SatelliteView';
import { every } from '../utils/refresh';

const PRODUCT = 'G19-ABI-FD-BAND13';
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
    const load = async () => {
      try {
        const times = await fetchReadyTimes('realearth', 'ir');
        const t = times[times.length - 1];
        if (!alive) return;
        if (!t || Date.now() - t > STALE_MS) throw new Error('sem imagem recente');
        const next = L.tileLayer(`${REALEARTH}/tiles/${PRODUCT}/${realEarthStamp(t)}/{z}/{x}/{y}.png`, {
          maxNativeZoom: 7,
          opacity: 0.55,
          zIndex: 120,
        }).addTo(map);
        if (layer) map.removeLayer(layer);
        layer = next;
        setLatest(t);
      } catch {
        if (layer) map.removeLayer(layer);
        layer = null;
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
