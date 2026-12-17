'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const tempRoot = (process.env.CD_TEST_TMP || require('node:os').tmpdir());

if (!process.versions.electron) {
  const test = require('node:test');
  const { spawnSync } = require('node:child_process');
  test('phone audio adapter streams muted MP3 and exchanges PCM/gzipped WAV in Chromium', () => {
    const scratch = fs.mkdtempSync(path.join(tempRoot, 'voice-phone-audio-browser-'));
    const env = { ...process.env, CD_DATA_DIR: scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'), TMPDIR: scratch };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require('electron'), [__filename], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.error, undefined, result.stderr);
    assert.equal(result.status, 0, result.stdout + '\n' + result.stderr);
    assert.match(result.stdout, /VOICE_PHONE_AUDIO_BROWSER_PASS/);
  });
} else {
  const { app, BrowserWindow, session } = require('electron');
  const scratch = process.env.CD_DATA_DIR;
  if (!scratch?.startsWith(tempRoot + '/voice-phone-audio-browser-')) throw Error('isolated profile required');
  fs.mkdirSync(path.join(scratch, 'session'), { recursive: true });
  app.setPath('userData', scratch);
  app.setPath('sessionData', path.join(scratch, 'session'));
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.commandLine.appendSwitch('disk-cache-dir', path.join(scratch, 'cache'));
  const timeout = setTimeout(() => { console.error('phone audio browser test timed out'); app.exit(1); }, 20000);
  app.whenReady().then(async () => {
    const page = path.join(scratch, 'fixture.html');
    fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; media-src blob:"><title>Isolated synthetic audio verification</title>', { mode: 0o600 });
    let deniedRequests = 0;
    const permissionRequests = [];
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.url === pathToFileURL(page).href || details.url.startsWith('blob:') || details.url.startsWith('data:');
      if (!allowed) deniedRequests++;
      callback({ cancel: !allowed });
    });
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => { permissionRequests.push(permission); callback(false); });
    // Chromium probes permission status during page/media initialization; every
    // probe is denied. The request handler and fake navigator detect actual use.
    session.defaultSession.setPermissionCheckHandler(() => false);
    const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, nodeIntegration: false, contextIsolation: true, sandbox: true } });
    win.webContents.setAudioMuted(true);
    await win.loadFile(page);
    for (const file of ['remote/web/vendor/voice-stream-source.js', 'remote/web/vendor/voice-media.js', 'remote/web/voice-audio-client.js']) {
      await win.webContents.executeJavaScript(fs.readFileSync(path.join(root, file), 'utf8'));
    }
    // This fixture is a generated 0.5 second sine wave, never a human recording.
    const tone = fs.readFileSync(path.join(root, 'tests/fixtures/voice-tone.mp3')).toString('base64');
    const result = await win.webContents.executeJavaScript(`(${browserChecks})(${JSON.stringify(tone)})`);
    assert.equal(win.isVisible(), false);
    assert.equal(win.webContents.isAudioMuted(), true);
    assert.equal(deniedRequests, 0, 'Unexpected external resource request');
    assert.deepEqual(permissionRequests, [], 'Unexpected permission request');
    assert.equal(result.mp3.startedBeforeFinalInput, true);
    assert.equal(result.mp3.ended, true);
    assert.ok(result.mp3.chunks > 10);
    assert.deepEqual(result.pcm.rawSizes, [6400, 600]);
    assert.deepEqual(result.pcm.last, [false, true]);
    assert.equal(result.pcm.exactRoundTrip, true);
    assert.equal(result.wav.started, true);
    assert.equal(result.wav.ended, true);
    assert.equal(result.wav.chunks, 2);
    assert.equal(result.microphoneCalls, 0);
    assert.equal(result.contexts, 3);
    assert.deepEqual(result.phone, {started:2, ended:2, sameContext:true, htmlAudio:0, nonzero:true});
    assert.equal(result.closedContexts, 3);
    assert.equal(result.liveUrls, 0);
    assert.equal(result.subscriptions, 0);
    assert.equal(result.audioElementsClean, true);
    assert.equal(result.buffersCleared, true);
    assert.ok(result.levelEvents > 0);
    clearTimeout(timeout);
    console.log('VOICE_PHONE_AUDIO_BROWSER_PASS ' + JSON.stringify(result));
    win.destroy();
    app.exit(0);
  }).catch(error => { clearTimeout(timeout); console.error('phone audio browser test failed:', error.message); app.exit(1); });
}

async function browserChecks(encoded) {
  const check = (value, label) => { if (!value) throw Error(label); };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(predicate, label, timeout = 2500) {
    const end = performance.now() + timeout;
    while (!predicate()) { if (performance.now() >= end) throw Error(label); await delay(10); }
  }
  async function transform(bytes, decompress) {
    // Use the browser's actual compression primitives independently from the adapter.
    const stream = new Blob([bytes]).stream().pipeThrough(decompress ? new DecompressionStream('gzip') : new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  check(isSecureContext && typeof crypto.randomUUID === 'function', 'secure fixture context missing');
  check(typeof CompressionStream === 'function' && typeof DecompressionStream === 'function', 'browser GZIP unavailable');
  const tone = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const NativeAudio = Audio, NativeContext = AudioContext, NativeURL = URL;
  const contexts = [], audioElements = [], liveUrls = new Set(), wireBuffers = [], sentBuffers = [];
  const textListeners = new Set(), invalidationListeners = new Set();
  let microphoneCalls = 0, levelEvents = 0, mode = 'mp3', currentRequest = null;
  let mp3Offset = 0, mp3Chunks = 0, mp3Started = false, finalMp3Input = false, startedBeforeFinalInput = false;
  let wavOffset = 0, wavStarted = false, wavStartedAfterAllChunks = false, wavPackets = [];
  let expectedSeq = 0, finishLastSeq = null;
  const pcmReceived = [], notices = [], mediaErrors = [], states = [];
  const media = VoiceMedia.create({
    AudioContext: class extends NativeContext { constructor(...args) { super(...args); contexts.push(this); } },
    Audio: function () { const audio = new NativeAudio(); audio.muted = true; audioElements.push(audio); return audio; },
    URL: {
      createObjectURL(value) { const url = NativeURL.createObjectURL(value); liveUrls.add(url); return url; },
      revokeObjectURL(url) { liveUrls.delete(url); NativeURL.revokeObjectURL(url); }
    },
    navigator: { mediaDevices: { getUserMedia() { microphoneCalls++; throw Error('microphone forbidden'); } } },
    onLevel: () => levelEvents++,
    onError: error => mediaErrors.push(error.code)
  });
  check(media.supportsStream(), 'actual Chromium MP3 MSE unavailable');
  const client = {
    identity: () => ({ voiceId: 'synthetic-page-memory-voice', agentEpoch: 'synthetic-epoch' }),
    onAudioText(listener) { textListeners.add(listener); return () => textListeners.delete(listener); },
    onInvalidated(listener) { invalidationListeners.add(listener); return () => invalidationListeners.delete(listener); },
    async request(action, input) {
      if (action === 'audio-tts-start' || action === 'audio-asr-start') {
        currentRequest = input.requestId; expectedSeq = 0;
        return { requestId: currentRequest };
      }
      check(input.requestId === currentRequest, 'request identity changed');
      if (action === 'audio-tts-read') {
        check(input.seq === expectedSeq++, 'TTS sequence mismatch');
        if (mode === 'mp3' || mode === 'phone') {
          const split = Math.ceil(tone.length / 2);
          // Hold the second half until an actual HTMLAudioElement playing event.
          // A full-buffer implementation therefore fails rather than passing by delay.
          if (mode === 'mp3' && mp3Offset >= split && !mp3Started) await until(() => mp3Started, 'MP3 did not start before final input');
          if (mp3Offset === tone.length) { finalMp3Input = true; return { requestId: currentRequest, seq: input.seq, done: true }; }
          const end = Math.min(mp3Offset + 97, mp3Offset < split ? split : tone.length);
          const wireBytes = tone.slice(mp3Offset, end); mp3Offset = end; mp3Chunks++; wireBuffers.push(wireBytes);
          return { requestId: currentRequest, seq: input.seq, done: false, binary: true, mime: 'audio/mpeg', compression: 'none', rawBytes: wireBytes.length, wireBytes };
        }
        if (mode === 'wav') {
          if (wavOffset === wavPackets.length) return { requestId: currentRequest, seq: input.seq, done: true, fallback: true };
          const packet = wavPackets[wavOffset++], wireBytes = packet.wire.slice(); wireBuffers.push(wireBytes);
          return { requestId: currentRequest, seq: input.seq, done: false, binary: true, mime: 'audio/wav', compression: 'gzip', rawBytes: packet.rawBytes, wireBytes };
        }
      }
      if (action === 'audio-asr-finish') {
        finishLastSeq = input.lastSeq;
        check(finishLastSeq === pcmReceived.length - 1, 'ASR finish did not wait for last ACK');
        return { requestId: currentRequest, text: '合成音频已还原' };
      }
      if (action === 'audio-cancel') throw Error('successful fixture must not cancel or retry');
      throw Error('unexpected synthetic action');
    },
    async audioChunk(header, wire) {
      check(mode === 'pcm' && header.requestId === currentRequest && header.seq === pcmReceived.length, 'ASR identity or order mismatch');
      check(wire[0] === 0x1f && wire[1] === 0x8b, 'ASR did not send GZIP');
      sentBuffers.push(wire);
      const raw = await transform(wire, true);
      check(raw.length === header.rawBytes, 'ASR decompressed size mismatch');
      pcmReceived.push({ raw, last: header.last });
      return { requestId: currentRequest, seq: header.seq, accepted: true };
    }
  };
  const adapter = PhoneOnlineAudio.create({ client, media, onNotice: value => notices.push(value), onState: value => states.push(value.phase) });
  let pcm, wav, samples;
  try {
    const mp3Result = await adapter.speakSentence({ text: '离线合成 MP3 检查', serviceId: 'fixture', volume: 0.4, onStart() { mp3Started = true; startedBeforeFinalInput = !finalMp3Input && mp3Offset < tone.length; } });
    check(mp3Started && finalMp3Input && mp3Offset === tone.length, 'MP3 did not fully play');
    check(Object.keys(mp3Result).length === 0, 'MP3 silently used a fallback');
    check(audioElements.length === 1 && audioElements[0].paused && !audioElements[0].hasAttribute('src'), 'MP3 playback did not clean up');

    mode = 'pcm'; pcm = new Uint8Array(7000);
    for (let i = 0; i < pcm.length; i++) pcm[i] = (i * 17 + 31) & 255;
    const recognition = await adapter.startRecognition({ serviceId: 'fixture' });
    for (let offset = 0; offset < pcm.length; offset += 1000) recognition.onChunk(pcm.subarray(offset, offset + 1000));
    const recording = { rms: 0.25, durationMs: pcm.length / 32, get audio() { throw Error('whole WAV must not be read or re-uploaded'); } };
    const recognitionResult = await adapter.finishRecognition(recording);
    check(recognitionResult.text === '合成音频已还原' && recognitionResult.rms === 0.25, 'ASR result missing');
    let offset = 0, exactRoundTrip = true;
    for (const packet of pcmReceived) for (const value of packet.raw) if (value !== pcm[offset++]) exactRoundTrip = false;
    check(exactRoundTrip && offset === pcm.length && finishLastSeq === 1, 'PCM GZIP round trip changed data');

    mode = 'wav'; samples = new Int16Array(3200);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin(i * 2 * Math.PI * 440 / 16000) * 3000);
    wav = VoiceMedia.encodeWav(samples);
    check(new TextDecoder().decode(wav.subarray(0, 4)) === 'RIFF', 'synthetic WAV missing header');
    for (let offset = 0; offset < wav.length; offset += 4096) {
      const raw = wav.subarray(offset, offset + 4096);
      wavPackets.push({ rawBytes: raw.length, wire: await transform(raw, false) });
    }
    const wavResult = await adapter.speakSentence({ text: '离线合成 WAV 检查', serviceId: 'fixture', volume: 0.4, onStart() { wavStarted = true; wavStartedAfterAllChunks = wavOffset === wavPackets.length; } });
    check(wavStarted && wavResult.fallback === true && audioElements.length === 2, 'WAV did not decode and finish once');
    check(wavStartedAfterAllChunks, 'WAV played before every chunk arrived');
    check(mediaErrors.length === 0 && notices.length === 0, 'unexpected audio failure');
    const beforeContexts=contexts.length,beforeAudio=audioElements.length;let phoneStarted=0,phoneEnded=0,nonzero=false;
    const phoneMedia=VoiceMedia.create({webAudioPlayback:true,
      AudioContext:class extends NativeContext{constructor(...args){super(...args);contexts.push(this);}async decodeAudioData(bytes){const audio=await super.decodeAudioData(bytes);nonzero ||= audio.getChannelData(0).some(x=>Math.abs(x)>.001);return audio;}},
      Audio(){throw Error('phone must use Web Audio');},navigator:{mediaDevices:{getUserMedia(){throw Error('phone microphone forbidden');}}}});
    const phoneAdapter=PhoneOnlineAudio.create({client,media:phoneMedia});
    try{
      await phoneMedia.unlock();mode='phone';
      for(let i=0;i<2;i++){mp3Offset=0;await phoneAdapter.speakSentence({engine:'desktop',text:'手机 Web Audio 合成检查',volume:.4,onStart(){phoneStarted++;}});phoneEnded++;}
    }finally{await phoneAdapter.dispose();phoneMedia.dispose();}
    const phone={started:phoneStarted,ended:phoneEnded,sameContext:contexts.length===beforeContexts+1,htmlAudio:audioElements.length-beforeAudio,nonzero};
    await adapter.dispose(); media.dispose();
    await until(() => contexts.every(context => context.state === 'closed'), 'audio contexts remained open');
    const buffersCleared = [...wireBuffers, ...sentBuffers].every(buffer => buffer.every(value => value === 0));
    check(buffersCleared, 'adapter retained processed audio buffers');
    return {
      phone,mp3: { startedBeforeFinalInput, ended: true, chunks: mp3Chunks },
      pcm: { rawSizes: pcmReceived.map(packet => packet.raw.length), last: pcmReceived.map(packet => packet.last), exactRoundTrip },
      wav: { started: wavStarted, ended: true, chunks: wavPackets.length },
      microphoneCalls, contexts: contexts.length, closedContexts: contexts.filter(context => context.state === 'closed').length,
      liveUrls: liveUrls.size, subscriptions: textListeners.size + invalidationListeners.size,
      audioElementsClean: audioElements.every(audio => audio.muted && audio.paused && !audio.hasAttribute('src')),
      buffersCleared, levelEvents
    };
  } finally {
    await adapter.dispose(); media.dispose(); tone.fill(0); pcm?.fill(0); wav?.fill(0); samples?.fill(0);
    for (const packet of pcmReceived) packet.raw.fill(0);
    for (const packet of wavPackets) packet.wire.fill(0);
    for (const buffer of [...wireBuffers, ...sentBuffers]) buffer.fill(0);
  }
}
