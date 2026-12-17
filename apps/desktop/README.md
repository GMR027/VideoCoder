# VC — App de escritorio

Interfaz Tauri 2 + React de VC. La documentación completa, la estrategia de
calidad y los presets están en el [README de la raíz](../../README.md).

## Desarrollo

```bash
npm install
npm run tauri dev
```

## Build

```bash
npm run tauri build -- --bundles deb
```

El `.deb` queda en `src-tauri/target/release/bundle/deb/`.
