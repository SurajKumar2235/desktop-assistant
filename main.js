const { app, BrowserWindow, globalShortcut, Tray, Menu, ipcMain, screen, nativeImage } = require('electron');
const path = require('path');

// Help X11/XWayland compositors on Fedora/Linux render transparent windows reliably
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-transparent-visuals');
}

const BUTTON_SIZE = 84;
const DEFAULT_EXPANDED_WIDTH = 460;
const DEFAULT_EXPANDED_HEIGHT = 720;
const MIN_EXPANDED_WIDTH = 380;
const MIN_EXPANDED_HEIGHT = 520;
const EDGE_MARGIN = 24;

let mainWindow = null;
let tray = null;
let isQuitting = false;
let isExpanded = false;
let isPinned = true;
let expandedSize = { width: DEFAULT_EXPANDED_WIDTH, height: DEFAULT_EXPANDED_HEIGHT };
let buttonPosition = null;

// Build a raw 32x32 RGBA bitmap so the tray icon works reliably on both Windows and Linux
function createDefaultTrayIcon() {
  const size = 32;
  const buffer = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - center;
      const dy = y - center;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const idx = (y * size + x) * 4;

      if (dist <= 14) {
        const t = x / size;
        let r = Math.round(0 * (1 - t) + 139 * t);
        let g = Math.round(240 * (1 - t) + 92 * t);
        let b = Math.round(255 * (1 - t) + 246 * t);
        let a = 255;

        if (dist <= 7 && dist > 3.5) {
          r = 11;
          g = 15;
          b = 25;
        } else if (dist <= 3.5) {
          r = 0;
          g = 240;
          b = 255;
        } else if (dist > 13) {
          a = Math.max(0, Math.round((14 - dist) * 255));
        }

        buffer[idx] = r;
        buffer[idx + 1] = g;
        buffer[idx + 2] = b;
        buffer[idx + 3] = a;
      }
    }
  }

  return nativeImage.createFromBitmap(buffer, { width: size, height: size }).resize({ width: 16, height: 16 });
}

function getWorkAreaForPoint(point) {
  const display = point ? screen.getDisplayNearestPoint(point) : screen.getPrimaryDisplay();
  return display.workArea;
}

function clampToWorkArea(x, y, width, height, workArea) {
  const minX = workArea.x;
  const maxX = Math.max(minX, workArea.x + workArea.width - width);
  const minY = workArea.y;
  const maxY = Math.max(minY, workArea.y + workArea.height - height);
  return {
    x: Math.round(Math.min(Math.max(x, minX), maxX)),
    y: Math.round(Math.min(Math.max(y, minY), maxY))
  };
}

function getDefaultButtonPosition(workArea = screen.getPrimaryDisplay().workArea) {
  return {
    x: Math.round(workArea.x + workArea.width - BUTTON_SIZE - EDGE_MARGIN),
    y: Math.round(workArea.y + workArea.height - BUTTON_SIZE - EDGE_MARGIN)
  };
}

function applyAlwaysOnTop(enable) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setAlwaysOnTop(enable, 'floating');
  if (process.platform === 'linux') {
    try {
      mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch (err) {
      // Not all Linux compositors support sticky workspaces
    }
  }
}

function notifyModeChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('assistant-mode-changed', {
      expanded: isExpanded,
      pinned: isPinned
    });
  }
  updateTrayMenu();
}

function createWindow() {
  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  buttonPosition = getDefaultButtonPosition(primaryWorkArea);

  mainWindow = new BrowserWindow({
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    x: buttonPosition.x,
    y: buttonPosition.y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    minWidth: BUTTON_SIZE,
    minHeight: BUTTON_SIZE,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: false // allow local Three.js asset/module loading
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    applyAlwaysOnTop(true);
  });

  mainWindow.on('resize', () => {
    if (isExpanded && mainWindow && !mainWindow.isDestroyed()) {
      const [w, h] = mainWindow.getSize();
      if (w >= MIN_EXPANDED_WIDTH && h >= MIN_EXPANDED_HEIGHT) {
        expandedSize = { width: w, height: h };
      }
    }
  });

  // Intercept close so the assistant stays accessible as the always-on-top button
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      if (isExpanded) {
        setExpandedMode(false);
      } else {
        mainWindow.hide();
      }
    }
  });
}

function setExpandedMode(expand) {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const currentBounds = mainWindow.getBounds();
  const workArea = getWorkAreaForPoint({
    x: currentBounds.x + Math.round(currentBounds.width / 2),
    y: currentBounds.y + Math.round(currentBounds.height / 2)
  });

  if (expand) {
    if (!isExpanded) {
      buttonPosition = { x: currentBounds.x, y: currentBounds.y };
    }

    const targetWidth = Math.min(expandedSize.width, workArea.width - EDGE_MARGIN);
    const targetHeight = Math.min(expandedSize.height, workArea.height - EDGE_MARGIN);
    const anchor = buttonPosition || getDefaultButtonPosition(workArea);
    const rawX = anchor.x + BUTTON_SIZE - targetWidth;
    const rawY = anchor.y + BUTTON_SIZE - targetHeight;
    const pos = clampToWorkArea(rawX, rawY, targetWidth, targetHeight, workArea);

    isExpanded = true;
    mainWindow.setMinimumSize(MIN_EXPANDED_WIDTH, MIN_EXPANDED_HEIGHT);
    mainWindow.setResizable(true);
    try {
      mainWindow.setHasShadow(true);
    } catch (err) {
      // Optional on some Linux WMs
    }
    mainWindow.setBounds({
      x: pos.x,
      y: pos.y,
      width: Math.round(targetWidth),
      height: Math.round(targetHeight)
    });
    mainWindow.show();
    mainWindow.focus();
    applyAlwaysOnTop(isPinned);
  } else {
    if (isExpanded) {
      expandedSize = {
        width: Math.max(currentBounds.width, MIN_EXPANDED_WIDTH),
        height: Math.max(currentBounds.height, MIN_EXPANDED_HEIGHT)
      };
    }

    const fallbackPos = {
      x: currentBounds.x + currentBounds.width - BUTTON_SIZE,
      y: currentBounds.y + currentBounds.height - BUTTON_SIZE
    };
    const target = buttonPosition || fallbackPos;
    const pos = clampToWorkArea(target.x, target.y, BUTTON_SIZE, BUTTON_SIZE, workArea);
    buttonPosition = pos;

    isExpanded = false;
    mainWindow.setResizable(false);
    mainWindow.setMinimumSize(BUTTON_SIZE, BUTTON_SIZE);
    try {
      mainWindow.setHasShadow(false);
    } catch (err) {
      // Optional on some Linux WMs
    }
    mainWindow.setBounds({
      x: pos.x,
      y: pos.y,
      width: BUTTON_SIZE,
      height: BUTTON_SIZE
    });
    mainWindow.show();
    applyAlwaysOnTop(true);
  }

  notifyModeChanged();
}

function buildContextMenuTemplate() {
  const isVisible = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible();
  return [
    {
      label: isExpanded ? 'Collapse to Floating Button' : 'Open Assistant',
      accelerator: 'CommandOrControl+Shift+Space',
      click: () => {
        if (!isVisible && mainWindow) mainWindow.show();
        setExpandedMode(!isExpanded);
      }
    },
    {
      label: isVisible ? 'Hide to Tray' : 'Show Floating Button',
      click: () => {
        if (!mainWindow) return;
        if (isVisible) {
          if (isExpanded) setExpandedMode(false);
          mainWindow.hide();
        } else {
          mainWindow.show();
          applyAlwaysOnTop(isExpanded ? isPinned : true);
        }
        updateTrayMenu();
      }
    },
    {
      label: 'Reset Position (Bottom-Right)',
      click: () => resetWindowPosition()
    },
    { type: 'separator' },
    {
      label: 'Always on Top (Expanded)',
      type: 'checkbox',
      checked: isPinned,
      click: (menuItem) => {
        isPinned = menuItem.checked;
        if (isExpanded) {
          applyAlwaysOnTop(isPinned);
        }
        notifyModeChanged();
      }
    },
    { type: 'separator' },
    {
      label: 'Quit',
      accelerator: 'CmdOrCtrl+Q',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ];
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(buildContextMenuTemplate()));
}

function setupTray() {
  try {
    const icon = createDefaultTrayIcon();
    tray = new Tray(icon);
    tray.setToolTip('AURA AI Assistant');
    updateTrayMenu();
    tray.on('click', () => {
      toggleAssistant();
    });
  } catch (err) {
    console.warn('Tray initialization skipped:', err.message);
    tray = null;
  }
}

function toggleAssistant() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) {
    mainWindow.show();
    setExpandedMode(true);
  } else {
    setExpandedMode(!isExpanded);
  }
}

function resetWindowPosition() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  buttonPosition = getDefaultButtonPosition(primaryWorkArea);

  if (isExpanded) {
    const w = Math.min(expandedSize.width, primaryWorkArea.width - EDGE_MARGIN);
    const h = Math.min(expandedSize.height, primaryWorkArea.height - EDGE_MARGIN);
    const pos = clampToWorkArea(
      primaryWorkArea.x + primaryWorkArea.width - w - EDGE_MARGIN,
      primaryWorkArea.y + primaryWorkArea.height - h - EDGE_MARGIN,
      w,
      h,
      primaryWorkArea
    );
    mainWindow.setBounds({ x: pos.x, y: pos.y, width: Math.round(w), height: Math.round(h) });
  } else {
    mainWindow.setBounds({
      x: buttonPosition.x,
      y: buttonPosition.y,
      width: BUTTON_SIZE,
      height: BUTTON_SIZE
    });
  }

  mainWindow.show();
  applyAlwaysOnTop(isExpanded ? isPinned : true);
}

function registerShortcuts() {
  // Alt+Space is often reserved by Windows/GNOME window menus, so also register Ctrl+Shift+Space
  const shortcuts = ['Alt+Space', 'CommandOrControl+Shift+Space'];
  for (const shortcut of shortcuts) {
    try {
      const ok = globalShortcut.register(shortcut, () => {
        toggleAssistant();
      });
      if (!ok) {
        console.warn(`Global shortcut ${shortcut} could not be registered (already in use).`);
      }
    } catch (err) {
      console.warn(`Failed to register ${shortcut}:`, err.message);
    }
  }
}

// IPC Handlers
ipcMain.handle('window-minimize', () => {
  setExpandedMode(false);
});

ipcMain.handle('window-hide', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (isExpanded) setExpandedMode(false);
    mainWindow.hide();
    updateTrayMenu();
  }
});

ipcMain.handle('window-close', () => {
  setExpandedMode(false);
});

ipcMain.handle('window-expand', () => {
  setExpandedMode(true);
  return true;
});

ipcMain.handle('window-collapse', () => {
  setExpandedMode(false);
  return false;
});

ipcMain.handle('window-toggle-mode', () => {
  setExpandedMode(!isExpanded);
  return isExpanded;
});

ipcMain.handle('window-get-mode', () => ({
  expanded: isExpanded,
  pinned: isPinned
}));

ipcMain.handle('window-get-bounds', () => {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null;
});

ipcMain.on('window-set-position', (_event, x, y) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const bounds = mainWindow.getBounds();
  const workArea = getWorkAreaForPoint({ x: Math.round(x), y: Math.round(y) });
  const clamped = clampToWorkArea(x, y, bounds.width, bounds.height, workArea);
  mainWindow.setPosition(clamped.x, clamped.y);
  if (!isExpanded) {
    buttonPosition = clamped;
  }
});

ipcMain.on('show-launcher-menu', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  Menu.buildFromTemplate(buildContextMenuTemplate()).popup({ window: mainWindow });
});

ipcMain.handle('window-toggle-pin', (_event, shouldPin) => {
  isPinned = shouldPin !== undefined ? Boolean(shouldPin) : !isPinned;
  if (isExpanded) {
    applyAlwaysOnTop(isPinned);
  }
  notifyModeChanged();
  return isPinned;
});

ipcMain.handle('window-get-pinned', () => {
  return isExpanded ? isPinned : true;
});

app.whenReady().then(() => {
  createWindow();
  setupTray();
  registerShortcuts();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else if (mainWindow) {
      mainWindow.show();
      applyAlwaysOnTop(isExpanded ? isPinned : true);
    }
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // Keep alive in tray / floating button
  }
});
