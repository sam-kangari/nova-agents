// Application menu and macOS menu bar tray.
import { BrowserWindow, Menu, nativeImage, Tray } from "electron";
import type { MenuItemConstructorOptions } from "electron";

/** The window listens for this event itself, so no bridge call is needed. */
function showShortcuts(): void {
  const window = BrowserWindow.getAllWindows()[0];
  if (!window) return;
  window.show();
  void window.webContents.executeJavaScript('dispatchEvent(new Event("nova:shortcuts"))').catch(() => {});
}

export function installAppMenu(onRequestQuit: () => void): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: "Nova Agents",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        {
          label: "Quit Nova Agents",
          accelerator: "Command+Q",
          click: () => onRequestQuit(),
        },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { type: "separator" },
        { role: "front" },
      ],
    },
    {
      role: "help",
      submenu: [{ label: "Keyboard Shortcuts", click: showShortcuts }],
    },
  ];
  if (process.platform !== "darwin") {
    template[0] = { label: "File", submenu: [
      { label: "Quit Nova Agents", accelerator: "Ctrl+Q", click: onRequestQuit },
    ] };
    template[3] = { label: "Window", submenu: [{ role: "minimize", accelerator: "Ctrl+M" }] };
    // Text fields handle standard shortcuts; the terminal needs Ctrl+C and Ctrl+A.
    for (const item of template[1]!.submenu as MenuItemConstructorOptions[]) {
      item.registerAccelerator = item.role === "copy" || item.role === "paste";
      if (item.role === "copy") item.accelerator = "Ctrl+Shift+C";
      if (item.role === "paste") item.accelerator = "Ctrl+Shift+V";
    }
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Creates a crisp 16x16 template icon (4-point star) for the macOS menu bar. */
function trayIcon(): Electron.NativeImage {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4, 0);
  const cx = 7.5;
  const cy = 7.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.abs(x - cx) / 6.5;
      const dy = Math.abs(y - cy) / 6.5;
      // Astroid / 4-point star silhouette.
      const d = Math.pow(dx, 0.7) + Math.pow(dy, 0.7);
      if (d <= 1.0) {
        const idx = (y * size + x) * 4;
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 255;
      }
    }
  }
  const image = nativeImage.createFromBuffer(buf, { width: size, height: size, scaleFactor: 1 });
  image.setTemplateImage(true);
  return image;
}

export class AppTray {
  private tray: Tray | null = null;
  private readonly onOpen: () => void;
  private readonly onQuit: () => void;

  constructor(onOpen: () => void, onQuit: () => void) {
    this.onOpen = onOpen;
    this.onQuit = onQuit;
  }

  show(): void {
    if (this.tray && !this.tray.isDestroyed()) return;
    const tray = new Tray(trayIcon());
    tray.setToolTip("Nova Agents");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open", click: () => this.onOpen() },
        { type: "separator" },
        { label: "Quit", click: () => this.onQuit() },
      ]),
    );
    this.tray = tray;
  }

  hide(): void {
    if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy();
    }
    this.tray = null;
  }

  get visible(): boolean {
    return this.tray !== null && !this.tray.isDestroyed();
  }
}
