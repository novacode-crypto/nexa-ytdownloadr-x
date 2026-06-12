import { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, dialog, shell } from 'electron';
import express from 'express';
import cors from 'cors';
import * as path from 'path';
import * as http from 'http';
import { BinaryManager } from './services/binary-manager';
import { ConfigManager } from './services/config-manager';
import { logger } from './services/logger'; // <-- NUEVO
import downloadRoutes from './routes/download';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let serverInstance: http.Server | null = null;
let isQuitting = false;

const binaryManager = new BinaryManager();
const configManager = new ConfigManager();
const PORT = 7777;

// ============================================================================
// 1. SERVIDOR EXPRESS
// ============================================================================
const setupExpress = () => {
  const appExpress = express();
  appExpress.use(cors());
  appExpress.use(express.json());

  appExpress.get('/api/health', (req, res) => {
    logger.info(`Health check solicitado desde ${req.ip}`);
    res.json({ status: 'ok', version: app.getVersion(), timestamp: new Date().toISOString() });
  });

  appExpress.use('/api/download', downloadRoutes);

  serverInstance = appExpress.listen(PORT, '127.0.0.1', () => {
    logger.success('[SYSTEM] Servidor backend activo en http://127.0.0.1:7777');
  }).on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      logger.error('[SYSTEM] Error: El puerto 7777 ya esta en uso.');
    } else {
      logger.error(`[SYSTEM] Error al iniciar el servidor: ${err.message}`);
    }
  });
};

// ============================================================================
// 2. VENTANA PRINCIPAL
// ============================================================================
const createWindow = () => {
  mainWindow = new BrowserWindow({
    width: 1024,
    height: 768,
    minWidth: 800,
    minHeight: 600,
    frame: false,
    backgroundColor: '#0f172a',
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
    icon: path.join(__dirname, '../assets/icon.png')
  });

  // Conectar la ventana al logger
  logger.setWindow(mainWindow);
  logger.system('Ventana principal inicializada');

  mainWindow.loadFile(path.join(__dirname, '../assets/settings.html'));
  
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    logger.success('Interfaz de usuario cargada correctamente');
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
};

// ============================================================================
// 3. SYSTEM TRAY
// ============================================================================
const createTray = () => {
  const iconPath = path.join(__dirname, '../assets/icon.png');
  try {
    tray = new Tray(nativeImage.createFromPath(iconPath));
  } catch (error) {
    tray = new Tray(nativeImage.createEmpty());
  }
  
  tray.setToolTip('NexaEngineX');
  
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Mostrar/Ocultar',
      click: () => {
        if (mainWindow) {
          mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
        }
      }
    },
    {
      label: 'Abrir Carpeta de Descargas',
      click: async () => {
        const downloadPath = configManager.getDownloadPath();
        await shell.openPath(downloadPath);
      }
    },
    { type: 'separator' },
    {
      label: 'Salir',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
  
  tray.on('click', () => {
    if (mainWindow) {
      mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
    }
  });
};

// ============================================================================
// 4. IPC HANDLERS
// ============================================================================
const setupIpc = () => {
  ipcMain.on('window-minimize', () => mainWindow?.minimize());
  ipcMain.on('window-maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });
  ipcMain.on('window-close', () => mainWindow?.close());

  ipcMain.handle('get-config', async () => configManager.getConfig());
  ipcMain.on('update-config', (_event, key: string, value: any) => configManager.updateConfig(key, value));
  
  ipcMain.handle('select-download-path', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory'], title: 'Seleccionar carpeta' });
    if (!result.canceled && result.filePaths.length > 0) {
      const newPath = result.filePaths[0];
      configManager.setDownloadPath(newPath);
      logger.info(`[SYSTEM] Ruta de descarga actualizada a: ${newPath}`);
      return newPath;
    }
    return null;
  });

  ipcMain.handle('check-binaries-status', async () => binaryManager.getStatus());
  
  ipcMain.handle('install-binary', async (event, name: string) => {
    try {
      logger.info(`[SYSTEM] IPC: Iniciando instalación de binario solicitado: ${name}`);
      
      // Llamamos al manager con una función de progreso que podríamos emitir al frontend si fuera necesario
      const result = await binaryManager.installBinary(name, (progress) => {
        // Opcional: emitir progreso a la ventana de configuración si tienes un webContents.send configurado
        // event.sender.send('binary-progress', progress);
      });
      
      logger.success(`[SYSTEM] IPC: Instalación de ${name} completada con éxito.`);
      return { success: true, message: 'Binarios instalados correctamente' };
    } catch (error: any) {
      // AQUÍ ESTÁ LA CLAVE: Si falla, lo registramos en la Terminal PRO y lo devolvemos a la UI
      logger.error(`[SYSTEM] IPC: FALLO CRÍTICO al instalar ${name}. Detalle: ${error.message}`);
      return { success: false, error: error.message || 'Error desconocido durante la instalación' };
    }
  });

  ipcMain.handle('stop-binary-install', async (_event, name: string) => {
    logger.warn(`Instalación de ${name} detenida por el usuario.`);
    binaryManager.stopBinaryInstall(name);
    return true;
  });

  ipcMain.handle('clean-all-binaries', async () => {
    logger.info('[BINARY] Iniciando limpieza de residuos y binarios...');
    await binaryManager.cleanAll();
    logger.success('[BINARY] Limpieza de binarios completada exitosamente.');
    return true;
  });

  ipcMain.on('open-extension-folder', () => {
    const extPath = path.join(app.getAppPath(), 'extension-build');
    const fs = require('fs');
    if (!fs.existsSync(extPath)) fs.mkdirSync(extPath, { recursive: true });
    shell.openPath(extPath);
  });

  ipcMain.handle('get-binary-version', async (_event, name: string): Promise<string> => {
    return new Promise((resolve) => {
      try {
        const { exec } = require('child_process');
        const binPath = path.join(app.getPath('userData'), 'binaries', name + (process.platform === 'win32' ? '.exe' : ''));
        const flag = name === 'ffmpeg' ? '-version' : '--version';
        
        // Tipado explícito para evitar el error "implicit any"
        exec(`"${binPath}" ${flag}`, (error: Error | null, stdout: string) => {
          if (error) {
            resolve('Desconocida');
            return;
          }
          // Extraer versión de forma segura
          const versionMatch = stdout.match(/(?:version|yt-dlp)\s+([0-9.]+)/i) || stdout.match(/ffmpeg version\s+([0-9.]+)/i);
          resolve(versionMatch ? versionMatch[1] : stdout.split('\n')[0].trim());
        });
      } catch { 
        resolve('Desconocida'); 
      }
    });
  });
};

// ============================================================================
// 5. CICLO DE VIDA
// ============================================================================
app.whenReady().then(() => {
  setupExpress();
  createWindow();
  createTray();
  setupIpc();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  if (serverInstance) serverInstance.close();
});