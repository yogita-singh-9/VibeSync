import { contextBridge } from "electron";

contextBridge.exposeInMainWorld("vibesyncDesktop", {
  isDesktop: true,
  platform: process.platform,
  arch: process.arch,
  version: process.env.npm_package_version ?? "0.1.0",
});
