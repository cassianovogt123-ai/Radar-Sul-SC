import React, { useState, useEffect, useCallback, useRef } from 'react';
import { RadarMap, Toggle } from './components/RadarMap';
import { RadarPlayer } from './components/RadarPlayer';
import { DbzLegend } from './components/DbzLegend';
import { RadarFrame, RadarMetadata, ConnectionStatus } from './types/radar';
import { Volume2, VolumeX, MessageSquare, X, LayoutGrid } from 'lucide-react';
import { unlockAudio, playRadarAlertChime, playApproachAlertChime, playSonarPing } from './utils/audio';
declare const __APP_VERSION__: string;
import { fetchLatestRadarData, fetchPreviousRadarFrame, previousRadarFrameInfo } from './services/radarDirect';
import { loadSevereStorms, SevereCore } from './services/severeStorms';
import { loadRadarRainfall, RadarRainfall } from './services/radarRainfall';
import { checkLightningJumps, FAMILY_CITIES, JUMP_KEEP_MS, jumpTime, LightningJump } from './services/lightningJump';
import { buildNowcast, NOWCAST_LEADS_MIN, NowcastResult, RainArrival, rainArrival, snapToEcho } from './utils/nowcast';
import { NowcastControl, formatNowcastLabel, formatPastLabel } from './components/NowcastControl';
import { CityForecast, fetchCityForecasts } from './services/forecast';
import { CapAlert, alertCoversCity } from './services/capAlerts';
import { enableSystemNotifications, ensureExtremeChannel, notifyIfHidden } from './services/systemNotify';
import { fetchDefesaCivilAlerts } from './services/defesaCivilAlerts';
import { fetchInmetAlerts } from './services/inmetAlerts';
import { CommunityChat } from './components/CommunityChat';
import { SupabaseSetupModal } from './components/SupabaseSetupModal';
import { MunicipalityDetailModal } from './components/MunicipalityDetailModal';
import { PingoFloater } from './components/mascot/PingoFloater';
import { HydroView } from './components/HydroView';
import { SentinelView } from './components/SentinelView';
import { UpdateGate } from './components/UpdateGate';
import { HomePanel } from './components/HomePanel';
import { NEARBY_CITIES } from './components/RadarMap';
import { CHAPECO_RADAR_META } from './cities';
import { getMyCity, setMyCity as saveMyCity, syncMyCity } from './services/myCity';
import { MonitorMode, MonitorModeSelector, SatelliteView } from './components/SatelliteView';
import { DBZ_PRECIPITATION_THRESHOLD } from './utils/echoAnalyzer';
import {
  RainCell,
  MunicipalityProximityStatus,
  ThreatLevel,
  extractCellsFromImage,
  trackCellsBetweenFrames,
  evaluateMunicipalityThreat,
} from './utils/cellTracker';
import { every } from './utils/refresh';

const BASEMAP_CREDITS: Record<'osm' | 'dark' | 'satellite' | 'topo', string> = {
  osm: '© OpenStreetMap contributors',
  dark: '© Esri',
  satellite: '© Esri · Maxar · Earthstar Geographics',
  topo: '© Esri',
};

const BRT = { timeZone: 'America/Sao_Paulo', hour12: false } as const;
const hhmm = (t: number) => new Intl.DateTimeFormat('pt-BR', { ...BRT, hour: '2-digit', minute: '2-digit' }).format(new Date(t));
const dayTime = (t: number) =>
  new Intl.DateTimeFormat('pt-BR', { ...BRT, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(t)).replace(',', '');

export default function App() {
  const [currentFrame, setCurrentFrame] = useState<RadarFrame | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('conectado');
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isSweepActive, setIsSweepActive] = useState<boolean>(false); // tela limpa por padrão: sem círculo, feixe nem som
  // Velocidade do feixe (voltas por minuto); o som acompanha a linha em qualquer uma
  const SWEEP_SPEEDS = [
    { rpm: 3, label: '1×' },
    { rpm: 6, label: '2×' },
    { rpm: 10, label: '3×' },
  ];
  const [sweepSpeedIdx, setSweepSpeedIdx] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('sweepSpeedIdx'));
      return v >= 0 && v < 3 ? v : 0;
    } catch {
      return 0;
    }
  });
  // Som do feixe (ping do sonar): liga/desliga e volume próprios,
  // independentes do alerta sonoro de chuva do cabeçalho
  const readPref = (key: string, fallback: number) => {
    try {
      const raw = localStorage.getItem(key);
      const v = raw === null ? NaN : Number(raw);
      return Number.isFinite(v) ? v : fallback;
    } catch {
      return fallback;
    }
  };
  const savePref = (key: string, value: number) => {
    try {
      localStorage.setItem(key, String(value));
    } catch {}
  };
  const [isBeamSoundOn, setIsBeamSoundOn] = useState<boolean>(() => readPref('beamSoundOn', 1) === 1);
  const [beamVolume, setBeamVolume] = useState<number>(() => Math.max(0, Math.min(100, readPref('beamVolume', 60))));
  // 60% = volume padrão do ping; 100% ≈ 1,7× mais alto
  const beamVolumeFactor = beamVolume / 60;

  const toggleBeamSound = async () => {
    const next = !isBeamSoundOn;
    if (next) await unlockAudio();
    setIsBeamSoundOn(next);
    savePref('beamSoundOn', next ? 1 : 0);
  };
  const changeBeamVolume = (v: number) => {
    setBeamVolume(v);
    savePref('beamVolume', v);
  };
  const testBeamSound = async () => {
    await unlockAudio();
    playSonarPing(0.5, undefined, beamVolumeFactor);
  };

  // O navegador só libera o áudio após um toque: o primeiro toque na tela já libera
  useEffect(() => {
    const unlock = () => {
      unlockAudio();
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);

  const cycleSweepSpeed = () => {
    setSweepSpeedIdx((i) => {
      const n = (i + 1) % SWEEP_SPEEDS.length;
      try {
        localStorage.setItem('sweepSpeedIdx', String(n));
      } catch {}
      return n;
    });
  };
  const [opacity, setOpacity] = useState<number>(85);
  const [baseMapType, setBaseMapType] = useState<'osm' | 'dark' | 'satellite' | 'topo'>('osm');
  const [isChatOpen, setIsChatOpen] = useState<boolean>(false);
  const [isSupabaseModalOpen, setIsSupabaseModalOpen] = useState<boolean>(false);
  const [monitorMode, setMonitorMode] = useState<MonitorMode>('radar');

  // Proximity & Rain Cell Threat Monitoring State
  const [municipalityThreats, setMunicipalityThreats] = useState<Record<string, MunicipalityProximityStatus>>({});
  const [selectedMunicipality, setSelectedMunicipality] = useState<string | null>(null);

  // Previsão de chuva por município (Open-Meteo) — atualiza a cada 30 min
  const [cityForecasts, setCityForecasts] = useState<Record<string, CityForecast>>({});
  // Alertas oficiais da Defesa Civil — baixados ao abrir os detalhes (cache de 15 min)
  const [dcAlerts, setDcAlerts] = useState<{ status: 'idle' | 'loading' | 'ok' | 'error'; alerts: CapAlert[]; at: number | null; error?: string }>({
    status: 'idle',
    alerts: [],
    at: null,
  });
  const [inmetAlerts, setInmetAlerts] = useState<{ status: 'idle' | 'loading' | 'ok' | 'error'; alerts: CapAlert[]; at: number | null; error?: string }>({
    status: 'idle',
    alerts: [],
    at: null,
  });

  // Previsão imediata (nowcast): camada separada; a varredura real de Chapecó não é alterada
  const [nowcast, setNowcast] = useState<NowcastResult | null>(null);
  const [isNowcastComputing, setIsNowcastComputing] = useState<boolean>(false);
  const [nowcastLead, setNowcastLead] = useState<number>(0);
  const nowcastFrame = nowcast?.ok ? nowcast.frames.find((f) => f.leadMin === nowcastLead) ?? null : null;
  // Linha do tempo: varreduras reais da última hora (passo negativo = minutos atrás → posição na lista)
  const [pastSteps, setPastSteps] = useState<{ min: number; k: number }[]>([]);
  const [pastFrame, setPastFrame] = useState<{ min: number; imageUrl: string; timestamp: number } | null>(null);
  const [rainArrivalCity, setRainArrivalCity] = useState<RainArrival | null>(null);
  // Cidade do usuário: só ela recebe o aviso de tempestade severa com o app fechado
  const [myCity, setMyCityState] = useState<string>(getMyCity);
  // Abre no painel em blocos; o radar abre em tela cheia pelo botão
  const [view, setView] = useState<'painel' | 'radar'>('painel');
  // Abrir o radar cria um passo no histórico: o voltar do Android (MainActivity) e do navegador volta ao painel
  useEffect(() => {
    if (view === 'radar' && history.state?.view !== 'radar') history.pushState({ view: 'radar' }, '');
  }, [view]);
  useEffect(() => {
    const onPop = () => setView(history.state?.view === 'radar' ? 'radar' : 'painel');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const backToPanel = () => (history.state?.view === 'radar' ? history.back() : setView('painel'));
  const shownPast = nowcastLead < 0 && pastFrame?.min === nowcastLead ? pastFrame : null;
  const timelineLead = nowcastLead > 0 ? (nowcastFrame ? nowcastLead : 0) : nowcastLead;

  // Tempestades severas (≥ 55 dBZ) e o rastro delas nas últimas 2 h
  const [severe, setSevere] = useState<{ now: SevereCore[]; track: SevereCore[] }>({ now: [], track: [] });
  const [radarRain, setRadarRain] = useState<RadarRainfall | null>(null);
  const [lightningJumps, setLightningJumps] = useState<LightningJump[]>([]);
  const lastJumpAlertRef = useRef<Record<string, number>>({});

  const previousCellsRef = useRef<RainCell[]>([]);
  const previousTimestampRef = useRef<number | null>(null);
  const lastApproachAlertTimestampRef = useRef<number>(0);
  const lastAlertLevelsRef = useRef<Record<string, ThreatLevel>>({});

  // Audio Alert State: Exclusively sound-based (no on-screen popups, windows or banners)
  const [isAudioEnabled, setIsAudioEnabled] = useState<boolean>(false);
  const isAudioEnabledRef = useRef<boolean>(false);
  isAudioEnabledRef.current = isAudioEnabled;

  // Células de chuva do radar -> nível de ameaça por município
  const updateMunicipalityThreats = useCallback(async (frame: RadarFrame) => {
    if (!frame.imageUrl) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const loaded = await new Promise<boolean>((resolve) => {
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = frame.imageUrl as string;
    });
    if (!loaded) return;
    let cells: RainCell[] = [];
    try {
      cells = extractCellsFromImage(img, CHAPECO_RADAR_META, DBZ_PRECIPITATION_THRESHOLD);
    } catch {
      return; // imagem sem permissão de leitura
    }
    const prevTs = previousTimestampRef.current;
    if (prevTs !== null && frame.timestamp > prevTs) {
      cells = trackCellsBetweenFrames(cells, previousCellsRef.current, (frame.timestamp - prevTs) / 60000);
    }
    if (prevTs === null || frame.timestamp > prevTs) {
      previousCellsRef.current = cells;
      previousTimestampRef.current = frame.timestamp;
    }
    const isOutdated = frame.ageMinutes > 45;
    const next: Record<string, MunicipalityProximityStatus> = {};
    for (const city of NEARBY_CITIES) {
      next[city.name] = evaluateMunicipalityThreat(
        city.name,
        city.state,
        city.coords,
        cells,
        frame.brtDisplay,
        isOutdated
      );
    }
    setMunicipalityThreats(next);

    // Som de aproximação: só quando alguma cidade SOBE para laranja/vermelho (no máx. 1 a cada 10 min)
    const order: ThreatLevel[] = ['verde', 'amarelo', 'laranja', 'vermelho'];
    const escalated = Object.values(next).filter((st) => st.cityName === getMyCity()).some((st) => {
      const before = lastAlertLevelsRef.current[st.cityName] ?? 'verde';
      return order.indexOf(st.threatLevel) > order.indexOf(before) && order.indexOf(st.threatLevel) >= 2;
    });
    lastAlertLevelsRef.current = Object.fromEntries(Object.values(next).map((st) => [st.cityName, st.threatLevel]));
    if (
      escalated &&
      isAudioEnabledRef.current &&
      !isOutdated &&
      Date.now() - lastApproachAlertTimestampRef.current > 10 * 60 * 1000
    ) {
      lastApproachAlertTimestampRef.current = Date.now();
      playApproachAlertChime(0.8);
      const hot = Object.values(next).filter((st) => st.cityName === getMyCity() && order.indexOf(st.threatLevel) >= 2);
      notifyIfHidden(
        'VogtSonar Sul: chuva forte se aproximando',
        hot.map((st) => `${st.cityName}: ${st.threatTitle}`).join(' · ')
      );
    }
  }, []);

  useEffect(() => {
    if (currentFrame) updateMunicipalityThreats(currentFrame);
  }, [currentFrame?.filename, currentFrame?.imageUrl, updateMunicipalityThreats]);

  useEffect(() => {
    const frame = currentFrame;
    if (!frame?.imageUrl || !frame.filename || frame.ageMinutes > 45) {
      setSevere({ now: [], track: [] });
      return;
    }
    let alive = true;
    loadSevereStorms({ filename: frame.filename, imageUrl: frame.imageUrl, timestamp: frame.timestamp }, CHAPECO_RADAR_META)
      .then((r) => alive && setSevere(r))
      .catch((err) => console.warn('Tempestades severas indisponíveis:', err))
      // chuva acumulada estimada: depois dos núcleos, para não disputar a rede com eles
      .then(() =>
        alive
          ? loadRadarRainfall({ filename: frame.filename!, imageUrl: frame.imageUrl!, timestamp: frame.timestamp }, CHAPECO_RADAR_META, NEARBY_CITIES)
          : null
      )
      .then((r) => alive && r && setRadarRain(r))
      .catch((err) => console.warn('Chuva acumulada indisponível:', err));
    return () => {
      alive = false;
    };
  }, [currentFrame?.filename, currentFrame?.imageUrl]);

  // Passos do passado na linha do tempo (só nomes/horários; a imagem só baixa quando escolhida)
  useEffect(() => {
    const frame = currentFrame;
    if (!frame?.filename) {
      setPastSteps([]);
      return;
    }
    const steps: { min: number; k: number }[] = [];
    for (let k = 1; k <= 15; k++) {
      const info = previousRadarFrameInfo(frame.filename, k);
      if (!info) break;
      const min = -Math.round((frame.timestamp - info.timestamp) / 60000);
      if (min < -62) break;
      if (min < 0 && !steps.some((s) => s.min === min)) steps.unshift({ min, k });
    }
    setPastSteps(steps);
  }, [currentFrame?.filename]);

  useEffect(() => {
    const step = pastSteps.find((s) => s.min === nowcastLead);
    const name = currentFrame?.filename;
    if (!step || !name) return;
    let alive = true;
    fetchPreviousRadarFrame(name, step.k)
      .then((f) => alive && f?.imageUrl && setPastFrame({ min: step.min, imageUrl: f.imageUrl, timestamp: f.timestamp }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [nowcastLead, pastSteps, currentFrame?.filename]);

  // "Quando chega a chuva" na cidade do usuário: varredura atual + quadros da previsão imediata
  const myCityInfo = NEARBY_CITIES.find((c) => c.name === myCity) ?? NEARBY_CITIES.find((c) => c.isCenter) ?? NEARBY_CITIES[0];
  useEffect(() => {
    const url = currentFrame?.imageUrl;
    if (!url || (currentFrame?.ageMinutes ?? 0) > 45) {
      setRainArrivalCity(null);
      return;
    }
    let alive = true;
    rainArrival(url, nowcast, CHAPECO_RADAR_META, myCityInfo.coords)
      .then((r) => alive && setRainArrivalCity(r))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [currentFrame?.imageUrl, nowcast, myCityInfo.name]);

  // Som de chuva: só quando a cidade do usuário passa de "sem chuva na próxima hora" para chuva chegando
  // (a até ~4 km dela, agora ou pela previsão da próxima hora). No máx. 1 vez a cada 30 min.
  const lastArrivalRef = useRef<{ city: string; kind: RainArrival['kind'] } | null>(null);
  const lastRainChimeRef = useRef(0);
  useEffect(() => {
    if (!rainArrivalCity) return;
    const before = lastArrivalRef.current;
    lastArrivalRef.current = { city: myCityInfo.name, kind: rainArrivalCity.kind };
    if (before?.city !== myCityInfo.name || before.kind !== 'nenhuma' || rainArrivalCity.kind === 'nenhuma') return;
    if (!isAudioEnabledRef.current || Date.now() - lastRainChimeRef.current < 30 * 60000) return;
    lastRainChimeRef.current = Date.now();
    playRadarAlertChime(0.85);
  }, [rainArrivalCity]);

  const [jumpDismissedAt, setJumpDismissedAt] = useState(0);
  const radarFrameRef = useRef<RadarFrame | null>(null);
  radarFrameRef.current = currentFrame;
  // Salto de raios (satélite): independe do radar, roda a cada 2 min
  useEffect(() => {
    let alive = true;
    const run = async () => {
      try {
        let jumps = await checkLightningJumps([...NEARBY_CITIES, ...FAMILY_CITIES]);
        // confere no radar: marca em cima da chuva forte; raio sem chuva forte a até 20 km é descartado
        const frame = radarFrameRef.current;
        if (frame?.imageUrl && frame.ageMinutes <= 20) {
          const checked = [];
          for (const j of jumps) {
            const at = await snapToEcho(frame.imageUrl, CHAPECO_RADAR_META, j.coords).catch(() => j.coords);
            if (at) checked.push({ ...j, coords: at });
          }
          jumps = checked;
        }
        if (!alive) return;
        // o salto dura poucos minutos: mantém os recentes no mapa para dar tempo de achar
        setLightningJumps((prev) => [
          ...jumps,
          ...prev.filter((p) => Date.now() - p.at < JUMP_KEEP_MS && !jumps.some((j) => j.city === p.city)),
        ]);
        // avisa cada cidade no máx. 1 vez a cada 20 min
        const fresh = jumps.filter((j) => j.city === getMyCity() && Date.now() - (lastJumpAlertRef.current[j.city] ?? 0) > 20 * 60000);
        fresh.forEach((j) => (lastJumpAlertRef.current[j.city] = Date.now()));
        if (fresh.length && isAudioEnabledRef.current) {
          playApproachAlertChime(0.8);
          notifyIfHidden(
            'VogtSonar Sul: tempestade se intensificando',
            `Salto de raios perto de ${fresh.map((j) => j.city).join(', ')}. Pode vir granizo e vento forte. Não é aviso de tornado.`
          );
        }
      } catch (err) {
        console.warn('Salto de raios indisponível:', err);
      }
    };
    run();
    const stop = every(run, 2 * 60000);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  // Recalcula a previsão imediata a cada nova varredura (só com dados recentes)
  useEffect(() => {
    const frame = currentFrame;
    if (!frame?.imageUrl || !frame.filename) return;
    if (frame.ageMinutes > 45) {
      setNowcast({ ok: false, reason: 'Varredura desatualizada: previsão suspensa.' });
      setNowcastLead(0);
      return;
    }
    let alive = true;
    setIsNowcastComputing(true);
    (async () => {
      try {
        const prev = await fetchPreviousRadarFrame(frame.filename as string).catch(() => null);
        const result = await buildNowcast(
          { imageUrl: frame.imageUrl as string, timestamp: frame.timestamp },
          prev?.imageUrl ? { imageUrl: prev.imageUrl, timestamp: prev.timestamp } : null,
          CHAPECO_RADAR_META
        );
        if (!alive) return;
        setNowcast(result);
        if (!result.ok) setNowcastLead(0);
      } catch (err) {
        console.warn('Previsão imediata indisponível:', err);
        if (alive) {
          setNowcast({ ok: false, reason: 'Não foi possível calcular a previsão agora.' });
          setNowcastLead(0);
        }
      } finally {
        if (alive) setIsNowcastComputing(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [currentFrame?.filename, currentFrame?.imageUrl]);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetchCityForecasts(NEARBY_CITIES)
        .then((f) => alive && setCityForecasts(f))
        .catch((err) => console.warn('Previsão indisponível:', err));
    load();
    const stop = every(load, 15 * 60 * 1000);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  // Alertas oficiais: Defesa Civil (IDAP) e INMET, consultados em paralelo e independentes
  const loadDefesaCivilAlerts = useCallback(async (force = false) => {
    setDcAlerts((s) => ({ ...s, status: s.status === 'ok' && !force ? 'ok' : 'loading', error: undefined }));
    setInmetAlerts((s) => ({ ...s, status: s.status === 'ok' && !force ? 'ok' : 'loading', error: undefined }));
    await Promise.all([
      fetchDefesaCivilAlerts(force)
        .then(({ alerts, at }) => setDcAlerts({ status: 'ok', alerts, at }))
        .catch((err: any) =>
          setDcAlerts((s) => ({ ...s, status: 'error', error: err?.message || 'Falha ao consultar a Defesa Civil' }))
        ),
      fetchInmetAlerts(force)
        .then(({ alerts, at }) => setInmetAlerts({ status: 'ok', alerts, at }))
        .catch((err: any) =>
          setInmetAlerts((s) => ({ ...s, status: 'error', error: err?.message || 'Falha ao consultar o INMET' }))
        ),
    ]);
  }, []);

  useEffect(() => {
    loadDefesaCivilAlerts();
    return every(() => loadDefesaCivilAlerts(), 2 * 60 * 1000);
  }, [loadDefesaCivilAlerts]);

  const seenInmetRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const check = () =>
      fetchInmetAlerts()
        .then(({ alerts, at }) => {
          setInmetAlerts({ status: 'ok', alerts, at });
          const local = alerts.filter((a) =>
            NEARBY_CITIES.some((c) => c.name === getMyCity() && alertCoversCity(a, c.name, c.state, c.coords, c.ibge))
          );
          const fresh = seenInmetRef.current ? local.filter((a) => !seenInmetRef.current!.has(a.id)) : [];
          seenInmetRef.current = new Set(local.map((a) => a.id));
          if (fresh.length && isAudioEnabledRef.current) {
            playApproachAlertChime(0.8);
            notifyIfHidden(`INMET: ${fresh[0].event}`, `${fresh[0].severityLabel ?? ''} · aviso novo para a região. Abra o app para ver.`);
          }
        })
        .catch(() => {});
    check();
    const stop = every(check, 2 * 60 * 1000);
    return stop;
  }, []);

  const openMunicipality = useCallback(
    (name: string) => {
      setSelectedMunicipality(name);
      loadDefesaCivilAlerts();
    },
    [loadDefesaCivilAlerts]
  );

  // Fetch latest radar scan from Defesa Civil SC SIFAP
  const fetchLatestRadar = useCallback(async (isManual = false) => {
    if (isManual) setIsRefreshing(true);
    setConnectionStatus('atualizando');

    try {
      const data = await fetchLatestRadarData('CHP', '0');
      if (data.success && data.latestFrame) {
        setCurrentFrame(data.latestFrame);

        // If data age is over 45 min, mark as outdated and disable alerting
        if (data.latestFrame.ageMinutes > 45) {
          setConnectionStatus('desatualizado');
        } else {
          setConnectionStatus('conectado');
        }
      } else {
        setConnectionStatus('desatualizado');
      }
    } catch (err) {
      console.warn('Erro ao atualizar varredura do radar:', err);
      setConnectionStatus('indisponivel');
    } finally {
      if (isManual) setIsRefreshing(false);
    }
  }, []);

  // Initial load and auto-refresh every 60 seconds
  useEffect(() => {
    fetchLatestRadar();
    return every(() => fetchLatestRadar(), 60 * 1000);
  }, [fetchLatestRadar]);

  // Canal do "Alerta extremo" precisa existir antes do aviso com o app fechado disparar
  useEffect(() => {
    ensureExtremeChannel();
    syncMyCity(); // garante que o aviso em segundo plano sabe a cidade (padrão Itapiranga)
  }, []);


  // Toggle Audio with user interaction required by modern browsers
  const handleToggleAudio = async () => {
    if (!isAudioEnabled) {
      // Unlocks browser Web Audio API on click/tap gesture
      await unlockAudio();
      setIsAudioEnabled(true);
      enableSystemNotifications();
      // Play a short confirmation chime so the user verifies speaker volume immediately
      playRadarAlertChime(0.65);
    } else {
      setIsAudioEnabled(false);
    }
  };

  const ageLabel = currentFrame
    ? currentFrame.ageMinutes === 0
      ? 'agora'
      : `há ${currentFrame.ageMinutes} min`
    : null;

  return (
    <div className="tema-claro flex flex-col h-dvh w-screen bg-[#f7f5f0] text-slate-100 font-sans overflow-hidden select-none pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      {/* Tela do radar: mapa inteiro, barra de cores em cima, abas, tocador embaixo */}
      <main className="flex-1 relative w-full overflow-hidden">
        <RadarMap
          currentFrame={currentFrame}
          opacity={opacity}
          radarMeta={CHAPECO_RADAR_META}
          isSweepActive={isSweepActive}
          isSoundEnabled={isBeamSoundOn && isSweepActive && view === 'radar'}
          soundVolume={beamVolumeFactor}
          sweepSpeedRpm={SWEEP_SPEEDS[sweepSpeedIdx].rpm}
          baseMapType={baseMapType}
          onChangeBaseMap={setBaseMapType}
          municipalityThreats={municipalityThreats}
          cityForecasts={cityForecasts}
          onSelectMunicipality={openMunicipality}
          isChatOpen={isChatOpen}
          nowcastImageUrl={nowcastFrame?.imageUrl ?? shownPast?.imageUrl ?? null}
          nowcastLabel={
            nowcastFrame
              ? formatNowcastLabel(nowcastFrame.leadMin, nowcastFrame.validAt)
              : shownPast
              ? formatPastLabel(-shownPast.min, shownPast.timestamp)
              : null
          }
          severeCores={severe.now}
          severeTrack={severe.track}
          lightningJumps={lightningJumps}
          onRefresh={() => fetchLatestRadar(true)}
          isRefreshing={isRefreshing}
          menuExtra={
            <>
              <div>
                <span className="eyebrow">Ajustes</span>
                <label className="mt-1.5 flex items-center gap-2.5" title="Força das cores da chuva no mapa">
                  <span className="text-[13px] text-slate-100 shrink-0">Cores da chuva</span>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    value={opacity}
                    onChange={(e) => setOpacity(Number(e.target.value))}
                    className="range-cyan flex-1"
                    style={{ ['--fill' as string]: `${((opacity - 10) / 90) * 100}%` }}
                    aria-label="Força das cores da chuva"
                  />
                  <span className="font-mono text-[11px] text-slate-300 tabular-nums w-8 text-right">{opacity}%</span>
                </label>
                <button onClick={handleToggleAudio} role="switch" aria-checked={isAudioEnabled} className="mt-1 w-full flex items-center justify-between gap-3 py-1.5 text-left cursor-pointer">
                  <span className="leading-tight">
                    <span className="block text-[13px] font-medium text-slate-100">Alerta sonoro de chuva</span>
                    <span className="block text-[11px] text-slate-400">Toca quando a chuva chega perto da sua cidade</span>
                  </span>
                  <Toggle on={isAudioEnabled} />
                </button>
                <button onClick={() => setIsSweepActive(!isSweepActive)} role="switch" aria-checked={isSweepActive} className="w-full flex items-center justify-between gap-3 py-1.5 text-left cursor-pointer">
                  <span className="leading-tight">
                    <span className="block text-[13px] font-medium text-slate-100">Feixe girando</span>
                    <span className="block text-[11px] text-slate-400">Linha do radar e círculo de alcance</span>
                  </span>
                  <Toggle on={isSweepActive} />
                </button>
                {isSweepActive && (
                  <div className="flex items-center gap-2 pb-1">
                    <button
                      onClick={cycleSweepSpeed}
                      className="btn font-mono tabular-nums"
                      title="Velocidade do feixe (toque para trocar)"
                      aria-label={`Velocidade do feixe ${SWEEP_SPEEDS[sweepSpeedIdx].label}`}
                    >
                      {SWEEP_SPEEDS[sweepSpeedIdx].label}
                    </button>
                    <button onClick={toggleBeamSound} data-active={isBeamSoundOn} className="btn btn-icon" aria-pressed={isBeamSoundOn} aria-label="Som do feixe" title="Som do feixe: ping quando a linha passa na chuva">
                      {isBeamSoundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={beamVolume}
                      onChange={(e) => changeBeamVolume(Number(e.target.value))}
                      onPointerUp={testBeamSound}
                      onKeyUp={testBeamSound}
                      disabled={!isBeamSoundOn}
                      className={`range-cyan flex-1 ${isBeamSoundOn ? '' : 'opacity-40'}`}
                      style={{ ['--fill' as string]: `${beamVolume}%` }}
                      aria-label="Volume do som do feixe"
                    />
                  </div>
                )}
                <button onClick={() => setIsChatOpen(!isChatOpen)} className="mt-1 btn w-full justify-center">
                  <MessageSquare className="w-4 h-4" />
                  <span>Chat da região</span>
                </button>
              </div>
              <p className="text-[10px] text-slate-500 leading-snug">
                VogtSonar Sul v{__APP_VERSION__} · Radar de Chapecó, Defesa Civil SC · a cada ~6 min
              </p>
            </>
          }
        />

        {/* Barra de cores da chuva (dBZ), de ponta a ponta */}
        <div className="absolute inset-x-0 top-0 z-[560]">
          <DbzLegend />
        </div>

        {/* Sua cidade + volta ao painel (canto de cima, à esquerda) */}
        <div className="absolute top-[4.75rem] left-3 sm:left-4 lg:top-7 z-[500] flex items-stretch gap-1.5 max-w-[calc(100%-5.5rem)] sm:max-w-[16rem]">
          <button onClick={backToPanel} className="glass grid place-items-center w-11 shrink-0 rounded-xl cursor-pointer text-cyan-300" aria-label="Voltar ao painel" title="Voltar ao painel">
            <LayoutGrid className="w-5 h-5" />
          </button>
          <button onClick={() => openMunicipality(myCityInfo.name)} className="glass rounded-xl px-3 py-1.5 text-left leading-tight min-w-0 cursor-pointer" title="Ver detalhes e alertas da sua cidade">
            <span className="eyebrow block">Sua cidade</span>
            <span className="block text-[14px] font-semibold text-slate-100 truncate">{myCityInfo.name}</span>
            <span className="block text-[11px] text-slate-400 truncate">
              {rainArrivalCity?.kind === 'agora'
                ? 'Chuva em cima agora'
                : rainArrivalCity?.kind === 'radar'
                ? `Chuva chegando em ~${rainArrivalCity.leadMin} min`
                : rainArrivalCity
                ? 'Sem chuva chegando'
                : 'Calculando…'}
            </span>
          </button>
        </div>

        {lightningJumps.some((j) => j.at > jumpDismissedAt) && (
          // abaixo das janelas (detalhes, chat, guia do Pingo); some ao fechar e só volta com um salto novo
          <div role="alert" className="absolute top-[10.5rem] lg:top-[7.5rem] left-1/2 -translate-x-1/2 z-[520] w-[min(92%,26rem)] rounded-xl border border-amber-400 bg-amber-950 pl-3 pr-9 py-2 text-xs text-amber-100 shadow-lg">
            <button
              onClick={() => setJumpDismissedAt(Date.now())}
              aria-label="Fechar aviso de salto de raios"
              className="absolute top-1.5 right-1.5 grid place-items-center w-6 h-6 rounded-full text-amber-200 hover:bg-amber-400/20 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
            <b className="block text-amber-300">⚡ Salto de raios: tempestade se intensificando</b>
            {lightningJumps.filter((j) => j.at > jumpDismissedAt).map((j) => `${j.city} às ${jumpTime(j)} (área com raios ${j.before} → ${j.now} km²)`).join(' · ')}
            <span className="block text-amber-200/70">Pode vir granizo e vento forte em 10–30 min. Não é aviso de tornado.</span>
          </div>
        )}

        {/* Tocador do radar (canto de baixo, à esquerda) */}
        <div className="absolute inset-x-3 bottom-4 sm:right-auto sm:left-4 z-[500]">
          <RadarPlayer
            steps={[...pastSteps.map((p) => p.min), 0, ...(nowcast?.ok ? NOWCAST_LEADS_MIN : [])]}
            leadMin={timelineLead}
            onChangeLead={setNowcastLead}
            title={
              connectionStatus === 'indisponivel'
                ? 'Radar fora do ar agora'
                : connectionStatus === 'desatualizado'
                ? 'Radar Chapecó atrasado'
                : 'Radar Chapecó · Defesa Civil SC'
            }
            timeText={
              timelineLead > 0 && nowcastFrame
                ? `previsão ~${hhmm(nowcastFrame.validAt)}`
                : timelineLead < 0
                ? shownPast
                  ? dayTime(shownPast.timestamp)
                  : `${timelineLead} min`
                : currentFrame
                ? dayTime(currentFrame.timestamp)
                : 'buscando…'
            }
            ageText={currentFrame ? (currentFrame.ageMinutes === 0 ? 'agora' : `${currentFrame.ageMinutes} min`) : null}
            stale={connectionStatus === 'desatualizado' || connectionStatus === 'indisponivel'}
            details={
              <NowcastControl
                result={nowcast}
                isComputing={isNowcastComputing}
                leadMin={timelineLead}
                onChangeLead={setNowcastLead}
                pastSteps={pastSteps.map((s) => s.min)}
                cityName={myCityInfo.name}
                arrival={rainArrivalCity}
                forecast={cityForecasts[myCityInfo.name] ?? null}
                detailsOnly
              />
            }
          />
        </div>

        {/* Créditos do mapa */}
        <span className="pointer-events-none absolute right-2 bottom-0.5 z-[400] text-[9px] text-slate-500">{BASEMAP_CREDITS[baseMapType]}</span>

        {monitorMode === 'satelite' && <SatelliteView nowcast={nowcast} nowcastComputing={isNowcastComputing} />}
        {monitorMode === 'rios' && <HydroView />}
        {monitorMode === 'copernicus' && <SentinelView />}
        <MonitorModeSelector value={monitorMode} onChange={setMonitorMode} />

        {/* Pingo: mascote educativo de prevenção de desastres */}
        <PingoFloater />
        <UpdateGate />
      </main>

      {/* Detalhes do município: radar + previsão + alertas da Defesa Civil */}
      {selectedMunicipality && (() => {
        const city = NEARBY_CITIES.find((c) => c.name === selectedMunicipality);
        if (!city) return null;
        return (
          <MunicipalityDetailModal
            cityName={city.name}
            state={city.state}
            coords={city.coords}
            status={municipalityThreats[city.name] ?? null}
            forecast={cityForecasts[city.name] ?? null}
            radarRain={radarRain}
            ibge={city.ibge}
            alerts={dcAlerts}
            inmetAlerts={inmetAlerts}
            onRetryAlerts={() => loadDefesaCivilAlerts(true)}
            isMyCity={myCity === city.name}
            onSetMyCity={() => {
              saveMyCity(city.name);
              setMyCityState(city.name);
            }}
            onClose={() => setSelectedMunicipality(null)}
          />
        );
      })()}

      <HomePanel
        hidden={view !== 'painel'}
        cityName={myCityInfo.name}
        cityCoords={myCityInfo.coords}
        radarImageUrl={connectionStatus === 'conectado' || connectionStatus === 'atualizando' ? currentFrame?.imageUrl ?? null : null}
        threat={municipalityThreats[myCityInfo.name] ?? null}
        arrival={rainArrivalCity}
        forecast={cityForecasts[myCityInfo.name] ?? null}
        alerts={[...dcAlerts.alerts, ...inmetAlerts.alerts].filter((a) =>
          alertCoversCity(a, myCityInfo.name, myCityInfo.state, myCityInfo.coords, myCityInfo.ibge)
        )}
        lightningJumps={lightningJumps.filter((j) => j.at > jumpDismissedAt)}
        statusText={
          connectionStatus === 'indisponivel'
            ? 'Radar fora do ar'
            : connectionStatus === 'desatualizado'
            ? `Radar atrasado${ageLabel ? `, última imagem ${ageLabel}` : ''}`
            : ageLabel
            ? `Atualizado ${ageLabel}`
            : 'Buscando o radar…'
        }
        statusOk={connectionStatus === 'conectado' || connectionStatus === 'atualizando'}
        isAudioEnabled={isAudioEnabled}
        onToggleAudio={handleToggleAudio}
        onOpenRadar={() => {
          setMonitorMode('radar');
          setView('radar');
        }}
        onOpenAlerts={() => {
          setView('radar');
          openMunicipality(myCityInfo.name);
        }}
        onOpenRios={() => {
          setMonitorMode('rios');
          setView('radar');
        }}
        onOpenChat={() => {
          setView('radar');
          setIsChatOpen(true);
        }}
      />

      {/* 4. Community chat drawer */}
      <CommunityChat
        isOpen={isChatOpen}
        onClose={() => setIsChatOpen(false)}
        onOpenSupabaseModal={() => setIsSupabaseModalOpen(true)}
      />

      {/* 5. Supabase setup modal */}
      <SupabaseSetupModal
        isOpen={isSupabaseModalOpen}
        onClose={() => setIsSupabaseModalOpen(false)}
      />
    </div>
  );
}
