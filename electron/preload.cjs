// Ponte entre as telas do app de Windows e o processo principal (ícone da bandeja e janelinha do resumo).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vogtDesktop', {
  setSummary: (s) => ipcRenderer.send('resumo', s),
  onSummary: (cb) => ipcRenderer.on('resumo', (_e, s) => cb(s)),
  openApp: () => ipcRenderer.send('abrir-app'),
  closeMini: () => ipcRenderer.send('fechar-mini'),
  fitHeight: (h) => ipcRenderer.send('mini-altura', h),
});
