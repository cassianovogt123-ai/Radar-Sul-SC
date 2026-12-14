import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, Pause, Play } from 'lucide-react';

// Tocador do radar (canto de baixo): volta e avança nas varreduras da última hora e na previsão,
// mostra o radar, a hora da imagem e há quanto tempo ela chegou.
interface RadarPlayerProps {
  /** passos em minutos (negativo = passado, 0 = agora, positivo = previsão) */
  steps: number[];
  leadMin: number;
  onChangeLead: (leadMin: number) => void;
  title: string;
  timeText: string;
  ageText: string | null;
  stale: boolean;
  /** botão que abre os detalhes (chegada da chuva, próximas 24 h) */
  details: React.ReactNode;
}

const SPEEDS = [
  { ms: 900, label: '1x' },
  { ms: 450, label: '2x' },
  { ms: 250, label: '4x' },
];

export const RadarPlayer: React.FC<RadarPlayerProps> = ({ steps, leadMin, onChangeLead, title, timeText, ageText, stale, details }) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(0);
  const idx = Math.max(0, steps.indexOf(leadMin));
  const go = (i: number) => {
    setIsPlaying(false);
    onChangeLead(steps[Math.max(0, Math.min(steps.length - 1, i))]);
  };

  // Animação: do mais antigo até o último passo e recomeça
  useEffect(() => {
    if (!isPlaying || steps.length < 2) return;
    const id = setTimeout(() => onChangeLead(steps[(idx + 1) % steps.length]), SPEEDS[speed].ms);
    return () => clearTimeout(id);
  }, [isPlaying, idx, speed, steps.join(','), onChangeLead]);

  return (
    <div className="relative glass rounded-2xl px-2 pt-2 pb-2.5 w-full sm:w-[26rem]">
      <div className="flex items-center gap-1">
        <button onClick={() => go(idx - 1)} disabled={idx <= 0} className="btn btn-icon border-transparent bg-transparent" aria-label="Imagem anterior" title="Imagem anterior">
          <ChevronLeft className="w-5 h-5" />
        </button>
        <button
          onClick={() => setIsPlaying(!isPlaying)}
          disabled={steps.length < 2}
          aria-pressed={isPlaying}
          aria-label={isPlaying ? 'Pausar animação' : 'Animar o radar'}
          title={isPlaying ? 'Pausar' : 'Animar a última hora e a previsão'}
          className="grid place-items-center w-11 h-11 shrink-0 rounded-full bg-[#2e6a8a] text-[#fff] shadow cursor-pointer disabled:opacity-50"
        >
          {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 translate-x-px" />}
        </button>
        <button onClick={() => go(idx + 1)} disabled={idx >= steps.length - 1} className="btn btn-icon border-transparent bg-transparent" aria-label="Próxima imagem" title="Próxima imagem">
          <ChevronRight className="w-5 h-5" />
        </button>

        <div className="min-w-0 flex-1 leading-tight px-1">
          <span className="block text-[13px] font-semibold text-slate-100 truncate">{title}</span>
          <span className="mt-0.5 flex items-center gap-1.5 font-mono text-[12px] text-slate-400 tabular-nums whitespace-nowrap">
            <span className="truncate">{timeText}</span>
            {ageText && (
              <span
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 text-[11px] font-semibold ${
                  stale ? 'border-orange-400/40 bg-orange-400/10 text-orange-300' : 'border-cyan-400/30 bg-cyan-400/10 text-cyan-300'
                }`}
                title="Há quanto tempo chegou a última imagem do radar"
              >
                <Clock className="w-3 h-3" />
                {ageText}
              </span>
            )}
          </span>
        </div>

        <button
          onClick={() => setSpeed((speed + 1) % SPEEDS.length)}
          className="btn px-2 font-mono tabular-nums"
          title="Velocidade da animação (toque para trocar)"
          aria-label={`Velocidade da animação ${SPEEDS[speed].label}`}
        >
          {SPEEDS[speed].label}
        </button>
        {details}
      </div>

      <input
        type="range"
        min={0}
        max={Math.max(0, steps.length - 1)}
        value={idx}
        onChange={(e) => go(Number(e.target.value))}
        disabled={steps.length < 2}
        aria-label="Momento mostrado no mapa"
        className="range-cyan w-full mt-2.5 block"
        style={{ ['--fill' as string]: `${steps.length > 1 ? (idx / (steps.length - 1)) * 100 : 100}%` }}
      />
    </div>
  );
};
