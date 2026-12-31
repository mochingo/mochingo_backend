import './setup-env.js';
import os from 'os';
import path from 'path';

// Optional: run the same tests against another MongoDB, for example a replica set (which has transactions).
if (process.env.OMS_TEST_MONGO) process.env.MONGODB_URI = `${process.env.OMS_TEST_MONGO.replace(/\/$/, '').replace(/\/(\?.*)?$/, '')}/mochingo_test_${process.pid}_${Date.now()}`;
process.env.OMS_STORAGE_PROVIDER = 'local';
process.env.OMS_UPLOAD_DIR = path.join(os.tmpdir(), `mochingo-oms-test-${process.pid}`);
