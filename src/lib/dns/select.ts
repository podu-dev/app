import type { Db } from '@/db/client';
import { AzureDnsProvider, azureConfigFromEnv } from './azure';
import { FakeDnsProvider } from './fake';
import { DbJournal } from './journal';
import { SpaceshipDnsProvider, spaceshipConfigFromEnv } from './spaceship';
import type { DnsProvider } from './types';

const NAMES = ['spaceship', 'azure', 'fake'] as const;
export type DnsProviderName = (typeof NAMES)[number];

const isProduction = () => process.env.NODE_ENV === 'production';

/** DNS_PROVIDER, or spaceship in production and fake elsewhere when unset. Never echoes the value. */
export function dnsProviderName(): DnsProviderName {
  const raw = process.env.DNS_PROVIDER;
  if (raw === undefined || raw === '') return isProduction() ? 'spaceship' : 'fake';
  if (!(NAMES as readonly string[]).includes(raw)) throw new Error(`DNS_PROVIDER must be one of: ${NAMES.join(', ')}`);
  return raw as DnsProviderName;
}

/** Builds the configured provider. Reads the environment only when called (the caller builds it lazily). */
export function dnsProviderFromEnv(db: Db): DnsProvider {
  switch (dnsProviderName()) {
    case 'spaceship':
      return new SpaceshipDnsProvider(spaceshipConfigFromEnv(), new DbJournal(db));
    case 'azure':
      return new AzureDnsProvider(azureConfigFromEnv());
    case 'fake':
      // Allowed in production only when set explicitly (a preview without DNS): pods would turn active with no records.
      if (isProduction()) console.warn('DNS_PROVIDER=fake in production: DNS changes are kept in memory and never published');
      return new FakeDnsProvider();
  }
}
