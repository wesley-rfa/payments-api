import { Module } from '@nestjs/common';
import { FakeProviderService } from './fake-provider.service.js';
import { FakeProviderStore } from './fake-provider.store.js';
import { PrismaFakeProviderStore } from './prisma-fake-provider.store.js';

/** The simulated payment provider. Only its service is visible to other modules. */
@Module({
  providers: [
    FakeProviderService,
    { provide: FakeProviderStore, useClass: PrismaFakeProviderStore },
  ],
  exports: [FakeProviderService],
})
export class FakeProviderModule {}
