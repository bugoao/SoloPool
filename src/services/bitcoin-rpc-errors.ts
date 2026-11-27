/** RPC/transport failures may recover; locally verified safety failures must revoke work. */
export class BitcoinRpcError extends Error {
    constructor(message: string, public readonly code?: number, public readonly httpStatus?: number) { super(message); }
}

export class BitcoinRpcTimeoutError extends BitcoinRpcError {
    constructor() { super('Bitcoin RPC request timed out'); }
}

export class BitcoinRpcSafetyError extends BitcoinRpcError {}
