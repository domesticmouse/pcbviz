# PCBViz

An interactive KiCad PCB autorouter visualizer written in [Blood](https://github.com/anomalyco/blood).

## Running Locally

Requires the Blood toolchain (`blood 0.0.28`):

```sh
blood run pcbviz.main
```

Run tests:

```sh
blood test --frozen
```

## Web Build & Smoke Tests

Build and stage the WASM web bundle into `dist/`:

```sh
./web/build.sh
```

Run the Playwright web smoke tests against `dist/` (requires Node.js and Chromium via Playwright in `web/smoke/`):

```sh
cd web/smoke && npm test
```

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for details.

## Disclaimer

This is not an officially supported Google product.
