import { checkUrl, isBlockedAddress } from './url-policy.js';

const strict = { allowHttp: false, allowedPrivateHosts: [] };

describe('isBlockedAddress', () => {
  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '[::1]',
    '::127.0.0.1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::7f00:1',
    '2001:0:4136:e378::1',
    '2002:7f00:1::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1%en0',
    'fec0::1',
    'ff02::1',
    '64:ff9b:1::a9fe:a9fe',
    '::ffff:0:a00:1',
    '100::1',
    '2001:db8::1',
    '192.0.2.10',
    '198.51.100.7',
    '203.0.113.9',
    '192.88.99.1',
    'not-an-ip',
  ])('blocks %s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each([
    '93.184.216.34',
    '8.8.8.8',
    '172.32.0.1',
    '2606:4700::1111',
    '::ffff:8.8.8.8',
  ])('allows the public address %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe('checkUrl', () => {
  it('accepts a public HTTPS URL with a path, query and port', () => {
    const result = checkUrl('https://shop.example:8443/hooks?token=x', strict);
    expect(result.ok).toBe(true);
  });

  it.each([
    ['not a url', 'invalid'],
    ['/relative/path', 'invalid'],
    ['ftp://shop.example/hooks', 'invalid'],
    ['https://user:pass@shop.example/hooks', 'invalid'],
    ['https://shop.example/hooks#part', 'invalid'],
    [`https://shop.example/${'a'.repeat(2040)}`, 'invalid'],
    ['http://shop.example/hooks', 'not_allowed'],
    ['https://127.0.0.1/hooks', 'not_allowed'],
    ['https://2130706433/hooks', 'not_allowed'],
    ['https://0x7f.1/hooks', 'not_allowed'],
    ['https://[::1]/hooks', 'not_allowed'],
    ['https://[::ffff:169.254.169.254]/latest', 'not_allowed'],
    ['https://localhost/hooks', 'not_allowed'],
    ['https://api.localhost/hooks', 'not_allowed'],
    ['https://localhost./hooks', 'not_allowed'],
    ['https://LOCALHOST/hooks', 'not_allowed'],
    ['https://10.0.0.5:9200/', 'not_allowed'],
  ])('rejects %s as %s', (url, reason) => {
    const result = checkUrl(url, strict);
    expect(result).toMatchObject({ ok: false, reason });
  });

  it('allows HTTP and named private hosts only when configured', () => {
    const local = {
      allowHttp: true,
      allowedPrivateHosts: ['127.0.0.1', 'host.docker.internal'],
    };
    expect(checkUrl('http://127.0.0.1:4000/hooks', local).ok).toBe(true);
    expect(checkUrl('http://HOST.docker.internal:4000/hooks', local).ok).toBe(
      true,
    );
    expect(checkUrl('http://10.0.0.5/hooks', local)).toMatchObject({
      ok: false,
      reason: 'not_allowed',
    });
  });
});
