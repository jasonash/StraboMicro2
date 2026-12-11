/**
 * Failed loads from the server (src/utils/networkError.ts): a request that
 * got no answer is a warning with a plain message, anything else an error
 * (Sentry ELECTRON-3K, ELECTRON-37).
 *
 *   npm run test:network-error
 */

import {
  isNetworkFailure,
  serverName,
  couldNotReachText,
  loadFailureText,
  logLoadFailure,
} from '../src/utils/networkError.ts';

let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else {
    failures++;
    console.log(`  FAIL  ${label}\n        ${JSON.stringify(detail)}`);
  }
}

const SERVER = 'https://strabospot.org';
const PLAIN = 'Could not reach strabospot.org. Check your connection and try again.';

// --- which failures are network failures ---
check('Chromium fetch failure', isNetworkFailure(new TypeError('Failed to fetch')));
check('with the host Sentry adds', isNetworkFailure(new TypeError('Failed to fetch (strabospot.org)')));
check('Safari wording', isNetworkFailure(new TypeError('Load failed')));
check('Firefox wording', isNetworkFailure(new TypeError('NetworkError when attempting to fetch resource.')));
check('Node wording', isNetworkFailure(new TypeError('fetch failed')));
check('authenticatedFetch, token refresh got no answer', isNetworkFailure(new Error(couldNotReachText(SERVER))));
check('a real failed fetch (nothing listens on port 9)', await fetch('http://127.0.0.1:9/').then(
  () => false,
  (err: unknown) => isNetworkFailure(err),
));

check('server error status is not', !isNetworkFailure(new Error('Failed to load samples: HTTP 500')));
check('instrument list status is not', !isNetworkFailure(new Error('Failed to fetch instrument list: 500')));
check('another TypeError is not', !isNetworkFailure(new TypeError("Cannot read properties of undefined (reading 'samples')")));
check('bad JSON is not', !isNetworkFailure(new SyntaxError('Unexpected token < in JSON at position 0')));
check('Login cancelled is not', !isNetworkFailure(new Error('Login cancelled')));
check('a string is not', !isNetworkFailure('Failed to fetch'));
check('null is not', !isNetworkFailure(null));

// --- the server's name ---
check('host', serverName('https://strabospot.org') === 'strabospot.org');
check('www dropped, path ignored', serverName('https://www.strabospot.org/jwtdb/x?y=1') === 'strabospot.org');
check('port kept', serverName('http://localhost:8080') === 'localhost:8080');
check('unreadable address', serverName('not a url') === 'the server');
check('empty address', serverName('') === 'the server');

// --- what the dialog shows ---
check('network failure: plain line', loadFailureText(new TypeError('Failed to fetch (strabospot.org)'), SERVER, 'x') === PLAIN,
  loadFailureText(new TypeError('Failed to fetch (strabospot.org)'), SERVER, 'x'));
check('named after the configured server', loadFailureText(new TypeError('Failed to fetch'), 'http://localhost:8080', 'x')
  === 'Could not reach localhost:8080. Check your connection and try again.');
check('other error: its own message', loadFailureText(new Error('Failed to load samples: HTTP 500'), SERVER, 'x')
  === 'Failed to load samples: HTTP 500');
check('not an Error: the fallback', loadFailureText({ odd: true }, SERVER, 'Failed to load samples') === 'Failed to load samples');
check('empty message: the fallback', loadFailureText(new Error(''), SERVER, 'Failed to load samples') === 'Failed to load samples');

// --- warning or error ---
const calls: string[] = [];
const realError = console.error;
const realWarn = console.warn;
console.error = () => { calls.push('error'); };
console.warn = () => { calls.push('warn'); };
try {
  logLoadFailure('[Test]', new TypeError('Failed to fetch'));
  logLoadFailure('[Test]', new Error('Failed to load samples: HTTP 500'));
  logLoadFailure('[Test]', 'odd');
} finally {
  console.error = realError;
  console.warn = realWarn;
}
check('network failure warns, the others are errors', calls.join(',') === 'warn,error,error', calls);

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
