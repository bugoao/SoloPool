import { ConfigService } from '@nestjs/config';
import * as bitcoin from 'bitcoinjs-lib';
import { BehaviorSubject, Subject } from 'rxjs';
import { MiningJob } from '../models/MiningJob';
import type { IBlockTemplate } from '../models/bitcoin-rpc/IBlockTemplate';
import { parseBitcoinP2pHeader } from './bitcoin-p2p-fast.service';
import { type IJobTemplate, StratumV1JobsService } from './stratum-v1-jobs.service';

function transaction(seed: number, witness = seed): bitcoin.Transaction {
  const tx = new bitcoin.Transaction();
  tx.version = 2;
  tx.addInput(Buffer.alloc(32, seed), 0, 0xfffffffe);
  tx.ins[0].witness = [Buffer.from([witness])];
  tx.addOutput(Buffer.from([bitcoin.opcodes.OP_TRUE]), 1000n);
  return tx;
}

function template(transactions: bitcoin.Transaction[], curtime = Math.floor(Date.now() / 1000)): IBlockTemplate {
  return { version: 0x20000000, rules: ['segwit'], vbavailable: {}, vbrequired: 0,
    previousblockhash: '11'.repeat(32),
    // Deliberately unchanged claims: identity must use the complete raw bytes instead.
    transactions: transactions.map(tx => ({ data: tx.toHex(), txid: 'aa'.repeat(32), hash: 'bb'.repeat(32),
      depends: [], sigops: 0, weight: tx.weight() })),
    coinbaseaux: {}, coinbasevalue: 5000000000, longpollid: 'memory-test',
    target: `7fffff${'00'.repeat(29)}`, mintime: curtime - 1, curtime,
    mutable: ['time', 'transactions', 'prevblock'], noncerange: '00000000ffffffff',
    sigoplimit: 80000, sizelimit: 4000000, weightlimit: 4000000, bits: '207fffff', height: 101,
    default_witness_commitment: '', capabilities: ['proposal'] };
}

function setup(network = 'regtest') {
  const templates = new Subject<IBlockTemplate>();
  const availability = new BehaviorSubject(true);
  const announcements = new Subject();
  const jobs = new StratumV1JobsService({ blockTemplate$: templates.asObservable(), availability$: availability.asObservable() } as any,
    { announcements$: announcements.asObservable(), setLocalTip() {}, setAuthoritativeTip() {} } as any,
    new ConfigService({ NETWORK: network }));
  return { jobs, templates, availability, announcements };
}

const emit = async (subject: Subject<IBlockTemplate>, value: IBlockTemplate) => {
  subject.next(value);
  await Promise.resolve();
};

describe('transaction memory ownership across Stratum templates', () => {
  it('parses each unique raw transaction once across changed-time GBT templates', async () => {
    const { jobs, templates } = setup();
    const published: IJobTemplate[] = [];
    jobs.newMiningJob$.subscribe(value => published.push(value));
    try {
      const input = template([transaction(1), transaction(2)]);
      await emit(templates, input);
      await emit(templates, { ...input, curtime: input.curtime + 1 });
      expect(published).toHaveLength(2);
      expect(published[1].block.transactions[1]).toBe(published[0].block.transactions[1]);
      expect(published[1].block.transactions[2]).toBe(published[0].block.transactions[2]);
      expect(published[1].block.transactions[0]).not.toBe(published[0].block.transactions[0]);
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 2, references: 4, parses: 2, hits: 2 });
    } finally { jobs.onModuleDestroy(); }
    expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 0, references: 0, serializedBytes: 0 });
  });

  it('publishes changed complete data despite identical claimed ids and notification metadata', async () => {
    const { jobs, templates } = setup();
    const published: IJobTemplate[] = [];
    jobs.newMiningJob$.subscribe(value => published.push(value));
    try {
      const original = transaction(3, 1);
      const changedWitness = transaction(3, 2);
      const changedOutput = original.clone();
      changedOutput.outs[0].value++;
      expect(original.getId()).toBe(changedWitness.getId());
      const input = template([original]);
      await emit(templates, input);
      await emit(templates, { ...input, transactions: template([changedWitness], input.curtime).transactions });
      await emit(templates, { ...input, transactions: template([changedOutput], input.curtime).transactions });
      expect(published).toHaveLength(3);
      expect(new Set(published.map(value => value.block.transactions[1])).size).toBe(3);
      expect(published.map(value => value.block.transactions[1].toHex()))
        .toEqual([original.toHex(), changedWitness.toHex(), changedOutput.toHex()]);
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 3, references: 3, parses: 3 });
    } finally { jobs.onModuleDestroy(); }
  });

  it('keeps old job candidate bytes and witness roots intact after publishing newer shared transactions', async () => {
    const { jobs, templates } = setup();
    const published: IJobTemplate[] = [];
    jobs.newMiningJob$.subscribe(value => published.push(value));
    try {
      const common = transaction(4);
      const input = template([common]);
      await emit(templates, input);
      const old = published[0];
      const address = bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, 7), network: bitcoin.networks.regtest }).address;
      const job = new MiningJob(new ConfigService(), bitcoin.networks.regtest, 'old', address, old, 'owner');
      jobs.addJob(job);
      const header = job.buildHeader(old, 0, 42, '11'.repeat(8), '22'.repeat(4), old.block.timestamp);
      const before = job.buildBlock(old, header, '11'.repeat(8), '22'.repeat(4));
      const expected = before.toHex();
      await emit(templates, { ...template([common, transaction(5)], input.curtime + 1), previousblockhash: '22'.repeat(32) });
      const retained = jobs.getJobTemplateById(job.jobTemplateId);
      expect(retained).toBe(old);
      expect(jobs.getJobById('old', job.ownerId)).toBe(job);
      expect(published[1].block.transactions[1]).toBe(old.block.transactions[1]);
      const after = job.buildBlock(retained, header, '11'.repeat(8), '22'.repeat(4));
      expect(after.toHex()).toBe(expected);
      expect(after.checkTxRoots()).toBe(true);
      expect(after.transactions[1].toHex()).toBe(common.toHex());
      expect(after.transactions[0]).not.toBe(before.transactions[0]);
      expect(after.transactions[1]).toBe(before.transactions[1]);
    } finally { jobs.onModuleDestroy(); }
  });

  it('isolates miner coinbases and candidate snapshots while sharing non-coinbase transactions', async () => {
    const { jobs, templates } = setup();
    const published: IJobTemplate[] = [];
    jobs.newMiningJob$.subscribe(value => published.push(value));
    try {
      const transactions = [transaction(14), transaction(15), transaction(16)];
      const input = template(transactions);
      await emit(templates, input);
      const first = published[0];
      const firstSnapshot = first.block.toHex();
      const branches = first.merkle_branch.slice();
      const address = (seed: number) => bitcoin.payments.p2wpkh({
        hash: Buffer.alloc(20, seed), network: bitcoin.networks.regtest,
      }).address;
      const ownerA = new MiningJob(new ConfigService(), bitcoin.networks.regtest, 'a', address(1), first, 'a');
      const firstHeader = ownerA.buildHeader(first, 0, 1, '11'.repeat(8), '22'.repeat(4), first.block.timestamp);
      const candidateA = ownerA.buildBlock(first, firstHeader, '11'.repeat(8), '22'.repeat(4));
      const candidateSnapshot = candidateA.toHex();

      await emit(templates, { ...input, curtime: input.curtime + 1 });
      const second = published[1];
      const ownerB = new MiningJob(new ConfigService(), bitcoin.networks.regtest, 'b', address(2), second, 'b');
      const secondHeader = ownerB.buildHeader(second, 0, 2, '33'.repeat(8), '44'.repeat(4), second.block.timestamp);
      const candidateB = ownerB.buildBlock(second, secondHeader, '33'.repeat(8), '44'.repeat(4));
      const anotherHeader = ownerA.buildHeader(first, 0, 3, '11'.repeat(8), '55'.repeat(4), first.block.timestamp);
      const anotherA = ownerA.buildBlock(first, anotherHeader, '11'.repeat(8), '55'.repeat(4));

      expect(first.block.toHex()).toBe(firstSnapshot);
      expect(first.merkle_branch).toEqual(branches);
      expect(candidateA.toHex()).toBe(candidateSnapshot);
      expect(candidateA.transactions[0]).not.toBe(candidateB.transactions[0]);
      expect(candidateA.transactions[0]).not.toBe(anotherA.transactions[0]);
      expect(candidateA.transactions[0].toHex()).not.toBe(candidateB.transactions[0].toHex());
      expect(candidateA.transactions[0].toHex()).not.toBe(anotherA.transactions[0].toHex());
      for (const candidate of [candidateA, candidateB, anotherA]) {
        expect(candidate.checkTxRoots()).toBe(true);
        expect(candidate.transactions.slice(1).map(tx => tx.toHex())).toEqual(transactions.map(tx => tx.toHex()));
        candidate.transactions.slice(1).forEach((tx, index) => { expect(tx).toBe(first.block.transactions[index + 1]); });
      }
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 3, references: 6, parses: 3, hits: 3 });
    } finally { jobs.onModuleDestroy(); }
  });

  it('keeps current miner jobs beyond five minutes without new or changed GBT work', async () => {
    jest.useFakeTimers();
    const { jobs, templates } = setup();
    const published: IJobTemplate[] = [];
    jobs.newMiningJob$.subscribe(value => published.push(value));
    try {
      const input = template([transaction(17)]);
      await emit(templates, input);
      const active = published[0];
      const address = bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, 7), network: bitcoin.networks.regtest }).address;
      const assignment = new MiningJob(new ConfigService(), bitcoin.networks.regtest, 'current', address, active, 'owner');
      jobs.addJob(assignment);
      await jest.advanceTimersByTimeAsync(360000);
      await emit(templates, input);
      expect(published).toHaveLength(1);
      expect(jobs.getJobById(assignment.jobId, assignment.ownerId)).toBe(assignment);
      expect(jobs.getJobTemplateById(assignment.jobTemplateId)).toBe(active);
      expect(jobs.isReady).toBe(true);
      const header = assignment.buildHeader(active, 0, 1, '11'.repeat(8), '22'.repeat(4), active.block.timestamp);
      expect(assignment.buildBlock(active, header, '11'.repeat(8), '22'.repeat(4)).checkTxRoots()).toBe(true);
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 1, references: 1, parses: 1 });

      await emit(templates, template([transaction(18)]));
      expect(jobs.getJobById(assignment.jobId, assignment.ownerId)).toBeUndefined();
      expect(jobs.getJobTemplateById(active.blockData.id)).toBeUndefined();
      expect(published).toHaveLength(2);
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 1, references: 1, parses: 2 });
    } finally { jobs.onModuleDestroy(); jest.useRealTimers(); }
  });

  it('reclaims expired inactive templates and miner jobs without another GBT while keeping active work', async () => {
    jest.useFakeTimers();
    const { jobs, templates, availability } = setup();
    try {
      templates.next(template([transaction(6)]));
      const firstId = Object.keys(jobs.blocks)[0];
      const firstJob = { jobId: 'inactive', ownerId: 'owner', jobTemplateId: firstId, creation: Date.now() } as MiningJob;
      jobs.addJob(firstJob);
      await jest.advanceTimersByTimeAsync(1000);
      templates.next(template([transaction(7)]));
      const activeId = Object.keys(jobs.blocks).find(id => id !== firstId);
      const activeJob = { jobId: 'active', ownerId: 'owner', jobTemplateId: activeId, creation: Date.now() } as MiningJob;
      jobs.addJob(activeJob);
      await jest.advanceTimersByTimeAsync(298999);
      expect(jobs.getJobTemplateById(firstId)).toBeTruthy();
      await jest.advanceTimersByTimeAsync(30001);
      expect(jobs.getJobTemplateById(firstId)).toBeUndefined();
      expect(jobs.getJobTemplateById(activeId)).toBeTruthy();
      expect(jobs.getJobById(firstJob.jobId, firstJob.ownerId)).toBeUndefined();
      expect(jobs.getJobById(activeJob.jobId, activeJob.ownerId)).toBe(activeJob);
      expect(jobs.isReady).toBe(true);
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 1, references: 1, parses: 2 });
      availability.next(false);
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 0, references: 0, serializedBytes: 0 });
      const replayed: IJobTemplate[] = [];
      jobs.newMiningJob$.subscribe(value => replayed.push(value));
      expect(replayed).toHaveLength(0);
    } finally { jobs.onModuleDestroy(); jest.useRealTimers(); }
  });

  it('keeps the 256-template limit and releases only the evicted transaction references', async () => {
    const { jobs, templates } = setup();
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const input = template([transaction(8)]);
      for (let index = 0; index < 257; index++) {
        clock.mockReturnValue(now + index);
        templates.next({ ...input, curtime: input.curtime + index });
      }
      await Promise.resolve();
      expect(Object.keys(jobs.blocks)).toHaveLength(256);
      expect(jobs.getJobTemplateById('1')).toBeUndefined();
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 1, references: 256, parses: 1, hits: 256 });
    } finally { jobs.onModuleDestroy(); clock.mockRestore(); }
  });

  it('rolls back failed GBT ownership and clears cached replay on invalidation', async () => {
    const { jobs, templates } = setup();
    try {
      const input = template([transaction(9)]);
      await emit(templates, input);
      const rejected = { ...template([transaction(9), transaction(10)], input.curtime + 1),
        default_witness_commitment: `6a24aa21a9ed${'ff'.repeat(32)}` };
      expect(() => (jobs as any).buildGbtJob(rejected)).toThrow();
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 1, references: 1 });
      await emit(templates, rejected);
      expect(jobs.isReady).toBe(false);
      expect(Object.keys(jobs.blocks)).toHaveLength(0);
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 0, references: 0, serializedBytes: 0 });
      const replayed: IJobTemplate[] = [];
      jobs.newMiningJob$.subscribe(value => replayed.push(value));
      expect(replayed).toHaveLength(0);
    } finally { jobs.onModuleDestroy(); }
  });

  it('releases deferred transactions and rebuilds the latest validated fallback with exact bytes', async () => {
    jest.useFakeTimers();
    const { jobs, templates, announcements } = setup('mainnet');
    const published: IJobTemplate[] = [];
    jobs.newMiningJob$.subscribe(value => published.push(value));
    try {
      const header = parseBitcoinP2pHeader(Buffer.from(
        '010000006fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000' +
        '982051fd1e4ba744bbbe680e1fee14677ba1a3c3540bf7b1cdb606e857233e0e61bc6649ffff001d01e36299', 'hex'), 'first:8333');
      const input = { ...template([transaction(11)], header.time), height: 1, previousblockhash: header.previousBlockHash,
        bits: '1d00ffff', target: (0xffffn << 208n).toString(16).padStart(64, '0') };
      await emit(templates, input);
      announcements.next({ ...header, height: 1 });
      await Promise.resolve();
      expect(published.at(-1).blockData.source).toBe('P2P_FAST');
      const replacement = transaction(12);
      await emit(templates, { ...input, transactions: template([replacement]).transactions });
      expect(published.at(-1).blockData.source).toBe('P2P_FAST');
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 1, references: 1, parses: 2 });
      await jest.advanceTimersByTimeAsync(5000);
      expect(published.at(-1).blockData.source).toBe('GBT');
      expect(published.at(-1).blockData.clearJobs).toBe(true);
      expect(published.at(-1).block.transactions[1].toHex()).toBe(replacement.toHex());
      expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 2, references: 2, parses: 3 });
    } finally { jobs.onModuleDestroy(); jest.useRealTimers(); }
    expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 0, references: 0, serializedBytes: 0 });
  });

  it('releases standalone diagnostic builds and completes without replaying retired work', () => {
    const { jobs } = setup();
    (jobs as any).buildGbtJob(template([transaction(13)]));
    expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 1, references: 1 });
    jobs.onModuleDestroy();
    expect(jobs.templateTransactionDiagnostics).toMatchObject({ transactions: 0, references: 0, serializedBytes: 0 });
    const replayed: IJobTemplate[] = [];
    jobs.newMiningJob$.subscribe(value => replayed.push(value));
    expect(replayed).toHaveLength(0);
  });
});
