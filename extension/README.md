# ct-radius ChurchTools extension

The ChurchTools extension of [ct-radius](../README.md) (version 1.0.0, module key `ctradius`). Staff create WiFi
guests in ChurchTools (time-limited or permanent), print them as a slip or share them as text; the ct-radius server
reads them (see [docs/ct-guests.md](../docs/ct-guests.md)).

**Setup:** update the ct-radius server to 1.1.0 first, install the extension, then the operator (a ChurchTools super
admin with the module rights `view` and `create custom category`) runs the setup wizard. Roles, wizard steps, granted
rights, migration and the access page are described in [docs/ct-guests.md](../docs/ct-guests.md#setup). Changes and
known limitations: [CHANGELOG.md](CHANGELOG.md).

![Guest list](docs/images/guests-list-desktop.png)
![Access page](docs/images/access-desktop.png)

## Commands

| Command | What |
| --- | --- |
| `npm run dev` | Dev server in demo mode: fake ChurchTools with invented data, `?role=admin` (plain admin), `?role=manager`, `?role=operator` (set up, super admin with the wizard's rights), `?role=operator-setup` (the wizard). Demo mode only: running the dev server against a real instance is not supported (see Configuration below). |
| `npm run check` | lint, typecheck, unit tests, build (CI runs these without lint, plus `npm audit`) |
| `npm run test:browser` | Playwright tests against the demo mode |
| `npm run docs:screenshots` | rewrites `docs/images/` from the demo mode |
| `npm run test:contract` | live contract run against the test instance jeremia, not in CI; needs `contract.local.json` at the repository root ([docs/testing.md](../docs/testing.md#the-extensions-contract-run)) |
| `npm run deploy` | build and package into `releases/` |

## Development

### Prerequisites

-   Node.js 24 (as in CI) and npm
-   the system `zip` command, for `npm run deploy`

### Installation

1. Clone the repository
2. Install dependencies:
    ```bash
    npm ci
    ```
    The extension also imports code from `typescript/`; run `npm ci` in `typescript/` too (as CI does).

### Optional: Using Dev Container

This project includes a dev container configuration. If you use VS Code with the "Dev Containers" extension, you can:

1. Clone the repository
2. Open it in VS Code
3. Click the Remote Indicator in the bottom-left corner of VS Code status bar
4. Select "Reopen in Container"

The container includes the tools mentioned in the prerequisites pre-installed and also runs `npm install` on startup.

## Configuration

None for development: `npm run dev` runs in demo mode only, against an in-memory fake ChurchTools with invented
data; no request leaves the browser. Running the dev server against a real ChurchTools instance (a dev proxy with
login) is not ported to this version, so `--mode real` and `.env`/`VITE_*` values have no working setup; see the
known limitations in [CHANGELOG.md](CHANGELOG.md). To try the extension with real data, build and install it
(`npm run deploy`).

## Development and Deployment

### Development Server

Start the development server in demo mode, with hot-reload:

```bash
npm run dev
```

### Building for Production

To create a production build:

```bash
npm run build
```

### Preview Production Build

To preview the production build locally:

```bash
npm run preview
```

### Deployment

To build and package your extension for deployment:

```bash
npm run deploy
```

This command will:

1. Build the project
2. Package it using the `scripts/package.js` script (it calls the system `zip` command, which must be installed)

You can find the package in the `releases` directory.

## ChurchTools API

Following endpoints are available. Permissions are possible per route. The extension calls them through ct-utils, whose types (e.g. for categories and values) come with the package.

GET `/custommodules` get all extensions  
GET `/custommodules/{extensionkey}` get an extensions by its key  
GET `/custommodules/{moduleId}` get an extension by its ID

GET `/custommodules/{moduleId}/customdatacategories`  
POST `/custommodules/{moduleId}/customdatacategories`  
PUT `/custommodules/{moduleId}/customdatacategories/{dataCategoryId}`  
DELETE `/custommodules/{moduleId}/customdatacategories/{dataCategoryId}`

GET `/custommodules/{moduleId}/customdatacategories/{dataCategoryId}/customdatavalues`  
POST `/custommodules/{moduleId}/customdatacategories/{dataCategoryId}/customdatavalues`  
PUT `/custommodules/{moduleId}/customdatacategories/{dataCategoryId}/customdatavalues/{valueId}`  
DELETE `/custommodules/{moduleId}/customdatacategories/{dataCategoryId}/customdatavalues/{valueId}`

## Support

For questions about the ChurchTools API, visit the [Forum](https://forum.church.tools).
