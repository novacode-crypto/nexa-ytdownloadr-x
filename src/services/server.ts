import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';
import * as http from 'http';
import { app } from 'electron';
import { pipeline } from 'stream/promises';

interface BinaryConfig {
  name: string;
  url: string;
  isZip: boolean;
}

export class BinaryManager {
  private binDir: string;
  private abortController: AbortController | null = null;

  constructor() {
    this.binDir = path.join(app.getPath('userData'), 'binaries');
    if (!fs.existsSync(this.binDir)) {
      fs.mkdirSync(this.binDir, { recursive: true });
    }
  }

  private getBinariesConfig(): BinaryConfig[] {
    return [
      {
        name: 'yt-dlp',
        url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
        isZip: false
      },
      {
        name: 'aria2c',
        url: 'https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip',
        isZip: true
      },
      {
        name: 'ffmpeg',
        url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
        isZip: true
      }
    ];
  }

  // NUEVO MÉTODO: Permite a server.ts y al frontend consultar el estado de los binarios
  public getStatus(): { isInstalled: boolean; missing: string[] } {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const required = [`yt-dlp${ext}`, `ffmpeg${ext}`, `aria2c${ext}`];
    const missing: string[] = [];

    for (const bin of required) {
      const binPath = path.join(this.binDir, bin);
      // Verifica existencia y que el archivo no esté corrupto (< 1MB)
      if (!fs.existsSync(binPath) || fs.statSync(binPath).size < 1024 * 1024) {
        missing.push(bin);
      }
    }

    return {
      isInstalled: missing.length === 0,
      missing
    };
  }

  public async ensureBinaries(onProgress?: (percent: number) => void): Promise<void> {
    const configs = this.getBinariesConfig();
    this.abortController = new AbortController();

    for (const config of configs) {
      const targetPath = path.join(this.binDir, config.isZip ? `${config.name}.zip` : `${config.name}${process.platform === 'win32' ? '.exe' : ''}`);
      
      // Si ya existe y es válido (> 1MB), saltar descarga
      if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > 1024 * 1024) {
        continue;
      }

      await this.downloadFile(config.url, targetPath, onProgress);
      
      // Nota: La extracción de ZIPs debe manejarse aquí si isZip es true.
      // Se asume que tienes una función extractZip(targetPath, this.binDir) implementada.
      if (config.isZip) {
        // await this.extractZip(targetPath, this.binDir);
        // fs.unlinkSync(targetPath); // Limpiar el ZIP después de extraer
      }
    }
    
    await this.cleanup();
  }

  private downloadFile(url: string, dest: string, onProgress?: (percent: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const file = fs.createWriteStream(dest);
      
      const options = {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36',
          'Accept': 'application/octet-stream'
        },
        signal: this.abortController?.signal
      };

      const request = (url.startsWith('https') ? https : http).get(url, options, async (response) => {
        if (response.statusCode === 302 || response.statusCode === 301) {
          file.close();
          resolve(this.downloadFile(response.headers.location!, dest, onProgress));
          return;
        }

        if (response.statusCode !== 200) {
          file.close();
          fs.unlink(dest, () => {});
          reject(new Error(`Fallo en la descarga: ${response.statusCode} ${response.statusMessage}`));
          return;
        }

        const totalSize = parseInt(response.headers['content-length'] || '0', 10);
        let downloadedSize = 0;

        response.on('data', (chunk: Buffer) => {
          downloadedSize += chunk.length;
          if (onProgress && totalSize > 0) {
            const percent = Math.round((downloadedSize / totalSize) * 100);
            onProgress(percent);
          }
        });

        try {
          await pipeline(response, file);
          
          const stats = fs.statSync(dest);
          if (stats.size < 1024 * 1024) {
            throw new Error('El archivo descargado es demasiado pequeño (< 1MB), posible corrupción.');
          }
          
          resolve();
        } catch (err) {
          file.close();
          fs.unlink(dest, () => {});
          reject(err);
        }
      });

      request.on('error', (err) => {
        file.close();
        fs.unlink(dest, () => {});
        reject(err);
      });

      request.on('abort', () => {
        file.close();
        fs.unlink(dest, () => {});
        reject(new Error('Descarga cancelada por el usuario.'));
      });
    });
  }

  public cancelDownload() {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  public async cleanup() {
    const files = fs.readdirSync(this.binDir);
    for (const file of files) {
      if (file.endsWith('.zip') || file.endsWith('.tmp')) {
        fs.unlinkSync(path.join(this.binDir, file));
      }
    }
  }

  public async resetBinaries() {
    this.cancelDownload();
    const files = fs.readdirSync(this.binDir);
    for (const file of files) {
      fs.unlinkSync(path.join(this.binDir, file));
    }
  }
}