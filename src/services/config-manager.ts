import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';

export interface AppConfig {
  startup: {
    launchAtStartup: boolean;
    minimizeToTray: boolean;
  };
  downloads: {
    directory: string;
  };
}

export class ConfigManager {
  private configPath: string;
  private defaultConfig: AppConfig;

  constructor() {
    this.configPath = path.join(app.getPath('userData'), 'config.json');
    this.defaultConfig = {
      startup: {
        launchAtStartup: false,
        minimizeToTray: true
      },
      downloads: {
        directory: path.join(app.getPath('downloads'), 'YTDownloadX')
      }
    };
    this.ensureConfigExists();
  }

  private ensureConfigExists(): void {
    if (!fs.existsSync(this.configPath)) {
      this.saveConfig(this.defaultConfig);
    }
  }

  private loadConfig(): AppConfig {
    try {
      const data = fs.readFileSync(this.configPath, 'utf-8');
      const parsed = JSON.parse(data);
      return {
        startup: { ...this.defaultConfig.startup, ...parsed.startup },
        downloads: { ...this.defaultConfig.downloads, ...parsed.downloads }
      };
    } catch (error) {
      console.error('[ConfigManager] Error al cargar config, usando defaults.', error);
      return this.defaultConfig;
    }
  }

  private saveConfig(config: AppConfig): void {
    try {
      fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), 'utf-8');
    } catch (error) {
      console.error('[ConfigManager] Error al guardar config.', error);
    }
  }

  public getConfig(): AppConfig {
    return this.loadConfig();
  }

  public updateConfig(key: string, value: any): void {
    const config = this.getConfig();
    
    // Mapeo de claves del frontend a la estructura del config
    if (key === 'launchAtStartup') {
      config.startup.launchAtStartup = value;
    } else if (key === 'minimizeToTray') {
      config.startup.minimizeToTray = value;
    } else if (key === 'downloadDirectory') {
      config.downloads.directory = value;
    }
    
    this.saveConfig(config);
  }

  public getDownloadPath(): string {
    return this.getConfig().downloads.directory;
  }

  public setDownloadPath(newPath: string): void {
    const config = this.getConfig();
    config.downloads.directory = newPath;
    this.saveConfig(config);
  }
}