'use strict';

// Run in the final image so loader errors retain their original diagnostics.
const assert = require('node:assert/strict');

async function checkNativeRuntime() {
  const sqlite3 = require('sqlite3');
  const { Pair } = require('zeromq');
  const database = await new Promise((resolve, reject) => {
    const connection = new sqlite3.Database(':memory:', error => error ? reject(error) : resolve(connection));
  });
  try {
    await new Promise((resolve, reject) => database.exec(
      'CREATE TABLE native_probe (value INTEGER NOT NULL); INSERT INTO native_probe VALUES (42);',
      error => error ? reject(error) : resolve()));
    const row = await new Promise((resolve, reject) => database.get(
      'SELECT value FROM native_probe', (error, result) => error ? reject(error) : resolve(result)));
    assert.equal(row.value, 42);
  } finally {
    await new Promise((resolve, reject) => database.close(error => error ? reject(error) : resolve()));
  }
  const socket = new Pair();
  socket.close();
  return { status: 'passed', node: process.version, platform: process.platform, arch: process.arch,
    sqliteVersion: sqlite3.VERSION, sqliteReadWrite: true, zeroMqSocketClosed: true };
}

module.exports = { checkNativeRuntime };
if (require.main === module) checkNativeRuntime().then(result => console.log(JSON.stringify(result)))
  .catch(error => { console.error(error); process.exitCode = 1; });
