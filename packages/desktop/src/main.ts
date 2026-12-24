import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, Menu, nativeImage, shell, Tray } from "electron";
import { startDaemon, type DaemonHandle } from "@agentroom/daemon";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let daemonHandle: DaemonHandle | null = null;
let isQuitting = false;

function resolveBundledPath(...segments: string[]): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, ...segments);
  }
  return path.resolve(import.meta.dirname, "..", "resources", ...segments);
}

function getGuiDistPath(): string {
  const bundled = resolveBundledPath("gui");
  if (fs.existsSync(path.join(bundled, "index.html"))) {
    return bundled;
  }
  return path.resolve(import.meta.dirname, "..", "..", "gui", "dist");
}

function getMcpEntryPath(): string {
  const bundled = resolveBundledPath("mcp", "discord-agent-mcp.mjs");
  if (fs.existsSync(bundled)) {
    return bundled;
  }
  return path.resolve(import.meta.dirname, "..", "..", "mcp", "dist", "index.js");
}

function loadAppIcon() {
  const iconPath = resolveBundledPath("icon.png");
  if (fs.existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) return img;
  }
  return undefined;
}

function showOrCreateWindow(url: string): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: "VibeSync — Multi-Agent Control Plane",
    backgroundColor: "#020617",
    icon: loadAppIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Open external links in default system browser instead of inside Electron
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith("http://127.0.0.1") || target.startsWith("http://localhost")) {
      return { action: "allow" };
    }
    void shell.openExternal(target);
    return { action: "deny" };
  });

  // Hide to tray on close so the Discord daemon keeps running in the background
  mainWindow.on("close", (evt) => {
    if (!isQuitting && tray) {
      evt.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(url);
}

function createTray(url: string): void {
  const icon = loadAppIcon();
  if (!icon) return;
  const trayIcon = icon.resize({ width: 16, height: 16 });
  tray = new Tray(trayIcon);
  tray.setToolTip("VibeSync — AgentRoom Daemon");

  const menu = Menu.buildFromTemplate([
    {
      label: "Show VibeSync",
      click: () => showOrCreateWindow(url),
    },
    {
      label: "Open in Browser",
      click: () => void shell.openExternal(url),
    },
    { type: "separator" },
    {
      label: "Quit VibeSync",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.on("double-click", () => showOrCreateWindow(url));
}

async function bootstrap(): Promise<void> {
  // Single-instance lock so launching the .exe again focuses the existing window
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return;
  }

  app.on("second-instance", () => {
    if (daemonHandle) {
      showOrCreateWindow(daemonHandle.url);
    }
  });

  await app.whenReady();

  // Start the persistent Fastify + Discord + SQLite daemon in-process (or attach if already running)
  const useMock = process.argv.includes("--mock");
  daemonHandle = await startDaemon({
    mock: useMock,
    guiDistPath: getGuiDistPath(),
    mcpEntryPath: getMcpEntryPath(),
    registerProcessSignals: false,
  });

  createTray(daemonHandle.url);
  showOrCreateWindow(daemonHandle.url);

  app.on("activate", () => {
    if (daemonHandle) {
      showOrCreateWindow(daemonHandle.url);
    }
  });

  app.on("before-quit", (evt) => {
    if (isQuitting && daemonHandle && !daemonHandle.alreadyRunning) {
      const handle = daemonHandle;
      daemonHandle = null;
      evt.preventDefault();
      void handle.stop().finally(() => {
        app.quit();
      });
    }
  });

  app.on("window-all-closed", () => {
    // Keep alive in system tray on Windows/macOS unless Quit was clicked
    if (process.platform !== "darwin" && !tray) {
      isQuitting = true;
      app.quit();
    }
  });
}

void bootstrap().catch((err) => {
  console.error("[vibesync-desktop] Fatal startup error:", err);
  isQuitting = true;
  app.quit();
});
