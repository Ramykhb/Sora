const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { ApiClient, ApiError } = require('../src/lib/api.ts');
const { connectLive, jpegBytes } = require('../src/lib/live.ts');
const { configureVideoSender, VIDEO_MAX_BITRATE, publishVideo, waitForIce, videoDiagnostics, maintainVideo } = require('../src/lib/webrtc.ts');
const { serverOrigin } = require('../src/lib/server-url.ts');
const originalFetch = global.fetch;
const originalSocket = global.WebSocket;
afterEach(() => { global.fetch = originalFetch; global.WebSocket = originalSocket; });
const pair = (access = 'access') => ({ access_token: access, refresh_token: `refresh-${access}`, expires_in: 300, user: { id: 'owner' } });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

test('question requests include the device timezone and preserve an explicit timezone', async () => {
  const api = new ApiClient('https://sora.test', async () => {});
  await api.setTokens(pair());
  const payloads = [];
  global.fetch = async (_url, options) => {
    payloads.push(JSON.parse(options.body));
    return json({ answer: 'Saved observation.' });
  };
  await api.request('/sessions/session-1/questions', 'POST', { question: 'around 2:30 PM', scope: 'auto' });
  await api.request('/sessions/session-1/questions', 'POST', { question: 'around 2:30 PM', timezone: 'Asia/Beirut' });
  assert.equal(payloads[0].timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(payloads[1].timezone, 'Asia/Beirut');
});

test('streaming transport preserves cancellation and refreshes expired credentials', async () => {
  const api = new ApiClient('https://sora.test', async () => {});
  await api.setTokens(pair());
  global.fetch = async url => {
    assert.equal(url, 'https://sora.test/api/v1/auth/refresh');
    return json(pair('rotated'));
  };
  const controller = new AbortController();
  const calls = [];
  const response = await api.response('/speech/stream', { method: 'POST', signal: controller.signal }, async (url, options) => {
    calls.push(options);
    assert.equal(url, 'https://sora.test/api/v1/speech/stream');
    assert.equal(options.signal, controller.signal);
    return calls.length === 1 ? json({}, 401) : json({ streamed: true });
  });
  assert.equal(calls[0].headers.Authorization, 'Bearer access');
  assert.equal(calls[1].headers.Authorization, 'Bearer rotated');
  assert.deepEqual(await response.json(), { streamed: true });
});

function gatheringPeer(sdp = 'v=0\r\n') {
  const listeners = new Map();
  return {
    iceGatheringState: 'gathering', localDescription: { type: 'offer', sdp }, listeners,
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type) { listeners.delete(type); },
  };
}

test('a phone publishes once its relay is ready even when cellular ICE gathering never completes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const peer = gatheringPeer();
  let ready = false;
  const pending = waitForIce(peer, new AbortController().signal).then(() => { ready = true; });
  t.mock.timers.tick(1000);
  await Promise.resolve();
  assert.equal(ready, false);
  peer.localDescription.sdp += 'a=candidate:relay 1 udp 1 192.168.0.100 49177 typ relay\r\n';
  peer.listeners.get('icecandidate')();
  t.mock.timers.tick(1000);
  await pending;
  assert.equal(ready, true);
  assert.equal(peer.iceGatheringState, 'gathering');
  assert.equal(peer.listeners.size, 0);
});

test('ICE deadline uses available host candidates and rejects a peer with no candidates', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const host = gatheringPeer('v=0\r\na=candidate:host 1 udp 1 192.168.0.1 5000 typ host\r\n');
  const pending = waitForIce(host, new AbortController().signal);
  t.mock.timers.tick(15000);
  await pending;
  const missing = gatheringPeer();
  const rejected = assert.rejects(waitForIce(missing, new AbortController().signal), /could not gather candidates/);
  t.mock.timers.tick(15000);
  await rejected;
  assert.equal(missing.listeners.size, 0);
});

test('cancelling ICE gathering removes both listeners and the relay timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const peer = gatheringPeer('a=candidate:relay 1 udp 1 192.168.0.100 49177 typ relay\r\n');
  const controller = new AbortController();
  const rejected = assert.rejects(waitForIce(peer, controller.signal), /cancelled/);
  controller.abort();
  await rejected;
  t.mock.timers.tick(15000);
  assert.equal(peer.listeners.size, 0);
});

test('installed apps accept a server origin and reject credentials or API paths', () => {
  assert.equal(serverOrigin(' http://192.168.0.100:8000/ '), 'http://192.168.0.100:8000');
  assert.equal(serverOrigin('https://example.test'), 'https://example.test');
  for (const value of ['192.168.0.100:8000', 'ftp://example.test', 'https://user:password@example.test', 'https://example.test/api/v1', 'https://example.test?token=secret', 'https://example.test#fragment']) {
    assert.throws(() => serverOrigin(value));
  }
});

test('changing servers requires clearing credentials and cannot restore an in-flight login', async () => {
  const api = new ApiClient('https://old.test', async () => {});
  await api.setTokens(pair());
  assert.throws(() => api.setBaseUrl('https://new.test'), /Sign out/);
  let resolve;
  global.fetch = () => new Promise(done => { resolve = done; });
  const refreshing = api.refresh();
  await api.setTokens(null);
  api.setBaseUrl('https://new.test');
  resolve(json(pair('old-server-rotated')));
  await assert.rejects(refreshing, /Sign-in changed/);
  assert.equal(api.tokens, null);
  global.fetch = async url => {
    assert.equal(url, 'https://new.test/api/v1/auth/login');
    return json(pair('new-server'));
  };
  assert.equal((await api.publicRequest('/auth/login', {})).access_token, 'new-server');
});

test('WebRTC publisher sends its gathered video SDP and cleans up a cancelled negotiation', async () => {
  const requests = [];
  const peer = {
    iceGatheringState: 'complete', localDescription: null,
    async createOffer() { return { type: 'offer', sdp: 'video offer' }; },
    async setLocalDescription(offer) { this.localDescription = { ...offer, sdp: offer.sdp + '\na=candidate:gathered' }; },
    async setRemoteDescription(answer) { this.answer = answer; },
    addEventListener() {}, removeEventListener() {},
  };
  const api = { async request(path, method, body) {
    requests.push({ path, method, body });
    return { type: 'answer', sdp: 'video answer', connection_id: 'producer-id' };
  } };
  assert.equal(await publishVideo(api, 'session', peer, new AbortController().signal), 'producer-id');
  assert.equal(requests[0].path, '/sessions/session/stream/offer');
  assert.match(requests[0].body.sdp, /candidate:gathered/);
  assert.deepEqual(peer.answer, { type: 'answer', sdp: 'video answer' });
  const controller = new AbortController();
  api.request = async (path, method) => {
    requests.push({ path, method });
    if (method === 'POST') controller.abort();
    return { type: 'answer', sdp: 'late answer', connection_id: 'cancelled-id' };
  };
  await assert.rejects(publishVideo(api, 'session', peer, controller.signal), /cancelled/);
  assert.equal(requests.at(-1).path, '/sessions/session/stream/connections/cancelled-id');
  assert.equal(requests.at(-1).method, 'DELETE');
});

test('parallel 401 responses share one refresh and retry with the rotated token', async () => {
  let rotations = 0;
  const saved = [];
  const api = new ApiClient('https://example.test', async value => { saved.push(value); });
  await api.setTokens(pair('old'));
  global.fetch = async (url, init) => {
    if (url.endsWith('/auth/refresh')) { rotations++; await new Promise(resolve => setTimeout(resolve, 15)); return json(pair('new')); }
    assert.equal(url, 'https://example.test/api/v1/sessions');
    return init.headers.Authorization === 'Bearer old' ? json({ detail: 'Expired' }, 401) : json(['owned']);
  };
  assert.deepEqual(await Promise.all([api.request('/sessions'), api.request('/sessions')]), [['owned'], ['owned']]);
  assert.equal(rotations, 1);
  assert.equal(saved.at(-1).refresh_token, 'refresh-new');
});

test('revoked refresh clears credentials and never retries a protected action', async () => {
  let persisted = pair();
  const api = new ApiClient('https://example.test', async value => { persisted = value; });
  await api.setTokens({ ...pair(), expires_in: 0 });
  global.fetch = async url => { assert.ok(url.endsWith('/auth/refresh')); return json({ detail: 'Revoked' }, 401); };
  await assert.rejects(api.request('/sessions'), e => e instanceof ApiError && e.status === 401);
  assert.equal(persisted, null); assert.equal(api.tokens, null);
});

test('transient refresh failure preserves credentials for a retry', async () => {
  const api = new ApiClient('https://example.test', async () => {});
  await api.setTokens({ ...pair(), expires_in: 0 });
  global.fetch = async () => { throw new TypeError('Offline'); };
  await assert.rejects(api.token(), /Unable to reach the server/);
  assert.equal(api.tokens.refresh_token, 'refresh-access');
  global.fetch = async () => json(pair('recovered'));
  assert.equal(await api.token(), 'recovered');
});

test('multipart uploads keep their boundary and retry after refresh', async () => {
  const api = new ApiClient('https://example.test', async () => {});
  await api.setTokens(pair());
  const form = new FormData(); form.append('audio', new Blob(['voice']), 'question.webm');
  global.fetch = async (_url, init) => {
    assert.equal(init.body, form); assert.equal(init.headers['Content-Type'], undefined);
    assert.equal(init.headers.Authorization, 'Bearer access');
    return json({ question: 'What is here?' });
  };
  assert.equal((await api.upload('/sessions/id/questions/audio', form)).question, 'What is here?');
});

test('validation errors and dependency errors remain actionable', async () => {
  const api = new ApiClient('https://example.test', async () => {});
  global.fetch = async () => json({ detail: [{ msg: 'Password too short' }] }, 422);
  await assert.rejects(api.publicRequest('/auth/register', {}), /Password too short/);
  global.fetch = async () => json({ error: { code: 'speech_unavailable', message: 'Install Whisper' } }, 503);
  await assert.rejects(api.publicRequest('/speech/transcriptions', {}), /Install Whisper/);
});

test('logout during rotation cannot restore the old sign-in', async () => {
  const api = new ApiClient('https://example.test', async () => {});
  await api.setTokens(pair());
  let resolve;
  global.fetch = () => new Promise(done => { resolve = done; });
  const rotating = api.refresh();
  await api.setTokens(null);
  resolve(json(pair('rotated')));
  await assert.rejects(rotating, /Sign-in changed/); assert.equal(api.tokens, null);
});

test('live transport authenticates before accepting binary frames and respects backpressure', async () => {
  const sockets = [];
  class Socket {
    static OPEN = 1;
    readyState = 1; bufferedAmount = 0; sent = [];
    constructor(url) { this.url = url; sockets.push(this); }
    send(value) { this.sent.push(value); }
    close() { this.onclose?.(); }
  }
  global.WebSocket = Socket;
  const api = new ApiClient('https://example.test', async () => {});
  await api.setTokens(pair());
  const live = connectLive(api, '/sessions/id/stream/frames', () => {}, () => {});
  try {
    await Promise.resolve();
    const ws = sockets[0];
    assert.equal(ws.url, 'wss://example.test/api/v1/sessions/id/stream/frames');
    assert.ok(!ws.url.includes('access'));
    ws.onopen(); assert.deepEqual(JSON.parse(ws.sent[0]), { access_token: 'access' });
    const jpeg = jpegBytes('/9j/2Q==');
    assert.deepEqual([...new Uint8Array(jpeg)], [255, 216, 255, 217]);
    assert.equal(live.send(jpeg), false);
    ws.onmessage({ data: JSON.stringify({ type: 'ready' }) });
    assert.equal(live.send(jpeg), true); assert.equal(ws.sent[1], jpeg);
    ws.bufferedAmount = 600000; assert.equal(live.send(jpeg), false);
    live.close(); assert.equal(live.send(jpeg), false);
  } finally { live.close(); }
});


test('sign-in times out after 15 seconds, aborts the request, and permits retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const api = new ApiClient('https://example.test', async () => {});
  let signal;
  let resolve;
  global.fetch = (_url, init) => { signal = init.signal; return new Promise(done => { resolve = done; }); };
  const rejected = assert.rejects(api.publicRequest('/auth/login', {}), e => e instanceof ApiError && e.status === 408 && /may be unavailable/.test(e.message));
  t.mock.timers.tick(14999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await rejected;
  assert.equal(signal.aborted, true);
  resolve(json(pair('late')));
  assert.equal(api.tokens, null);
  global.fetch = async () => json(pair('retry'));
  assert.equal((await api.publicRequest('/auth/login', {})).access_token, 'retry');
});

test('saved sign-in also times out when headers arrive but the response body stalls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const api = new ApiClient('https://example.test', async () => {});
  global.fetch = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) });
  const rejected = assert.rejects(api.restore('saved-refresh'), e => e instanceof ApiError && e.status === 408);
  await Promise.resolve();
  t.mock.timers.tick(15000);
  await rejected;
  assert.equal(api.tokens.refresh_token, 'saved-refresh');
  global.fetch = async () => json(pair('restored'));
  assert.equal(await api.refresh(), 'restored');
});


test('video quality preserves negotiated encoding objects and transaction metadata', async () => {
  // Native encodings are class instances with prototype setters/toJSON.
  class Encoding {
    set maxBitrate(value) { this.bitrate = value; }
    toJSON() { return { maxBitrate: this.bitrate }; }
  }
  const encoding = new Encoding();
  const parameters = { transactionId: 'negotiated', encodings: [encoding] };
  let applied;
  await configureVideoSender({ getParameters: () => parameters, setParameters: async value => { applied = value; } });
  assert.equal(applied, parameters);
  assert.equal(applied.encodings[0], encoding);
  assert.equal(applied.transactionId, 'negotiated');
  assert.equal(applied.degradationPreference, undefined);
  assert.equal(encoding.toJSON().maxBitrate, VIDEO_MAX_BITRATE);
  assert.equal(encoding.maxFramerate, 60);
  assert.equal(encoding.scaleResolutionDownBy, 1);
});

test('video diagnostics distinguish camera, encoder and transport without reporting network addresses', async () => {
  const stats = new Map([
    ['source', { type: 'media-source', kind: 'video', framesPerSecond: 30, width: 1280, height: 720, deviceId: 'private-camera' }],
    ['sender', { type: 'outbound-rtp', kind: 'video', framesPerSecond: 2, qualityLimitationReason: 'cpu', framesEncoded: 10 }],
    ['pair', { type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.002, availableOutgoingBitrate: 4000000, localCandidateId: 'private-address' }],
    ['unused', { type: 'candidate-pair', state: 'waiting' }],
    ['candidate', { type: 'local-candidate', address: '192.168.1.4' }],
  ]);
  const diagnostics = await videoDiagnostics({ getStats: async () => stats });
  assert.equal(diagnostics.profile, '720p60-v3');
  assert.deepEqual(diagnostics.capture, { width: 1280, height: 720, frameRate: 60 });
  assert.equal(diagnostics.reports.length, 3);
  assert.equal(diagnostics.reports[0].framesPerSecond, 30);
  assert.equal(diagnostics.reports[1].qualityLimitationReason, 'cpu');
  assert.ok(!JSON.stringify(diagnostics).includes('private'));
});

test('questions attach device GPS and gracefully omit unavailable coordinates', async () => {
  const coords = { latitude: 33.89, longitude: 35.5 };
  let calls = 0;
  const api = new ApiClient('http://localhost:8000', async () => {}, async question => {
    calls++;
    assert.equal(question, 'closest restaurant');
    return calls === 1 ? coords : undefined;
  });
  await api.setTokens(pair());
  const sent = [];
  global.fetch = async (_url, init) => { sent.push(JSON.parse(init.body)); return json({ answer: 'result' }); };
  await api.request('/sessions/session-id/questions', 'POST', { question: 'closest restaurant' });
  assert.deepEqual(sent[0].location, coords);
  await api.request('/sessions/session-id/questions', 'POST', { question: 'closest restaurant' });
  assert.equal('location' in sent[1], false);
  await api.request('/sessions/session-id/questions', 'POST', { question: 'explicit origin', location: coords });
  await api.request('/sessions', 'POST', { consent: true });
  assert.equal(calls, 2);
});

test('a lost iOS response body retries a read without repeating a session-creating POST', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const api = new ApiClient('https://example.test', async () => {});
  await api.setTokens(pair());
  let calls = 0;
  global.fetch = async () => {
    calls++;
    if (calls === 1) return { ok: true, status: 200, json: async () => { throw new Error('The network connection was lost.'); } };
    return json({ ice_servers: [] });
  };
  const pending = api.request('/sessions/session/stream/config');
  await new Promise(setImmediate);
  t.mock.timers.tick(250);
  assert.deepEqual(await pending, { ice_servers: [] });
  assert.equal(calls, 2);
  calls = 0;
  global.fetch = async () => { calls++; throw new TypeError('Network request failed'); };
  await assert.rejects(api.request('/sessions', 'POST', { consent: true }));
  assert.equal(calls, 1);
});

test('a lost heartbeat keeps video alive and recovers on the next attempt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const errors = [];
  const api = { tokens: null, request: async () => {
    if (++calls === 1) throw new Error('The network connection was lost.');
  } };
  const release = maintainVideo(api, 'session', 'connection', error => errors.push(error));
  t.mock.timers.tick(20000);
  await new Promise(setImmediate);
  assert.equal(calls, 1);
  assert.equal(errors.length, 0);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.equal(calls, 2);
  assert.equal(errors.length, 0);
  t.mock.timers.tick(20000);
  await new Promise(setImmediate);
  assert.equal(calls, 3);
  release();
  t.mock.timers.tick(60000);
  await new Promise(setImmediate);
  assert.equal(calls, 3);
});

test('persistent heartbeat failures are bounded and closed connections stop immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const errors = [];
  const api = { tokens: null, request: async () => { calls++; throw new ApiError(503, 'Unavailable'); } };
  const release = maintainVideo(api, 'session', 'connection', error => errors.push(error));
  for (const delay of [20000, 1000, 2000]) {
    t.mock.timers.tick(delay);
    await new Promise(setImmediate);
  }
  assert.equal(calls, 3);
  assert.equal(errors.length, 1);
  release();
  calls = 0;
  api.request = async () => { calls++; throw new ApiError(409, 'Camera is no longer connected'); };
  const close = maintainVideo(api, 'session', 'connection', error => errors.push(error));
  t.mock.timers.tick(20000);
  await new Promise(setImmediate);
  assert.equal(calls, 1);
  assert.equal(errors.length, 2);
  close();
});

test('message requests and uploads identify the mobile side after authentication', async () => {
  const api = new ApiClient('https://sora.test', async () => {});
  await api.setTokens(pair());
  const calls = [];
  global.fetch = async (_url, init) => { calls.push(init); return json([]); };
  await api.request('/messages/inbox');
  await api.upload('/contacts/paired/messages', new FormData());
  for (const init of calls) {
    assert.equal(init.headers['X-Message-Client'], 'mobile');
    assert.equal(init.headers.Authorization, 'Bearer access');
  }
  assert.equal(calls[1].headers['Content-Type'], undefined, 'multipart boundary belongs to fetch');
});
