# PiKins Landing Page

Standalone static website for PiKins (no build step, remote fonts, analytics, or runtime API calls).

## Local Preview

From the repository root:

```sh
node landing-page/serve.mjs
```

Open **http://127.0.0.1:4173** (set `PORT` to change the port).

## Deployment

Published automatically to **https://abhishek19009.github.io/PiKins/** via `.github/workflows/pages.yml` on pushes to `main` touching `landing-page/`.

## License

Site code and PiKins-owned assets are MIT-licensed. Bundled fonts (Lato, Inter) use the SIL Open Font License under `assets/fonts/`.
