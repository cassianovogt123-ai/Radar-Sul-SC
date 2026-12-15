// Bolinhas das estações da Defesa Civil no mapa: chuva das últimas 24 h (cores da legenda deles).
// Tocar numa estação mostra chuva, vento, rajada, temperatura e umidade.
import { useEffect, useState } from 'react';
import L from 'leaflet';
import { fetchDcscStations, DcscStation } from '../services/dcscStations';
import { every } from '../utils/refresh';

const STALE_MS = 3 * 3600000;
const COLORS: [number, string][] = [
  [100, '#5b0f6b'], [80, '#c217c9'], [50, '#3b1aa8'], [30, '#1d4fd8'], [10, '#22c3ee'], [5, '#5be37a'], [1, '#d3f04a'],
];
const color = (mm: number) => COLORS.find(([t]) => mm >= t)?.[1] || '#cbd5e1';
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const f1 = (v: number | null, u: string) => (v == null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${u}`);
const hhmm = (t: number) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(t));

function popup(s: DcscStation): string {
  const u = esc(s.ventoUnid);
  return `<div style="font:13px/1.5 system-ui;min-width:170px"><b>${esc(s.nome)}</b><br>
Chuva 1 h: ${f1(s.chuva1h, 'mm')}<br>Chuva 24 h: ${f1(s.chuva24h, 'mm')}<br>
Vento: ${f1(s.vento, u)} · rajada ${f1(s.rajada, u)}<br>
Temperatura: ${f1(s.temp, '°C')} · umidade ${f1(s.umidade, '%')}${s.rio != null ? `<br>Nível do rio: ${f1(s.rio, 'm')}` : ''}
<br><span style="color:#64748b">Defesa Civil SC · ${hhmm(s.hora)}</span></div>`;
}

export function useStationsLayer(map: L.Map | null, enabled: boolean): number | null {
  const [latest, setLatest] = useState<number | null>(null);
  useEffect(() => {
    if (!map || !enabled) {
      setLatest(null);
      return;
    }
    const group = L.layerGroup().addTo(map);
    let alive = true;
    const load = async () => {
      try {
        const list = (await fetchDcscStations()).filter((s) => Date.now() - s.hora < STALE_MS);
        if (!alive) return;
        group.clearLayers();
        for (const s of list) {
          const mm = s.chuva24h;
          const label = mm == null ? '' : mm.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
          const bg = mm == null ? '#94a3b8' : color(mm);
          const icon = L.divIcon({
            className: '',
            iconSize: [0, 0],
            html: `<div style="transform:translate(-50%,-50%);display:flex;align-items:center;gap:3px;pointer-events:auto">
<span style="flex:none;width:11px;height:11px;border-radius:50%;background:${bg};border:1.5px solid #0f172a;box-shadow:0 0 0 1px #fff8"></span>
<span style="font:700 11px system-ui;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000">${label}</span></div>`,
          });
          L.marker([s.lat, s.lon], { icon, keyboard: false }).bindPopup(popup(s)).addTo(group);
        }
        setLatest(list.length ? Math.max(...list.map((s) => s.hora)) : null);
      } catch {
        if (alive) setLatest(null);
      }
    };
    load();
    const stop = every(load, 2 * 60000);
    return () => {
      alive = false;
      stop();
      map.removeLayer(group);
    };
  }, [map, enabled]);
  return latest;
}
