import { Transaction, opcodes } from 'bitcoinjs-lib';
import { TemplateTransactionCache } from './template-transaction-cache';

function transaction(seed: number, witness = seed): Transaction {
  const tx = new Transaction();
  tx.version = 2;
  tx.addInput(Buffer.alloc(32, seed), 0, 0xfffffffe);
  tx.ins[0].witness = [Buffer.from([witness])];
  tx.addOutput(Buffer.from([opcodes.OP_TRUE]), 1000n);
  return tx;
}

describe('live-template transaction sharing', () => {
  it('shares exact bytes across leases and releases only after the last owner', () => {
    const cache = new TemplateTransactionCache();
    const raw = transaction(1).toHex();
    const first = cache.acquire([raw]);
    const second = cache.acquire([raw.toUpperCase(), raw]);
    expect(second.transactions[0]).toBe(first.transactions[0]);
    expect(second.transactions[1]).toBe(first.transactions[0]);
    expect(cache.diagnostics).toEqual({ transactions: 1, references: 3,
      serializedBytes: raw.length / 2, parses: 1, hits: 2 });
    first.release();
    first.release();
    expect(cache.diagnostics.references).toBe(2);
    expect(second.transactions[0].toHex()).toBe(raw);
    second.release();
    expect(cache.diagnostics).toEqual({ transactions: 0, references: 0, serializedBytes: 0, parses: 1, hits: 2 });
  });

  it('does not merge the same txid with different witness bytes or changed outputs', () => {
    const cache = new TemplateTransactionCache();
    const first = transaction(2, 1);
    const differentWitness = transaction(2, 2);
    const differentOutput = first.clone();
    differentOutput.outs[0].value++;
    expect(first.getId()).toBe(differentWitness.getId());
    const lease = cache.acquire([first.toHex(), differentWitness.toHex(), differentOutput.toHex()]);
    expect(new Set(lease.transactions).size).toBe(3);
    expect(lease.transactions.map(tx => tx.toHex())).toEqual([first.toHex(), differentWitness.toHex(), differentOutput.toHex()]);
    expect(cache.diagnostics).toMatchObject({ transactions: 3, references: 3, parses: 3, hits: 0 });
    lease.release();
    expect(cache.diagnostics.transactions).toBe(0);
  });

  it('rolls back a partially parsed lease without releasing another template ownership', () => {
    const cache = new TemplateTransactionCache();
    const raw = transaction(3).toHex();
    const existing = cache.acquire([raw]);
    expect(() => cache.acquire([raw, transaction(4).toHex(), '00'])).toThrow();
    expect(cache.diagnostics).toMatchObject({ transactions: 1, references: 1, serializedBytes: raw.length / 2 });
    expect(existing.transactions[0].toHex()).toBe(raw);
    existing.release();
    expect(cache.diagnostics).toMatchObject({ transactions: 0, references: 0, serializedBytes: 0 });
  });

  it('rejects trailing non-hex bytes rather than interning a truncated transaction', () => {
    const cache = new TemplateTransactionCache();
    expect(() => cache.acquire([`${transaction(5).toHex()}gg`])).toThrow('Invalid transaction serialization');
    expect(cache.diagnostics).toMatchObject({ transactions: 0, references: 0, parses: 0 });
  });

  it('rejects trailing serialized bytes and rolls back the other acquisitions', () => {
    const cache = new TemplateTransactionCache();
    const raw = transaction(5).toHex();
    expect(() => cache.acquire([raw, `${raw}00`])).toThrow();
    expect(cache.diagnostics).toMatchObject({ transactions: 0, references: 0, serializedBytes: 0, parses: 1 });
  });

  it('cannot release a newer owner through a retired lease for the same bytes', () => {
    const cache = new TemplateTransactionCache();
    const raw = transaction(5).toHex();
    const retired = cache.acquire([raw]);
    retired.release();
    const current = cache.acquire([raw]);
    expect(current.transactions[0]).not.toBe(retired.transactions[0]);
    retired.release();
    expect(cache.diagnostics).toMatchObject({ transactions: 1, references: 1, parses: 2, hits: 0 });
    expect(current.transactions[0].toHex()).toBe(raw);
    current.release();
    expect(cache.diagnostics).toMatchObject({ transactions: 0, references: 0, serializedBytes: 0 });
  });

  it('retains no cache entries when unrelated template generations are released', () => {
    const cache = new TemplateTransactionCache();
    for (let seed = 1; seed <= 64; seed++) {
      const lease = cache.acquire([transaction(seed).toHex()]);
      lease.release();
      expect(cache.diagnostics).toMatchObject({ transactions: 0, references: 0, serializedBytes: 0 });
    }
    expect(cache.diagnostics.parses).toBe(64);
  });
});
