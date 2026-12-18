import { inject } from 'vitest';

describe('e2e harness', () => {
  it('provides the container URLs', () => {
    expect(inject('databaseUrl')).toMatch(/^postgres(ql)?:\/\//);
    expect(inject('redisUrl')).toMatch(/^redis:\/\//);
    expect(inject('rabbitmqUrl')).toMatch(/^amqp:\/\//);
  });
});
