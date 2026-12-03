// A stand-in OpenAI-compatible speech server, for the tests and for trying the Local server settings
// without a real one. It answers like Kokoro-FastAPI:
//   GET  /v1/models        { data: [{ id }] }
//   GET  /v1/audio/voices  { voices: [...] }   (404 with --no-voices)
//   POST /v1/audio/speech  a short WAV tone, or a FastAPI-style 400 for a voice it doesn't have
//
//   node scripts/mock-speech-server.mjs [--port 8880] [--delay ms] [--key secret] [--no-voices]
// --delay holds each speech request that long; --key makes every request need `Bearer secret`.
import http from 'node:http';
import { pathToFileURL } from 'node:url';

export const MOCK_MODELS = ['kokoro', 'supertonic-3'];
export const MOCK_VOICES = ['af_heart', 'af_sky', 'am_adam', 'M1', 'F1'];

// Half a second of a quiet 440 Hz tone, as 16-bit mono WAV.
export function tone(seconds = 0.5, rate = 24000) {
  const samples = Math.round(seconds * rate);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 3000), 44 + i * 2);
  return buf;
}

/**
 * Starts the server and resolves with { url, requests, close }. `url` is its base URL (…/v1), and
 * `requests` records each request's method, path and Authorization header.
 */
// `fail`: a status to answer speech requests with, after reading them (for backup voices' tests),
// or a function of the text to be said that returns one (0: answer as usual).
export function startMockServer({ port = 0, delay = 0, key = '', voices = true, cors = true, fail = 0 } = {}) {
  const requests = [];
  const audio = tone();
  const server = http.createServer((req, res) => {
    const headers = cors
      ? { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type' }
      : {};
    const json = (status, body) => {
      res.writeHead(status, { ...headers, 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers).end();
      return;
    }
    const path = new URL(req.url, 'http://mock').pathname;
    const entry = { method: req.method, path, auth: req.headers.authorization || null };
    requests.push(entry);
    if (key && req.headers.authorization !== `Bearer ${key}`) return json(401, { detail: 'Invalid API key' });

    if (req.method === 'GET' && path === '/v1/models') return json(200, { object: 'list', data: MOCK_MODELS.map((id) => ({ id, object: 'model' })) });
    if (req.method === 'GET' && path === '/v1/audio/voices') return voices ? json(200, { voices: MOCK_VOICES }) : json(404, { detail: 'Not Found' });
    if (req.method === 'POST' && path === '/v1/audio/speech') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        let parsed;
        try {
          parsed = JSON.parse(body);
        } catch {
          return json(422, { detail: [{ loc: ['body'], msg: 'JSON decode error' }] });
        }
        entry.input = typeof parsed?.input === 'string' ? parsed.input : undefined; // what was to be said
        entry.voice = typeof parsed?.voice === 'string' ? parsed.voice : undefined; // and in which voice
        if (!MOCK_MODELS.includes(parsed.model)) return json(400, { detail: `Model '${String(parsed.model)}' not found` });
        if (!MOCK_VOICES.includes(parsed.voice)) return json(400, { detail: `Voice '${String(parsed.voice)}' not found` });
        const failWith = typeof fail === 'function' ? fail(entry.input) : fail;
        if (failWith) return json(failWith, { detail: `Failing on purpose with ${failWith}` });
        setTimeout(() => {
          if (res.destroyed) return;
          res.writeHead(200, { ...headers, 'content-type': 'audio/wav' });
          res.end(audio);
        }, delay);
      });
      return;
    }
    json(404, { detail: 'Not Found' });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}/v1`,
        requests,
        close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const mock = await startMockServer({
    port: Number(option('--port', 8880)),
    delay: Number(option('--delay', 0)),
    key: option('--key', ''),
    voices: !args.includes('--no-voices'),
  });
  console.log(`Mock speech server at ${mock.url}  (models: ${MOCK_MODELS.join(', ')}; voices: ${MOCK_VOICES.join(', ')})`);
}
