import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import { app } from 'electron';
import https from 'https';
import extract from 'extract-zip';
import { logger } from './logger';

export class BinaryManager {
  private binariesDir: string;
  private tempDir: string;
  private abortController: AbortController | null = null;

  constructor() {
    this.binariesDir = path.join(app.getPath('userData'), 'binaries');
    this.tempDir = path.join(app.getPath('temp'), 'nexa_binaries_temp');
  }

  public getBinaryPath(binaryName: 'yt-dlp' | 'ffmpeg' | 'aria2c'): string {
    const ext = process.platform === 'win32' ? '.exe' : '';
    return path.join(this.binariesDir, `${binaryName}${ext}`);
  }

  public async checkBinaries(): Promise<{ allInstalled: boolean; missing: string[] }> {
    const binaries = ['yt-dlp', 'ffmpeg', 'aria2c'];
    const missing: string[] = [];

    // Asegurar que la carpeta existe
    await fsPromises.mkdir(this.binariesDir, { recursive: true });
    logger.info(`[BINARY] Verificando estado de binarios en: ${this.binariesDir}`);

    for (const bin of binaries) {
      const binPath = this.getBinaryPath(bin as any);
      try {
        const stats = await fsPromises.stat(binPath);
        
        // Regla estricta: debe existir y pesar más de 1MB para ser considerado válido
        if (stats.size < 1024 * 1024) {
          logger.warn(`[BINARY] INVALIDO: ${bin} existe pero está corrupto o incompleto (${(stats.size / 1024 / 1024).toFixed(2)} MB).`);
          missing.push(bin);
        } else {
          logger.info(`[BINARY] VALIDADO: ${bin} (${(stats.size / 1024 / 1024).toFixed(2)} MB).`);
        }
      } catch (err) {
        logger.warn(`[BINARY] FALTANTE: ${bin} no se encuentra en la ruta esperada.`);
        missing.push(bin);
      }
    }

    const allInstalled = missing.length === 0;
    
    if (allInstalled) {
      logger.info('[BINARY] ESTADO: Todos los binarios estan instalados y listos para usar.');
    } else {
      logger.warn(`[BINARY] ESTADO: Se requiere instalacion. Faltantes o invalidos: [${missing.join(', ')}]`);
    }

    return { allInstalled, missing };
  }

  public async installBinary(name: string, onProgress?: (progress: number) => void): Promise<boolean> {
    logger.info(`[BINARY] INICIO: Solicitud de instalación para: ${name}`);
    
    const validNames = ['yt-dlp', 'ffmpeg', 'aria2c', 'all'];
    const safeName = validNames.includes(name.toLowerCase()) ? name.toLowerCase() : 'all';
    logger.info(`[BINARY] PASO 1: Nombre normalizado a: ${safeName}`);

    await fsPromises.mkdir(this.binariesDir, { recursive: true });
    await fsPromises.mkdir(this.tempDir, { recursive: true });
    logger.info(`[BINARY] PASO 2: Directorios temporales y finales asegurados.`);

    try {
      if (safeName === 'all' || safeName === 'yt-dlp') {
        logger.info('[BINARY] PASO 3A: Iniciando descarga de yt-dlp...');
        await this.downloadAndProcessDirect('yt-dlp', onProgress);
      }
      if (safeName === 'all' || safeName === 'ffmpeg') {
        logger.info('[BINARY] PASO 3B: Iniciando descarga de ffmpeg...');
        await this.downloadAndExtract('ffmpeg', 'https://github.com/GyanD/codexffmpeg/releases/download/7.1/ffmpeg-7.1-essentials_build.zip', onProgress);
      }
      if (safeName === 'all' || safeName === 'aria2c') {
        logger.info('[BINARY] PASO 3C: Iniciando descarga de aria2c...');
        await this.downloadAndExtract('aria2c', 'https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip', onProgress);
      }
      
      logger.success(`[BINARY] EXITO: Instalacion de ${safeName.toUpperCase()} completada.`);
      return true;
    } catch (error: any) {
      logger.error(`[BINARY] FALLO: La instalacion de ${safeName} se detuvo. Motivo: ${error.message}`);
      throw error; // Esto es crucial para que main.ts lo capture
    } finally {
      await this.cleanupTemp();
      this.abortController = null;
    }
  }

  private async downloadAndProcessDirect(binaryName: 'yt-dlp', onProgress?: (progress: number) => void): Promise<void> {
    const url = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
    const finalPath = this.getBinaryPath(binaryName);
    const tempPath = path.join(this.tempDir, `${binaryName}.exe`);

    logger.info(`[BINARY] -> Descargando directo a: ${tempPath}`);
    await this.downloadFile(url, tempPath, onProgress);
    
    logger.info(`[BINARY] -> Validando y moviendo: ${tempPath} a ${finalPath}`);
    await this.validateAndMove(tempPath, finalPath, binaryName);
  }

  private async downloadAndExtract(binaryName: 'ffmpeg' | 'aria2c', url: string, onProgress?: (progress: number) => void): Promise<void> {
    const zipPath = path.join(this.tempDir, `${binaryName}.zip`);
    const extractDir = path.join(this.tempDir, `${binaryName}_extracted`);
    const finalPath = this.getBinaryPath(binaryName);
    const targetFileName = `${binaryName}.exe`;

    logger.info(`[BINARY] -> Descargando ZIP a: ${zipPath}`);
    await this.downloadFile(url, zipPath, onProgress);

    logger.info(`[BINARY] -> Extrayendo ZIP en: ${extractDir}`);
    try {
      await extract(zipPath, { dir: extractDir });
    } catch (extractError: any) {
      throw new Error(`Fallo al extraer ZIP. Verifica que 'extract-zip' este instalado (npm install extract-zip). Detalle: ${extractError.message}`);
    }

    logger.info(`[BINARY] -> Buscando ${targetFileName} recursivamente...`);
    const foundPath = await this.findFileRecursively(extractDir, targetFileName);
    
    if (!foundPath) {
      throw new Error(`No se encontro ${targetFileName} dentro del ZIP. La estructura del archivo pudo haber cambiado.`);
    }

    logger.info(`[BINARY] -> Archivo encontrado en: ${foundPath}`);
    logger.info(`[BINARY] -> Validando y moviendo a: ${finalPath}`);
    await this.validateAndMove(foundPath, finalPath, binaryName);
  }

  private async findFileRecursively(dir: string, fileName: string): Promise<string | null> {
    try {
      const entries = await fsPromises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const found = await this.findFileRecursively(fullPath, fileName);
          if (found) return found;
        } else if (entry.name.toLowerCase() === fileName.toLowerCase()) {
          return fullPath;
        }
      }
    } catch (error) {
      logger.warn(`[BINARY] Error en busqueda recursiva: ${error}`);
    }
    return null;
  }

  private async validateAndMove(sourcePath: string, destPath: string, binaryName: string): Promise<void> {
    const stats = await fsPromises.stat(sourcePath);
    if (stats.size < 1024 * 1024) {
      throw new Error(`El binario ${binaryName} esta corrupto o fue bloqueado por antivirus (Tamaño: ${stats.size} bytes).`);
    }
    
    await fsPromises.rename(sourcePath, destPath);
    logger.success(`[BINARY] -> ${binaryName} movido exitosamente a la carpeta final.`);
  }

  private async downloadFile(
    url: string, 
    destPath: string, 
    onProgress?: (progress: number) => void, 
    redirectCount = 0
  ): Promise<void> {
    if (redirectCount > 5) {
      throw new Error('Demasiadas redirecciones HTTP. La URL puede ser invalida.');
    }

    return new Promise((resolve, reject) => {
      this.abortController = new AbortController();
      
      logger.info(`[BINARY] -> Conectando a: ${url} (Intento #${redirectCount + 1})`);
      
      const request = https.get(url, {
        headers: { 
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': '*/*'
        }
      }, (response) => {
        // MANEJO EXPLÍCITO DE REDIRECCIONES (301, 302, 307, 308)
        if ([301, 302, 307, 308].includes(response.statusCode || 0)) {
          const redirectUrl = response.headers.location;
          if (!redirectUrl) {
            reject(new Error(`Redireccion HTTP ${response.statusCode} sin header 'Location'.`));
            return;
          }
          logger.info(`[BINARY] -> Redireccion detectada (${response.statusCode}). Siguiendo a: ${redirectUrl}`);
          response.destroy();
          this.downloadFile(redirectUrl, destPath, onProgress, redirectCount + 1)
            .then(resolve)
            .catch(reject);
          return;
        }

        // Respuesta final (debe ser 200 OK)
        if (response.statusCode !== 200) {
          reject(new Error(`Fallo en la descarga: Codigo de estado ${response.statusCode}`));
          return;
        }

        const totalSize = parseInt(response.headers['content-length'] || '0', 10);
        let downloadedSize = 0;

        logger.info(`[BINARY] -> Respuesta 200 OK. Tamano declarado: ${(totalSize / 1024 / 1024).toFixed(2)} MB`);

        const fileStream = fs.createWriteStream(destPath);
        
        response.on('data', (chunk: Buffer) => {
          downloadedSize += chunk.length;
          if (onProgress && totalSize > 0) {
            onProgress(Math.round((downloadedSize / totalSize) * 100));
          }
        });

        response.pipe(fileStream);

        fileStream.on('finish', () => {
          fileStream.close();
          
          // DIAGNÓSTICO CRÍTICO: Verificar tamaño real escrito en disco
          try {
            const stats = fs.statSync(destPath);
            const sizeMB = (stats.size / 1024 / 1024).toFixed(2);
            logger.info(`[BINARY] -> Archivo escrito en disco. Tamano real: ${sizeMB} MB`);
            
            if (stats.size < 1024 * 100) { // Menos de 100KB es sospechoso
              reject(new Error(`Archivo descargado es sospechosamente pequeno (${stats.size} bytes). Posible fallo de red o proxy.`));
              return;
            }
          } catch (statErr: any) {
            reject(new Error(`No se pudo verificar el tamano del archivo: ${statErr.message}`));
            return;
          }
          
          resolve();
        });

        fileStream.on('error', (err: any) => {
          fsPromises.unlink(destPath).catch(() => {});
          reject(new Error(`Error de escritura en disco: ${err.message}`));
        });
      });

      request.on('error', (err: any) => {
        reject(new Error(`Error de red: ${err.message}`));
      });

      this.abortController.signal.addEventListener('abort', () => {
        request.destroy();
        reject(new Error('Descarga cancelada por el usuario'));
      });
    });
  }

  private async cleanupTemp(): Promise<void> {
    try {
      await fsPromises.rm(this.tempDir, { recursive: true, force: true });
    } catch (error) {
      logger.warn(`[BINARY] No se pudo limpiar la carpeta temporal: ${error}`);
    }
  }

  public async resetBinaries(): Promise<void> {
    logger.warn('[BINARY] Iniciando reinicio total...');
    await fsPromises.rm(this.binariesDir, { recursive: true, force: true });
    await fsPromises.mkdir(this.binariesDir, { recursive: true });
    logger.success('[BINARY] Carpeta de binarios reiniciada.');
  }

  public getStatus() { return this.checkBinaries(); }
  public stopBinaryInstall(name: string) {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }
  public cleanAll() { return this.resetBinaries(); }
}

export const binaryManager = new BinaryManager();