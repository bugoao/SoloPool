import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { eRequestMethod } from '../enums/eRequestMethod';
import { MiningSubmitMessage, tryParseMiningSubmit } from './MiningSubmitMessage';

type SubmitRequest = Parameters<typeof tryParseMiningSubmit>[0];

const validParams = (): unknown[] => ['worker', 'aBc', '00112233', '64B1f10F', '2402812D'];
const request = (params = validParams(), id: string | number = 5): SubmitRequest => ({
    id,
    method: eRequestMethod.SUBMIT,
    params,
});

async function expectLegacyEquivalent(input: SubmitRequest): Promise<void> {
    const legacy = plainToInstance(MiningSubmitMessage, input);
    expect(await validate(legacy, { whitelist: true })).toEqual([]);
    const fast = tryParseMiningSubmit(input);
    expect(fast).toBeInstanceOf(MiningSubmitMessage);
    expect(fast).toEqual(legacy);
    if (!fast) throw new Error('Expected a parsed submission');
    expect(Object.keys(fast).sort()).toEqual(Object.keys(legacy).sort());
    expect(fast.response()).toEqual(legacy.response());
    expect(fast.hash()).toBe(legacy.hash());
}

describe('MiningSubmitMessage conservative fast parsing', () => {
    it('matches transformed and validated fields, response and hash for supported wire values', async () => {
        const cases: SubmitRequest[] = [request()];
        for (const version of [null, undefined, '00000000', 'FFFFFFFF', 'aBcD1234']) {
            cases.push(request([...validParams(), version]));
        }
        for (const id of ['', '0001', 'request-id', 0, -0, -1, 1.5, Number.MAX_VALUE, Infinity, -Infinity]) {
            cases.push(request(validParams(), id));
        }
        for (const jobId of ['0', 'F', '0123456789aBcDeF']) {
            const params = validParams();
            params[1] = jobId;
            cases.push(request(params));
        }
        // The DTO accepts odd hex lengths; connection-specific extranonce checks happen later.
        for (const extraNonce2 of ['00', 'abc', '0123456789ABCDEF']) {
            const params = validParams();
            params[2] = extraNonce2;
            cases.push(request(params));
        }
        for (const field of [3, 4]) {
            for (const value of ['00000000', 'FFFFFFFF', 'aBcD0123']) {
                const params = validParams();
                params[field] = value;
                cases.push(request(params));
            }
        }
        for (const input of cases) await expectLegacyEquivalent(input);
    });

    it('preserves the legacy Unicode length rules instead of limiting UTF-16 units or graphemes', async () => {
        const accepted = [
            '',
            'a'.repeat(192),
            '\u0000'.repeat(192),
            '\u{1f600}'.repeat(192),
            'a\ufe0f'.repeat(192),
            'a\ufe0e'.repeat(192),
            '\u{1f600}\ufe0f'.repeat(192),
            '\ud800'.repeat(192),
            '\udc00'.repeat(192),
            'e\u0301'.repeat(96),
        ];
        for (const userId of accepted) {
            const params = validParams();
            params[0] = userId;
            await expectLegacyEquivalent(request(params));
        }
        const rejected = [
            'a'.repeat(193),
            '\u{1f600}'.repeat(193),
            'a\ufe0f'.repeat(193),
            '\u{1f600}\ufe0f'.repeat(193),
            '\ud800'.repeat(193),
            'e\u0301'.repeat(97),
        ];
        for (const userId of rejected) {
            const params = validParams();
            params[0] = userId;
            const input = request(params);
            expect(tryParseMiningSubmit(input)).toBeUndefined();
            const errors = await validate(plainToInstance(MiningSubmitMessage, input), { whitelist: true });
            expect(errors.map(error => error.property)).toEqual(['userId']);
        }
    });

    it('defers malformed lengths, non-hex values and mixed JSON parameter types to legacy validation', async () => {
        const cases: SubmitRequest[] = [];
        for (const length of [0, 1, 4, 7, 8]) {
            cases.push(request(Array.from({ length }, (_, index) => validParams()[index] ?? '00000000')));
        }
        for (const field of [0, 1, 2, 3, 4, 5]) {
            for (const value of [null, false, true, 0, 1.5, [], {}, ['00000000']]) {
                if (field === 5 && value === null) continue;
                const params = [...validParams(), '00000000'];
                params[field] = value;
                cases.push(request(params));
            }
        }
        for (const [field, values] of [
            [1, ['', 'a'.repeat(17), 'g', 'a\n', '\uff21']],
            [2, ['', 'a', 'a'.repeat(17), 'gg', 'aa\n', '\uff10\uff11']],
            [3, ['', '0'.repeat(7), '0'.repeat(9), '0000000g', '00000000\n']],
            [4, ['', '0'.repeat(7), '0'.repeat(9), '0000000g', '00000000\r']],
            [5, ['', '0'.repeat(7), '0'.repeat(9), '0000000g', '00000000\n']],
        ] as const) {
            for (const value of values) {
                const params = [...validParams(), '00000000'];
                params[field] = value;
                cases.push(request(params));
            }
        }
        for (const input of cases) {
            expect(tryParseMiningSubmit(input)).toBeUndefined();
            expect((await validate(plainToInstance(MiningSubmitMessage, input), { whitelist: true })).length)
                .toBeGreaterThan(0);
        }
    });

    it('leaves extra top-level properties to transformation, including derived fields and prototype names', async () => {
        for (const [key, value] of [
            ['userId', 'override'],
            ['jobId', 'FFFFFFFF'],
            ['extraNonce2', 'FF'],
            ['ntime', 'FFFFFFFF'],
            ['nonce', 'FFFFFFFF'],
            ['versionMask', 'FFFFFFFF'],
            ['unknown', { value: ['nested'] }],
            ['response', 'override'],
            ['hash', 'override'],
            ['constructor', 'override'],
            ['__proto__', { polluted: true }],
            ['prototype', {}],
        ] as const) {
            // Computed keys create an own __proto__ property, as JSON.parse does.
            const input = { ...request(), [key]: value };
            expect(Object.hasOwn(input, key)).toBe(true);
            expect(tryParseMiningSubmit(input)).toBeUndefined();
            const legacy = plainToInstance(MiningSubmitMessage, input);
            expect(await validate(legacy, { whitelist: true })).toEqual([]);
            expect(legacy.userId).toBe('worker');
            expect(legacy.jobId).toBe('aBc');
            expect(legacy.versionMask).toBe('00000000');
            expect(typeof legacy.response).toBe('function');
            expect(typeof legacy.hash).toBe('function');
        }
    });

    it('preserves fallback errors and validation field ordering for unsupported requests', async () => {
        const broken = request([]);
        expect(tryParseMiningSubmit(broken)).toBeUndefined();
        const errors = await validate(plainToInstance(MiningSubmitMessage, broken), { whitelist: true });
        expect(errors.map(error => error.property)).toEqual([
            'params', 'userId', 'jobId', 'extraNonce2', 'ntime', 'nonce',
        ]);
        for (const key of ['unknown', 'jobId', 'prototype']) {
            const input = { ...request(), [key]: { constructor: 'not-a-constructor' } };
            expect(tryParseMiningSubmit(input)).toBeUndefined();
            // The old transformer traverses even unknown fields before whitelist removal.
            expect(() => plainToInstance(MiningSubmitMessage, input)).toThrow();
        }
        const nestedParams = validParams();
        nestedParams[1] = { constructor: 'not-a-constructor' };
        const input = request(nestedParams);
        expect(tryParseMiningSubmit(input)).toBeUndefined();
        expect(() => plainToInstance(MiningSubmitMessage, input)).toThrow();
    });
});
