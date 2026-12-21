# Harupics MixMedia Bridge

This is a SillyTavern **server plugin** used by the Harupics UI extension to call MixMedia from the SillyTavern server instead of the browser. It avoids cross-origin browser upload failures.

## Install on the VPS

The plugin is intentionally separate from the UI extension: SillyTavern loads server plugins from its root `plugins/` directory, not from `public/scripts/extensions/`.

For the default user VPS layout (`/root/SillyTavern`), run the installer from the VPS shell:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/diox3xin/haruspics-naistera/fusion-2.0-combined/server-plugin/install.sh)
```

If SillyTavern is installed elsewhere:

```bash
ST_DIR=/path/to/SillyTavern bash <(curl -fsSL https://raw.githubusercontent.com/diox3xin/haruspics-naistera/fusion-2.0-combined/server-plugin/install.sh)
```

The installer:
- installs `plugins/harupics-mixmedia/index.js`;
- enables `enableServerPlugins: true` in `config.yaml`;
- restarts the `sillytavern` systemd service.

Server plugins run with server privileges and are not sandboxed. Inspect the plugin source before installing it.

## Routes

- `POST /api/plugins/harupics-mixmedia/upload`
- `POST /api/plugins/harupics-mixmedia/create-task`
- `POST /api/plugins/harupics-mixmedia/task-info`
- `POST /api/plugins/harupics-mixmedia/download-result`

The API key is supplied per request by Harupics and is not written to server logs or plugin files.
