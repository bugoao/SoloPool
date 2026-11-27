import { Expose, Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, Matches, MaxLength, maxLength } from 'class-validator';

import { eRequestMethod } from '../enums/eRequestMethod';
import { StratumBaseMessage } from './StratumBaseMessage';

const MAX_USER_ID_LENGTH = 192;
const JOB_ID = /^[0-9a-f]{1,16}$/i;
const EXTRANONCE2 = /^[0-9a-f]{2,16}$/i;
const UINT32_HEX = /^[0-9a-f]{8}$/i;
export class MiningSubmitMessage extends StratumBaseMessage {

    @IsArray()
    @ArrayMinSize(5)
    @ArrayMaxSize(6)
    public params: string[];

    @Expose()
    @IsString()
    @Transform(({ obj }) => {
        return obj.params?.[0];
    })
    @MaxLength(MAX_USER_ID_LENGTH)
    public userId: string;
    @Expose()
    @IsString()
    @Transform(({ obj }) => {
        return obj.params?.[1];
    })
    @Matches(JOB_ID)
    public jobId: string;
    @Expose()
    @IsString()
    @Transform(({ obj }) => {
        return obj.params?.[2];
    })
    @Matches(EXTRANONCE2)
    public extraNonce2: string;
    @Expose()
    @IsString()
    @Transform(({ obj }) => {
        return obj.params?.[3];
    })
    @Matches(UINT32_HEX)
    public ntime: string;
    @Expose()
    @IsString()
    @Transform(({ obj }) => {
        return obj.params?.[4];
    })
    @Matches(UINT32_HEX)
    public nonce: string

    @Expose()
    @IsString()
    @Transform(({ obj }) => {
        return obj.params?.[5] == null ? '00000000' : obj.params?.[5];
    })
    @Matches(UINT32_HEX)
    public versionMask?: string | null;

    constructor() {
        super();
        this.method = eRequestMethod.SUBMIT;
    }


    public response() {
        return {
            id: this.id,
            error: null,
            result: true
        };
    }

    public hash(): string{
        return [this.jobId, this.extraNonce2, this.ntime, this.nonce, this.versionMask].join(':').toLowerCase();
    }






}

/** Standard, valid wire messages avoid reflective transformation and validation.
 * Extensions and malformed inputs retain the legacy path, including its errors.
 */
export function tryParseMiningSubmit(request: {
    id: string | number; method: unknown; params: unknown[];
}): MiningSubmitMessage | undefined {
    if (request.method !== eRequestMethod.SUBMIT ||
        (typeof request.id !== 'number' && typeof request.id !== 'string') || !Array.isArray(request.params)) return;
    for (const key in request) {
        if (key !== 'id' && key !== 'method' && key !== 'params') return;
    }
    const params = request.params;
    if (params.length < 5 || params.length > 6) return;
    const userId = params[0], jobId = params[1], extraNonce2 = params[2], ntime = params[3], nonce = params[4];
    const versionMask = params[5] == null ? '00000000' : params[5];
    if (typeof userId !== 'string' || (userId.length > MAX_USER_ID_LENGTH && !maxLength(userId, MAX_USER_ID_LENGTH)) ||
        typeof jobId !== 'string' || !JOB_ID.test(jobId) ||
        typeof extraNonce2 !== 'string' || !EXTRANONCE2.test(extraNonce2) ||
        typeof ntime !== 'string' || !UINT32_HEX.test(ntime) ||
        typeof nonce !== 'string' || !UINT32_HEX.test(nonce) ||
        typeof versionMask !== 'string' || !UINT32_HEX.test(versionMask)) return;
    const message = new MiningSubmitMessage();
    message.id = request.id;
    // JSON.parse owns this array, and submission handling never mutates it.
    message.params = params as string[];
    message.userId = userId;
    message.jobId = jobId;
    message.extraNonce2 = extraNonce2;
    message.ntime = ntime;
    message.nonce = nonce;
    message.versionMask = versionMask;
    return message;
}
