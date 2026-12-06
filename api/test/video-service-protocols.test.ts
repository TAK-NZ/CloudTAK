import test from 'node:test';
import assert from 'node:assert';
import type { Static } from '@sinclair/typebox';
import type Config from '../common/config.js';
import type { VideoLeaseResponse } from '../common/types.js';
import VideoServiceControl, { ProtocolPopulation, isHlsSource } from '../stateless/lib/control/video-service.js';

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

const control = new TestVideoServiceControl({} as Config);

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
