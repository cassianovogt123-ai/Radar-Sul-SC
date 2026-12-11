// Resumo do painel fora do app: ícone perto do relógio do Windows e uma janelinha que fica por cima das outras.
// Os dados vêm do painel (HomePanel.tsx) pela ponte do preload.cjs.
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen } = require('electron');
const path = require('path');

const COLOR = {
  verde: [0x4f, 0x9a, 0x62],
  amarelo: [0xe0, 0xa2, 0x1a],
  laranja: [0xe0, 0x70, 0x2a],
  vermelho: [0xc0, 0x39, 0x2b],
  carregando: [0x8a, 0x8f, 0x96],
};

// Bolinha colorida com borda branca, desenhada na hora (sem arquivos de ícone).
function dot(size, [r, g, b]) {
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2, R = size / 2 - 0.5, ring = size / 8;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      const a = Math.max(0, Math.min(1, R - d + 0.5)); // borda suave
      const white = d > R - ring;
      const i = (y * size + x) * 4; // BGRA
      buf[i] = white ? 255 : b;
      buf[i + 1] = white ? 255 : g;
      buf[i + 2] = white ? 255 : r;
      buf[i + 3] = Math.round(a * 255);
    }
  return buf;
}

function icon(level) {
  const rgb = COLOR[level] || COLOR.carregando;
  const img = nativeImage.createFromBitmap(dot(16, rgb), { width: 16, height: 16, scaleFactor: 1 });
  img.addRepresentation({ buffer: dot(32, rgb), width: 32, height: 32, scaleFactor: 2 });
  return img;
}

function tooltip(s) {
  if (!s) return 'VogtSonar Sul';
  const avisos = s.blocks[0];
  const lines = [`${s.city}: ${s.headline}`, s.sub, avisos.warn ? `${avisos.value}: ${avisos.note}` : null, s.status];
  return lines.filter(Boolean).join('\n').slice(0, 127); // limite do Windows
}

function setupTray(main) {
  let last = null;
  let mini = null;
  let quitting = false;
  let warned = false;

  const tray = new Tray(icon('carregando'));
  tray.setToolTip('VogtSonar Sul');

  const openApp = () => {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
  };

  function toggleMini(show = !mini) {
    if (!show) return mini?.close();
    if (mini) return mini.show();
    const area = screen.getPrimaryDisplay().workArea;
    const width = 300, height = 250;
    mini = new BrowserWindow({
      width,
      height,
      x: area.x + area.width - width - 12,
      y: area.y + area.height - height - 12,
      frame: false,
      transparent: true,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      fullscreenable: false,
      title: 'VogtSonar Sul',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
    });
    mini.setAlwaysOnTop(true, 'floating');
    mini.loadFile(path.join(__dirname, 'mini.html'));
    mini.webContents.on('did-finish-load', () => last && mini?.webContents.send('resumo', last));
    mini.on('closed', () => {
      mini = null;
      buildMenu();
    });
    buildMenu();
  }

  function buildMenu() {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Abrir o VogtSonar Sul', click: openApp },
        { label: 'Resumo flutuante', type: 'checkbox', checked: !!mini, click: (item) => toggleMini(item.checked) },
        { type: 'separator' },
        { label: 'Sair', click: () => app.quit() },
      ])
    );
  }
  buildMenu();
  tray.on('click', openApp);

  ipcMain.on('resumo', (e, s) => {
    if (e.sender !== main.webContents || !s || !Array.isArray(s.blocks)) return;
    last = s;
    tray.setImage(icon(s.level));
    tray.setToolTip(tooltip(s));
    mini?.webContents.send('resumo', s);
  });
  ipcMain.on('abrir-app', openApp);
  ipcMain.on('fechar-mini', () => toggleMini(false));
  ipcMain.on('mini-altura', (e, h) => {
    if (mini && e.sender === mini.webContents && h > 0) {
      const [w] = mini.getContentSize();
      mini.setContentSize(w, Math.min(Math.ceil(h), 600));
    }
  });

  // Fechar a janela só esconde: o app segue no ícone do relógio, atualizando o resumo. Sair fica no menu do ícone.
  app.on('before-quit', () => (quitting = true));
  main.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    main.hide();
    if (!warned && process.platform === 'win32') {
      warned = true;
      tray.displayBalloon({
        title: 'VogtSonar Sul continua aberto',
        content: 'Ele fica no ícone perto do relógio. Para fechar de vez, clique com o botão direito no ícone e escolha Sair.',
      });
    }
  });
  main.on('closed', () => mini?.close());

  return { openApp };
}

module.exports = { setupTray, dot };
