import { ConfigService } from '@nestjs/config';
import * as bitcoin from 'bitcoinjs-lib';
import { miningFixture } from '../../test/helpers/mining-fixture';
import type { IJobTemplate, StratumV1JobsService } from '../services/stratum-v1-jobs.service';
import { MiningJob } from './MiningJob';
import { getMiningTemplateNotifyParts } from './mining-template-cache';

const address = 'tb1qumezefzdeqqwn5zfvgdrhxjzc5ylr39uhuxcz4';
const nonce1 = '0102030405060708';
const nonce2 = '11223344';

describe('Shared immutable mining payloads', () => {
    let template: IJobTemplate;
    let service: StratumV1JobsService;
    beforeEach(async () => { ({ template, jobs: service } = await miningFixture()); });
    afterEach(() => service.onModuleDestroy());

    function job(owner = 'first', identifier = 'Solo-Pool', payout = address, ex1 = 8, ex2 = 4,
        difficulty = 100, mask = 0): MiningJob {
        return new MiningJob(new ConfigService({ POOL_IDENTIFIER: identifier }), bitcoin.networks.testnet,
            template.blockData.id, payout, template, owner, difficulty, mask, ex1, ex2);
    }
    const payload = (assignment: MiningJob): any => (assignment as any).coinbase;

    it('shares coinbase bytes across owners while keeping their difficulty and version snapshots independent', () => {
        const first = job();
        const second = job('second', 'Solo-Pool', address, 8, 4, 200, 0x00002000);
        expect(payload(first)).toBe(payload(second));
        expect(payload(first).part1).toBe(payload(second).part1);
        expect(payload(first).transaction).toBe(payload(second).transaction);
        expect(first.ownerId).toBe('first');
        expect(second.ownerId).toBe('second');
        expect(first.difficulty).toBe(100);
        expect(second.difficulty).toBe(200);
        expect(first.versionRollingMask).toBe(0);
        expect(second.versionRollingMask).toBe(0x00002000);
        expect(first.response(template, false)).toBe(second.response(template, false));
    });

    it('isolates address, identifier and both extranonce width configurations', () => {
        const first = job();
        const otherAddress = bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, 2), network: bitcoin.networks.testnet }).address;
        for (const other of [job('second', 'other'), job('third', 'Solo-Pool', otherAddress),
            job('fourth', 'Solo-Pool', address, 4, 8), job('fifth', 'Solo-Pool', address, 8, 8)]) {
            expect(payload(other)).not.toBe(payload(first));
        }
        expect(() => new MiningJob(new ConfigService(), bitcoin.networks.bitcoin, template.blockData.id,
            address, template)).toThrow();
    });

    it('creates independent candidate bytes even when the coinbase payload is shared', () => {
        const first = job();
        const second = job('second');
        const firstHeader = first.buildHeader(template, 0, 1, nonce1, nonce2, template.block.timestamp);
        const candidate = first.buildBlock(template, firstHeader, nonce1, nonce2);
        const original = candidate.toHex();
        const advertised = second.response(template, false);
        const sharedSnapshot = payload(second).transaction.toHex();
        candidate.transactions[0].outs[0].script[0] ^= 0xff;
        candidate.transactions[0].ins[0].witness[0][0] ^= 0xff;
        candidate.transactions[0].ins[0].hash[0] ^= 0xff;
        candidate.transactions[0].ins[0].script[0] ^= 0xff;
        candidate.witnessCommit[0] ^= 0xff;
        expect(payload(second).transaction.toHex()).toBe(sharedSnapshot);
        expect(second.response(template, false)).toBe(advertised);
        expect(second.buildBlock(template, firstHeader, nonce1, nonce2).toHex()).toBe(original);
        const secondHeader = second.buildHeader(template, 0, 1, '0807060504030201', nonce2, template.block.timestamp);
        expect(secondHeader.subarray(36, 68)).not.toEqual(firstHeader.subarray(36, 68));
    });

    it('refreshes reward, height and witness snapshots without changing old assignments', () => {
        const first = job();
        const firstPayload = payload(first);
        const firstNotify = first.response(template, false);
        const oldCoinbase = firstPayload.transaction.toHex();
        template.blockData.coinbasevalue++;
        const reward = job('reward');
        expect(payload(reward)).not.toBe(firstPayload);
        expect(payload(reward).transaction.outs[0].value).toBe(BigInt(template.blockData.coinbasevalue));
        template.blockData.height++;
        const height = job('height');
        expect(payload(height)).not.toBe(payload(reward));
        template.block.witnessCommit[0] ^= 0xff;
        const witness = job('witness');
        expect(payload(witness)).not.toBe(payload(height));
        expect(firstPayload.transaction.toHex()).toBe(oldCoinbase);
        expect(first.response(template, false)).toBe(firstNotify);
    });

    it('revalidates block weight after cached coinbases have been created', () => {
        const first = job();
        const snapshot = payload(first).transaction.toHex();
        template.blockData.nonCoinbaseWeight = 4000000;
        const warning = jest.spyOn(console, 'warn').mockImplementation();
        try { expect(() => job('oversized')).toThrow('insufficient space'); }
        finally { warning.mockRestore(); }
        expect(payload(first).transaction.toHex()).toBe(snapshot);
    });

    it('shares notification serialization and refreshes common fields after template edits', () => {
        const first = job();
        const second = job('second');
        const common = getMiningTemplateNotifyParts(template);
        expect(getMiningTemplateNotifyParts(template)).toBe(common);
        const initial = first.response(template, false);
        expect(second.response(template, false)).toBe(initial);
        expect(JSON.parse(second.response(template, true)).params[8]).toBe(true);
        expect(first.response(template, false)).toBe(initial);
        template.block.timestamp++;
        template.block.prevHash[0] ^= 0xff;
        template.block.version = 0x80000003;
        template.merkle_branch[0] = '33'.repeat(32);
        const refreshed = getMiningTemplateNotifyParts(template);
        expect(refreshed).not.toBe(common);
        const params = JSON.parse(second.response(template, false)).params;
        expect(params[1]).toBe(Buffer.from(template.block.prevHash).swap32().toString('hex'));
        expect(params[4][0]).toBe('33'.repeat(32));
        expect(params[5]).toBe('80000003');
        expect(params[7]).toBe(template.block.timestamp.toString(16).padStart(8, '0'));
        expect(getMiningTemplateNotifyParts(template)).toBe(refreshed);
    });

    it('keeps alternating notification IDs separate when assignments share the same payload', () => {
        const first = job();
        const second = new MiningJob(new ConfigService({ POOL_IDENTIFIER: 'Solo-Pool' }), bitcoin.networks.testnet,
            'other-public-id', address, template, 'second');
        expect(payload(second)).toBe(payload(first));
        const firstMessages = [first.response(template, false), first.response(template, true)];
        const secondMessages = [second.response(template, false), second.response(template, true)];
        for (let index = 0; index < 3; index++) {
            for (const clean of [false, true]) {
                const firstMessage = first.response(template, clean);
                const secondMessage = second.response(template, clean);
                expect(firstMessage).toBe(firstMessages[Number(clean)]);
                expect(secondMessage).toBe(secondMessages[Number(clean)]);
                const firstParams = JSON.parse(firstMessage).params;
                const secondParams = JSON.parse(secondMessage).params;
                expect(firstParams[0]).toBe(first.jobId);
                expect(secondParams[0]).toBe(second.jobId);
                expect(firstParams.slice(1)).toEqual(secondParams.slice(1));
                expect(firstParams[8]).toBe(clean);
            }
        }
    });

    it('bounds per-template configuration caches without invalidating retained assignments', () => {
        const retained = job();
        const snapshot = retained.response(template, false);
        const header = retained.buildHeader(template, 0, 42, nonce1, nonce2, template.block.timestamp);
        const candidate = retained.buildBlock(template, header, nonce1, nonce2);
        const blockSnapshot = candidate.toHex();
        expect(candidate.checkTxRoots()).toBe(true);
        for (let i = 0; i < 256; i++) job(`owner-${i}`, `identifier-${i}`);
        expect(payload(job('new-first'))).not.toBe(payload(retained));
        expect(retained.response(template, false)).toBe(snapshot);
        const rebuiltHeader = retained.buildHeader(template, 0, 42, nonce1, nonce2, template.block.timestamp);
        const rebuilt = retained.buildBlock(template, rebuiltHeader, nonce1, nonce2);
        expect(rebuiltHeader).toEqual(header);
        expect(rebuilt.toHex()).toBe(blockSnapshot);
        expect(rebuilt.checkTxRoots()).toBe(true);
        expect(candidate.toHex()).toBe(blockSnapshot);
    });
});
