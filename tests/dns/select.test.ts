import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { dnsProviderFromEnv, dnsProviderName } from '@/lib/dns/select';
import { SpaceshipDnsProvider } from '@/lib/dns/spaceship';
import { AzureDnsProvider } from '@/lib/dns/azure';
import { FakeDnsProvider } from '@/lib/dns/fake';
import type { Db } from '@/db/client';

const db = {} as Db;
const KEYS = [
  'DNS_PROVIDER', 'NODE_ENV', 'SPACESHIP_API_KEY', 'SPACESHIP_API_SECRET', 'SPACESHIP_DOMAIN', 'SPACESHIP_API_BASE', 'DNS_DRY_RUN',
  'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_SUBSCRIPTION_ID', 'AZURE_DNS_RESOURCE_GROUP', 'AZURE_DNS_ZONE',
];
const env = process.env as Record<string, string | undefined>;

describe('DNS provider selection', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => KEYS.forEach((k) => { saved[k] = env[k]; delete env[k]; }));
  afterEach(() => {
    KEYS.forEach((k) => (saved[k] === undefined ? delete env[k] : (env[k] = saved[k])));
    vi.restoreAllMocks();
  });

  it('unset → spaceship in production, fake otherwise', () => {
    env.NODE_ENV = 'production';
    expect(dnsProviderName()).toBe('spaceship');
    env.NODE_ENV = 'development';
    expect(dnsProviderName()).toBe('fake');
    env.NODE_ENV = 'test';
    expect(dnsProviderName()).toBe('fake');
    delete env.NODE_ENV;
    expect(dnsProviderName()).toBe('fake');
  });

  it('DNS_PROVIDER picks spaceship, azure or fake explicitly', () => {
    env.NODE_ENV = 'production';
    for (const name of ['spaceship', 'azure', 'fake'] as const) {
      env.DNS_PROVIDER = name;
      expect(dnsProviderName()).toBe(name);
    }
  });

  it('an unknown value throws, naming the variable', () => {
    env.DNS_PROVIDER = 'route53';
    expect(() => dnsProviderName()).toThrow('DNS_PROVIDER must be one of: spaceship, azure, fake');
    expect(() => dnsProviderFromEnv(db)).toThrow('DNS_PROVIDER');
  });

  it('builds a Spaceship provider from its variables', () => {
    Object.assign(env, { DNS_PROVIDER: 'spaceship', SPACESHIP_API_KEY: 'k', SPACESHIP_API_SECRET: 's' });
    expect(dnsProviderFromEnv(db)).toBeInstanceOf(SpaceshipDnsProvider);
  });

  it('spaceship in production without its variables throws, naming them only', () => {
    env.NODE_ENV = 'production';
    env.SPACESHIP_API_SECRET = 'TOP-SECRET-VALUE';
    expect(() => dnsProviderFromEnv(db)).toThrow(/^Missing environment variables: SPACESHIP_API_KEY$/);
  });

  it('builds an Azure provider from its variables', () => {
    Object.assign(env, {
      DNS_PROVIDER: 'azure', AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's',
      AZURE_SUBSCRIPTION_ID: 'sub', AZURE_DNS_RESOURCE_GROUP: 'rg', AZURE_DNS_ZONE: 'podu.dev',
    });
    expect(dnsProviderFromEnv(db)).toBeInstanceOf(AzureDnsProvider);
  });

  it('fake outside production builds silently; fake in production logs one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(dnsProviderFromEnv(db)).toBeInstanceOf(FakeDnsProvider);
    expect(warn).not.toHaveBeenCalled();
    Object.assign(env, { NODE_ENV: 'production', DNS_PROVIDER: 'fake' });
    expect(dnsProviderFromEnv(db)).toBeInstanceOf(FakeDnsProvider);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('DNS_PROVIDER=fake');
  });
});
