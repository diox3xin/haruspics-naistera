'use strict';

/**
 * Harupics MixMedia bridge for SillyTavern.
 *
 * The browser talks to this same-origin route. The SillyTavern server then
 * contacts MixMedia, avoiding browser CORS restrictions on multipart uploads.
 * API keys are accepted per request and are never written to logs or disk here.
 */

const API_BASE = 'https://mixmedia.tech/api/v1';
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

function sendError(res, status, message, code = 'proxy_error') {
    return res.status(status).json({ code, msg: message });
}

function readApiKey(body) {
    const key = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
    if (!key || key.length > 512 || /[\r\n]/.test(key)) return null;
    return key;
}

function checkSameOrigin(req, res) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
        const parsed = new URL(origin);
        if (parsed.host !== req.headers.host) {
            sendError(res, 403, 'Cross-origin request rejected', 'forbidden_origin');
            return false;
        }
        return true;
    } catch {
        sendError(res, 403, 'Invalid request origin', 'forbidden_origin');
        return false;
    }
}

async function readJson(response) {
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; }
    catch { throw new Error('MixMedia returned a non-JSON response (HTTP ' + response.status + ')'); }
    return { response, data };
}

async function init(router) {
    router.use((req, res, next) => {
        if (!checkSameOrigin(req, res)) return;
        next();
    });

    router.post('/upload', async (req, res) => {
        try {
            const apiKey = readApiKey(req.body);
            if (!apiKey) return sendError(res, 400, 'Missing or invalid API key', 'invalid_api_key');

            const mimeType = String(req.body?.mimeType || '').toLowerCase();
            if (!ALLOWED_MIME.has(mimeType)) return sendError(res, 400, 'Only JPG, PNG and WebP references are supported', 'invalid_image_type');

            const base64 = String(req.body?.base64 || '').replace(/^data:[^;]+;base64,/, '');
            if (!base64 || base64.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8) {
                return sendError(res, 413, 'Reference image is empty or exceeds 30 MB', 'image_too_large');
            }
            const bytes = Buffer.from(base64, 'base64');
            if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
                return sendError(res, 413, 'Reference image is empty or exceeds 30 MB', 'image_too_large');
            }

            const extension = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
            const filename = 'harupics-reference.' + extension;
            const form = new FormData();
            form.append('file', new Blob([bytes], { type: mimeType }), filename);

            const upstream = await fetch(API_BASE + '/files/upload', {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + apiKey },
                body: form,
                signal: AbortSignal.timeout(60000),
            });
            const { data } = await readJson(upstream);
            return res.status(upstream.status).json(data);
        } catch (error) {
            console.error('[Harupics MixMedia] upload failed:', error.message);
            return sendError(res, 502, 'Reference upload failed: ' + error.message);
        }
    });

    router.post('/create-task', async (req, res) => {
        try {
            const apiKey = readApiKey(req.body);
            if (!apiKey) return sendError(res, 400, 'Missing or invalid API key', 'invalid_api_key');
            const model = String(req.body?.model || '');
            if (!['nano-banana-lite', 'nano-banana-lite-edit'].includes(model)) {
                return sendError(res, 400, 'Unsupported MixMedia model', 'unsupported_model');
            }
            const input = req.body?.input;
            if (!input || typeof input !== 'object' || typeof input.prompt !== 'string' || !input.prompt.trim()) {
                return sendError(res, 400, 'A non-empty input.prompt is required', 'invalid_input');
            }
            if (input.image_urls !== undefined && (!Array.isArray(input.image_urls) || input.image_urls.length > 10 || input.image_urls.some(url => {
                try { return new URL(url).hostname !== 'mixmedia.tech' || !new URL(url).pathname.startsWith('/files/'); }
                catch { return true; }
            }))) {
                return sendError(res, 400, 'image_urls must contain up to 10 MixMedia file URLs', 'invalid_image_urls');
            }

            const upstream = await fetch(API_BASE + '/jobs/createTask', {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify({ model, input }),
                signal: AbortSignal.timeout(60000),
            });
            const { data } = await readJson(upstream);
            return res.status(upstream.status).json(data);
        } catch (error) {
            console.error('[Harupics MixMedia] create-task failed:', error.message);
            return sendError(res, 502, 'Task creation failed: ' + error.message);
        }
    });

    router.post('/task-info', async (req, res) => {
        try {
            const apiKey = readApiKey(req.body);
            if (!apiKey) return sendError(res, 400, 'Missing or invalid API key', 'invalid_api_key');
            const taskId = String(req.body?.taskId || '').trim();
            if (!taskId || taskId.length > 256) return sendError(res, 400, 'Missing or invalid taskId', 'invalid_task_id');

            const upstream = await fetch(API_BASE + '/jobs/recordInfo?taskId=' + encodeURIComponent(taskId), {
                headers: { Authorization: 'Bearer ' + apiKey },
                signal: AbortSignal.timeout(30000),
            });
            const { data } = await readJson(upstream);
            return res.status(upstream.status).json(data);
        } catch (error) {
            console.error('[Harupics MixMedia] task-info failed:', error.message);
            return sendError(res, 502, 'Task status request failed: ' + error.message);
        }
    });

    router.post('/download-result', async (req, res) => {
        try {
            const rawUrl = String(req.body?.url || '');
            let url;
            try { url = new URL(rawUrl); } catch { return sendError(res, 400, 'Invalid result URL', 'invalid_result_url'); }
            if (url.protocol !== 'https:' || url.hostname !== 'mixmedia.tech' || !url.pathname.startsWith('/files/')) {
                return sendError(res, 400, 'Only MixMedia result file URLs are allowed', 'invalid_result_url');
            }

            const upstream = await fetch(url, { signal: AbortSignal.timeout(60000) });
            if (!upstream.ok) return sendError(res, upstream.status, 'Could not download result image');
            const mimeType = (upstream.headers.get('content-type') || '').split(';')[0].toLowerCase();
            if (!ALLOWED_MIME.has(mimeType)) return sendError(res, 415, 'MixMedia result is not a supported image');
            const bytes = Buffer.from(await upstream.arrayBuffer());
            if (!bytes.length || bytes.length > 25 * 1024 * 1024) return sendError(res, 413, 'Result image exceeds 25 MB');
            return res.json({ code: 200, data: { dataUrl: 'data:' + mimeType + ';base64,' + bytes.toString('base64') } });
        } catch (error) {
            console.error('[Harupics MixMedia] result download failed:', error.message);
            return sendError(res, 502, 'Result download failed: ' + error.message);
        }
    });

    console.log('[Harupics MixMedia] server bridge loaded');
}

async function exit() {
    return Promise.resolve();
}

module.exports = {
    init,
    exit,
    info: {
        id: 'harupics-mixmedia',
        name: 'Harupics MixMedia Bridge',
        description: 'Same-origin server bridge for MixMedia image uploads and generation.',
    },
};
