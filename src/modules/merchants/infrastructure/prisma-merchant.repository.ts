import { Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../../../infrastructure/prisma/prisma-errors.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { ApiKey, NewApiKey } from '../domain/api-key.js';
import type { Merchant } from '../domain/merchant.js';
import { MerchantRepository } from '../domain/ports.js';
import { toApiKey, toKeyData, toMerchant } from './prisma-mappers.js';

@Injectable()
export class PrismaMerchantRepository extends MerchantRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async createWithKey(
    merchant: { name: string; email: string },
    key: NewApiKey,
  ): Promise<{ merchant: Merchant; apiKey: ApiKey }> {
    try {
      const row = await this.prisma.merchant.create({
        data: { ...merchant, apiKeys: { create: toKeyData(key) } },
        include: { apiKeys: true },
      });
      return { merchant: toMerchant(row), apiKey: toApiKey(row.apiKeys[0]!) };
    } catch (error) {
      // Only the email index means "taken"; any other violation is a bug.
      if (isUniqueViolation(error, 'merchants_email_key')) {
        throw new AppException('MERCHANT_EMAIL_TAKEN');
      }
      throw error;
    }
  }

  async findById(id: string): Promise<Merchant | null> {
    const row = await this.prisma.merchant.findUnique({ where: { id } });
    return row ? toMerchant(row) : null;
  }
}
