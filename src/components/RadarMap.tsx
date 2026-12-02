import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { RadarFrame, RadarMetadata } from '../types/radar';
import { RadarSweepCanvas } from './RadarSweepCanvas';
import { Crosshair, Plus, Minus } from 'lucide-react';

import { MunicipalityProximityStatus, ThreatLevel } from '../utils/cellTracker';
import { CityForecast, RAIN_LEVEL_LABEL, RainLevel } from '../services/forecast';
import type { SevereCore } from '../services/severeStorms';
import { jumpTime, type LightningJump } from '../services/lightningJump';
import { useLightningLayer } from './lightningLayer';
import { useRegionalRadarLayer } from './regionalRadarLayer';
import { useWindLayer } from './windLayer';
import { useSatelliteOverlay } from './satelliteOverlay';
import { useStationsLayer } from './stationsLayer';
import { NEARBY_CITIES } from '../cities';

const RAIN_COLOR: Record<RainLevel, string> = {
  sem_chuva: '#94a3b8',
  leve: '#38bdf8',
  moderada: '#facc15',
  forte: '#f43f5e',
};

interface RadarMapProps {
  currentFrame: RadarFrame | null;
  opacity: number;
  radarMeta: RadarMetadata;
  isSweepActive: boolean;
  isSoundEnabled?: boolean;
  soundVolume?: number;
  sweepSpeedRpm?: number;
  baseMapType: 'osm' | 'dark' | 'satellite' | 'topo';
  onChangeBaseMap: (type: 'osm' | 'dark' | 'satellite' | 'topo') => void;
  municipalityThreats?: Record<string, MunicipalityProximityStatus>;
  cityForecasts?: Record<string, CityForecast>;
  onSelectMunicipality?: (cityName: string) => void;
  isChatOpen?: boolean;
  /** Quadro de previsão imediata em exibição (null = mostrar a varredura real) */
  nowcastImageUrl?: string | null;
  /** Texto do selo "PREVISÃO" no topo do mapa */
  nowcastLabel?: string | null;
  /** Núcleos de tempestade severa na varredura atual */
  severeCores?: SevereCore[];
  /** Por onde esses núcleos passaram nas últimas horas */
  severeTrack?: SevereCore[];
  lightningJumps?: LightningJump[];
}

// Lista das cidades em src/cities.ts (também usada pelo aviso em segundo plano, que não carrega o mapa)
export { NEARBY_CITIES };

const BASEMAP_OPTIONS: { id: 'osm' | 'dark' | 'satellite' | 'topo'; label: string; title: string }[] = [
  { id: 'osm', label: 'Ruas', title: 'OpenStreetMap — ruas e limites' },
  { id: 'dark', label: 'Escuro', title: 'Esri Dark Gray — alto contraste para o radar' },
  { id: 'satellite', label: 'Satélite', title: 'Esri World Imagery' },
  { id: 'topo', label: 'Relevo', title: 'Esri Topográfico' },
];

/**
 * O servidor do mapa às vezes recusa pedaços quando se afasta/aproxima rápido (muitos pedidos de uma vez);
 * sem isso o pedaço fica em branco (quadrado escuro). Tenta de novo até 4 vezes, esperando um pouco mais a cada vez.
 */
function retryTiles(layer: L.TileLayer): L.TileLayer {
  layer.on('tileerror', (e: L.TileErrorEvent) => {
    const tile = e.tile as HTMLImageElement & { _tries?: number };
    const tries = (tile._tries = (tile._tries ?? 0) + 1);
    if (tries > 4) return;
    setTimeout(() => {
      if (tile.isConnected) tile.src = `${layer.getTileUrl(e.coords)}?r=${tries}`;
    }, 800 * tries);
  });
  return layer;
}

export const RadarMap: React.FC<RadarMapProps> = ({
  currentFrame,
  opacity,
  radarMeta,
  isSweepActive,
  isSoundEnabled = false,
  soundVolume = 1,
  sweepSpeedRpm = 3,
  baseMapType,
  onChangeBaseMap,
  municipalityThreats,
  cityForecasts,
  onSelectMunicipality,
  isChatOpen = false,
  nowcastImageUrl = null,
  nowcastLabel = null,
  severeCores = [],
  severeTrack = [],
  lightningJumps = [],
}) => {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const [mapInstance, setMapInstance] = useState<L.Map | null>(null);
  // Raios: começa desligado (o usuário liga no botão ⚡); a escolha fica salva no aparelho
  const [showLightning, setShowLightning] = useState(() => {
    try {
      return localStorage.getItem('lightningOn') === '1';
    } catch {
      return false;
    }
  });
  const toggleLightning = () =>
    setShowLightning((v) => {
      try {
        localStorage.setItem('lightningOn', v ? '0' : '1');
      } catch {
        /* sem armazenamento: vale só nesta sessão */
      }
      return !v;
    });
  const lightningAt = useLightningLayer(mapInstance, showLightning);
  const baseTileLayerRef = useRef<L.TileLayer | null>(null);
  const imageOverlayRef = useRef<L.ImageOverlay | null>(null);
  const nowcastOverlayRef = useRef<L.ImageOverlay | null>(null);
  const isNowcast = !!nowcastImageUrl;
  const cityMarkersGroupRef = useRef<L.LayerGroup | null>(null);

  // Confirmed radar coordinates: Loteamento Desbravador, Chapecó / SC
  const RADAR_COORDS = React.useMemo<[number, number]>(
    () => [radarMeta.coordinates.lat, radarMeta.coordinates.lon],
    [radarMeta.coordinates.lat, radarMeta.coordinates.lon]
  );

  // Radares de outras regiões, fora do alcance de Chapecó (começa ligado; escolha salva)
  const [showRegional, setShowRegional] = useState(() => {
    try {
      return localStorage.getItem('regionalOn') !== '0';
    } catch {
      return true;
    }
  });
  const toggleRegional = () =>
    setShowRegional((v) => {
      try {
        localStorage.setItem('regionalOn', v ? '0' : '1');
      } catch {
        /* sem armazenamento: vale só nesta sessão */
      }
      return !v;
    });
  // Vento animado (começa desligado; escolha salva)
  const [showWind, setShowWind] = useState(() => {
    try {
      return localStorage.getItem('windOn') === '1';
    } catch {
      return false;
    }
  });
  const toggleWind = () =>
    setShowWind((v) => {
      try {
        localStorage.setItem('windOn', v ? '0' : '1');
      } catch {
        /* sem armazenamento: vale só nesta sessão */
      }
      return !v;
    });
  // Nuvens do satélite por baixo do radar (começa desligado; escolha salva)
  const [showSat, setShowSat] = useState(() => {
    try {
      return localStorage.getItem('satOn') === '1';
    } catch {
      return false;
    }
  });
  const toggleSat = () =>
    setShowSat((v) => {
      try {
        localStorage.setItem('satOn', v ? '0' : '1');
      } catch {
        /* sem armazenamento: vale só nesta sessão */
      }
      return !v;
    });
  const satAt = useSatelliteOverlay(mapInstance, showSat && !isNowcast);
  // Estações da Defesa Civil (chuva 24 h, vento, rajada); começa desligado; escolha salva
  const [showSta, setShowSta] = useState(() => {
    try {
      return localStorage.getItem('stationsOn') === '1';
    } catch {
      return false;
    }
  });
  const toggleSta = () =>
    setShowSta((v) => {
      try {
        localStorage.setItem('stationsOn', v ? '0' : '1');
      } catch {
        /* sem armazenamento: vale só nesta sessão */
      }
      return !v;
    });
  const staAt = useStationsLayer(mapInstance, showSta);
  const windAt = useWindLayer(mapInstance, showWind, baseMapType === 'osm' || baseMapType === 'topo');
  const regionalAt = useRegionalRadarLayer(mapInstance, showRegional && !isNowcast, RADAR_COORDS, radarMeta.rangeKm || 250, opacity / 100);

  // Tile layer URLs dictionary
  const getTileConfig = (type: 'osm' | 'dark' | 'satellite' | 'topo') => {
    switch (type) {
      case 'osm':
        return {
          url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
          attribution: '&copy; OpenStreetMap contributors',
          maxZoom: 19,
        };
      case 'dark':
        return {
          // CARTO passou a exigir chave de API; Esri Dark Gray é livre e sem chave
          url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
          attribution: '&copy; Esri',
          maxZoom: 19,
          maxNativeZoom: 16,
        };
      case 'satellite':
        return {
          url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
          attribution: '&copy; Esri &copy; Maxar, Earthstar Geographics',
          maxZoom: 18,
        };
      case 'topo':
        return {
          url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
          attribution: '&copy; Esri Topographic',
          maxZoom: 18,
        };
    }
  };

  // Initialize Leaflet Map
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (mapInstance) return;

    const map = L.map(mapContainerRef.current, {
      center: RADAR_COORDS,
      zoom: 8,
      zoomControl: false,
      attributionControl: false,
      minZoom: 5,
      maxZoom: 14,
    });

    // Add Base Tile Layer
    const cfg = getTileConfig(baseMapType);
    const baseTile = retryTiles(L.tileLayer(cfg.url, {
      maxZoom: cfg.maxZoom,
      subdomains: (cfg as any).subdomains || 'abc',
    })).addTo(map);
    baseTileLayerRef.current = baseTile;

    // 1. Radar Tower Marker (Loteamento Desbravador, Chapecó / SC)
    const radarTowerIcon = L.divIcon({
      className: 'radar-tower-pin',
      html: `
        <div class="relative flex items-center justify-center">
          <span class="absolute w-9 h-9 rounded-full bg-cyan-400/20 animate-ping"></span>
          <span class="absolute w-7 h-7 rounded-full border border-cyan-300/50"></span>
          <div class="w-4 h-4 rounded-full bg-cyan-300 border-2 border-[#050b18] shadow-[0_0_14px_3px_rgba(34,211,238,0.7)]"></div>
          <div class="absolute -top-9 whitespace-nowrap rounded-full border border-cyan-300/40 bg-[#050b18]/90 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wide text-cyan-200 shadow-lg">
            RADAR CHAPECÓ
          </div>
        </div>
      `,
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    });

    const towerMarker = L.marker(RADAR_COORDS, { icon: radarTowerIcon, zIndexOffset: 1000 }).addTo(map);
    towerMarker.bindPopup(`
      <div class="pop-title">Radar Meteorológico de Chapecó</div>
      <div class="pop-row"><b>Operador</b><span>Defesa Civil SC / Epagri CIRAM</span></div>
      <div class="pop-row"><b>Local</b><span>Loteamento Desbravador, Chapecó</span></div>
      <div class="pop-row"><b>Coordenadas</b><span>-27.0968°, -52.6180°</span></div>
      <div class="pop-row"><b>Altitude</b><span>822 m (torre de 16,5 m)</span></div>
      <div class="pop-row"><b>Alcance</b><span>200 km (quantitativo) · 400 km (vigilância)</span></div>
      <div class="pop-row"><b>Varredura</b><span>a cada ~6 min</span></div>
    `, { maxWidth: 320 });

    // Layer Group for dynamic municipality markers
    const cityMarkersGroup = L.layerGroup().addTo(map);
    cityMarkersGroupRef.current = cityMarkersGroup;

    setMapInstance(map);

    return () => {
      map.remove();
      setMapInstance(null);
    };
  }, []);

  // Update dynamic municipality status markers (Verde, Amarelo, Laranja, Vermelho)
  useEffect(() => {
    if (!cityMarkersGroupRef.current || !mapInstance) return;
    cityMarkersGroupRef.current.clearLayers();

    NEARBY_CITIES.forEach((city) => {
      const isCenter = city.isCenter;
      const status = municipalityThreats ? municipalityThreats[city.name] : null;
      const threatLevel: ThreatLevel = status?.threatLevel || 'verde';

      let threatDotBg = 'bg-emerald-400';
      let threatText = isCenter ? 'text-amber-200 font-semibold' : 'text-slate-200';
      let pulseRing = '';

      if (threatLevel === 'amarelo') {
        threatDotBg = 'bg-amber-400';
        threatText = 'text-amber-200 font-semibold';
        pulseRing = '<div class="absolute w-4 h-4 rounded-full bg-amber-400/40 animate-ping"></div>';
      } else if (threatLevel === 'laranja') {
        threatDotBg = 'bg-orange-500';
        threatText = 'text-orange-200 font-semibold';
        pulseRing = '<div class="absolute w-5 h-5 rounded-full bg-orange-500/50 animate-ping"></div>';
      } else if (threatLevel === 'vermelho') {
        threatDotBg = 'bg-rose-500';
        threatText = 'text-rose-200 font-semibold';
        pulseRing = '<div class="absolute w-6 h-6 rounded-full bg-rose-500/60 animate-ping"></div>';
      }

      const isItapiranga = city.name === 'Itapiranga';

      const cityIcon = L.divIcon({
        className: 'city-pin',
        html: `
          <div class="relative flex items-center justify-center cursor-pointer">
            <div class="relative flex items-center justify-center">
              ${pulseRing}
              <div class="w-2.5 h-2.5 rounded-full ${isCenter ? 'bg-amber-400 ring-2 ring-amber-300/60' : threatDotBg} border border-[#050b18] shadow"></div>
            </div>
            <div class="absolute top-3.5 whitespace-nowrap rounded-full bg-[#050b18]/85 backdrop-blur-sm text-[10px] leading-none ${threatText} px-2 py-1 border ${isItapiranga ? 'border-cyan-300/70' : 'border-white/10'} shadow-md">
              ${city.name} <span class="text-slate-500">${city.state}</span>
            </div>
          </div>
        `,
        iconSize: [16, 16],
        iconAnchor: [8, 8],
      });

      const marker = L.marker(city.coords, { icon: cityIcon }).addTo(cityMarkersGroupRef.current!);
      marker.on('click', () => {
        onSelectMunicipality?.(city.name);
      });
      const fc = cityForecasts?.[city.name];
      const rainRow = fc
        ? `<div class="pop-row"><b>Chuva (próx. 6 h)</b><span style="color:${RAIN_COLOR[fc.rainLevel]};font-weight:600">${
            RAIN_LEVEL_LABEL[fc.rainLevel]
          } · ${fc.rainProbability6h}%</span></div>`
        : `<div class="pop-row"><b>Chuva (próx. 6 h)</b><span>carregando…</span></div>`;
      marker.bindTooltip(`
        <div class="pop-title">${city.name} · ${city.state}</div>
        ${rainRow}
        <div class="pop-row"><b>Radar agora</b><span>${status?.threatTitle || 'Normal'}</span></div>
        <div style="color:#94a3b8;margin-top:4px;max-width:220px">Clique para ver detalhes e alertas</div>
      `, { direction: 'top', offset: [0, -10] });
    });
  }, [mapInstance, municipalityThreats, cityForecasts, onSelectMunicipality]);

  // Update base tile layer on style change
  useEffect(() => {
    if (!mapInstance) return;
    if (baseTileLayerRef.current) {
      mapInstance.removeLayer(baseTileLayerRef.current);
    }

    const cfg = getTileConfig(baseMapType);
    const newBase = retryTiles(L.tileLayer(cfg.url, {
      maxZoom: cfg.maxZoom,
      maxNativeZoom: (cfg as any).maxNativeZoom,
      subdomains: (cfg as any).subdomains || 'abc',
    })).addTo(mapInstance);

    // Ensure it sits at the bottom
    newBase.bringToBack();
    baseTileLayerRef.current = newBase;
  }, [baseMapType, mapInstance]);

  // Update real radar echoes overlay
  useEffect(() => {
    if (!mapInstance) return;

    if (imageOverlayRef.current) {
      mapInstance.removeLayer(imageOverlayRef.current);
      imageOverlayRef.current = null;
    }

    // Com o feixe girando, os ecos são desenhados pelo RadarSweepCanvas,
    // revelados somente onde a linha do sonar já passou.
    if (currentFrame?.imageUrl && !isSweepActive && !isNowcast) {
      const bounds = radarMeta.leafletBounds;
      const overlay = L.imageOverlay(currentFrame.imageUrl, bounds, {
        opacity: opacity / 100,
        zIndex: 200,
        interactive: false,
        className: 'radar-pixelated',
      }).addTo(mapInstance);
      imageOverlayRef.current = overlay;
    }
  }, [currentFrame, opacity, radarMeta, mapInstance, isSweepActive, isNowcast]);

  // Previsão imediata: camada à parte, que substitui a varredura real só enquanto está selecionada
  useEffect(() => {
    if (!mapInstance) return;
    if (nowcastOverlayRef.current) {
      mapInstance.removeLayer(nowcastOverlayRef.current);
      nowcastOverlayRef.current = null;
    }
    if (nowcastImageUrl) {
      nowcastOverlayRef.current = L.imageOverlay(nowcastImageUrl, radarMeta.leafletBounds, {
        opacity: opacity / 100,
        zIndex: 210,
        interactive: false,
        className: 'radar-pixelated',
      }).addTo(mapInstance);
    }
  }, [nowcastImageUrl, opacity, radarMeta, mapInstance]);

  // Avisos ficam numa camada própria acima da imagem do radar (senão as cores do radar cobrem os círculos)
  const alertRenderer = (map: L.Map) => {
    if (!map.getPane('alerts')) map.createPane('alerts').style.zIndex = '460';
    return L.svg({ pane: 'alerts' });
  };

  // Tempestades severas: rastro (manchas roxas apagadas) + núcleo atual (círculo pulsante)
  useEffect(() => {
    if (!mapInstance) return;
    const group = L.layerGroup().addTo(mapInstance);
    const renderer = alertRenderer(mapInstance);
    const newest = severeTrack.reduce((m, c) => Math.max(m, c.timestamp), 0);
    for (const c of severeTrack) {
      const ageMin = (newest - c.timestamp) / 60000;
      L.circle([c.lat, c.lon], {
        radius: c.radiusKm * 1000,
        stroke: false,
        fillColor: '#c026d3',
        fillOpacity: Math.max(0.08, 0.3 - ageMin / 500),
        interactive: false,
        renderer,
      }).addTo(group);
    }
    for (const c of severeCores) {
      L.circleMarker([c.lat, c.lon], {
        radius: 11,
        color: '#f0abfc',
        weight: 2.5,
        fillColor: '#a21caf',
        fillOpacity: 0.35,
        className: 'severe-core',
        renderer,
      })
        .bindTooltip(
          `<div class="pop-title" style="color:#f0abfc">Tempestade severa</div>
          <div style="white-space:normal;width:230px">Núcleo ${c.maxDbz >= 65 ? 'acima de 60' : `de ${c.maxDbz}`} dBZ: chuva muito forte, possível granizo e ventania.</div>
          <div style="white-space:normal;width:230px;color:#94a3b8;margin-top:4px">O radar público mostra só a intensidade da chuva: não confirma tornado. Siga os alertas da Defesa Civil.</div>`,
          { direction: 'top', offset: [0, -8] }
        )
        .addTo(group);
    }
    return () => {
      mapInstance.removeLayer(group);
    };
  }, [mapInstance, severeCores, severeTrack]);

  // Salto de raios: marca onde os raios dispararam
  useEffect(() => {
    if (!mapInstance) return;
    const group = L.layerGroup().addTo(mapInstance);
    const renderer = alertRenderer(mapInstance);
    for (const j of lightningJumps) {
      const recent = Date.now() - j.at < 10 * 60000; // pisca nos primeiros 10 min, depois fica fixo
      L.circleMarker(j.coords, {
        radius: 14,
        color: '#fbbf24',
        weight: 3,
        fillColor: '#f59e0b',
        fillOpacity: 0.3,
        className: recent ? 'severe-core' : '',
        renderer,
      })
        .bindTooltip(`⚡ ${jumpTime(j)}`, { permanent: true, direction: 'right', offset: [12, 0], className: 'jump-label' })
        .bindPopup(
          `<div class="pop-title" style="color:#fbbf24">⚡ Salto de raios às ${jumpTime(j)}</div>
          <div style="white-space:normal;width:220px">Perto de ${j.city}: área com raios ${j.before} → ${j.now} km². Tempestade se intensificando.</div>`
        )
        .addTo(group);
    }
    return () => {
      mapInstance.removeLayer(group);
    };
  }, [mapInstance, lightningJumps]);

  // Recenter helper
  const handleRecenter = () => {
    if (!mapInstance) return;
    mapInstance.flyTo(RADAR_COORDS, 8, { duration: 1 });
  };

  return (
    <div className="relative w-full h-full bg-slate-950 overflow-hidden">
      {/* 1. Leaflet Base Map Container */}
      <div ref={mapContainerRef} className="w-full h-full z-0" />

      {/* 2. Rotating Radar Sweep Canvas (Feixe Giratório Contínuo) */}
      <RadarSweepCanvas
        map={mapInstance}
        radarCoords={RADAR_COORDS}
        rangeKm={radarMeta.rangeKm || 250}
        isSweepActive={isSweepActive}
        sweepSpeedRpm={sweepSpeedRpm}
        echoImageUrl={isNowcast ? null : currentFrame?.imageUrl ?? null}
        echoBounds={radarMeta.leafletBounds}
        echoOpacity={opacity / 100}
        soundEnabled={isSoundEnabled && !isNowcast}
        soundVolume={soundVolume}
      />

      {/* Selo de previsão / passado: deixa claro que o mapa NÃO mostra a varredura mais recente */}
      {isNowcast && nowcastLabel && (
        <div className="pointer-events-none absolute top-[6.75rem] sm:top-4 left-1/2 -translate-x-1/2 z-[500] max-w-[calc(100%-2rem)]">
          <div
            className={`rounded-full border bg-[#050b18]/90 px-3 py-1.5 font-mono text-[11px] font-semibold tracking-wide shadow-lg truncate ${
              nowcastLabel.startsWith('OBSERVADO')
                ? 'border-sky-300/70 text-sky-200' // varredura real do passado (linha do tempo)
                : 'border-dashed border-amber-300/70 text-amber-200'
            }`}
          >
            {nowcastLabel}
          </div>
        </div>
      )}

      {!isNowcast && (
        <div className="absolute top-[6.75rem] sm:top-4 left-1/2 -translate-x-1/2 z-[500] flex flex-col items-center gap-1.5">
          <button
            onClick={toggleRegional}
            aria-pressed={showRegional}
            title={showRegional ? 'Esconder os radares de fora do alcance de Chapecó (fonte: RainViewer)' : 'Mostrar a chuva dos radares de outras regiões (fonte: RainViewer)'}
            className={`rounded-full border bg-[#050b18]/85 px-2.5 py-1 font-mono text-[10.5px] shadow-lg whitespace-nowrap cursor-pointer ${
              showRegional ? 'border-sky-300/50 text-sky-200' : 'border-white/15 text-slate-400'
            }`}
          >
            🌎 Outras regiões {showRegional
              ? regionalAt
                ? `· ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(regionalAt))} · ocultar`
                : '· carregando…'
              : '· mostrar'}
          </button>
          <button
            onClick={toggleWind}
            aria-pressed={showWind}
            title={showWind ? 'Esconder a animação do vento' : 'Mostrar o vento (direção e força reais, Open-Meteo)'}
            className={`rounded-full border bg-[#050b18]/85 px-2.5 py-1 font-mono text-[10.5px] shadow-lg whitespace-nowrap cursor-pointer ${
              showWind ? 'border-white/40 text-white' : 'border-white/15 text-slate-400'
            }`}
          >
            💨 Vento {showWind
              ? windAt
                ? `· ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(windAt))} · ocultar`
                : '· carregando…'
              : '· mostrar'}
          </button>
          <button
            onClick={toggleSat}
            aria-pressed={showSat}
            title={showSat ? 'Esconder as nuvens do satélite' : 'Mostrar as nuvens do satélite GOES-19 por baixo do radar'}
            className={`rounded-full border bg-[#050b18]/85 px-2.5 py-1 font-mono text-[10.5px] shadow-lg whitespace-nowrap cursor-pointer ${
              showSat ? 'border-slate-200/50 text-slate-100' : 'border-white/15 text-slate-400'
            }`}
          >
            🛰️ Nuvens {showSat
              ? satAt
                ? `· ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(satAt))} · ocultar`
                : '· carregando…'
              : '· mostrar'}
          </button>
          <button
            onClick={toggleSta}
            aria-pressed={showSta}
            title={showSta ? 'Esconder as estações da Defesa Civil' : 'Mostrar a chuva das últimas 24 h nas estações da Defesa Civil (toque numa estação para ver vento e rajada)'}
            className={`rounded-full border bg-[#050b18]/85 px-2.5 py-1 font-mono text-[10.5px] shadow-lg whitespace-nowrap cursor-pointer ${
              showSta ? 'border-cyan-300/50 text-cyan-200' : 'border-white/15 text-slate-400'
            }`}
          >
            📍 Estações {showSta
              ? staAt
                ? `· chuva 24 h · ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(staAt))} · ocultar`
                : '· carregando…'
              : '· mostrar'}
          </button>
          <button
            onClick={toggleLightning}
            aria-pressed={showLightning}
            title={showLightning ? 'Esconder os raios' : 'Mostrar os raios detectados pelo satélite'}
            className={`rounded-full border bg-[#050b18]/85 px-2.5 py-1 font-mono text-[10.5px] shadow-lg whitespace-nowrap cursor-pointer ${
              showLightning ? 'border-yellow-300/50 text-yellow-200' : 'border-white/15 text-slate-400'
            }`}
          >
            ⚡ Raios {showLightning
              ? lightningAt
                ? `· últimos 5 min · ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(lightningAt))} · ocultar`
                : '· nenhum agora · ocultar'
              : '· mostrar'}
          </button>
        </div>
      )}

      {/* 3. Map HUD (top-right): zoom + recenter */}
      <div className={`absolute top-3 right-3 sm:top-4 z-[500] glass rounded-xl p-1 flex flex-col transition-[right] duration-200 ${isChatOpen ? 'sm:right-[25rem]' : 'sm:right-4'}`}>
        <button
          onClick={() => mapInstance?.zoomIn()}
          className="btn btn-icon border-transparent bg-transparent"
          aria-label="Aproximar"
          title="Aproximar"
        >
          <Plus className="w-4 h-4" />
        </button>
        <button
          onClick={() => mapInstance?.zoomOut()}
          className="btn btn-icon border-transparent bg-transparent"
          aria-label="Afastar"
          title="Afastar"
        >
          <Minus className="w-4 h-4" />
        </button>
        <div className="h-px bg-white/10 my-1 mx-1.5" />
        <button
          onClick={handleRecenter}
          className="btn btn-icon border-transparent bg-transparent text-cyan-300"
          aria-label="Centralizar no radar"
          title="Centralizar no radar de Chapecó"
        >
          <Crosshair className="w-4 h-4" />
        </button>
      </div>

      {/* 4. Base map selector (top-left) */}
      <div
        role="radiogroup"
        aria-label="Mapa base"
        className="absolute top-3 left-3 sm:top-4 sm:left-4 z-[500] glass rounded-xl p-1 flex items-center gap-0.5"
      >
        {BASEMAP_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            role="radio"
            aria-checked={baseMapType === opt.id}
            onClick={() => onChangeBaseMap(opt.id)}
            title={opt.title}
            className={`h-8 px-3 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              baseMapType === opt.id
                ? 'bg-cyan-400/20 text-cyan-100 shadow-[inset_0_0_0_1px_rgba(34,211,238,0.4)]'
                : 'text-slate-300 hover:text-white hover:bg-white/10'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
};
