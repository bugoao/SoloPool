import { Transaction } from 'bitcoinjs-lib';

interface SharedTransaction {
  readonly raw: string;
  readonly transaction: Transaction;
  references: number;
}

export interface TemplateTransactionLease {
  /** Interned transactions are internal read-only values; never mutate them. */
  readonly transactions: readonly Transaction[];
  release(): void;
}

/** Share exact transaction bytes only while a live template owns a lease. */
export class TemplateTransactionCache {
  private readonly entries = new Map<string, SharedTransaction>();
  private references = 0;
  private serializedBytes = 0;
  private parses = 0;
  private hits = 0;

  get diagnostics(): Readonly<{
    transactions: number; references: number; serializedBytes: number; parses: number; hits: number;
  }> {
    // serializedBytes counts unique wire bytes, not JS heap or native memory.
    return { transactions: this.entries.size, references: this.references,
      serializedBytes: this.serializedBytes, parses: this.parses, hits: this.hits };
  }

  acquire(rawTransactions: readonly string[]): TemplateTransactionLease {
    const acquired: SharedTransaction[] = [];
    const release = () => {
      for (const entry of acquired) {
        this.references--;
        if (--entry.references === 0) {
          this.entries.delete(entry.raw);
          this.serializedBytes -= entry.raw.length / 2;
        }
      }
      acquired.length = 0;
    };
    try {
      for (const value of rawTransactions) {
        if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error('Invalid transaction serialization');
        const raw = value.toLowerCase();
        let entry = this.entries.get(raw);
        if (entry) this.hits++;
        else {
          // The complete serialization includes witness; advertised txids are never keys.
          const transaction = Transaction.fromHex(raw);
          entry = { raw, transaction, references: 0 };
          this.entries.set(raw, entry);
          this.serializedBytes += raw.length / 2;
          this.parses++;
        }
        entry.references++;
        this.references++;
        acquired.push(entry);
      }
      return { transactions: acquired.map(entry => entry.transaction), release };
    } catch (error) {
      release();
      throw error;
    }
  }
}
