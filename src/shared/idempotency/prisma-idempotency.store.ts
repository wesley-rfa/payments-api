import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import {
  type ClaimResult,
  IdempotencyStore,
  type IdempotencyRecordView,
  STALE_LOCK_MS,
  TTL_MS,
} from './idempotency.store.js';

const TTL_SECONDS = TTL_MS / 1000;
const STALE_SECONDS = STALE_LOCK_MS / 1000;

@Injectable()
export class PrismaIdempotencyStore extends IdempotencyStore {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async claim(
    scope: string,
    key: string,
    fingerprint: string,
  ): Promise<ClaimResult> {
    const token = randomUUID();
    // One statement (research R2): the unique (scope, key) index decides which
    // of several concurrent requests owns the key. An expired or stuck record
    // is taken over and starts over, expiry included.
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO idempotency_keys
        (id, scope, key, fingerprint, state, lock_token, locked_at, created_at, expires_at)
      VALUES
        (uuidv7(), ${scope}, ${key}, ${fingerprint}, 'in_progress', ${token}::uuid,
         now(), now(), now() + ${TTL_SECONDS} * interval '1 second')
      ON CONFLICT (scope, key) DO UPDATE SET
        fingerprint = EXCLUDED.fingerprint,
        state = 'in_progress',
        lock_token = EXCLUDED.lock_token,
        locked_at = now(),
        response_status = NULL,
        response_body = NULL,
        created_at = now(),
        expires_at = EXCLUDED.expires_at
      WHERE idempotency_keys.expires_at <= now()
         OR (idempotency_keys.state = 'in_progress'
             AND idempotency_keys.locked_at < now() - ${STALE_SECONDS} * interval '1 second')
      RETURNING id`;
    const row = rows[0];
    return row ? { owned: true, id: row.id, token } : { owned: false };
  }

  async find(
    scope: string,
    key: string,
  ): Promise<IdempotencyRecordView | null> {
    const row = await this.prisma.idempotencyRecord.findUnique({
      where: { scope_key: { scope, key } },
      select: {
        id: true,
        fingerprint: true,
        state: true,
        responseStatus: true,
        responseBody: true,
      },
    });
    return row ?? null;
  }

  async complete(
    id: string,
    token: string,
    status: number,
    body: string | null,
  ): Promise<boolean> {
    // Only the current owner may complete: a request whose stale lock was taken
    // over no longer matches the token (research R4).
    const { count } = await this.prisma.idempotencyRecord.updateMany({
      where: { id, lockToken: token, state: 'in_progress' },
      data: {
        state: 'completed',
        responseStatus: status,
        responseBody: body,
        lockToken: null,
        lockedAt: null,
      },
    });
    return count === 1;
  }

  async release(id: string, token: string): Promise<void> {
    await this.prisma.idempotencyRecord.deleteMany({
      where: { id, lockToken: token, state: 'in_progress' },
    });
  }

  async purgeExpired(batchSize: number): Promise<number> {
    // The outer condition is checked again after a lock wait, so a record taken
    // over meanwhile (new expiry) survives; SKIP LOCKED passes over rows a
    // claim is changing right now (research R9).
    return this.prisma.$executeRaw`
      DELETE FROM idempotency_keys
      WHERE expires_at <= now() AND id IN (
        SELECT id FROM idempotency_keys
        WHERE expires_at <= now()
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED)`;
  }
}
