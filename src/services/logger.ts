// src/services/logger.ts
import { BrowserWindow } from "electron";

export type LogLevel = "info" | "success" | "warn" | "error" | "system";

export interface LogEntry {
  level: LogLevel;
  message: string;
  timestamp: string;
}

class LoggerService {
  private mainWindow: BrowserWindow | null = null;
  private maxLogs = 500; // Evitar fugas de memoria en el DOM

  setWindow(window: BrowserWindow) {
    this.mainWindow = window;
  }

  private sendToRenderer(entry: LogEntry) {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send("app-log", entry);
    }
    // También lo imprimimos en la consola de desarrollo de Node/Electron
    const consoleMethod =
      entry.level === "error"
        ? "error"
        : entry.level === "warn"
        ? "warn"
        : "log";
    console[consoleMethod](
      `[NexaEngineX] [${entry.level.toUpperCase()}] ${entry.message}`
    );
  }

  log(level: LogLevel, message: string) {
    const entry: LogEntry = {
      level,
      message,
      timestamp: new Date().toISOString(),
    };
    this.sendToRenderer(entry);
  }

  info(message: string) {
    this.log("info", message);
  }
  success(message: string) {
    this.log("success", message);
  }
  warn(message: string) {
    this.log("warn", message);
  }
  error(message: string) {
    this.log("error", message);
  }
  system(message: string) {
    this.log("system", message);
  }
}

export const logger = new LoggerService();
