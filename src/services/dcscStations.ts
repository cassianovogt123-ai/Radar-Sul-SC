// Estações da Defesa Civil de SC (chuva, vento, temperatura, umidade, nível do rio).
// Fonte: a mesma consulta pública que o mapa monitoramento.defesacivil.sc.gov.br faz ao abrir.
// A API só aceita o texto exato da consulta do site; por isso ele fica num arquivo à parte, sem mudanças.
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import QUERY from './dcscTagsData.graphql?raw';

const URL = 'https://monitoramento.defesacivil.sc.gov.br/graphql';

export interface DcscStation {
  codigo: string;
  nome: string;
  lat: number;
  lon: number;
  hora: number; // ms
  chuva1h: number | null;
  chuva24h: number | null;
  vento: number | null;
  rajada: number | null;
  ventoUnid: string;
  direcao: number | null;
  temp: number | null;
  umidade: number | null;
  rio: number | null;
}

async function postJson(body: string): Promise<any> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.post({ url: URL, headers: { 'Content-Type': 'application/json' }, data: JSON.parse(body), connectTimeout: 15000, readTimeout: 20000 });
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  }
  const res = await fetch(URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const num = (v: any): number | null => {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return typeof n === 'number' && isFinite(n) ? n : null;
};
// o horário vem sem fuso e é hora de Brasília
const hora = (s: any): number => {
  if (!s) return NaN;
  const t = String(s);
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t}-03:00`);
};

export async function fetchDcscStations(): Promise<DcscStation[]> {
  const j = await postJson(JSON.stringify({ operationName: 'Tags_data', query: QUERY, variables: {} }));
  if (j?.errors?.length) throw new Error(j.errors[0]?.message || 'consulta recusada');
  const list: any[] = j?.data?.tags_data?.qualle_meteorologia || [];
  return list
    .filter((s) => s && s.show !== false && s.position?.latitude != null)
    .map((s) => {
      const d = s.data || {};
      const ac = d.chuva?.acumulado || {};
      return {
        codigo: String(s.codigo),
        nome: String(s.name?.local || s.name?.general || s.codigo),
        lat: Number(s.position.latitude),
        lon: Number(s.position.longitude),
        hora: hora(s.timestamp),
        chuva1h: num(ac.h001?.value),
        chuva24h: num(ac.h024?.value),
        vento: num(d.vento?.velocidade_media?.value),
        rajada: num(d.vento?.velocidade_maxima?.value),
        ventoUnid: String(d.vento?.velocidade_media?.unit?.value || 'km/h'),
        direcao: num(d.vento?.direcao?.value),
        temp: num(d.temperatura?.atual?.value),
        umidade: num(d.umidade?.atual?.value),
        rio: num(d.rio?.rio_nivel?.value),
      };
    })
    .filter((s) => isFinite(s.lat) && isFinite(s.lon));
}
