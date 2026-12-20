import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// HTTPS is required for camera access on phones.
// Fixed port 5199 (strictPort) avoids clashing with other apps on 5173/5174.
// allowedHosts lets VS Code port forwarding (*.devtunnels.ms) reach the dev server.
export default defineConfig({
  base: './',
  plugins: [basicSsl()],
  server: { host: true, port: 5199, strictPort: true, allowedHosts: ['.devtunnels.ms'] },
  preview: { host: true, port: 4199, strictPort: true, allowedHosts: ['.devtunnels.ms'] },
});
