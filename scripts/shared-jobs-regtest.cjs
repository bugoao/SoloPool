'use strict';
// Production services, real Stratum TCP and an isolated Bitcoin Core daemon.
// No share hashes, block submissions or successful RPC replies are mocked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { findExecutable } = require('./p2p-regtest.cjs');
const { captureProvenance, regtestSubsidySatoshis } = require('./regtest.cjs');

const ROOT = path.resolve(__dirname, '..');
const OUTPUT = path.resolve(process.argv[2] || path.join(ROOT, 'artifacts/shared-jobs-regtest.json'));
const EXPECTED_CASES = 10;
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const DIFF_ONE = 0xffffn << 208n;
const sockets = [];
const ports = new Set();
let directory, daemon, app, rpc, services, logs = '', originalWrite;
const report = { schemaVersion: 1, startedAt: new Date().toISOString(), status: 'running',
  node: process.version, expectedCases: EXPECTED_CASES, cases: [], cleanupCompleted: false };

function save() {
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, JSON.stringify(report, null, 2) + '\n');
}

function passed(name, evidence) {
  assert(!report.cases.some(value => value.name === name), 'Duplicate case: ' + name);
  report.cases.push({ name, status: 'passed', evidence });
  save();
  console.log('PASS: ' + name);
}

async function waitFor(label, check, timeout = 25000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(25);
  }
  throw new Error('Timed out: ' + label);
}

async function freePort() {
  for (;;) {
    const server = net.createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const value = server.address().port;
    await new Promise(resolve => server.close(resolve));
    if (!ports.has(value)) { ports.add(value); return value; }
  }
}

function makeRpc(port, user, password) {
  let id = 0;
  return (method, params = [], wallet = '') => new Promise((resolve, reject) => {
    const requestId = ++id;
    const body = JSON.stringify({ id: requestId, method, params });
    const request = http.request({ hostname: '127.0.0.1', port,
      path: wallet ? '/wallet/' + encodeURIComponent(wallet) : '/', method: 'POST',
      auth: user + ':' + password,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, response => {
      const chunks = [];
      response.on('data', bytes => chunks.push(bytes));
      response.on('error', reject);
      response.on('end', () => {
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (value.error) throw Object.assign(new Error(method + ': ' + value.error.message), { code: value.error.code });
          assert.equal(value.id, requestId, 'Core RPC request ID');
          resolve(value.result);
        } catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.setTimeout(15000, () => request.destroy(new Error('Core RPC timeout: ' + method)));
    request.end(body);
  });
}

async function startCore() {
  const installed = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Bitcoin', 'daemon', 'bitcoind.exe');
  const executable = findExecutable(process.env.BITCOIND_PATH ||
    (process.platform === 'win32' && fs.existsSync(installed) ? installed : 'bitcoind'));
  assert(executable, 'Set BITCOIND_PATH to the real Bitcoin Core daemon');
  const rpcPort = await freePort();
  const p2pPort = await freePort();
  const zmq = 'tcp://127.0.0.1:' + await freePort();
  const user = 'shared-jobs';
  const password = randomBytes(24).toString('hex');
  const datadir = path.join(directory, 'core');
  fs.mkdirSync(datadir);
  const child = spawn(executable, ['-regtest', '-server=1', '-listen=0', '-connect=0',
    '-dnsseed=0', '-discover=0', '-dbcache=32', '-par=1', '-checkmempool=1', '-checkblockindex=1',
    '-printtoconsole=1', '-fallbackfee=0.00001', '-datadir=' + datadir,
    '-rpcbind=127.0.0.1', '-rpcallowip=127.0.0.1', '-rpcport=' + rpcPort, '-port=' + p2pPort,
    '-rpcuser=' + user, '-rpcpassword=' + password, '-zmqpubhashblock=' + zmq],
  { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  daemon = { child, log: '', error: null };
  child.on('error', error => { daemon.error = error; });
  const capture = bytes => { daemon.log = (daemon.log + bytes).slice(-40000); };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  rpc = makeRpc(rpcPort, user, password);
  await waitFor('real Core startup', async () => {
    if (daemon.error) throw daemon.error;
    if (child.exitCode !== null) throw new Error(daemon.log);
    try { return (await rpc('getblockchaininfo')).chain === 'regtest'; } catch { return false; }
  });
  report.core = { executable, sha256: createHash('sha256').update(fs.readFileSync(executable)).digest('hex'),
    version: (await rpc('getnetworkinfo')).subversion, isolated: true, checkMempool: 1, checkBlockIndex: true };
  return { rpcPort, user, password, zmq };
}

async function startPool(core) {
  const stratumPort = await freePort();
  const apiPort = await freePort();
  const data = path.join(directory, 'pool');
  fs.mkdirSync(data);
  const emptyEnv = path.join(directory, 'empty.env');
  fs.writeFileSync(emptyEnv, '');
  Object.assign(process.env, { DOTENV_CONFIG_PATH: emptyEnv, NODE_ENV: 'production', LOG_LEVEL: 'debug',
    DATABASE_PATH: path.join(data, 'pool.sqlite'), BLOCK_SUBMIT_DATA_DIR: data, P2P_FAST_DATA_DIR: data,
    API_HOST: '127.0.0.1', API_PORT: String(apiPort), STRATUM_HOST: '127.0.0.1', STRATUM_PORT: String(stratumPort),
    NETWORK: 'regtest', BITCOIN_RPC_URL: 'http://127.0.0.1', BITCOIN_RPC_PORT: String(core.rpcPort),
    BITCOIN_RPC_USER: core.user, BITCOIN_RPC_PASSWORD: core.password, BITCOIN_RPC_COOKIEFILE: '',
    BITCOIN_RPC_TIMEOUT: '2000', BITCOIN_LONGPOLL_TIMEOUT_MS: '10000',
    BITCOIN_ZMQ_HOST: '', BITCOIN_ZMQ_HASHBLOCK_URL: core.zmq,
    BITCOIN_P2P_FAST_PEER: '', BITCOIN_P2P_FAST_PEERS: '', P2P_FAST_PEER_UUID: '', p2p_fast_peer_uuid: '',
    EXTRANONCE1_BYTES: '4', EXTRANONCE2_BYTES: '8', POOL_IDENTIFIER: 'Shared-Jobs-Core-Regtest',
    DIFFICULTY_DEFAULT: '0.00001', DIFFICULTY_MIN: '0.00001', DIFFICULTY_MAX: '1',
    DIFFICULTY_RETARGET_INTERVAL_SECONDS: '86400', STRATUM_MAX_CONNECTIONS: '16' });
  require('reflect-metadata');
  const bitcoin = require('bitcoinjs-lib');
  bitcoin.initEccLib(require('tiny-secp256k1'));
  const { NestFactory } = require('@nestjs/core');
  const { FastifyAdapter } = require('@nestjs/platform-fastify');
  const { useContainer } = require('class-validator');
  const { AppModule } = require('../dist/app.module');
  const { BitcoinRpcService } = require('../dist/services/bitcoin-rpc.service');
  const { StratumV1JobsService } = require('../dist/services/stratum-v1-jobs.service');
  const { StratumV1Service } = require('../dist/services/stratum-v1.service');
  const logger = require('../dist/utils/pool-logger');
  originalWrite = fs.write;
  fs.write = function (fd, buffer, offset, length, position, callback) {
    if ((fd === 1 || fd === 2) && Buffer.isBuffer(buffer) && typeof offset === 'number') {
      logs = (logs + buffer.subarray(offset, offset + length).toString('utf8')).slice(-300000);
    }
    return originalWrite.apply(this, arguments);
  };
  logger.configurePoolLogging('debug');
  app = await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false });
  app.setGlobalPrefix('api');
  useContainer(app.select(AppModule), { fallbackOnErrors: true });
  await app.listen(apiPort, '127.0.0.1');
  services = { bitcoin, logger, jobs: app.get(StratumV1JobsService),
    rpc: app.get(BitcoinRpcService), stratum: app.get(StratumV1Service) };
  await waitFor('validated public mining template', () => services.jobs.isReady);
  return { stratumPort, data };
}

async function miner(pool, address, name, mask = 0, difficulty = 0.00001) {
  const socket = net.connect(pool.stratumPort, '127.0.0.1');
  sockets.push(socket);
  const messages = [];
  let buffer = '', messageId = 10, parseError;
  socket.on('error', () => {});
  socket.on('data', bytes => {
    buffer += bytes.toString('utf8');
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (line) try { messages.push(JSON.parse(line)); } catch (error) { parseError = error; }
    }
  });
  await once(socket, 'connect');
  const connection = { socket, worker: address + '.' + name, address, mask,
    send(value) { socket.write(JSON.stringify(value) + '\n'); },
    wait(predicate) { return waitFor('Stratum response for ' + name, () => {
      if (parseError) throw parseError;
      const index = messages.findIndex(predicate);
      if (index >= 0) return messages.splice(index, 1)[0];
      assert(!socket.destroyed, 'Miner disconnected: ' + name);
      return false;
    }); },
    async submit(params) {
      const id = ++messageId;
      this.send({ id, method: 'mining.submit', params });
      return this.wait(value => value.id === id);
    } };
  if (mask) {
    connection.send({ id: 1, method: 'mining.configure', params: [['version-rolling'], {
      'version-rolling.mask': mask.toString(16).padStart(8, '0'), 'version-rolling.min-bit-count': 1 }] });
    const configured = await connection.wait(value => value.id === 1);
    assert.equal(configured.result['version-rolling'], true);
    connection.mask = parseInt(configured.result['version-rolling.mask'], 16);
  }
  connection.send({ id: 4, method: 'mining.suggest_difficulty', params: [difficulty] });
  connection.send({ id: 2, method: 'mining.subscribe', params: ['shared-jobs-regtest/1'] });
  connection.send({ id: 3, method: 'mining.authorize', params: [connection.worker, 'x'] });
  const subscription = await connection.wait(value => value.id === 2);
  assert.equal((await connection.wait(value => value.id === 3)).result, true);
  connection.ex1 = subscription.result[1];
  connection.ex2Bytes = subscription.result[2];
  connection.difficulty = (await connection.wait(value => value.method === 'mining.set_difficulty')).params[0];
  assert.equal(connection.difficulty, difficulty);
  assert.equal(connection.ex1.length, 8);
  assert.equal(connection.ex2Bytes, 8);
  connection.job = (await connection.wait(value => value.method === 'mining.notify')).params;
  connection.server = await waitFor('server connection registration', () =>
    [...services.stratum.clients].find(client => client.socket.remotePort === socket.localPort));
  return connection;
}

function solve(connection, job, extraIndex, minimumDifficulty = connection.difficulty, maximumDifficulty = Infinity) {
  const { bitcoin } = services;
  const extra = BigInt(extraIndex).toString(16).padStart(connection.ex2Bytes * 2, '0');
  const coinbase = bitcoin.Transaction.fromHex(job[2] + connection.ex1 + extra + job[3]);
  let merkle = coinbase.getHash(false);
  for (const branch of job[4]) merkle = bitcoin.crypto.hash256(Buffer.concat([merkle, Buffer.from(branch, 'hex')]));
  const bits = connection.mask ? (connection.mask & -connection.mask) >>> 0 : 0;
  const header = Buffer.alloc(80);
  header.writeUInt32LE(((parseInt(job[5], 16) & ~connection.mask) | bits) >>> 0, 0);
  Buffer.from(job[1], 'hex').swap32().copy(header, 4);
  header.set(merkle, 36);
  header.writeUInt32LE(parseInt(job[7], 16), 68);
  header.writeUInt32LE(parseInt(job[6], 16), 72);
  const networkTarget = bitcoin.Block.calculateTarget(parseInt(job[6], 16));
  for (let nonce = 0; nonce < 10000000; nonce++) {
    header.writeUInt32LE(nonce, 76);
    const hash = createHash('sha256').update(createHash('sha256').update(header).digest()).digest().reverse();
    const hashValue = BigInt('0x' + hash.toString('hex'));
    const difficulty = Number(DIFF_ONE) / Number(hashValue);
    if (difficulty >= minimumDifficulty && difficulty < maximumDifficulty && Buffer.compare(hash, networkTarget) <= 0) {
      return { header, hash: hash.toString('hex'), difficulty, coinbase,
        params: [connection.worker, job[0], extra, job[7], nonce.toString(16).padStart(8, '0'),
          ...(connection.mask ? [bits.toString(16).padStart(8, '0')] : [])] };
    }
  }
  throw new Error('Unable to solve real regtest share');
}

async function verifyCore(solution, address) {
  const { bitcoin } = services;
  let decoded = await waitFor('Core acceptance of ' + solution.hash, async () => {
    try { return await rpc('getblock', [solution.hash, 2]); } catch { return false; }
  });
  const raw = bitcoin.Block.fromHex(await rpc('getblock', [solution.hash, 0]));
  assert.equal(Buffer.from(raw.toBuffer(true)).toString('hex'), solution.header.toString('hex'));
  assert(raw.checkProofOfWork());
  assert(raw.checkTxRoots());
  assert.equal(raw.transactions[0].outs[0].value, BigInt(regtestSubsidySatoshis(decoded.height)));
  assert.equal(Buffer.from(raw.transactions[0].outs[0].script).toString('hex'),
    Buffer.from(bitcoin.address.toOutputScript(address, bitcoin.networks.regtest)).toString('hex'));
  // Core may initially store an equal-work sibling as "inconclusive" without
  // activating it. Make every candidate the active tip to force full branch
  // validation; merely being retrievable with getblock is insufficient proof.
  if (decoded.confirmations <= 0) await rpc('preciousblock', [solution.hash]);
  await waitFor('Core fully validates and activates ' + solution.hash,
    async () => await rpc('getbestblockhash') === solution.hash);
  decoded = await rpc('getblock', [solution.hash, 2]);
  assert(decoded.confirmations > 0, 'Candidate did not pass active-chain validation');
  return { hash: solution.hash, height: decoded.height, confirmations: decoded.confirmations,
    activatedAndValidated: true, rewardSatoshis: String(raw.transactions[0].outs[0].value),
    payoutAddress: address, difficulty: solution.difficulty };
}

async function cleanup() {
  for (const socket of sockets) socket.destroy();
  if (app) await app.close();
  if (services) await services.logger.flushPoolLogs();
  if (originalWrite) fs.write = originalWrite;
  if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) {
    const exited = once(daemon.child, 'exit');
    try { await rpc('stop'); } catch {}
    await Promise.race([exited, sleep(5000)]);
    if (daemon.child.exitCode === null && daemon.child.signalCode === null) {
      daemon.child.kill('SIGKILL');
      await Promise.race([exited, sleep(3000)]);
    }
    assert(daemon.child.exitCode !== null || daemon.child.signalCode !== null, 'Owned Core did not stop');
  }
  if (directory) {
    const resolved = path.resolve(directory);
    const temporaryRoot = path.resolve(os.tmpdir()) + path.sep;
    assert(resolved.startsWith(temporaryRoot) && path.basename(resolved).startsWith('solo-pool-shared-jobs-'));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    assert(!fs.existsSync(resolved), 'Temporary regtest directory remains');
  }
  report.cleanupCompleted = true;
}

async function main() {
  assert.equal(process.versions.node.split('.')[0], '26', 'Use Node 26 for real-Core regression');
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-pool-shared-jobs-'));
  report.provenance = captureProvenance();
  const core = await startCore();
  await rpc('createwallet', ['shared-jobs']);
  const addressA = await rpc('getnewaddress', ['shared-a', 'bech32'], 'shared-jobs');
  const addressB = await rpc('getnewaddress', ['shared-b', 'bech32m'], 'shared-jobs');
  await rpc('generatetoaddress', [101, addressA]);
  const pool = await startPool(core);
  const first = await miner(pool, addressA, 'first');
  const second = await miner(pool, addressA, 'second', 0x00002000);
  const other = await miner(pool, addressB, 'other', 0x00004000, 0.00002);
  const initial = first.job;
  assert.equal(second.job[0], initial[0]);
  assert.equal(other.job[0], initial[0]);
  assert.deepEqual(second.job, first.job);
  assert.notEqual(other.job[3], first.job[3]);
  assert.equal(new Set([first.ex1, second.ex1, other.ex1]).size, 3);
  assert.equal(services.jobs.getJobById(initial[0], first.server.connectionId).difficulty, 0.00001);
  assert.equal(services.jobs.getJobById(initial[0], other.server.connectionId).difficulty, 0.00002);
  passed('same public job ID with isolated addresses, masks, extranonces and difficulty', {
    jobId: initial[0], connections: 3, sameAddressNotifyIdentical: true, differentAddressCoinbaseDistinct: true,
    extranonce1Distinct: true, difficulties: [0.00001, 0.00001, 0.00002], masks: [0, second.mask, other.mask] });

  // Only the timing of a pending retarget is controlled here. Real Core GBT,
  // production dispatch, all hashes and the historical share checks are intact.
  first.server.pendingDifficulty = 0.00002;
  // Fast generation can put the median-time floor ahead of the wall clock.
  // Advance only this isolated Core's test clock so its real GBT changes now.
  const beforeRefresh = await rpc('getblocktemplate', [{ rules: ['segwit'] }]);
  await rpc('setmocktime', [Math.max(Math.floor(Date.now() / 1000), beforeRefresh.curtime) + 1]);
  try { await services.rpc.refreshBlockTemplate('shared_jobs_regtest'); }
  finally { await rpc('setmocktime', [0]); }
  const updates = await Promise.all([first, second, other].map(connection => connection.wait(value =>
    value.method === 'mining.notify' && value.params[0] !== initial[0])));
  assert(updates.every(value => value.params[8] === false));
  assert.equal(new Set(updates.map(value => value.params[0])).size, 1);
  const nextId = updates[0].params[0];
  assert.equal(services.jobs.getJobById(initial[0], first.server.connectionId).difficulty, 0.00001);
  assert.equal(services.jobs.getJobById(nextId, first.server.connectionId).difficulty, 0.00002);
  assert.equal(services.jobs.getJobById(nextId, second.server.connectionId).difficulty, 0.00001);
  passed('same-tip clean=false refresh preserves old assignment difficulty', {
    oldJobId: initial[0], newJobId: nextId, oldDifficulty: 0.00001, newDifficulty: 0.00002,
    otherConnectionDifficulty: 0.00001, scheduling: 'test schedules one pending retarget before real GBT refresh' });

  const oldSolution = solve(first, initial, 1, 0.00001, 0.00002);
  assert.equal((await first.submit(oldSolution.params)).result, true);
  passed('old clean=false share uses historical difficulty and reaches real Core', await verifyCore(oldSolution, addressA));

  const secondSolution = solve(second, initial, 2);
  assert.equal((await second.submit(secondSolution.params)).result, true);
  passed('second same-address connection submits the same job ID independently with BIP310',
    await verifyCore(secondSolution, addressA));

  const otherSolution = solve(other, other.job, 3);
  assert.equal((await other.submit(otherSolution.params)).result, true);
  passed('different payout address and version mask remain isolated under shared job ID',
    await verifyCore(otherSolution, addressB));

  assert.equal((await second.submit(secondSolution.params)).error?.[0], 22);
  passed('duplicate share under shared job ID is rejected', { jobId: initial[0], errorCode: 22 });

  first.socket.destroy();
  await waitFor('first owner assignments removed', () =>
    !services.jobs.getJobById(initial[0], first.server.connectionId));
  assert(services.jobs.getJobById(initial[0], second.server.connectionId));
  const survivorSolution = solve(second, initial, 4);
  assert.equal((await second.submit(survivorSolution.params)).result, true);
  passed('disconnect removes only its owner and another owner can still mine the old job',
    await verifyCore(survivorSolution, addressA));

  await services.rpc.refreshBlockTemplate('shared_jobs_regtest_after_candidates');
  const late = await miner(pool, addressA, 'late');
  assert.notEqual(late.job[0], initial[0]);
  const unassigned = [...survivorSolution.params]; unassigned[0] = late.worker;
  assert.equal((await late.submit(unassigned)).error?.[0], 21);
  const invalidMask = [...otherSolution.params]; invalidMask[2] = '0000000000000005'; invalidMask[5] = '00008000';
  assert.equal((await other.submit(invalidMask)).error?.[0], 20);
  passed('unassigned historical ID and bits outside the connection mask are rejected', {
    oldJobId: initial[0], lateConnectionJobId: late.job[0], unassignedErrorCode: 21, invalidMaskErrorCode: 20 });

  const tooEasy = solve(other, other.job, 6, 0.00001, 0.00002);
  assert.equal((await other.submit(tooEasy.params)).error?.[0], 23);
  // A valid network-target candidate must still reach Core even if below this
  // connection's assigned share difficulty; production intentionally preserves it.
  const tooEasyEvidence = await verifyCore(tooEasy, addressB);
  passed('connection-specific share target is enforced while valid network candidates are preserved',
    { ...tooEasyEvidence, assignedDifficulty: 0.00002, shareErrorCode: 23 });

  await sleep(300);
  const announced = (await rpc('generatetoaddress', [1, addressA]))[0];
  await waitFor('normalized real ZMQ block log', () => logs.split('\n').some(line =>
    line.includes('ZMQ block notification received') && line.includes('hash=' + announced)));
  await services.logger.flushPoolLogs();
  const jobLines = logs.split('\n').filter(line => / INFO (new block|template update) /.test(line));
  assert(jobLines.length > 0, 'No concise public job logs');
  for (const line of jobLines) {
    assert(/ job_id=[0-9a-f]+ height=\d+ txs=\d+ reward=\d+ sat nbits=[0-9a-f]{8} clean_jobs=(true|false)/.test(line), line);
    assert(!line.includes('template_id=') && !line.includes('template_source='), line);
  }
  passed('concise job logs and real ZMQ hash match Bitcoin Core', {
    coreBlockHash: announced, publicJobLines: jobLines.length, sampleJobLine: jobLines[0],
    zmqLine: logs.split('\n').find(line => line.includes('ZMQ block notification received') && line.includes(announced)) });
  assert.equal(report.cases.length, EXPECTED_CASES);
  assert.equal(await rpc('verifychain', [4, 0]), true);
  report.verifyChain = { level: 4, blocks: 0, result: true };
  report.finalProvenance = captureProvenance();
  for (const area of ['source', 'build']) {
    assert.equal(report.finalProvenance[area].sha256, report.provenance[area].sha256,
      area + ' changed during shared jobs regression');
  }
}

main().then(() => { report.status = 'passed'; }, error => {
  report.status = 'failed';
  report.error = { message: error.message, stack: error.stack };
  if (daemon) report.coreLogTail = daemon.log;
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  try { await cleanup(); }
  catch (error) { report.status = 'failed'; report.cleanupError = error.message; process.exitCode = 1; }
  report.completedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify({ output: OUTPUT, status: report.status, cases: report.cases.length,
    cleanupCompleted: report.cleanupCompleted }));
});
