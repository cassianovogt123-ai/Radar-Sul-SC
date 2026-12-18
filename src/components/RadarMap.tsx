import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { RadarFrame, RadarMetadata } from '../types/radar';
import { RadarSweepCanvas } from './RadarSweepCanvas';
import { Crosshair, Plus, Minus, Layers, RefreshCw } from 'lucide-react';
import { haversineDistanceKm, calculateBearingDeg, bearingToText } from '../utils/cellTracker';
import { estimateDbzFromRgb } from '../utils/echoAnalyzer';
import { dbzLabel } from './DbzLegend';

import { MunicipalityProximityStatus, ThreatLevel } from '../utils/cellTracker';
import { CityForecast, RAIN_LEVEL_LABEL, RainLevel } from '../services/forecast';
import type { SevereCore } from '../services/severeStorms';
import { jumpTime, type LightningJump } from '../services/lightningJump';
import { useLightningLayer } from './lightningLayer';
import { useRegionalRadarLayer } from './regionalRadarLayer';
import { useSavedToggle, useMosaicoSCLayer, useWorldRadarLayers } from './moreRadarsLayer';
import { useWindLayer, WIND_LEVELS, WindLevel } from './windLayer';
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
  onRefresh?: () => void;
  isRefreshing?: boolean;
  /** ajustes da tela (feixe, brilho, som, chat) no fim do menu de camadas */
  menuExtra?: React.ReactNode;
}

/** Interruptor liga/desliga usado nos menus da tela do radar. */
export const Toggle: React.FC<{ on: boolean }> = ({ on }) => (
  <span aria-hidden className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-cyan-500' : 'bg-white/15'}`}>
    <span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-[#fff] shadow transition-transform ${on ? 'translate-x-5' : ''}`} />
  </span>
);

// Ícone de radar no mapa (mesmo desenho do ícone "radar" do lucide)
const RADAR_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19.07 4.93A10 10 0 0 0 6.99 3.34"/><path d="M4 6h.01"/><path d="M2.29 9.62A10 10 0 1 0 21.31 8.35"/><path d="M16.24 7.76A6 6 0 1 0 8.23 16.67"/><path d="M12 18h.01"/><path d="M17.99 11.66A6 6 0 0 1 15.77 16.67"/><circle cx="12" cy="12" r="2"/><path d="m13.41 10.59 5.66-5.66"/></svg>';
const radarIcon = (on: boolean) =>
  L.divIcon({ className: 'radar-tower-pin', html: `<div class="radar-ico${on ? '' : ' radar-ico-off'}">${RADAR_SVG}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] });

// Outros radares da Defesa Civil SC: a chuva deles entra no mapa pelo Mosaico SC
const OTHER_RADARS: { name: string; coords: [number, number] }[] = [
  { name: 'Lontras', coords: [-27.22, -49.46] }, // centro da imagem do radar de Lontras no SIFAP
  { name: 'Araranguá', coords: [-28.93, -49.49] }, // shortcut: posição aproximada (cidade); trocar se aparecer a coordenada oficial
];

/** Valor em dBZ num ponto da imagem do radar (0 = sem eco; null = fora da imagem). Guarda os pixels da última imagem lida. */
async function readDbz(
  cache: { current: { url: string; data: Uint8ClampedArray; w: number; h: number } | null },
  url: string,
  bounds: [[number, number], [number, number]],
  lat: number,
  lon: number
): Promise<number | null> {
  if (cache.current?.url !== url) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    const w = (canvas.width = img.naturalWidth);
    const h = (canvas.height = img.naturalHeight);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    cache.current = { url, data: ctx.getImageData(0, 0, w, h).data, w, h };
  }
  const { data, w, h } = cache.current;
  const [[s, west], [n, east]] = bounds;
  const merc = (la: number) => Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360)); // o Leaflet estica a imagem em Mercator
  const x = Math.floor(((lon - west) / (east - west)) * w);
  const y = Math.floor(((merc(n) - merc(lat)) / (merc(n) - merc(s))) * h);
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  const i = (y * w + x) * 4;
  if (data[i + 3] < 40) return 0;
  return estimateDbzFromRgb(data[i], data[i + 1], data[i + 2]);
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
  onRefresh,
  isRefreshing = false,
  menuExtra = null,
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
  // Altitude do vento (começa no chão; escolha salva)
  const [windLevel, setWindLevel] = useState<WindLevel>(() => {
    try {
      const v = localStorage.getItem('windLevel');
      return WIND_LEVELS.some((l) => l.id === v) ? (v as WindLevel) : '10m';
    } catch {
      return '10m';
    }
  });
  const chooseWindLevel = (v: WindLevel) => {
    setWindLevel(v);
    try {
      localStorage.setItem('windLevel', v);
    } catch {
      /* sem armazenamento: vale só nesta sessão */
    }
  };
  const wind = useWindLayer(mapInstance, showWind, baseMapType === 'osm' || baseMapType === 'topo', windLevel);
  const windLevelLabel = WIND_LEVELS.find((l) => l.id === windLevel)!.label;
  const regionalAt = useRegionalRadarLayer(mapInstance, showRegional && !isNowcast, RADAR_COORDS, radarMeta.rangeKm || 250, opacity / 100);
  // Mais radares: mosaico SC da Defesa Civil e radares da América do Norte (começam desligados; escolha salva)
  const [showMosaico, toggleMosaico] = useSavedToggle('mosaicoScOn');
  const mosaicoAt = useMosaicoSCLayer(mapInstance, showMosaico && !isNowcast, opacity / 100, RADAR_COORDS, radarMeta.rangeKm || 250);
  const [showWorld, toggleWorld] = useSavedToggle('worldRadarOn');
  useWorldRadarLayers(mapInstance, showWorld && !isNowcast, opacity / 100);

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
    // Longe (zoom < 9) os nomes das cidades sem alerta somem para não se encostarem; o ponto continua
    const markFar = () => map.getContainer().classList.toggle('map-far', map.getZoom() < 9);
    markFar();
    map.on('zoomend', markFar);

    const towerMarker = L.marker(RADAR_COORDS, { icon: radarIcon(true), zIndexOffset: 1000 }).addTo(map);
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
      const minor = !isCenter && !isItapiranga && threatLevel === 'verde';

      const cityIcon = L.divIcon({
        className: 'city-pin',
        html: `
          <div class="relative flex items-center justify-center cursor-pointer">
            <div class="relative flex items-center justify-center">
              ${pulseRing}
              <div class="w-2.5 h-2.5 rounded-full ${isCenter ? 'bg-amber-400 ring-2 ring-amber-300/60' : threatDotBg} border border-[#f7f5f0] shadow"></div>
            </div>
            <div class="${minor ? 'city-minor ' : ''}absolute top-3.5 whitespace-nowrap rounded-full bg-[#f7f5f0]/85 backdrop-blur-sm text-[10px] leading-none ${threatText} px-2 py-1 border ${isItapiranga ? 'border-cyan-300/70' : 'border-white/10'} shadow-md">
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

  // Outros radares: um toque liga/desliga o Mosaico SC (onde a chuva deles aparece)
  useEffect(() => {
    if (!mapInstance) return;
    const group = L.layerGroup().addTo(mapInstance);
    for (const r of OTHER_RADARS) {
      L.marker(r.coords, { icon: radarIcon(showMosaico), zIndexOffset: 900, bubblingMouseEvents: false })
        .bindTooltip(
          `<div class="pop-title">Radar de ${r.name}</div><div style="white-space:normal;width:200px">${
            showMosaico ? 'A chuva dele está no mapa (Mosaico SC). Toque para esconder.' : 'Toque para mostrar a chuva deste radar (Mosaico SC).'
          }</div>`,
          { direction: 'top', offset: [0, -14] }
        )
        .on('click', () => {
          if (!showMosaico) mapInstance.flyTo(r.coords, 7, { duration: 1 });
          toggleMosaico();
        })
        .addTo(group);
    }
    return () => {
      mapInstance.removeLayer(group);
    };
  }, [mapInstance, showMosaico]);

  // Toque no mapa: valor do radar no ponto, distância e direção a partir do radar, coordenadas
  const [readout, setReadout] = useState<L.LatLng | null>(null);
  const pixelCache = useRef<{ url: string; data: Uint8ClampedArray; w: number; h: number } | null>(null);
  const shownUrl = nowcastImageUrl ?? currentFrame?.imageUrl ?? null;
  useEffect(() => {
    if (!mapInstance) return;
    const onClick = (e: L.LeafletMouseEvent) => setReadout(e.latlng);
    mapInstance.on('click', onClick);
    return () => {
      mapInstance.off('click', onClick);
    };
  }, [mapInstance]);
  useEffect(() => {
    if (!mapInstance || !readout) return;
    let cancelled = false;
    const marker = L.circleMarker(readout, {
      radius: 7,
      color: '#2e6a8a',
      weight: 2.5,
      fillColor: '#fff',
      fillOpacity: 0.9,
      bubblingMouseEvents: false,
      renderer: alertRenderer(mapInstance),
    })
      .on('click', () => setReadout(null))
      .addTo(mapInstance);
    const km = haversineDistanceKm(RADAR_COORDS[0], RADAR_COORDS[1], readout.lat, readout.lng);
    const deg = calculateBearingDeg(RADAR_COORDS[0], RADAR_COORDS[1], readout.lat, readout.lng);
    const outOfRange = km > (radarMeta.rangeKm || 250);
    const show = (head: string) =>
      marker
        .bindTooltip(
          `<div class="pop-title" style="margin-bottom:2px">${head}</div>
          <div>${outOfRange ? 'Fora do alcance do radar de Chapecó' : `${Math.round(km)} km do radar · ${Math.round(deg)}° (${bearingToText(deg)})`}</div>
          <div style="color:#767c85">${readout.lat.toFixed(4)}, ${readout.lng.toFixed(4)}</div>`,
          { permanent: true, direction: 'top', offset: [0, -8] }
        )
        .openTooltip();
    if (!shownUrl || outOfRange) show(shownUrl ? 'Sem leitura do radar aqui' : 'Radar sem imagem agora');
    else {
      show('Lendo o radar…');
      readDbz(pixelCache, shownUrl, radarMeta.leafletBounds, readout.lat, readout.lng)
        .then((dbz) => {
          if (!cancelled) show(dbz === null ? 'Sem leitura do radar aqui' : dbz === 0 ? 'Sem chuva aqui' : `~${dbz} dBZ · ${dbzLabel(dbz)}`);
        })
        .catch(() => {
          if (!cancelled) show('Não deu para ler o radar');
        });
    }
    return () => {
      cancelled = true;
      mapInstance.removeLayer(marker);
    };
  }, [mapInstance, readout, shownUrl]);

  // Menu de mapa e camadas (botão redondo no canto de cima)
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!isMenuOpen) return;
    const close = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setIsMenuOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [isMenuOpen]);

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
        <div className="pointer-events-none absolute top-[8.25rem] lg:top-20 left-1/2 -translate-x-1/2 z-[500] max-w-[calc(100%-2rem)]">
          <div
            className={`rounded-full border bg-[#f7f5f0]/90 px-3 py-1.5 font-mono text-[11px] font-semibold tracking-wide shadow-lg truncate ${
              nowcastLabel.startsWith('OBSERVADO')
                ? 'border-sky-300/70 text-sky-200' // varredura real do passado (linha do tempo)
                : 'border-dashed border-amber-300/70 text-amber-200'
            }`}
          >
            {nowcastLabel}
          </div>
        </div>
      )}

      {/* Mapa e camadas (canto de cima, à direita) */}
      <div ref={menuRef} className={`absolute top-[4.75rem] right-3 lg:top-7 z-[560] transition-[right] duration-200 ${isChatOpen ? 'sm:right-[25rem]' : 'sm:right-4'}`}>
        <button
          onClick={() => setIsMenuOpen(!isMenuOpen)}
          aria-haspopup="dialog"
          aria-expanded={isMenuOpen}
          aria-label="Mapa e camadas"
          title="Mapa, camadas e ajustes"
          className={`glass grid place-items-center w-11 h-11 rounded-full cursor-pointer ${isMenuOpen ? 'text-cyan-200 bg-cyan-400/15' : 'text-cyan-300'}`}
        >
          <Layers className="w-5 h-5" />
        </button>

        {isMenuOpen && (
          <div
            role="dialog"
            aria-label="Mapa e camadas"
            className="absolute right-0 top-full mt-2 w-[19rem] max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-13rem)] overflow-y-auto glass bg-[#fffdf9]/95 rounded-2xl p-3 flex flex-col gap-3 shadow-xl"
          >
            <div>
              <span className="eyebrow">Mapa</span>
              <div role="radiogroup" aria-label="Mapa base" className="mt-1.5 grid grid-cols-4 gap-1">
                {BASEMAP_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    role="radio"
                    aria-checked={baseMapType === opt.id}
                    onClick={() => onChangeBaseMap(opt.id)}
                    title={opt.title}
                    className={`h-9 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      baseMapType === opt.id
                        ? 'bg-cyan-400/20 text-cyan-100 shadow-[inset_0_0_0_1px_rgba(46,106,138,0.4)]'
                        : 'bg-white/5 text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="eyebrow">Camadas</span>
              <div className="mt-0.5 flex flex-col">
                {[
                  { on: showRegional, click: toggleRegional, label: '🌎 Outras regiões', at: regionalAt, desc: 'Chuva dos radares de outras regiões (RainViewer)' },
                  { on: showMosaico, click: toggleMosaico, label: '🗺️ Mosaico SC', at: mosaicoAt, empty: 'sem imagem agora', desc: 'Radares de Lontras e Araranguá (Defesa Civil SC)' },
                  { on: showWorld, click: toggleWorld, label: '🌐 Mundo', at: null, empty: 'aparece ao levar o mapa até lá', desc: 'Radares dos EUA e do Canadá' },
                  { on: showSta, click: toggleSta, label: '📍 Estações', at: staAt, extra: 'chuva 24 h', desc: 'Chuva de 24 h nas estações da Defesa Civil' },
                  { on: showLightning, click: toggleLightning, label: '⚡ Raios', at: lightningAt, extra: 'últimos 5 min', empty: 'nenhum agora', desc: 'Raios detectados pelo satélite' },
                  {
                    on: showWind,
                    click: toggleWind,
                    label: '💨 Vento',
                    at: wind.at,
                    extra: wind.center ? `${windLevelLabel} · ${wind.center}` : windLevelLabel,
                    desc: 'Animação do vento (Open-Meteo)',
                    after: (
                      <div role="radiogroup" aria-label="Altitude do vento" className="mb-1.5 grid grid-cols-5 gap-1">
                        {WIND_LEVELS.map((l) => (
                          <button
                            key={l.id}
                            role="radio"
                            aria-checked={windLevel === l.id}
                            onClick={() => chooseWindLevel(l.id)}
                            title={l.title}
                            className={`h-8 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                              windLevel === l.id
                                ? 'bg-cyan-400/20 text-cyan-100 shadow-[inset_0_0_0_1px_rgba(46,106,138,0.4)]'
                                : 'bg-white/5 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {l.label}
                          </button>
                        ))}
                      </div>
                    ),
                  },
                  { on: showSat, click: toggleSat, label: '🛰️ Nuvens', at: satAt, desc: 'Nuvens do satélite GOES-19 por baixo do radar' },
                ].map((c) => (
                  <React.Fragment key={c.label}>
                  <button
                    onClick={c.click}
                    role="switch"
                    aria-checked={c.on}
                    className="flex items-center justify-between gap-3 py-1.5 text-left cursor-pointer"
                  >
                    <span className="min-w-0 leading-tight">
                      <span className="block text-[13px] font-medium text-slate-100">{c.label}</span>
                      <span className="block text-[11px] text-slate-400">
                        {c.on
                          ? c.at
                            ? `${c.extra ? `${c.extra} · ` : ''}${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(c.at))}`
                            : c.empty || 'carregando…'
                          : c.desc}
                      </span>
                    </span>
                    <Toggle on={c.on} />
                  </button>
                  {c.on && 'after' in c && c.after}
                  </React.Fragment>
                ))}
              </div>
            </div>

            {menuExtra}
          </div>
        )}
      </div>

      {/* Botões do mapa (lado direito): atualizar, centralizar, aproximar, afastar */}
      <div className={`absolute bottom-[7.25rem] right-3 sm:bottom-8 z-[500] glass rounded-xl p-1 flex flex-col transition-[right] duration-200 ${isChatOpen ? 'sm:right-[25rem]' : 'sm:right-4'}`}>
        {onRefresh && (
          <button onClick={onRefresh} disabled={isRefreshing} className="btn btn-icon border-transparent bg-transparent" aria-label="Atualizar o radar" title="Buscar a imagem mais nova do radar">
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-cyan-300' : ''}`} />
          </button>
        )}
        <button onClick={handleRecenter} className="btn btn-icon border-transparent bg-transparent text-cyan-300" aria-label="Centralizar no radar" title="Centralizar no radar de Chapecó">
          <Crosshair className="w-4 h-4" />
        </button>
        <div className="h-px bg-white/10 my-1 mx-1.5" />
        <button onClick={() => mapInstance?.zoomIn()} className="btn btn-icon border-transparent bg-transparent" aria-label="Aproximar" title="Aproximar">
          <Plus className="w-4 h-4" />
        </button>
        <button onClick={() => mapInstance?.zoomOut()} className="btn btn-icon border-transparent bg-transparent" aria-label="Afastar" title="Afastar">
          <Minus className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
