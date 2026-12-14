import React, { useEffect, useRef, useState } from 'react';

export const STEPS = [
  { dbz: '15', color: '#00d0ff', label: 'Chuvisco', text: '#22262b' },
  { dbz: '25', color: '#0066ff', label: 'Chuva leve', text: '#fff' },
  { dbz: '35', color: '#00cc44', label: 'Chuva moderada', text: '#22262b' },
  { dbz: '45', color: '#ffd000', label: 'Chuva forte', text: '#22262b' },
  { dbz: '55', color: '#ff3300', label: 'Granizo provável', text: '#fff' },
  { dbz: '65+', color: '#cc00cc', label: 'Tempestade severa', text: '#fff' },
];

/** Nome da faixa de um valor em dBZ (mesmas faixas da barra). */
export const dbzLabel = (dbz: number) => [...STEPS].reverse().find((s) => dbz >= parseInt(s.dbz) - 5)?.label ?? 'Eco muito fraco';

/** Barra de cores no alto da tela do radar; um toque mostra o que cada cor quer dizer. */
export const DbzLegend: React.FC = () => {
  const [isExpanded, setIsExpanded] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isExpanded) return;
    const close = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setIsExpanded(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [isExpanded]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        aria-expanded={isExpanded}
        className="w-full flex h-5 cursor-pointer shadow-sm"
        title="Intensidade da chuva em dBZ: toque para ver o que cada cor quer dizer"
      >
        {STEPS.map((s) => (
          <span
            key={s.dbz}
            className="flex-1 flex items-center justify-center gap-1 font-mono text-[10px] font-semibold tabular-nums"
            style={{ backgroundColor: s.color, color: s.text }}
          >
            {s.dbz}
            <span className="hidden sm:inline font-sans font-medium">{s.label}</span>
          </span>
        ))}
      </button>

      {isExpanded && (
        <div
          role="dialog"
          aria-label="Intensidade da chuva"
          className="absolute left-1/2 -translate-x-1/2 top-full mt-14 w-72 max-w-[calc(100vw-1.5rem)] glass rounded-2xl p-3 space-y-1.5 text-xs"
        >
          <span className="block text-[13px] font-semibold text-slate-200 mb-1">Intensidade da chuva</span>
          {STEPS.map((s) => (
            <div key={s.dbz} className="flex items-center gap-2.5 text-[12px]">
              <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: s.color }} />
              <span className="font-mono text-slate-400 tabular-nums w-8">{s.dbz}</span>
              <span className="text-slate-200">{s.label}</span>
            </div>
          ))}
          <p className="pt-2 text-[11px] leading-relaxed text-slate-500">
            dBZ é a força do eco que volta ao radar. O radar mede gotas e gelo, não nuvens sem chuva. Toque no mapa para ver o
            valor num ponto.
          </p>
        </div>
      )}
    </div>
  );
};
