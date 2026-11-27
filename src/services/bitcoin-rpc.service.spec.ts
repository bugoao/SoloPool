jest.mock('zeromq', () => ({ Subscriber: jest.fn() }));
import { ConfigService } from '@nestjs/config';
import { BitcoinRpcService } from './bitcoin-rpc.service';
import { BitcoinRpcError, BitcoinRpcTimeoutError } from './bitcoin-rpc-errors';
import { StratumV1JobsService } from './stratum-v1-jobs.service';
import * as zmq from 'zeromq';



const template = (height: number, tip: string, longpollid = `${tip}${height}`) => ({
    previousblockhash: tip, height, longpollid, transactions: [], version: 0x20000000,
    bits: '1d00ffff', target: (0xffffn << 208n).toString(16).padStart(64, '0'),
    mintime: 1, curtime: 2, coinbasevalue: 5000000000,
} as any);

describe('Bitcoin RPC template lifecycle', () => {
    let service: BitcoinRpcService;
    let rpc: any;
    beforeEach(() => {
        (zmq.Subscriber as unknown as jest.Mock).mockReset();
        service = new BitcoinRpcService({ get: () => undefined } as unknown as ConfigService);
        rpc = {
            getblockchaininfo: jest.fn().mockResolvedValue({ chain: 'main', initialblockdownload: false }),
            getblockhash: jest.fn().mockResolvedValue('000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f'),
            getmininginfo: jest.fn().mockResolvedValue({ blocks: 0 }),
            getblocktemplate: jest.fn(), submitblock: jest.fn(), close: jest.fn(),
        };
        (service as any).client = rpc;
    });
    afterEach(() => {
        service.onModuleDestroy();
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it('publishes initial templates and reports tip changes without a timer', async () => {
        const templates = [];
        const blocks = [];
        service.blockTemplate$.subscribe(value => templates.push(value));
        service.newBlock$.subscribe(value => blocks.push(value));
        (service as any).publishTemplate(template(1, '0'.repeat(64)), 1);
        await Promise.resolve();
        (service as any).publishTemplate(template(2, '1'.repeat(64)), 2);
        await Promise.resolve();
        expect(templates.map(value => value.height)).toEqual([1, 2]);
        expect(rpc.getmininginfo).toHaveBeenCalledTimes(2);
        expect((service as any).pollTimer).toBeUndefined();
    });

    it('drops a late response from a request that started before a newer template', () => {
        const templates = [];
        service.blockTemplate$.subscribe(value => templates.push(value));
        (service as any).publishTemplate(template(2, '1'.repeat(64)), 2);
        (service as any).publishTemplate(template(1, '0'.repeat(64)), 1);
        expect(templates).toHaveLength(1);
        expect(templates[0].height).toBe(2);
    });

    it('preserves the actual source of a coalesced follow-up refresh', async () => {
        const published = [];
        service.blockTemplate$.subscribe(value => published.push(value));
        rpc.getblocktemplate.mockResolvedValueOnce(template(101, '1'.repeat(64)))
            .mockResolvedValueOnce(template(102, '2'.repeat(64)));
        const startup = service.refreshBlockTemplate('startup');
        const event = service.refreshBlockTemplate('ZMQ hashblock');
        await Promise.all([startup, event]);
        expect(published.map(value => value.refreshSource)).toEqual(['startup', 'zmq_hashblock']);
        expect(published.map(value => value.height)).toEqual([101, 102]);
    });

    it('invalidates old work only after the RPC failure grace and then republishes a clean same-tip job', async () => {
        jest.useFakeTimers();
        jest.spyOn(console, 'error').mockImplementation();
        const jobs = new StratumV1JobsService(service, undefined, new ConfigService({ NETWORK: 'regtest' }));
        const published = [];
        jobs.newMiningJob$.subscribe(value => published.push(value));
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        try {
            await service.refreshBlockTemplate('initial work');
            expect(jobs.isReady).toBe(true);
            const firstId = published[0].blockData.id;
            jobs.addJob({ jobId: 'miner-1-job', ownerId: 'miner-1', creation: Date.now() } as any);
            rpc.getblockchaininfo.mockRejectedValue(new Error('ECONNRESET'));
            await service.refreshBlockTemplate('Core disconnected');
            expect(await service.readiness()).toMatchObject({ ready: false, reason: 'ECONNRESET' });
            expect(jobs.isReady).toBe(true);
            expect(jobs.getJobById('miner-1-job', 'miner-1')).toBeDefined();
            await jest.advanceTimersByTimeAsync(30000);
            expect(jobs.isReady).toBe(false);
            expect(jobs.getJobById('miner-1-job', 'miner-1')).toBeUndefined();
            expect(jobs.getJobTemplateById(firstId)).toBeUndefined();
            rpc.getblockchaininfo.mockResolvedValue({ chain: 'main', initialblockdownload: false });
            await service.refreshBlockTemplate('Core restarted at same tip');
            expect(service.isReady).toBe(true);
            expect(jobs.isReady).toBe(true);
            expect(published).toHaveLength(2);
            expect(published[1].blockData.clearJobs).toBe(true);
            expect(published[1].blockData.id).not.toBe(firstId);
            expect(jobs.getJobTemplateById(firstId)).toBeUndefined();
        } finally { jobs.onModuleDestroy(); }
    });

    it('reports transient template failures as not ready while keeping validated work until the fixed deadline', async () => {
        jest.useFakeTimers();
        const availability: boolean[] = [];
        service.availability$.subscribe(value => availability.push(value));
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        rpc.getblocktemplate.mockRejectedValue(new BitcoinRpcError('Authentication failed', undefined, 401));
        await service.refreshBlockTemplate();
        expect(service.isReady).toBe(false);
        expect(await service.readiness()).toMatchObject({ ready: false, reason: 'Authentication failed' });
        expect(availability).toEqual([false, true]);
        await jest.advanceTimersByTimeAsync(29999);
        expect(availability).toEqual([false, true]);
        await jest.advanceTimersByTimeAsync(1);
        expect(availability).toEqual([false, true, false]);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('does not extend a failure deadline on repeated errors or revive work with successful health probes', async () => {
        jest.useFakeTimers();
        const availability: boolean[] = [];
        service.availability$.subscribe(value => availability.push(value));
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        rpc.getblocktemplate.mockRejectedValue(new Error('still unavailable'));
        rpc.getblockchaininfo.mockRejectedValueOnce(new Error('ECONNRESET'));
        await service.readiness();
        await jest.advanceTimersByTimeAsync(20000);
        rpc.getblockchaininfo.mockRejectedValueOnce(Object.assign(new Error('Cookie missing'), { code: 'ENOENT' }));
        await service.readiness();
        expect(await service.readiness()).toMatchObject({ ready: false, reason: 'Cookie missing' });
        expect(jest.getTimerCount()).toBeLessThanOrEqual(2);
        await jest.advanceTimersByTimeAsync(9999);
        expect(availability).toEqual([false, true]);
        await jest.advanceTimersByTimeAsync(1);
        expect(availability).toEqual([false, true, false]);
        expect(await service.readiness()).toMatchObject({ ready: false });
        expect(availability).toEqual([false, true, false]);
    });

    it('cancels failure expiry only after a valid template and preserves same-tip owner work inside grace', async () => {
        jest.useFakeTimers();
        const jobs = new StratumV1JobsService(service, undefined, new ConfigService({ NETWORK: 'regtest' }));
        const backgroundTimerCount = jest.getTimerCount();
        const published = [];
        const availability: boolean[] = [];
        service.availability$.subscribe(value => availability.push(value));
        jobs.newMiningJob$.subscribe(value => published.push(value));
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        try {
            await service.refreshBlockTemplate();
            const firstId = published[0].blockData.id;
            jobs.addJob({ jobId: 'retained-job', ownerId: 'miner', creation: Date.now() } as any);
            rpc.getblockchaininfo.mockRejectedValue(new BitcoinRpcTimeoutError());
            await service.refreshBlockTemplate();
            await jest.advanceTimersByTimeAsync(15000);
            rpc.getblockchaininfo.mockResolvedValue({ chain: 'main', initialblockdownload: false });
            await service.refreshBlockTemplate('recovered within grace');
            expect(service.isReady).toBe(true);
            expect(jest.getTimerCount()).toBe(backgroundTimerCount);
            await jest.advanceTimersByTimeAsync(30000);
            expect(service.isReady).toBe(true);
            expect(availability.includes(false, 1)).toBe(false);
            expect(jobs.getJobById('retained-job', 'miner')).toBeDefined();
            expect(jobs.getJobTemplateById(firstId)).toBeDefined();
            expect(published).toHaveLength(1);
        } finally { jobs.onModuleDestroy(); }
    });

    it('does not invent available work or start a grace timer when startup has no validated template', async () => {
        jest.useFakeTimers();
        const availability: boolean[] = [];
        service.availability$.subscribe(value => availability.push(value));
        rpc.getblockchaininfo.mockRejectedValue(new Error('ECONNREFUSED'));
        await service.refreshBlockTemplate();
        expect(service.isReady).toBe(false);
        expect(availability).toEqual([false]);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('automatically recovers a transient failed health probe with a fresh template before an idle longpoll returns', async () => {
        jest.useFakeTimers();
        const availability: boolean[] = [];
        service.availability$.subscribe(value => availability.push(value));
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        rpc.getblockchaininfo.mockRejectedValueOnce(new Error('temporary health probe reset'));
        await service.readiness();
        expect(service.isReady).toBe(false);
        await jest.advanceTimersByTimeAsync(499);
        expect(rpc.getblocktemplate).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(rpc.getblocktemplate).toHaveBeenCalledTimes(2);
        expect(service.isReady).toBe(true);
        expect(availability).toEqual([false, true, true]);
        expect(jest.getTimerCount()).toBe(0);
    });

    it.each(['chain', 'genesis', 'ibd', 'rpc-ibd'])('revokes validated work immediately on a fatal %s failure during grace', async kind => {
        jest.useFakeTimers();
        const availability: boolean[] = [];
        service.availability$.subscribe(value => availability.push(value));
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        rpc.getblockchaininfo.mockRejectedValueOnce(new Error('temporary reset'));
        await service.readiness();
        expect(availability).toEqual([false, true]);
        if (kind === 'chain') rpc.getblockchaininfo.mockResolvedValue({ chain: 'regtest', initialblockdownload: false });
        if (kind === 'genesis') rpc.getblockhash.mockResolvedValue('00'.repeat(32));
        if (kind === 'ibd') rpc.getblockchaininfo.mockResolvedValue({ chain: 'main', initialblockdownload: true });
        if (kind === 'rpc-ibd') rpc.getblockchaininfo.mockRejectedValue(new BitcoinRpcError('IBD', -10));
        await service.readiness();
        expect(availability).toEqual([false, true, false]);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('can explicitly disable the failure grace for the legacy immediate-revocation mode', async () => {
        jest.useFakeTimers();
        service = new BitcoinRpcService(new ConfigService({ BITCOIN_RPC_FAILURE_GRACE_MS: 0 }));
        (service as any).client = rpc;
        const availability: boolean[] = [];
        service.availability$.subscribe(value => availability.push(value));
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        rpc.getblockchaininfo.mockRejectedValueOnce(new Error('ECONNRESET'));
        await service.refreshBlockTemplate();
        expect(availability).toEqual([false, true, false]);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('coalesces concurrent readiness probes without caching successful probes as recovery', async () => {
        let release: (value: any) => void;
        rpc.getblockchaininfo.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        const first = service.readiness();
        const concurrent = service.readiness();
        expect(concurrent).toBe(first);
        expect(rpc.getblockchaininfo).toHaveBeenCalledTimes(1);
        release({ chain: 'main', initialblockdownload: false });
        await first;
        expect(rpc.getblockhash).toHaveBeenCalledTimes(1);
        await service.readiness();
        expect(rpc.getblockchaininfo).toHaveBeenCalledTimes(2);
        expect(service.isReady).toBe(false);
    });

    it('cleans failure timers at shutdown and never creates one from a late failing probe', async () => {
        jest.useFakeTimers();
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        rpc.getblockchaininfo.mockRejectedValueOnce(new Error('reset'));
        await service.readiness();
        expect(jest.getTimerCount()).toBe(2);
        let reject: (error: Error) => void;
        rpc.getblockchaininfo.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
        const pending = service.readiness();
        service.onModuleDestroy();
        expect(jest.getTimerCount()).toBe(0);
        reject(new Error('late transport failure'));
        expect(await pending).toMatchObject({ ready: false });
        await jest.advanceTimersByTimeAsync(60000);
        expect(jest.getTimerCount()).toBe(0);
        expect(service.isReady).toBe(false);
    });

    it.each([-1, 120001, 1.5, 'invalid'])('rejects invalid failure grace configuration %j', grace => {
        expect(() => new BitcoinRpcService(new ConfigService({ BITCOIN_RPC_FAILURE_GRACE_MS: grace })))
            .toThrow('BITCOIN_RPC_FAILURE_GRACE_MS');
    });

    it('refreshes after a typed idle-longpoll deadline without marking mining unavailable', async () => {
        const valid = template(101, '1'.repeat(64));
        (service as any).publishTemplate(valid);
        const failure = jest.spyOn(service as any, 'unavailable');
        rpc.getblocktemplate.mockRejectedValueOnce(new BitcoinRpcTimeoutError())
            .mockResolvedValueOnce(valid)
            .mockImplementationOnce(async () => { service.onModuleDestroy(); return valid; });
        await (service as any).runLongpoll();
        expect(rpc.getblocktemplate).toHaveBeenCalledTimes(3);
        expect(failure).not.toHaveBeenCalled();
    });

    it('does not interpret arbitrary error text as a normal longpoll deadline', async () => {
        jest.useFakeTimers();
        (service as any).publishTemplate(template(101, '1'.repeat(64)));
        const failure = jest.spyOn(service as any, 'unavailable');
        rpc.getblocktemplate.mockRejectedValueOnce(new Error('upstream timed out its own unrelated operation'));
        const task = (service as any).runLongpoll();
        await Promise.resolve(); await Promise.resolve();
        expect(failure).toHaveBeenCalledTimes(1);
        expect(rpc.getblocktemplate).toHaveBeenCalledTimes(1);
        service.onModuleDestroy();
        await task;
        expect(jest.getTimerCount()).toBe(0);
    });

    it('expires readiness when template updates stop and recovers only after a fresh template', async () => {
        jest.useFakeTimers();
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        expect(await service.readiness()).toEqual({ ready: true });
        // Default 90-second longpoll plus the 15-second grace period.
        await jest.advanceTimersByTimeAsync(105001);
        expect(service.isReady).toBe(false);
        expect(await service.readiness()).toMatchObject({ ready: false });
        // Successful chain-info probes alone must not revive an expired template.
        expect(service.isReady).toBe(false);
        await service.refreshBlockTemplate('fresh response');
        expect(await service.readiness()).toEqual({ ready: true });
    });

    it('discards a template response that completes after shutdown', async () => {
        let release: (value: any) => void;
        const published = [];
        service.blockTemplate$.subscribe(value => published.push(value));
        rpc.getblocktemplate.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        const refresh = service.refreshBlockTemplate();
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        expect(release).toBeDefined();
        service.onModuleDestroy();
        release(template(101, '1'.repeat(64)));
        expect(await refresh).toBeUndefined();
        expect(published).toEqual([]);
        expect(service.isReady).toBe(false);
    });

    it.each(['fatal', 'grace'])('does not replay withdrawn templates to late subscribers or rebuilt jobs after %s revocation', async kind => {
        jest.useFakeTimers();
        const valid = template(101, '1'.repeat(64));
        rpc.getblocktemplate.mockResolvedValue(valid);
        await service.refreshBlockTemplate();
        const initialReplay = [];
        const initialSubscription = service.blockTemplate$.subscribe(value => initialReplay.push(value));
        expect(initialReplay).toHaveLength(1);
        initialSubscription.unsubscribe();
        if (kind === 'fatal') rpc.getblockchaininfo.mockResolvedValue({ chain: 'regtest', initialblockdownload: false });
        else rpc.getblockchaininfo.mockRejectedValue(new Error('ECONNREFUSED'));
        await service.readiness();
        if (kind === 'grace') await jest.advanceTimersByTimeAsync(30000);
        expect(service.isReady).toBe(false);

        const replayed = [];
        service.blockTemplate$.subscribe(value => replayed.push(value));
        const jobs = new StratumV1JobsService(service);
        const published = [];
        jobs.newMiningJob$.subscribe(value => published.push(value));
        try {
            await Promise.resolve();
            expect(replayed).toHaveLength(0);
            expect(published).toHaveLength(0);
            expect(jobs.isReady).toBe(false);
            rpc.getblockchaininfo.mockResolvedValue({ chain: 'main', initialblockdownload: false });
            await service.refreshBlockTemplate('fresh recovery');
            expect(replayed).toHaveLength(1);
            expect(published).toHaveLength(1);
            expect(jobs.isReady).toBe(true);
        } finally { jobs.onModuleDestroy(); }
    });

    it('clears template replay on shutdown before completing the stream', async () => {
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        service.onModuleDestroy();
        const replayed = [];
        const completed = jest.fn();
        service.blockTemplate$.subscribe({ next: value => replayed.push(value), complete: completed });
        const jobs = new StratumV1JobsService(service);
        const published = [];
        jobs.newMiningJob$.subscribe(value => published.push(value));
        try {
            await Promise.resolve();
            expect(replayed).toHaveLength(0);
            expect(completed).toHaveBeenCalledTimes(1);
            expect(published).toHaveLength(0);
            expect(jobs.isReady).toBe(false);
        } finally { jobs.onModuleDestroy(); }
    });

    it('revokes readiness on an invalid authoritative target and recovers from a valid same-tip template', async () => {
        jest.useFakeTimers();
        jest.spyOn(console, 'error').mockImplementation();
        const availability: boolean[] = [];
        service.availability$.subscribe(value => availability.push(value));
        const valid = template(101, '1'.repeat(64));
        rpc.getblocktemplate.mockResolvedValueOnce(valid)
            .mockResolvedValueOnce({ ...valid, target: '00'.repeat(32) })
            .mockResolvedValue(valid);
        const published = [];
        service.blockTemplate$.subscribe(value => published.push(value));
        await service.refreshBlockTemplate();
        expect(service.isReady).toBe(true);
        expect(await service.refreshBlockTemplate()).toBeUndefined();
        expect(await service.readiness()).toMatchObject({ ready: false, reason: expect.stringContaining('target does not match') });
        expect(published).toHaveLength(1);
        expect(availability).toEqual([false, true, false]);
        expect(jest.getTimerCount()).toBe(0);
        await service.refreshBlockTemplate();
        expect(await service.readiness()).toEqual({ ready: true });
        expect(published).toHaveLength(2);
    });

    it('does not let an already in-flight template override a fatal readiness validation failure', async () => {
        rpc.getblocktemplate.mockResolvedValueOnce(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        let release: (value: any) => void;
        rpc.getblocktemplate.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        const pending = service.refreshBlockTemplate();
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        expect(release).toBeDefined();
        rpc.getblockchaininfo.mockResolvedValueOnce({ chain: 'regtest', initialblockdownload: false });
        expect(await service.readiness()).toMatchObject({ ready: false, reason: expect.stringContaining('network mismatch') });
        release(template(102, '2'.repeat(64)));
        await pending;
        expect(service.isReady).toBe(false);
        rpc.getblocktemplate.mockResolvedValueOnce(template(102, '2'.repeat(64)));
        await service.refreshBlockTemplate();
        expect(service.isReady).toBe(true);
    });

    it.each(['chain', 'genesis'])('does not let a refresh awaiting %s validation override a newer fatal readiness failure', async pendingCheck => {
        const published = [];
        service.blockTemplate$.subscribe(value => published.push(value));
        rpc.getblocktemplate.mockResolvedValue(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        let release: (value: any) => void;
        const deferred = new Promise(resolve => { release = resolve; });
        const check = pendingCheck === 'chain' ? rpc.getblockchaininfo : rpc.getblockhash;
        check.mockReturnValueOnce(deferred);
        const pending = service.refreshBlockTemplate();
        await Promise.resolve(); await Promise.resolve();
        rpc.getblockchaininfo.mockResolvedValueOnce({ chain: 'regtest', initialblockdownload: false });
        expect(await service.readiness()).toMatchObject({ ready: false, reason: expect.stringContaining('network mismatch') });
        release(pendingCheck === 'chain' ? { chain: 'main', initialblockdownload: false } :
            '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f');
        await pending;
        expect(service.isReady).toBe(false);
        expect(published).toHaveLength(1);
        await service.refreshBlockTemplate();
        expect(service.isReady).toBe(true);
        expect(published).toHaveLength(2);
    });

    it('does not let an in-flight recovery revive unavailable work after another fatal check', async () => {
        const published = [];
        const availability: boolean[] = [];
        service.blockTemplate$.subscribe(value => published.push(value));
        service.availability$.subscribe(value => availability.push(value));
        rpc.getblocktemplate.mockResolvedValueOnce(template(101, '1'.repeat(64)));
        await service.refreshBlockTemplate();
        rpc.getblockchaininfo.mockResolvedValueOnce({ chain: 'regtest', initialblockdownload: false });
        await service.readiness();
        expect(availability).toEqual([false, true, false]);
        let release: (value: any) => void;
        rpc.getblocktemplate.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        const pending = service.refreshBlockTemplate();
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        expect(release).toBeDefined();
        rpc.getblockchaininfo.mockResolvedValueOnce({ chain: 'regtest', initialblockdownload: false });
        expect(await service.readiness()).toMatchObject({ ready: false, reason: expect.stringContaining('network mismatch') });
        release(template(102, '2'.repeat(64)));
        await pending;
        expect(service.isReady).toBe(false);
        expect(published).toHaveLength(1);
        expect(availability).toEqual([false, true, false]);
        rpc.getblocktemplate.mockResolvedValueOnce(template(102, '2'.repeat(64)));
        await service.refreshBlockTemplate();
        expect(service.isReady).toBe(true);
        expect(published).toHaveLength(2);
    });

    it('does not let a late invalid RPC response withdraw newer validated work', () => {
        (service as any).publishTemplate(template(102, '2'.repeat(64)), 2);
        expect(() => (service as any).publishTemplate({ target: 'invalid' }, 1)).not.toThrow();
        expect(service.isReady).toBe(true);
    });

    it('does not let an older successful response revive work withdrawn by a newer invalid response', () => {
        (service as any).publishTemplate(template(101, '1'.repeat(64)), 1);
        expect(() => (service as any).publishTemplate({ ...template(102, '2'.repeat(64)), target: '00'.repeat(32) }, 3)).toThrow();
        (service as any).publishTemplate(template(101, '1'.repeat(64)), 2);
        expect(service.isReady).toBe(false);
        (service as any).publishTemplate(template(102, '2'.repeat(64)), 4);
        expect(service.isReady).toBe(true);
    });

    it('coalesces refreshes and performs one trailing refresh when an event races the active RPC', async () => {
        let release: (value: any) => void;
        rpc.getblocktemplate.mockReturnValueOnce(new Promise(resolve => { release = resolve; }))
            .mockResolvedValueOnce(template(1, '0'.repeat(64)));
        const first = service.refreshBlockTemplate('test');
        const concurrent = service.refreshBlockTemplate('test event');
        expect(concurrent).toBe(first);
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        expect(rpc.getblocktemplate).toHaveBeenCalledTimes(1);
        release(template(1, '0'.repeat(64)));
        await first;
        expect(rpc.getblocktemplate).toHaveBeenCalledTimes(2);
    });

    it.each([
        [{ BITCOIN_ZMQ_HASHBLOCK_URL: ' tcp://127.0.0.1:28332 ', BITCOIN_ZMQ_HOST: 'tcp://127.0.0.1:28333' }, 'tcp://127.0.0.1:28332'],
        [{ BITCOIN_ZMQ_HOST: ' tcp://127.0.0.1:28332 ' }, 'tcp://127.0.0.1:28332'],
    ])('opens only one hashblock subscription and closes it at shutdown (%j)', (config, endpoint) => {
        const socket = { connect: jest.fn(), subscribe: jest.fn(), close: jest.fn(), async *[Symbol.asyncIterator]() {} };
        (zmq.Subscriber as unknown as jest.Mock).mockReturnValue(socket);
        service = new BitcoinRpcService(new ConfigService(config));
        (service as any).startZmq();
        expect(zmq.Subscriber).toHaveBeenCalledTimes(1);
        expect(socket.connect).toHaveBeenCalledWith(endpoint);
        expect(socket.subscribe.mock.calls).toEqual([['hashblock']]);
        service.onModuleDestroy();
        expect(socket.close).toHaveBeenCalledTimes(1);
    });

    it('does not create subscriptions for unsupported transaction or sequence endpoints', () => {
        service = new BitcoinRpcService(new ConfigService({
            BITCOIN_ZMQ_SEQUENCE_URL: 'tcp://127.0.0.1:28333', BITCOIN_ZMQ_HASHTX_URL: 'tcp://127.0.0.1:28334',
        }));
        (service as any).startZmq();
        expect(zmq.Subscriber).not.toHaveBeenCalled();
    });

    it('refreshes the template after a 32-byte hashblock notification', async () => {
        jest.useFakeTimers();
        const published = [];
        service.blockTemplate$.subscribe(value => published.push(value));
        rpc.getblocktemplate.mockResolvedValue(template(2, '1'.repeat(64)));
        const socket = {
            async *[Symbol.asyncIterator]() {
                yield [Buffer.from('hashblock'), Buffer.alloc(32), Buffer.alloc(4)];
            },
        };

        await (service as any).listenForTemplateEvents(socket);
        await jest.advanceTimersByTimeAsync(10);

        expect(rpc.getblocktemplate).toHaveBeenCalledTimes(1);
        expect(published.map(value => value.height)).toEqual([2]);
        expect(published[0].refreshSource).toBe('zmq_hashblock');
    });

    it('logs a ZMQ block hash in Core display order without changing its payload', async () => {
        jest.useFakeTimers();
        const hash = '00000000000000000000a7aff1eb60095edb5082ff39435cfb75faa1616498dc';
        const payload = Buffer.from(hash, 'hex');
        const log = jest.spyOn((service as any).logger, 'info').mockImplementation();
        const socket = {
            async *[Symbol.asyncIterator]() {
                yield [Buffer.from('hashblock'), payload, Buffer.alloc(4)];
            },
        };
        await (service as any).listenForTemplateEvents(socket);
        expect(log).toHaveBeenCalledWith('ZMQ block notification received', { source: 'zmq_hashblock', hash });
        expect(payload.toString('hex')).toBe(hash);
    });

    it('ignores other topics and malformed hashblock frames', async () => {
        jest.useFakeTimers();
        const frames = [[], [Buffer.from('hashblock')],
            [Buffer.from('hashblock'), Buffer.alloc(32)],
            [Buffer.from('hashblock'), Buffer.alloc(31), Buffer.alloc(4)],
            [Buffer.from('hashblock'), Buffer.alloc(33), Buffer.alloc(4)],
            [Buffer.from('hashblock'), Buffer.alloc(32), Buffer.alloc(3)],
            [Buffer.from('hashblock'), Buffer.alloc(32), Buffer.alloc(5)],
            [Buffer.from('hashblock'), Buffer.alloc(32), Buffer.alloc(4), Buffer.alloc(0)],
            [Buffer.from('hashblock-extra'), Buffer.alloc(32), Buffer.alloc(4)],
            [Buffer.from('sequence'), Buffer.alloc(33), Buffer.alloc(4)],
            [Buffer.from('hashtx'), Buffer.alloc(32), Buffer.alloc(4)]];
        const socket = {
            async *[Symbol.asyncIterator]() {
                for (const frame of frames) yield frame;
            },
        };

        await (service as any).listenForTemplateEvents(socket);
        await jest.advanceTimersByTimeAsync(1000);

        expect(rpc.getblocktemplate).not.toHaveBeenCalled();
    });

    it('continues after malformed frames and coalesces a hashblock burst', async () => {
        jest.useFakeTimers();
        rpc.getblocktemplate.mockResolvedValue(template(2, '1'.repeat(64)));
        const socket = {
            async *[Symbol.asyncIterator]() {
                yield [];
                for (let index = 0; index < 100; index++) {
                    yield [Buffer.from('hashblock'), Buffer.alloc(32), Buffer.alloc(4)];
                }
            },
        };
        await (service as any).listenForTemplateEvents(socket);
        await jest.advanceTimersByTimeAsync(1000);
        expect(rpc.getblocktemplate).toHaveBeenCalledTimes(1);
    });

    it('retains null as the exact accepted-block response', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation();
        rpc.submitblock.mockResolvedValue(null);
        expect(await service.SUBMIT_BLOCK('00')).toBeNull();
        rpc.submitblock.mockResolvedValue('bad-cb-length');
        expect(await service.SUBMIT_BLOCK('00')).toBe('bad-cb-length');
        log.mockRestore();
    });

    it('propagates the original submission exception so transport failures remain distinguishable', async () => {
        jest.spyOn(console, 'error').mockImplementation();
        const error = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
        rpc.submitblock.mockRejectedValue(error);

        await expect(service.SUBMIT_BLOCK('00')).rejects.toBe(error);
    });

    it('withholds templates and submissions on a different actual chain', async () => {
        jest.spyOn(console, 'error').mockImplementation();
        const published = [];
        service.blockTemplate$.subscribe(value => published.push(value));
        rpc.getblockchaininfo.mockResolvedValue({ chain: 'regtest', initialblockdownload: false });
        expect(await service.refreshBlockTemplate()).toBeUndefined();
        expect(published).toEqual([]);
        expect(service.isReady).toBe(false);
        await expect(service.SUBMIT_BLOCK('00')).rejects.toThrow('network mismatch');
        expect(rpc.submitblock).not.toHaveBeenCalled();
    });

    it('checks genesis and initial download before authorizing template publication', async () => {
        jest.spyOn(console, 'error').mockImplementation();
        rpc.getblockhash.mockResolvedValue('00'.repeat(32));
        expect(await service.refreshBlockTemplate()).toBeUndefined();
        expect(rpc.getblocktemplate).not.toHaveBeenCalled();
        rpc.getblockhash.mockResolvedValue('000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f');
        rpc.getblockchaininfo.mockResolvedValue({ chain: 'main', initialblockdownload: true });
        expect(await service.refreshBlockTemplate()).toBeUndefined();
        expect(rpc.getblocktemplate).not.toHaveBeenCalled();
    });

    it('continues to reject testnet IBD even when the node is at genesis', async () => {
        jest.spyOn(console, 'error').mockImplementation();
        const bitcoin = require('bitcoinjs-lib');
        const header = Buffer.alloc(80);
        header.writeUInt32LE(1, 0);
        Buffer.from('3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a', 'hex').copy(header, 36);
        header.writeUInt32LE(1296688602, 68); header.writeUInt32LE(0x1d00ffff, 72); header.writeUInt32LE(414098458, 76);
        const genesis = Buffer.from(bitcoin.crypto.hash256(header)).reverse().toString('hex');
        const testnet = new BitcoinRpcService(new ConfigService({ NETWORK: 'testnet' }));
        (testnet as any).client = rpc;
        rpc.getblockchaininfo.mockResolvedValue({ chain: 'test', blocks: 0, initialblockdownload: true });
        rpc.getblockhash.mockResolvedValue(genesis);
        try {
            expect(await testnet.refreshBlockTemplate()).toBeUndefined();
            expect(rpc.getblocktemplate).not.toHaveBeenCalled();
        } finally {
            testnet.onModuleDestroy();
        }
    });

    it('allows a correctly identified regtest node to mine its first block from genesis', async () => {
        const regtestGenesis = '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
        const regtest = new BitcoinRpcService(new ConfigService({ NETWORK: 'regtest' }));
        (regtest as any).client = rpc;
        rpc.getblockchaininfo.mockResolvedValue({ chain: 'regtest', blocks: 0, initialblockdownload: true });
        rpc.getblockhash.mockResolvedValue(regtestGenesis);
        rpc.getblocktemplate.mockResolvedValue(template(1, regtestGenesis));
        try {
            await expect(regtest.refreshBlockTemplate()).resolves.toMatchObject({
                height: 1,
                previousblockhash: regtestGenesis,
            });
            expect(rpc.getblockhash).toHaveBeenCalledWith(0);
            expect(rpc.getblocktemplate).toHaveBeenCalledTimes(1);
            expect(regtest.isReady).toBe(true);
        } finally {
            regtest.onModuleDestroy();
        }
    });

    it('does not permit a regtest IBD bypass above genesis or with the wrong genesis', async () => {
        jest.spyOn(console, 'error').mockImplementation();
        const regtest = new BitcoinRpcService(new ConfigService({ NETWORK: 'regtest' }));
        (regtest as any).client = rpc;
        const regtestGenesis = '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
        rpc.getblockchaininfo.mockResolvedValue({ chain: 'regtest', blocks: 1, initialblockdownload: true });
        rpc.getblockhash.mockResolvedValue(regtestGenesis);
        try {
            expect(await regtest.refreshBlockTemplate()).toBeUndefined();
            expect(rpc.getblocktemplate).not.toHaveBeenCalled();
            rpc.getblockchaininfo.mockResolvedValue({ chain: 'regtest', blocks: 0, initialblockdownload: true });
            rpc.getblockhash.mockResolvedValue('00'.repeat(32));
            expect(await regtest.refreshBlockTemplate()).toBeUndefined();
            expect(rpc.getblocktemplate).not.toHaveBeenCalled();
        } finally {
            regtest.onModuleDestroy();
        }
    });

    it('preserves testnet support and verifies its independently reconstructed genesis', async () => {
        const bitcoin = require('bitcoinjs-lib');
        const header = Buffer.alloc(80);
        header.writeUInt32LE(1, 0);
        Buffer.from('3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a', 'hex').copy(header, 36);
        header.writeUInt32LE(1296688602, 68); header.writeUInt32LE(0x1d00ffff, 72); header.writeUInt32LE(414098458, 76);
        const genesis = Buffer.from(bitcoin.crypto.hash256(header)).reverse().toString('hex');
        const testnet = new BitcoinRpcService(new ConfigService({ NETWORK: 'testnet' }));
        (testnet as any).client = rpc;
        rpc.getblockchaininfo.mockResolvedValue({ chain: 'test', initialblockdownload: false });
        rpc.getblockhash.mockResolvedValue(genesis);
        rpc.getblocktemplate.mockResolvedValue(template(1, genesis));
        try { expect(await testnet.refreshBlockTemplate()).toMatchObject({ previousblockhash: genesis }); }
        finally { testnet.onModuleDestroy(); }
    });
});
