// Nuvens do satélite GOES-19 (infravermelho, banda 13) por baixo do radar, no mesmo mapa.
// Mesma fonte pública da aba Satélite (SSEC RealEarth). Usa a penúltima imagem: a última pode estar incompleta.
import { useEffect, useState } from 'react';
import L from 'leaflet';
import { REALEARTH, getText, parseRealEarthTime, realEarthStamp } from './SatelliteView';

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
        const json = JSON.parse(await getText(`${REALEARTH}/api/times?products=${PRODUCT}`));
        const times = ((json?.[PRODUCT] || []) as string[]).map(parseRealEarthTime).filter((t) => !isNaN(t)).sort((a, b) => a - b);
        const t = times.length > 1 ? times[times.length - 2] : times[0];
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
    const id = setInterval(load, 5 * 60000);
    return () => {
      alive = false;
      clearInterval(id);
      if (layer) map.removeLayer(layer);
    };
  }, [map, enabled]);
  return latest;
}
