import { doubleSha256 } from '../utils/hashes';
import type { ConfigService } from '@nestjs/config';
import * as bitcoinjs from 'bitcoinjs-lib';
import type { IJobTemplate } from '../services/stratum-v1-jobs.service';
import { eResponseMethod } from './enums/eResponseMethod';
import { getMiningTemplateBranches, getMiningTemplateNotifyParts, type MiningTemplateNotifyParts } from './mining-template-cache';

const MAX_BLOCK_WEIGHT = 4000000;
const INVALID_HEX_EXTRANONCE = /[^0-9a-f]/i;
const MAX_SHARED_COINBASE_CONFIGURATIONS = 256;
const NOTIFY_PREFIX = `{"id":null,"method":${JSON.stringify(eResponseMethod.MINING_NOTIFY)},"params":[`;

interface SharedCoinbase {
    readonly transaction: bitcoinjs.Transaction;
    readonly part1: Buffer;
    readonly part2: Buffer;
    readonly notifyParts: string;
}

interface CoinbaseCache {
    height: number;
    value: number;
    nonCoinbaseWeight: number;
    witnessCommitment: string;
    configurations: Map<string, SharedCoinbase>;
}

interface CoinbaseNotifyCache {
    parts: MiningTemplateNotifyParts;
    jobId: string;
    prefix: string;
    clean?: string;
    continuing?: string;
}

// Templates own bounded caches. Assignments retain their immutable payload snapshots;
// replacing/collecting a template cannot change already assigned work.
const coinbaseCaches = new WeakMap<IJobTemplate, CoinbaseCache>();
const coinbaseNotifyCaches = new WeakMap<SharedCoinbase, CoinbaseNotifyCache>();

/** A job belongs to one connection and pays its entire reward to one address. */
export class MiningJob {
    private readonly coinbase: SharedCoinbase;
    private readonly branches: readonly Buffer[];
    public readonly jobTemplateId: string;
    public readonly creation = Date.now();
    private readonly extranonce1Bytes: number;
    private readonly extranonce2Bytes: number;

    constructor(
        config: ConfigService,
        network: bitcoinjs.networks.Network,
        public readonly jobId: string,
        public readonly payoutAddress: string,
        template: IJobTemplate,
        public readonly ownerId: string = '',
        public readonly difficulty: number = 16384,
        public readonly versionRollingMask: number = 0,
        extranonce1Bytes = 8,
        extranonce2Bytes = 4,
    ) {
        // BIP310 may never allow a miner to clear Core's mandatory version bits.
        this.versionRollingMask = (versionRollingMask & ~(template.blockData.versionRequired || 0)) >>> 0;
        this.extranonce1Bytes = validateExtranonceBytes(extranonce1Bytes, 'extranonce1Bytes');
        this.extranonce2Bytes = validateExtranonceBytes(extranonce2Bytes, 'extranonce2Bytes');
        this.jobTemplateId = template.blockData.id;
        this.branches = getMiningTemplateBranches(template);
        this.coinbase = getSharedCoinbase(config, network, payoutAddress, template,
            this.extranonce1Bytes, this.extranonce2Bytes);
    }

    /** Hash only the coinbase and merkle branch, never clone the block's transactions. */
    public buildHeader(template: IJobTemplate, versionBits: number, nonce: number,
        extraNonce1: string, extraNonce2: string, timestamp: number): Buffer {
        this.assertExtranonces(extraNonce1, extraNonce2);
        const nonceOffset = this.coinbase.part1.length;
        const suffixOffset = nonceOffset + this.extranonce1Bytes + this.extranonce2Bytes;
        const coinbase = Buffer.allocUnsafe(suffixOffset + this.coinbase.part2.length);
        this.coinbase.part1.copy(coinbase, 0);
        coinbase.write(extraNonce1, nonceOffset, this.extranonce1Bytes, 'hex');
        coinbase.write(extraNonce2, nonceOffset + this.extranonce1Bytes, this.extranonce2Bytes, 'hex');
        this.coinbase.part2.copy(coinbase, suffixOffset);
        let root = doubleSha256(coinbase);
        const pair = this.branches.length ? Buffer.allocUnsafe(64) : undefined;
        for (const branch of this.branches) {
            pair.set(root, 0);
            pair.set(branch, 32);
            root = doubleSha256(pair);
        }
        const header = Buffer.allocUnsafe(80);
        const version = ((template.block.version & ~this.versionRollingMask) |
            (versionBits & this.versionRollingMask)) >>> 0;
        header.writeUInt32LE(version, 0);
        header.set(template.block.prevHash, 4);
        header.set(root, 36);
        header.writeUInt32LE(timestamp, 68);
        header.writeUInt32LE(template.block.bits, 72);
        header.writeUInt32LE(nonce, 76);
        return header;
    }

    /** Assemble a full block only for a network-target candidate. */
    public buildBlock(template: IJobTemplate, header: Buffer, extraNonce1: string, extraNonce2: string): bitcoinjs.Block {
        this.assertExtranonces(extraNonce1, extraNonce2);
        const block = bitcoinjs.Block.fromBuffer(header);
        const coinbase = this.coinbase.transaction.clone();
        // Transaction.clone() shares byte arrays. A candidate must never expose
        // mutable aliases of the shared coinbase (including outputs and witness).
        for (const input of coinbase.ins) {
            input.hash = Buffer.from(input.hash);
            input.witness = input.witness.map(item => Buffer.from(item));
        }
        for (const output of coinbase.outs) output.script = Buffer.from(output.script);
        const script = Buffer.from(coinbase.ins[0].script);
        const nonceOffset = script.length - this.extranonce1Bytes - this.extranonce2Bytes;
        script.write(extraNonce1, nonceOffset, this.extranonce1Bytes, 'hex');
        script.write(extraNonce2, nonceOffset + this.extranonce1Bytes, this.extranonce2Bytes, 'hex');
        coinbase.ins[0].script = script;
        block.transactions = [coinbase, ...template.block.transactions.slice(1)];
        block.witnessCommit = template.block.witnessCommit ? Buffer.from(template.block.witnessCommit) : undefined;
        return block;
    }

    public response(template: IJobTemplate, clearJobs = template.blockData.clearJobs): string {
        const parts = getMiningTemplateNotifyParts(template);
        let cached = coinbaseNotifyCaches.get(this.coinbase);
        if (!cached || cached.parts !== parts || cached.jobId !== this.jobId) {
            cached = { parts, jobId: this.jobId,
                prefix: `${NOTIFY_PREFIX}${JSON.stringify(this.jobId)},${parts.previousHash},${this.coinbase.notifyParts}${parts.suffix}` };
            coinbaseNotifyCaches.set(this.coinbase, cached);
        }
        // There are only two complete messages per shared configuration/public job.
        if (clearJobs) {
            cached.clean ??= `${cached.prefix}true]}\n`;
            return cached.clean;
        }
        cached.continuing ??= `${cached.prefix}false]}\n`;
        return cached.continuing;
    }

    private assertExtranonces(extraNonce1: string, extraNonce2: string) {
        if (typeof extraNonce1 !== 'string' || extraNonce1.length !== this.extranonce1Bytes * 2 ||
            typeof extraNonce2 !== 'string' || extraNonce2.length !== this.extranonce2Bytes * 2 ||
            INVALID_HEX_EXTRANONCE.test(extraNonce1) || INVALID_HEX_EXTRANONCE.test(extraNonce2)) {
            throw new Error('Extranonce length does not match the configured Stratum sizes');
        }
    }
}

function getSharedCoinbase(config: ConfigService, network: bitcoinjs.networks.Network, payoutAddress: string,
    template: IJobTemplate, extranonce1Bytes: number, extranonce2Bytes: number): SharedCoinbase {
    const nonCoinbaseWeight = template.blockData.nonCoinbaseWeight ??
        template.block.weight() - (template.block.transactions[0]?.weight() || 0);
    const witnessCommitment = template.block.witnessCommit ? Buffer.from(template.block.witnessCommit).toString('hex') : '';
    let cached = coinbaseCaches.get(template);
    if (!cached || cached.height !== template.blockData.height || cached.value !== template.blockData.coinbasevalue ||
        cached.nonCoinbaseWeight !== nonCoinbaseWeight || cached.witnessCommitment !== witnessCommitment) {
        cached = { height: template.blockData.height, value: template.blockData.coinbasevalue,
            nonCoinbaseWeight, witnessCommitment, configurations: new Map() };
        coinbaseCaches.set(template, cached);
    }
    const identifier = config.get<string>('POOL_IDENTIFIER') || 'Solo-Pool';
    // Include network validation parameters, even when an address would produce identical bytes.
    const key = JSON.stringify([network.bech32, network.pubKeyHash, network.scriptHash, payoutAddress,
        extranonce1Bytes, extranonce2Bytes, identifier]);
    const existing = cached.configurations.get(key);
    if (existing) return existing;
    const payload = buildCoinbase(network, payoutAddress, cached, identifier, extranonce1Bytes + extranonce2Bytes);
    if (cached.configurations.size >= MAX_SHARED_COINBASE_CONFIGURATIONS) {
        cached.configurations.delete(cached.configurations.keys().next().value);
    }
    cached.configurations.set(key, payload);
    return payload;
}

function buildCoinbase(network: bitcoinjs.networks.Network, payoutAddress: string, template: CoinbaseCache,
    identifier: string, extranonceBytes: number): SharedCoinbase {
    const tx = new bitcoinjs.Transaction();
    tx.version = 2;
    tx.addInput(Buffer.alloc(32), 0xffffffff, 0xffffffff);
    // Coinbase value includes the subsidy and transaction rewards, in satoshis.
    tx.addOutput(bitcoinjs.address.toOutputScript(payoutAddress, network), BigInt(template.value));
    if (template.witnessCommitment) {
        tx.ins[0].witness = [Buffer.alloc(32)];
        tx.addOutput(bitcoinjs.script.compile([
            bitcoinjs.opcodes.OP_RETURN,
            Buffer.concat([Buffer.from('aa21a9ed', 'hex'), Buffer.from(template.witnessCommitment, 'hex')]),
        ]), 0n);
    }
    // BIP34 requires minimal ScriptNum encoding, including OP_1..OP_16 at low heights.
    const prefix = bitcoinjs.script.compile([bitcoinjs.script.number.encode(template.height)]);
    const padding = Buffer.alloc(extranonceBytes);
    tx.ins[0].script = Buffer.concat([prefix, Buffer.from(identifier), padding]);
    if (tx.ins[0].script.length > 100) {
        console.warn('Pool identifier is too long, removing the pool identifier');
        tx.ins[0].script = Buffer.concat([prefix, padding]);
    }
    if (template.nonCoinbaseWeight + tx.weight() > MAX_BLOCK_WEIGHT) {
        console.warn('Block weight exceeds the maximum allowed weight, removing the pool identifier');
        tx.ins[0].script = Buffer.concat([prefix, padding]);
    }
    if (template.nonCoinbaseWeight + tx.weight() > MAX_BLOCK_WEIGHT) {
        throw new Error('Template leaves insufficient space for the solo coinbase');
    }
    const nonWitness = tx.clone();
    nonWitness.ins[0].witness = [];
    const serialized = nonWitness.toBuffer();
    // One input and a script <=100 bytes each use a one-byte CompactSize.
    const scriptEnd = 4 + 1 + 32 + 4 + 1 + tx.ins[0].script.length;
    const part1 = Buffer.from(serialized.subarray(0, scriptEnd - extranonceBytes));
    const part2 = Buffer.from(serialized.subarray(scriptEnd));
    return Object.freeze({ transaction: tx, part1, part2,
        notifyParts: `${JSON.stringify(part1.toString('hex'))},${JSON.stringify(part2.toString('hex'))}` });
}

function validateExtranonceBytes(value: number, name: string): number {
    if (!Number.isInteger(value) || value < 1 || value > 8) {
        throw new Error(`${name} must be an integer from 1 to 8 bytes`);
    }
    return value;
}
