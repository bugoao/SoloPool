import { ConfigService } from '@nestjs/config';
import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import * as bitcoin from 'bitcoinjs-lib';
import { miningFixture } from '../../test/helpers/mining-fixture';
import { DifficultyUtils } from '../utils/difficulty.utils';
import { MiningJob } from './MiningJob';
import { StratumV1Client } from './StratumV1Client';
import { StratumV1ClientStatistics } from './StratumV1ClientStatistics';
import { MiningSubmitMessage } from './stratum-messages/MiningSubmitMessage';

class MinerSocket extends EventEmitter {
    destroyed = false;
    writableEnded = false;
    writableLength = 0;
    write = jest.fn((_text: string, done?: () => void) => { done?.(); return true; });
    destroy = jest.fn(() => { this.destroyed = true; });
    notifications() { return this.write.mock.calls.map(([text]) => JSON.parse(text)).filter(item => item.method === 'mining.notify'); }
}

describe('Shared public job IDs with connection-local assignments', () => {
    let jobs: any;
    let template: any;
    const clients: any[] = [];
    const config = new ConfigService({ NETWORK: 'testnet' });
    const address = (value: number) => bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, value), network: bitcoin.networks.testnet }).address;

    beforeEach(async () => { ({ jobs, template } = await miningFixture()); });
    afterEach(async () => {
        for (const client of clients.splice(0)) await client.destroy();
        jobs.onModuleDestroy();
        jest.restoreAllMocks();
    });

    async function connect(value = 1, difficulty = 1e-100, mask = 0) {
        const socket = new MinerSocket();
        const repository = { insert: jest.fn(async entity => ({ ...entity })), delete: jest.fn(),
            heartbeat: jest.fn(), updateBestDifficulty: jest.fn() };
        const statistics = { insert: jest.fn(), update: jest.fn() };
        const minerStatistics = { getStatistics: jest.fn().mockResolvedValue({ bestDifficulty: 0 }), updateBestDifficulty: jest.fn() };
        const client: any = new StratumV1Client(socket as unknown as Socket, jobs, { submit: jest.fn() } as any,
            repository as any, statistics as any, config, minerStatistics as any);
        clients.push(client);
        client.extraNonceAndSessionId = clients.length.toString(16).padStart(16, '0');
        client.clientAuthorization = { address: address(value), worker: `worker-${clients.length}` };
        client.clientSubscription = { userAgent: 'shared-job-test' };
        client.statistics = new StratumV1ClientStatistics(statistics as any);
        client.stratumInitialized = true;
        client.sessionStart = new Date();
        client.sessionDifficulty = difficulty;
        client.versionRollingEnabled = mask !== 0;
        client.clientConfiguration = { negotiatedMask: mask };
        client.advertisedVersionMask = mask;
        await client.sendNewMiningJob(template);
        return { client, socket, statistics, job: jobs.getJobById(template.blockData.id, client.connectionId) as MiningJob };
    }

    function share(client: any, versionMask = '00000000', jobId = template.blockData.id) {
        return Object.assign(new MiningSubmitMessage(), { id: 1, userId: client.clientAuthorization.address,
            jobId, extraNonce2: '11223344', ntime: template.block.timestamp.toString(16), nonce: '12345678', versionMask });
    }

    it('sends one public ID while validating each connection with its own version mask and extranonce', async () => {
        const first = await connect(1, 1e-100, 0x2000);
        const second = await connect(1, 1e-100, 0x4000);
        expect(first.socket.notifications()[0].params).toEqual(second.socket.notifications()[0].params);
        expect(first.job.jobId).toBe(template.blockData.id);
        expect(second.job.jobId).toBe(first.job.jobId);
        expect(first.job).not.toBe(second.job);
        expect(await first.client.handleMiningSubmission(share(first.client, '00002000'))).toBe(true);
        expect(await second.client.handleMiningSubmission(share(second.client, '00002000'))).toBe(false);
        expect(await second.client.handleMiningSubmission(share(second.client, '00004000'))).toBe(true);
        expect(first.client.acceptedShares).toBe(1);
        expect(second.client.acceptedShares).toBe(1);
        const header = (item: typeof first) => item.job.buildHeader(template, 0, 1,
            item.client.extraNonceAndSessionId, '11223344', template.block.timestamp);
        expect(header(first).subarray(36, 68)).not.toEqual(header(second).subarray(36, 68));
    });

    it('keeps payout data and difficulty separate under the same public ID', async () => {
        const first = await connect(1, 1e-100);
        const second = await connect(2, 1e100);
        expect(first.job.jobId).toBe(second.job.jobId);
        expect(first.job.payoutAddress).not.toBe(second.job.payoutAddress);
        for (const item of [first, second]) {
            const header = item.job.buildHeader(template, 0, 1, item.client.extraNonceAndSessionId, '11223344', template.block.timestamp);
            const block = item.job.buildBlock(template, header, item.client.extraNonceAndSessionId, '11223344');
            expect(block.transactions[0].outs[0].script).toEqual(bitcoin.address.toOutputScript(item.job.payoutAddress, bitcoin.networks.testnet));
        }
        expect(await first.client.handleMiningSubmission(share(first.client))).toBe(true);
        expect(await second.client.handleMiningSubmission(share(second.client))).toBe(false);
        expect(second.job.difficulty).toBe(1e100);
        expect(first.job.difficulty).toBe(1e-100);
    });

    it('removes only the disconnected owner assignment', async () => {
        const first = await connect();
        const second = await connect();
        await first.client.destroy();
        expect(jobs.getJobById(first.job.jobId, first.client.connectionId)).toBeUndefined();
        expect(jobs.getJobById(second.job.jobId, second.client.connectionId)).toBe(second.job);
        expect(await second.client.handleMiningSubmission(share(second.client))).toBe(true);
    });

    it('rejects an ID assigned only to another connection before hashing', async () => {
        const first = await connect();
        const second = await connect();
        jobs.addJob(new MiningJob(config, bitcoin.networks.testnet, 'fe', address(1), template, second.client.connectionId));
        const hash = jest.spyOn(DifficultyUtils, 'calculateDifficulty');
        expect(await first.client.handleMiningSubmission(share(first.client, '00000000', 'fe'))).toBe(false);
        expect(hash).not.toHaveBeenCalled();
        expect(jobs.getJobById('fe', first.client.connectionId)).toBeUndefined();
    });

    it('retains assignment snapshots on resend and applies pending difficulty only to a new public ID', async () => {
        const first = await connect();
        first.client.pendingDifficulty = 100;
        await first.client.sendNewMiningJob(template);
        expect(jobs.getJobById(first.job.jobId, first.client.connectionId)).toBe(first.job);
        expect(first.job.difficulty).toBe(1e-100);
        expect(first.client.pendingDifficulty).toBe(100);
        const next = { ...template, blockData: { ...template.blockData, id: 'fe', clearJobs: false } };
        jobs.publish(next);
        await first.client.sendNewMiningJob(next);
        expect(jobs.getJobById('fe', first.client.connectionId).difficulty).toBe(100);
        expect(jobs.getJobById(first.job.jobId, first.client.connectionId).difficulty).toBe(1e-100);
        expect(await first.client.handleMiningSubmission(share(first.client))).toBe(true);
    });
});
