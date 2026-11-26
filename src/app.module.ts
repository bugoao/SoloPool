import { CacheModule } from '@nestjs/cache-manager';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AppController } from './app.controller';
import { HealthController } from './controllers/health.controller';
import { ClientController } from './controllers/client/client.controller';
import { BitcoinAddressValidator } from './models/validators/bitcoin-address.validator';
import { MinerStatisticsModule } from './ORM/miner-statistics/miner-statistics.module';
import { BlocksModule } from './ORM/blocks/blocks.module';
import { ClientStatisticsModule } from './ORM/client-statistics/client-statistics.module';
import { ClientModule } from './ORM/client/client.module';
import { AppService } from './services/app.service';
import { BitcoinRpcService } from './services/bitcoin-rpc.service';
import { BitcoinBlockSubmitService } from './services/bitcoin-block-submit.service';
import { BitcoinP2pFastService } from './services/bitcoin-p2p-fast.service';
import { BitcoinP2pPeerManagerService } from './services/bitcoin-p2p-peer-manager.service';
import { StratumV1JobsService } from './services/stratum-v1-jobs.service';
import { StratumV1Service } from './services/stratum-v1.service';

const ORMModules = [
    ClientStatisticsModule,
    ClientModule,
    MinerStatisticsModule,
    BlocksModule,
]

@Module({
    imports: [
        ConfigModule.forRoot(),
        TypeOrmModule.forRoot({
            type: 'sqlite',
            database: process.env.DATABASE_PATH || './DB/solo-pool.sqlite',
            synchronize: true,
            autoLoadEntities: true,
            logging: false,
            enableWAL: true,
            busyTimeout: 30 * 1000,

        }),
        CacheModule.register(),
        ...ORMModules
    ],
    controllers: [
        AppController,
        HealthController,
        ClientController,
    ],
    providers: [
        AppService,
        StratumV1Service,
        BitcoinRpcService,
        BitcoinBlockSubmitService,
        BitcoinP2pFastService,
        BitcoinP2pPeerManagerService,
        BitcoinAddressValidator,
        StratumV1JobsService,
    ],
})
export class AppModule {}
