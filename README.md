# CubeLens v1.8 — camera Rubik's Cube solver

[Open CubeLens](https://victorious-mushroom-03137bc00.4.azurestaticapps.net/)

## Deployment

Pushes to `main` trigger [GitHub Actions](./.github/workflows/deploy.yml) to run `npm ci` and `npm run build` on Node.js 24, then publish `dist` to Azure Static Web Apps (Free, East Asia). The deployment token is stored in the GitHub Actions secret `AZURE_STATIC_WEB_APPS_API_TOKEN`. To roll back, revert the change on `main` and push.

## Run
```
npm config set registry https://registry.npmjs.org/
npm install
npm run dev
```
- PC:    https://localhost:5199
- Phone: https://<your-PC-IP>:5199  (same Wi-Fi, accept the certificate warning)
- Or VS Code > Ports > Forward **5199** > set visibility to Public > open the link on your phone

## Better scans on any phone
| Do | Why |
|---|---|
| Even, indirect light (no lamp right above) | Glare turns colors white |
| Fill the guide box with the face | More pixels per sticker |
| Use the main back camera (Camera list) | Ultra-wide lenses distort colors |
| Tap the picture to focus | Sharper sticker edges |
| Hold still about 1 second | Auto-capture averages several frames |

The app fixes lighting and white-balance drift between faces on the device itself; nothing is uploaded.

## Scan order (6 quick moves)
1. GREEN facing you, WHITE on top
2. Turn LEFT → RED
3. Turn LEFT → BLUE
4. Turn LEFT → ORANGE
5. Tip the top TOWARD you → WHITE (any rotation)
6. Tip the top AWAY twice → YELLOW (any rotation)

## Camera lens
The app pins the main back lens ("Back Camera" on iPhone, "camera 0" on Android) so the phone
can't jump to ultra-wide/macro while scanning. Your choice in the Camera list is remembered.
