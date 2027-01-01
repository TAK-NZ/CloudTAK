import test from 'node:test';
import assert from 'node:assert';
import type { Static } from '@sinclair/typebox';
import type Config from '../common/config.js';
import type { VideoLeaseResponse } from '../common/types.js';
import VideoServiceControl, { ProtocolPopulation, isHlsSource } from '../stateless/lib/control/video-service.js';
import { srtPassphrase } from '../stateless/lib/srt-passphrase.js';

type Lease = Static<typeof VideoLeaseResponse>;

/** The media server configuration MediaMTX reports, with every protocol enabled */
class TestVideoServiceControl extends VideoServiceControl {
    async configuration(): ReturnType<VideoServiceControl['configuration']> {
        return {
            configured: true,
            url: 'https://media.example.com:9997',
            external: 'https://media.example.com',
            config: {
                api: true,
                apiAddress: ':9997',
                metrics: false,
                metricsAddress: '',
                pprof: false,
                pprofAddress: '',
                playback: false,
                playbackAddress: '',
                rtsp: true,
                rtspAddress: ':8554',
                rtmp: true,
                rtmpAddress: ':1935',
                hls: true,
                hlsAddress: ':8888',
                webrtc: true,
                webrtcAddress: ':8889',
                srt: true,
                srtAddress: ':8890',
            } as never,
        };
    }
}

function lease(proxy: string | null): Lease {
    return {
        id: 1,
        path: '754fe202-f273-44b5-b29c-d90ff75d569f',
        proxy,
        stream_user: null,
        stream_pass: null,
        read_user: null,
        read_pass: null,
    } as unknown as Lease;
}

// The value media-infra derives for the same secret and path: pinned in both repositories
const PATH = '754fe202-f273-44b5-b29c-d90ff75d569f';
const PASSPHRASE = '6901852a5da486b4ae9dca9ce8c0d30b';

const control = new TestVideoServiceControl({ SigningSecret: 'secret' } as Config);

test('srtPassphrase - matches the value media-infra derives', () => {
    assert.equal(srtPassphrase('secret', PATH), PASSPHRASE);
    assert.match(srtPassphrase('secret', PATH), /^[0-9a-f]{32}$/);
    assert.notEqual(srtPassphrase('secret', PATH), srtPassphrase('secret', 'other-lease'));
    assert.notEqual(srtPassphrase('secret', PATH), srtPassphrase('other-secret', PATH));
});

test('isHlsSource - only HTTP(S) sources are HLS', () => {
    assert.equal(isHlsSource('https://cam.example.com/live/index.m3u8'), true);
    assert.equal(isHlsSource('http://cam.example.com/live/index.m3u8'), true);
    assert.equal(isHlsSource('rtsp://cam.example.com/live'), false);
    assert.equal(isHlsSource('srt://cam.example.com:9000'), false);
    assert.equal(isHlsSource('not a url'), false);
    assert.equal(isHlsSource(null), false);
    assert.equal(isHlsSource(undefined), false);
});

test('VideoServiceControl.protocols - lease with a stream published to the media server offers every protocol', async () => {
    const protocols = await control.protocols(lease(null), ProtocolPopulation.READ);
    assert.deepEqual(Object.keys(protocols).sort(), ['hls', 'rtmp', 'rtsp', 'srt', 'webrtc']);
});

test('VideoServiceControl.protocols - lease with an RTSP source offers every protocol', async () => {
    const protocols = await control.protocols(lease('rtsp://cam.example.com/live'), ProtocolPopulation.READ);
    assert.deepEqual(Object.keys(protocols).sort(), ['hls', 'rtmp', 'rtsp', 'srt', 'webrtc']);
});

test('VideoServiceControl.protocols - lease with an HLS source offers HLS only', async () => {
    // The media server has no MediaMTX path for these, so SRT, RTSP, RTMP and WebRTC cannot work
    for (const populated of [ProtocolPopulation.TEMPLATE, ProtocolPopulation.READ, ProtocolPopulation.WRITE]) {
        const protocols = await control.protocols(lease('https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'), populated);
        assert.deepEqual(Object.keys(protocols), ['hls']);
    }
});

test('VideoServiceControl.feedUrl - an HLS source is pushed to TAK Server as HLS', async () => {
    const protocols = await control.protocols(lease('https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'), ProtocolPopulation.READ);
    assert.match(control.feedUrl(protocols), /\/stream\/754fe202-f273-44b5-b29c-d90ff75d569f\/index\.m3u8$/);
});

test('VideoServiceControl.feedUrl - a stream on the media server is still pushed as SRT', async () => {
    const protocols = await control.protocols(lease(null), ProtocolPopulation.READ);
    assert.match(control.feedUrl(protocols), /^srt:\/\//);
});

test('VideoServiceControl.protocols - the SRT URL carries the lease passphrase and is marked encrypted', async () => {
    for (const populated of [ProtocolPopulation.TEMPLATE, ProtocolPopulation.READ, ProtocolPopulation.WRITE]) {
        const protocols = await control.protocols(lease(null), populated);
        assert.ok(protocols.srt);
        assert.equal(protocols.srt.encrypted, true);
        const url = new URL(protocols.srt.url);
        assert.equal(url.searchParams.get('passphrase'), PASSPHRASE);
        assert.ok(url.searchParams.get('streamid'));
    }
});

test('VideoServiceControl.protocols - the passphrase differs per lease', async () => {
    const other = { ...lease(null), path: 'a1b0f1c6-c42d-4b81-8641-4363f9e33ebf' } as Lease;
    const a = new URL((await control.protocols(lease(null), ProtocolPopulation.READ)).srt!.url);
    const b = new URL((await control.protocols(other, ProtocolPopulation.READ)).srt!.url);
    assert.notEqual(a.searchParams.get('passphrase'), b.searchParams.get('passphrase'));
});

test('VideoServiceControl.feedUrl - the SRT feed pushed to TAK Server carries the passphrase', async () => {
    const protocols = await control.protocols(lease(null), ProtocolPopulation.READ);
    assert.equal(new URL(control.feedUrl(protocols)).searchParams.get('passphrase'), PASSPHRASE);
});

test('VideoServiceControl - MEDIA_SHARE_LINKS=false refuses new share links and those made earlier', async () => {
    const secure = { ...lease(null), read_user: 'reader', read_pass: 'rpass', stream_user: 'writer', stream_pass: 'wpass' } as Lease;
    const before = process.env.MEDIA_SHARE_LINKS;

    try {
        delete process.env.MEDIA_SHARE_LINKS;
        const link = await control.share(secure, 60);
        const query = new URL(link.url).search.slice(1);
        assert.equal(control.shared(secure, query), true);
        assert.equal((await control.protocols(secure)).webrtc!.shareable, undefined);

        process.env.MEDIA_SHARE_LINKS = 'false';
        await assert.rejects(control.share(secure, 60), /Share links are turned off/);
        assert.equal(control.shared(secure, query), false);
        assert.equal((await control.protocols(secure)).webrtc!.shareable, false);
    } finally {
        if (before === undefined) delete process.env.MEDIA_SHARE_LINKS;
        else process.env.MEDIA_SHARE_LINKS = before;
    }
});
