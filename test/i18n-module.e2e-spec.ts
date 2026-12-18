import type { INestApplication } from '@nestjs/common';
import { I18nContext, I18nService } from '@nestjs/i18n';
import { createTestApp } from './support/create-test-app.js';

describe('i18n module', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  it('loads both catalogs', () => {
    const i18n = app.get(I18nService);
    const context = app.get(I18nContext);
    expect(i18n.t('errors.ROUTE_NOT_FOUND.title')).toBe('Route not found');
    expect(
      context.run('pt-BR', () => i18n.t('errors.ROUTE_NOT_FOUND.title')),
    ).toBe('Rota não encontrada');
  });
});
