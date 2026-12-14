/**
 * Roda `load` a cada `ms` e também quando o app volta para a tela: no celular o
 * relógio do app para em segundo plano, então sem isso os dados ficavam velhos.
 * Devolve a função que desliga tudo.
 */
export function every(load: () => void, ms: number): () => void {
  let last = Date.now();
  const run = () => {
    last = Date.now();
    load();
  };
  const id = setInterval(run, ms);
  // visibilitychange e focus costumam vir juntos: 20 s evita buscar duas vezes
  const onShow = () => {
    if (document.visibilityState === 'visible' && Date.now() - last > 20000) run();
  };
  document.addEventListener('visibilitychange', onShow);
  window.addEventListener('focus', onShow);
  return () => {
    clearInterval(id);
    document.removeEventListener('visibilitychange', onShow);
    window.removeEventListener('focus', onShow);
  };
}
