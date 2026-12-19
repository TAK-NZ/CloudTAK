import test from 'node:test';
import assert from 'node:assert';
import { isWebSession } from '../common/session-lifetime.js';

// Real user agents. The same ones are classified by sessionClient() in app/src/utils/session-client.spec.ts
const WEB = [
    ['Chrome on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'],
    ['Safari on macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15'],
    ['Safari on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'],
    ['Chrome on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/157.0.8103.37 Mobile/15E148 Safari/604.1'],
    ['Chrome on Android', 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36'],
    ['Firefox on Linux', 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'],
    ['no user agent', ''],
];

const NOT_WEB = [
    ['Android app WebView', 'Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A.250605.031.A3; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/157.0.0.0 Mobile Safari/537.36'],
    ['iOS app WKWebView', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'],
    ['iPad app WKWebView', 'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'],
    ['curl', 'curl/8.5.0'],
    ['Python', 'python-requests/2.32.3'],
    ['Node fetch', 'node'],
    ['Headless Chrome', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.0.0 Safari/537.36'],
];

for (const [name, ua] of WEB) {
    test(`isWebSession - ${name} is a web session`, () => {
        assert.equal(isWebSession(ua), true);
    });
}

for (const [name, ua] of NOT_WEB) {
    test(`isWebSession - ${name} is not a web session`, () => {
        assert.equal(isWebSession(ua), false);
    });
}

test('isWebSession - a missing user agent is a web session', () => {
    assert.equal(isWebSession(undefined), true);
    assert.equal(isWebSession(null), true);
});
