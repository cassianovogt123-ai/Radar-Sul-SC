// "Salto de raios": quando a área com raios perto de uma cidade dispara de repente, a tempestade
// costuma estar se intensificando (granizo/ventania podem vir em 10–30 min). Fonte: GOES-19 GLM
// via RealEarth, a mesma camada de raios do mapa. Indica tempestade severa, NÃO detecta tornado.
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { REALEARTH, getText, parseRealEarthTime, realEarthStamp } from '../components/SatelliteView';
import { isJump } from '../utils/lightningJumpRule';
import { FAMILY_CITIES as FAMILY_CITY_LIST } from '../cities';

const PRODUCT = 'glmgroupdensity';
const Z = 7; // zoom nativo máximo do produto (~1,1 km por pixel aqui no Sul)
const RADIUS_KM = 30;
const MINUTES = 12; // o produto sai a cada 1 min

export interface WatchCity {
  name: string;
  coords: [number, number];
}

/** Cidades da família fora da área do radar de Chapecó (lista em src/cities.ts). */
export const FAMILY_CITIES: WatchCity[] = FAMILY_CITY_LIST;

export interface LightningJump {
  city: string;
  before: number; // área média com raios antes (pixels ≈ km²)
  now: number; // área com raios agora
  coords: [number, number]; // centro dos raios agora (para marcar no mapa)
  at: number; // quando foi detectado
}

export const JUMP_KEEP_MS = 30 * 60000; // marcador e aviso ficam 30 min no mapa

export const jumpTime = (j: LightningJump) =>
  new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(j.at);

const worldPx = (lat: number, lon: number) => {
  const n = 256 * 2 ** Z;
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lon + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
};

// Pixels de cada tile por horário (só baixa os minutos novos a cada rodada)
const tileCache = new Map<string, Uint8ClampedArray | null>();

async function tileAlpha(stamp: string, tx: number, ty: number): Promise<Uint8ClampedArray | null> {
  const key = `${stamp}/${tx}/${ty}`;
  if (tileCache.has(key)) return tileCache.get(key)!;
  const url = `${REALEARTH}/tiles/${PRODUCT}/${stamp}/${Z}/${tx}/${ty}.png`;
  let data: Uint8ClampedArray | null = null;
  try {
    let blob: Blob;
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      blob = await res.blob();
    } catch (err) {
      if (!Capacitor.isNativePlatform()) throw err;
      // no app, o WebView pode barrar a leitura (CORS); o pedido nativo não tem essa trava
      const res = await CapacitorHttp.get({ url, responseType: 'blob', connectTimeout: 10000, readTimeout: 15000 });
      if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
      blob = await (await fetch(`data:image/png;base64,${res.data}`)).blob();
    }
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  } catch {
    data = null; // tile vazio ou fora do ar: conta como sem raios
  }
  tileCache.set(key, data);
  if (tileCache.size > 400) tileCache.delete(tileCache.keys().next().value as string);
  return data;
}

/** Pixels com raios num círculo em volta da cidade: o círculo pode cair em até 4 tiles, baixa todos antes. */
async function around(stamp: string, lat: number, lon: number, radiusKm: number) {
  const c = worldPx(lat, lon);
  const kmPerPx = (40075 * Math.cos((lat * Math.PI) / 180)) / (256 * 2 ** Z);
  const r = radiusKm / kmPerPx;
  const tiles = new Map<string, Uint8ClampedArray | null>();
  for (const ty of new Set([Math.floor((c.y - r) / 256), Math.floor((c.y + r) / 256)]))
    for (const tx of new Set([Math.floor((c.x - r) / 256), Math.floor((c.x + r) / 256)]))
      tiles.set(`${tx}/${ty}`, await tileAlpha(stamp, tx, ty));
  const hit = (wx: number, wy: number) => {
    const px = tiles.get(`${Math.floor(wx / 256)}/${Math.floor(wy / 256)}`);
    return !!px && px[((wy % 256) * 256 + (wx % 256)) * 4 + 3] > 0;
  };
  return { c, r, kmPerPx, hit };
}

/** Área com raios (pixels ≈ km²) num raio de 30 km da cidade, num horário. */
async function activity(stamp: string, lat: number, lon: number): Promise<{ count: number; center: [number, number] }> {
  const { c, r, hit } = await around(stamp, lat, lon, RADIUS_KM);
  let count = 0;
  // raios agrupados em quadrados de ~6 km: o marcador vai no núcleo mais denso, não na média de tudo
  // (a média de dois núcleos separados caía no meio, onde não chove)
  const BIN = 6;
  const bins = new Map<string, { n: number; sx: number; sy: number }>();
  for (let dy = -Math.ceil(r); dy <= r; dy++) {
    for (let dx = -Math.ceil(r); dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r) continue;
      const wx = Math.floor(c.x + dx);
      const wy = Math.floor(c.y + dy);
      if (hit(wx, wy)) {
        count++;
        const k = `${Math.floor(wx / BIN)}/${Math.floor(wy / BIN)}`;
        const b = bins.get(k) ?? { n: 0, sx: 0, sy: 0 };
        b.n++;
        b.sx += wx;
        b.sy += wy;
        bins.set(k, b);
      }
    }
  }
  if (!count) return { count, center: [lat, lon] };
  let top = { n: 0, sx: 0, sy: 0 };
  for (const b of bins.values()) if (b.n > top.n) top = b;
  // centro do núcleo mais denso, de volta para latitude/longitude
  const n = 256 * 2 ** Z;
  const cLat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (top.sy / top.n + 0.5)) / n))) * 180) / Math.PI;
  return { count, center: [cLat, ((top.sx / top.n + 0.5) / n) * 360 - 180] };
}

/** Horários do produto de raios dos últimos `maxMin` minutos, do mais antigo para o mais novo. */
async function recentTimes(maxMin: number): Promise<number[]> {
  const json = JSON.parse(await getText(`${REALEARTH}/api/times?products=${PRODUCT}`));
  return ((json?.[PRODUCT] || []) as string[])
    .map(parseRealEarthTime)
    .filter((t) => !isNaN(t) && Date.now() - t < maxMin * 60000)
    .sort((a, b) => a - b);
}

/** Procura salto de raios perto de cada cidade nos últimos 12 minutos. */
export async function checkLightningJumps(cities: WatchCity[]): Promise<LightningJump[]> {
  const times = (await recentTimes(30)).slice(-MINUTES);
  const jumps: LightningJump[] = [];
  for (const city of cities) {
    const acts = [];
    for (const t of times) acts.push(await activity(realEarthStamp(t), city.coords[0], city.coords[1]));
    const r = isJump(acts.map((a) => a.count));
    if (r.jump) jumps.push({ city: city.name, before: r.before, now: r.now, coords: acts[acts.length - 1].center, at: Date.now() });
  }
  return jumps;
}

/** Raio mais perto da cidade nos últimos 15 min (satélite, precisão de alguns km). null = nenhum a até `radiusKm`. */
export async function nearestStrike(coords: [number, number], radiusKm = 50): Promise<{ km: number; at: number } | null> {
  let best: { km: number; at: number } | null = null;
  for (const t of await recentTimes(15)) {
    const { c, r, kmPerPx, hit } = await around(realEarthStamp(t), coords[0], coords[1], radiusKm);
    for (let dy = -Math.ceil(r); dy <= r; dy++) {
      for (let dx = -Math.ceil(r); dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r || !hit(Math.floor(c.x + dx), Math.floor(c.y + dy))) continue;
        const km = Math.hypot(dx, dy) * kmPerPx;
        if (!best || km < best.km || (km === best.km && t > best.at)) best = { km, at: t };
      }
    }
  }
  return best;
}
