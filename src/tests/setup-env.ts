/**
 * Import this FIRST in every test file. It points the app at a throwaway database and a test-only secret before
 * any app code reads the environment, so the tests can never touch real data.
 */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-not-for-production';
process.env.GOOGLE_CLIENT_ID = '';
// A unique database per test file, dropped when the file finishes.
process.env.MONGODB_URI = `mongodb://127.0.0.1:27017/mochingo_test_${process.pid}_${Date.now()}`;

if (!/\/mochingo_test_/.test(process.env.MONGODB_URI)) throw new Error('Refusing to run tests against a non-test database');

// The app logs every request to stdout. node:test shares that pipe with its own result messages, and on Node 22
// the two can interleave and corrupt the report ("Unable to deserialize cloned data"), so request logs are muted here.
const log = console.log.bind(console);
console.log = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('→')) return;
    log(...args);
};
