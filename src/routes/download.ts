import { Router, Request, Response } from 'express';
import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import { app } from 'electron';
import { randomUUID } from 'crypto';
import fs from 'fs/promises';
import { logger } from '../services/logger';

const router = Router();

interface DownloadJob {
  id: string;
  url: string;
  type: 'video' | 'audio';
  quality: string;
  progress: number;
  speed: string;
  status: 'pending' | 'downloading' | 'completed' | 'error' | 'cancelled';
  errorMessage?: string;
  process?: ChildProcess;
}

const activeDownloads = new Map<string, DownloadJob>();
const sseClients = new Map<string, Response[]>();

const getBinaryPath = (binaryName: string): string => {
  const binariesDir = path.join(app.getPath('userData'), 'binaries');
  const ext = process.platform === 'win32' ? '.exe' : '';
  return path.join(binariesDir, `${binaryName}${ext}`);
};

const broadcast = (downloadId: string, data: any) => {
  const clients = sseClients.get(downloadId) || [];
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  clients.forEach((res) => {
    try { res.write(payload); } catch (error) {}
  });
};

// ═══════════════════════════════════════════════════════════════
// FUNCIÓN PARA MATAR EL ÁRBOL DE PROCESOS (yt-dlp + aria2c)
// ═══════════════════════════════════════════════════════════════
function killProcessTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      try { process.kill(-pid, 'SIGKILL'); }
      catch { process.kill(pid, 'SIGKILL'); }
    }
  } catch (err: any) {
    logger.warn(`[DOWNLOAD] No se pudo matar el árbol de procesos PID ${pid}: ${err.message}`);
  }
}

router.get('/health', (_req: Request, res: Response) => {
  logger.info('[SYSTEM] Health check recibido desde la extension.');
  res.json({ status: 'ok', version: '1.0.0', timestamp: new Date().toISOString() });
});

router.post('/start', async (req: Request, res: Response) => {
  try {
    const { url, type, quality } = req.body;
    if (!url || !type || !quality) return res.status(400).json({ error: 'Faltan parametros: url, type, quality' });
    if (!url.startsWith('http://') && !url.startsWith('https://')) return res.status(400).json({ error: 'URL invalida' });

    const downloadId = randomUUID();
    const baseDownloadPath = app.getPath('downloads');
    const baseFolder = path.join(baseDownloadPath, 'YTDownloadX');
    const targetFolder = path.join(baseFolder, type === 'video' ? 'video' : 'audio');
    const outputTemplate = path.join(targetFolder, '%(title)s.%(ext)s');
    
    logger.info(`[DOWNLOAD] Solicitud: ${type.toUpperCase()} (${quality}) | ID: ${downloadId}`);
    await fs.mkdir(targetFolder, { recursive: true });

    const job: DownloadJob = { id: downloadId, url, type, quality, progress: 0, speed: '0 B/s', status: 'pending' };
    activeDownloads.set(downloadId, job);

    const ytDlpPath = getBinaryPath('yt-dlp');
    const ffmpegPath = getBinaryPath('ffmpeg');
    const aria2cPath = getBinaryPath('aria2c');

    const missingBinaries: string[] = [];
    try { await fs.access(ytDlpPath); } catch { missingBinaries.push('yt-dlp'); }
    try { await fs.access(ffmpegPath); } catch { missingBinaries.push('ffmpeg'); }
    try { await fs.access(aria2cPath); } catch { missingBinaries.push('aria2c'); }

    if (missingBinaries.length > 0) {
      logger.error(`[DOWNLOAD] Binarios no encontrados: [${missingBinaries.join(', ')}]`);
      return res.status(500).json({ error: 'Binarios no encontrados. Descárgalos desde la configuración.' });
    }

    const args = [
      url, '--no-mtime', '--ffmpeg-location', ffmpegPath,
      '--external-downloader', aria2cPath, '--external-downloader-args', 'aria2c:-x 16 -s 16 -k 1M',
      '-o', outputTemplate, '--newline'
    ];

    if (type === 'video') {
      const height = quality.replace('p', '').trim();
      args.push('-f', `bestvideo[height<=${height}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${height}]+bestaudio/best`, '--merge-output-format', 'mp4');
    } else {
      let audioFormat = 'bestaudio';
      if (quality === 'MEDIUM') audioFormat = 'bestaudio[abr<=128]';
      if (quality === 'LOW') audioFormat = 'bestaudio[abr<=64]';
      args.push('-f', audioFormat, '-x', '--audio-format', 'mp3');
    }

    const proc = spawn(ytDlpPath, args, { windowsHide: true, shell: false, detached: process.platform !== 'win32' });

    job.process = proc;
    job.status = 'downloading';
    broadcast(downloadId, job);

    const processOutput = (data: Buffer) => {
      const output = data.toString('utf8').trim();
      // CORRECCIÓN: Regex escapado correctamente para que la barra sí avance
      const percentMatch = output.match(/\[download\]\s+(\d+\.?\d*)%/i);
      const speedMatch = output.match(/at\s+([0-9.]+[A-Za-z]+\/s)/i);

      if (percentMatch) job.progress = parseFloat(percentMatch[1]);
      if (speedMatch) job.speed = speedMatch[1].trim();

      if (percentMatch || speedMatch) {
        broadcast(downloadId, { id: job.id, status: job.status, progress: job.progress, speed: job.speed });
      }
    };

    proc.stdout.on('data', processOutput);
    proc.stderr.on('data', processOutput);

    proc.on('close', (code) => {
      if (code === 0 || code === null) {
        job.status = 'completed'; job.progress = 100; job.speed = 'Finalizado';
        logger.success(`[DOWNLOAD] Completada: ${type.toUpperCase()} (ID: ${downloadId})`);
      } else {
        job.status = 'error'; job.errorMessage = `Codigo de salida ${code}`;
        logger.error(`[DOWNLOAD] Fallo en el proceso (ID: ${downloadId}). Codigo: ${code}`);
      }
      delete job.process;
      broadcast(downloadId, job);
      setTimeout(() => {
        const clients = sseClients.get(downloadId) || [];
        clients.forEach(res => res.end());
        sseClients.delete(downloadId);
        activeDownloads.delete(downloadId);
      }, 3000);
    });

    proc.on('error', (err: any) => {
      job.status = 'error'; job.errorMessage = err.message;
      logger.error(`[DOWNLOAD] Error critico del proceso (ID: ${downloadId}): ${err.message}`);
      delete job.process;
      broadcast(downloadId, job);
    });

    res.json({ success: true, downloadId, message: 'Descarga iniciada correctamente' });
  } catch (error: any) {
    logger.error(`[SYSTEM] Error interno al iniciar descarga: ${error.message}`);
    res.status(500).json({ error: error.message || 'Error interno del servidor' });
  }
});

router.get('/progress/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  if (!activeDownloads.has(id)) return res.status(404).json({ error: 'Descarga no encontrada' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const clients = sseClients.get(id) || [];
  clients.push(res);
  sseClients.set(id, clients);

  const currentJob = activeDownloads.get(id);
  if (currentJob) res.write(`data: ${JSON.stringify(currentJob)}\n\n`);

  req.on('close', () => {
    const updatedClients = (sseClients.get(id) || []).filter(clientRes => clientRes !== res);
    if (updatedClients.length === 0) sseClients.delete(id);
    else sseClients.set(id, updatedClients);
  });
});

router.post('/cancel/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const job = activeDownloads.get(id);

  if (job && job.process && job.process.pid) {
    const pid = job.process.pid;
    logger.warn(`[DOWNLOAD] Cancelación solicitada (ID: ${id}). Matando árbol de procesos PID: ${pid}`);
    
    killProcessTree(pid);

    job.status = 'cancelled';
    job.errorMessage = 'Cancelado por el usuario';
    delete job.process;
    broadcast(id, job);

    setTimeout(() => {
      const clients = sseClients.get(id) || [];
      clients.forEach(r => r.end());
      sseClients.delete(id);
      activeDownloads.delete(id);
    }, 1000);

    res.json({ success: true, message: 'Descarga cancelada y procesos terminados' });
  } else {
    res.status(404).json({ error: 'Descarga no encontrada o ya finalizada' });
  }
});

export default router;