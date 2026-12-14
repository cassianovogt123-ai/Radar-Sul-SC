import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { Bell, BellOff, MessageSquare, Maximize2 } from 'lucide-react';
import { MunicipalityProximityStatus } from '../utils/cellTracker';
import { RainArrival } from '../utils/nowcast';
import { CityForecast } from '../services/forecast';
import { CapAlert } from '../services/capAlerts';
import { LightningJump, nearestStrike } from '../services/lightningJump';
import { HYDRO_STATIONS, HydroSummary, fetchHydroStation } from '../services/hydro';
import { CHAPECO_RADAR_META } from '../cities';
import { DcscStation, fetchDcscStations } from '../services/dcscStations';
import { haversineDistanceKm } from '../utils/cellTracker';
import { every } from '../utils/refresh';

// Tela inicial clara: a cidade escolhida em palavras e blocos que abrem o radar, os rios ou os avisos.

const TONE = {
  verde: { bg: '#e6f2e8', label: '#2f6b3f', text: '#1d3324' },
  amarelo: { bg: '#fbeed6', label: '#7a4a00', text: '#2b1d05' },
  laranja: { bg: '#fbe3cf', label: '#8a3d00', text: '#2b1505' },
  vermelho: { bg: '#f9dcd8', label: '#8f1d12', text: '#2e0905' },
} as const;

const TREND_LABEL = { subindo: 'Subindo', descendo: 'Descendo', estavel: 'Estável' } as const;

const mm = (v: number) => `${v < 10 ? v.toFixed(1).replace('.', ',') : Math.round(v)} mm`;

const hhmm = (iso: string | number) => {
  const d = new Date(iso);
  return isNaN(d.getTime())
    ? ''
    : new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(d);
};

function headline(arrival: RainArrival | null, threat: MunicipalityProximityStatus | null) {
  if (arrival?.kind === 'agora') return 'Chovendo agora';
  if (arrival?.kind === 'radar') return `Chuva em uns ${arrival.leadMin} min`;
  if (arrival?.kind === 'nenhuma') return 'Sem chuva na próxima hora';
  return threat?.threatTitle ?? 'Carregando o radar…';
}

// Mapinha parado em volta da cidade, com a última imagem do radar; o toque é do botão que o envolve.
function MiniMap({ coords, imageUrl }: { coords: [number, number]; imageUrl: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  useEffect(() => {
    const m = L.map(ref.current!, {
      center: coords,
      zoom: 8,
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      touchZoom: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
    });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(m);
    L.circleMarker(coords, { radius: 6, color: '#fff', weight: 2, fillColor: '#2e6a8a', fillOpacity: 1 }).addTo(m);
    setMap(m);
    return () => void m.remove();
  }, [coords]);
  useEffect(() => {
    if (!map || !imageUrl) return;
    const o = L.imageOverlay(imageUrl, CHAPECO_RADAR_META.leafletBounds, {
      opacity: 0.8,
      interactive: false,
      className: 'radar-pixelated',
    }).addTo(map);
    return () => void o.remove();
  }, [map, imageUrl]);
  return <div ref={ref} className="pointer-events-none absolute inset-0" />;
}

interface Props {
  cityName: string;
  cityCoords: [number, number];
  radarImageUrl: string | null; // null = sem imagem boa agora (fora do ar ou atrasada)
  threat: MunicipalityProximityStatus | null;
  arrival: RainArrival | null;
  forecast: CityForecast | null;
  alerts: CapAlert[];
  lightningJumps: LightningJump[];
  statusText: string;
  statusOk: boolean;
  isAudioEnabled: boolean;
  onToggleAudio: () => void;
  onOpenRadar: () => void;
  onOpenAlerts: () => void;
  onOpenRios: () => void;
  onOpenChat: () => void;
  hidden?: boolean; // fica montado escondido para o resumo do Windows seguir atualizando
}

// Só existe no app de Windows (electron/preload.cjs).
declare global {
  interface Window {
    vogtDesktop?: { setSummary: (s: unknown) => void };
  }
}

export const HomePanel: React.FC<Props> = (p) => {
  const [river, setRiver] = useState<HydroSummary | null>(null);
  useEffect(() => {
    const station = HYDRO_STATIONS[0]; // Rio Uruguai em Itapiranga
    const load = () => fetchHydroStation(station).then(setRiver, () => {});
    load();
    return every(load, 2 * 60 * 1000);
  }, []);

  // Só para o resumo do Windows: estação da Defesa Civil (rajada) e raio mais perto (satélite).
  const [stations, setStations] = useState<DcscStation[] | null>(null);
  const [strike, setStrike] = useState<{ km: number; at: number } | null>(null);
  useEffect(() => {
    if (!window.vogtDesktop) return;
    const load = () => fetchDcscStations().then(setStations, () => setStations(null));
    load();
    const stop = every(load, 2 * 60 * 1000);
    return stop;
  }, []);
  useEffect(() => {
    if (!window.vogtDesktop) return;
    let alive = true;
    const load = () => nearestStrike(p.cityCoords).then((s) => alive && setStrike(s), () => alive && setStrike(null));
    load();
    const stop = every(load, 2 * 60 * 1000);
    return () => {
      alive = false;
      stop();
    };
  }, [p.cityCoords]);

  const tone = TONE[p.threat?.threatLevel ?? 'verde'];
  // Pluviômetro da ANA no rio (só se a estação fica a até 10 km da cidade): se as 2 últimas leituras,
  // recentes, deram 0 mm, a chuva que o radar vê lá no alto não está chegando no chão.
  const st = HYDRO_STATIONS[0];
  const pluvio = river?.readings.filter((r) => r.chuvaMm != null).slice(-2) ?? [];
  const chaoSeco =
    p.arrival?.kind === 'agora' &&
    haversineDistanceKm(p.cityCoords[0], p.cityCoords[1], st.lat, st.lon) <= 10 &&
    pluvio.length === 2 &&
    Date.now() - pluvio[1].t < 45 * 60000 &&
    pluvio.every((r) => r.chuvaMm === 0);
  const sub = chaoSeco
    ? `O radar vê chuva por cima, mas o pluviômetro de ${st.nome} não marcou chuva desde as ${hhmm(pluvio[0].t)}.`
    : p.threat && p.threat.threatLevel !== 'verde'
    ? p.threat.threatDescription
    : null;
  const firstAlert = p.alerts[0];
  const jump = p.lightningJumps[0];
  const fc = p.forecast;
  const title = chaoSeco ? 'Sem chuva no chão agora' : headline(p.arrival, p.threat);
  // A frase do mapinha só fala em chuva quando o radar vê chuva na cidade ou chegando nela.
  const mapCaption = !p.radarImageUrl
    ? p.statusText
    : chaoSeco
    ? 'Chuva só no alto, sem chuva no chão'
    : p.arrival?.kind === 'agora'
    ? 'Chovendo na cidade agora'
    : p.arrival?.kind === 'radar'
    ? `Chuva chegando em uns ${p.arrival.leadMin} min`
    : p.arrival?.kind === 'nenhuma'
    ? 'Sem chuva perto da cidade'
    : 'Última imagem do radar';

  const avisos = p.alerts.length ? `${p.alerts.length} ${p.alerts.length > 1 ? 'avisos' : 'aviso'}` : 'Nenhum';
  const avisosNota = firstAlert
    ? `${firstAlert.event.toLowerCase()}${firstAlert.expires ? ` até ${hhmm(firstAlert.expires)}` : ''}`
    : 'para a sua cidade';
  const raios = jump ? 'Aumentando' : fc ? (fc.thunder24h ? 'Trovoada hoje' : 'Sem trovoada') : '–';
  const raiosNota = jump ? `perto de ${jump.city}` : fc ? `rajada até ${Math.round(fc.maxGust24h)} km/h` : 'previsão carregando';
  const rio = river?.trend ? TREND_LABEL[river.trend] : '–';
  const rioNota =
    river?.last?.nivelCm != null
      ? `${(river.last.nivelCm / 100).toFixed(2).replace('.', ',')} m às ${new Date(river.last.t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
      : 'sem leitura agora';
  // Pluviômetro da própria estação do rio: soma a hora até a última leitura, se ela tiver até 90 min.
  const comChuva = river?.readings.filter((r) => r.chuvaMm != null) ?? [];
  const ultChuva = comChuva[comChuva.length - 1];
  const rioChuva =
    ultChuva && Date.now() - ultChuva.t < 90 * 60000
      ? `chuva 1 h: ${mm(comChuva.filter((r) => r.t > ultChuva.t - 3600000).reduce((s, r) => s + r.chuvaMm!, 0))}`
      : null;
  const chuva24 = fc ? `${Math.round(fc.sum24h)} mm` : '–';
  const chuva24Nota = fc?.peakTime ? `mais forte às ${fc.peakTime}` : 'de chuva prevista';

  // Linhas a mais do resumo do Windows; sem dado bom, a linha não aparece.
  const now = Date.now();
  const raio = strike && now - strike.at < 15 * 60000
    ? `Raio mais perto: a uns ${Math.max(1, Math.round(strike.km))} km, há ${Math.max(1, Math.round((now - strike.at) / 60000))} min`
    : null;
  const estacao = stations
    ?.filter((s) => s.rajada != null && now - s.hora < 3600000 && /km\/h|m\/s/i.test(s.ventoUnid))
    .map((s) => ({ s, km: haversineDistanceKm(p.cityCoords[0], p.cityCoords[1], s.lat, s.lon) }))
    .filter((x) => x.km <= 20)
    .sort((a, b) => a.km - b.km)[0]?.s;
  const rajada = estacao
    ? `Rajada de vento: ${Math.round(estacao.rajada! * (/m\/s/i.test(estacao.ventoUnid) ? 3.6 : 1))} km/h às ${hhmm(estacao.hora)} (${estacao.nome})`
    : null;
  const proximas = fc ? `Próximas 6 h: ${fc.sum6h < 0.2 ? 'sem chuva prevista' : `${mm(fc.sum6h)} de chuva prevista`}` : null;

  // Cor do ícone do Windows: o nível do radar, e amarelo no mínimo se vem chuva ou há aviso oficial.
  const baseLevel = chaoSeco ? 'verde' : p.threat?.threatLevel ?? 'verde';
  const level =
    baseLevel === 'verde' && (p.arrival?.kind === 'agora' || p.arrival?.kind === 'radar' || p.alerts.length) ? 'amarelo' : baseLevel;
  const summary = JSON.stringify({
    city: p.cityName,
    headline: title,
    sub,
    level: p.threat || p.arrival ? level : null, // null = ainda carregando
    status: p.statusText,
    statusOk: p.statusOk,
    blocks: [
      { label: 'Avisos oficiais', value: avisos, note: avisosNota, warn: p.alerts.length > 0 },
      { label: 'Raios', value: raios, note: raiosNota },
      { label: 'Rio Uruguai', value: rio, note: rioNota, extra: rioChuva },
      { label: 'Próximas 24 h', value: chuva24, note: chuva24Nota },
    ],
    lines: [raio, rajada, proximas].filter(Boolean),
  });
  useEffect(() => {
    window.vogtDesktop?.setSummary(JSON.parse(summary));
  }, [summary]);

  const block =
    'flex flex-col gap-0.5 rounded-[18px] bg-[#fff] px-4 py-3.5 text-left shadow-[0_1px_2px_rgba(0,0,0,0.05),0_6px_18px_rgba(0,0,0,0.06)] cursor-pointer';

  return (
    <div className={`fixed inset-0 z-[900] ${p.hidden ? 'hidden' : ''} overflow-y-auto bg-[#f7f5f0] text-[#22262b] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]`}>
      <div className="mx-auto flex max-w-md flex-col gap-3.5 px-4 py-4">
        <header className="flex items-center justify-between">
          <div className="flex flex-col gap-0.5">
            <span className="text-lg font-bold">VogtSonar Sul</span>
            <span className={`flex items-center gap-1.5 text-[13px] ${p.statusOk ? 'text-[#3f7a4f]' : 'text-[#8f1d12]'}`}>
              <span className={`h-2 w-2 rounded-full ${p.statusOk ? 'bg-[#4f9a62]' : 'bg-[#c0392b]'}`} />
              {p.statusText}
            </span>
          </div>
          <button
            onClick={p.onToggleAudio}
            aria-pressed={p.isAudioEnabled}
            aria-label={p.isAudioEnabled ? 'Desligar alerta sonoro' : 'Ligar alerta sonoro'}
            className="grid h-11 w-11 place-items-center rounded-full border border-[#e4dfd5] bg-[#fff] text-[#2e6a8a] shadow-sm cursor-pointer"
          >
            {p.isAudioEnabled ? <Bell className="h-5 w-5" /> : <BellOff className="h-5 w-5 text-[#8a8f96]" />}
          </button>
        </header>

        <section className="flex flex-col gap-1.5 rounded-[20px] px-[18px] py-4" style={{ background: tone.bg }}>
          <span className="text-[13px] font-semibold" style={{ color: tone.label }}>{p.cityName}</span>
          <span className="text-[23px] font-bold leading-tight" style={{ color: tone.text }}>
            {title}
          </span>
          {sub && <span className="text-[15px] leading-snug" style={{ color: tone.label }}>{sub}</span>}
        </section>

        <button
          onClick={p.onOpenRadar}
          aria-label="Abrir o radar"
          className="relative h-44 overflow-hidden rounded-[18px] bg-[#e9e5dc] shadow-[0_1px_2px_rgba(0,0,0,0.05),0_6px_18px_rgba(0,0,0,0.06)] cursor-pointer"
        >
          {!p.hidden && <MiniMap coords={p.cityCoords} imageUrl={p.radarImageUrl} />}
          <span className="absolute bottom-2 left-2 z-[500] rounded-full bg-[#fff]/90 px-3 py-1 text-[13px] text-[#22262b]">
            {mapCaption}
          </span>
        </button>

        <button
          onClick={p.onOpenRadar}
          className="flex h-14 items-center justify-center gap-2 rounded-full bg-[#2e6a8a] text-[15px] font-semibold text-[#fff] cursor-pointer"
        >
          <Maximize2 className="h-4 w-4" />
          Abrir o radar
        </button>

        <div className="grid grid-cols-2 gap-3">
          <button onClick={p.onOpenAlerts} className={block}>
            <span className="text-[13px] text-[#5f6670]">Avisos oficiais</span>
            <span className={`text-lg font-semibold ${p.alerts.length ? 'text-[#8a5300]' : 'text-[#3f7a4f]'}`}>{avisos}</span>
            <span className="text-[13px] text-[#5f6670] line-clamp-2">{avisosNota}</span>
          </button>

          <button onClick={p.onOpenRadar} className={block}>
            <span className="text-[13px] text-[#5f6670]">Raios</span>
            <span className="text-lg font-semibold">{raios}</span>
            <span className="text-[13px] text-[#5f6670]">{raiosNota}</span>
          </button>

          <button onClick={p.onOpenRios} className={block}>
            <span className="text-[13px] text-[#5f6670]">Rio Uruguai</span>
            <span className="text-lg font-semibold">{rio}</span>
            <span className="text-[13px] text-[#5f6670]">{rioNota}</span>
            {rioChuva && <span className="text-[13px] text-[#5f6670]">{rioChuva}</span>}
          </button>

          <button onClick={p.onOpenRadar} className={block}>
            <span className="text-[13px] text-[#5f6670]">Próximas 24 h</span>
            <span className="text-lg font-semibold">{chuva24}</span>
            <span className="text-[13px] text-[#5f6670]">{chuva24Nota}</span>
          </button>
        </div>

        <button
          onClick={p.onOpenChat}
          className="flex h-12 items-center justify-center gap-2 rounded-[14px] border border-[#e4dfd5] text-[14px] font-medium text-[#22262b] cursor-pointer"
        >
          <MessageSquare className="h-[18px] w-[18px]" />
          Chat da região
        </button>
      </div>
    </div>
  );
};
