import { Module } from '@nestjs/common';
import { ApiKeyAuthenticator } from '../../shared/auth/api-key-authenticator.js';
import { AuthenticateApiKey } from './application/authenticate-api-key.js';
import { OnboardMerchant } from './application/onboard-merchant.js';
import { ApiKeyRepository, MerchantRepository } from './domain/ports.js';
import { PrismaApiKeyRepository } from './infrastructure/prisma-api-key.repository.js';
import { PrismaMerchantRepository } from './infrastructure/prisma-merchant.repository.js';
import { AdminMerchantsController } from './http/admin-merchants.controller.js';

@Module({
  controllers: [AdminMerchantsController],
  providers: [
    OnboardMerchant,
    { provide: MerchantRepository, useClass: PrismaMerchantRepository },
    { provide: ApiKeyRepository, useClass: PrismaApiKeyRepository },
    { provide: ApiKeyAuthenticator, useClass: AuthenticateApiKey },
  ],
  exports: [ApiKeyAuthenticator],
})
export class MerchantsModule {}
