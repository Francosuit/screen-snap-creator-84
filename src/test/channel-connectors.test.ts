import { describe, expect, it } from 'vitest';
import { channelConnectors, createConnectorRegistry, type ChannelConnector } from '../lib/suite/api/connectors.server';
import { CHANNELS, channelState } from '../lib/suite/api/distribution';

const empty = (): ChannelConnector => ({ channel: 'booking', capabilities: [], secrets: [] });
describe('Integration engine connector declarations — no external traffic', () => {
  it('keeps all real channels disabled until implementations exist', () => {
    expect([...channelConnectors.keys()]).toEqual([...CHANNELS]);
    for (const connector of channelConnectors.values()) {
      expect(connector.capabilities).toEqual([]);
      expect(connector.verifyWebhook).toBeUndefined();
    }
  });
  it('rejects duplicate providers and invalid secret references', () => {
    expect(() => createConnectorRegistry([empty(), empty()])).toThrow('duplicate');
    expect(() => createConnectorRegistry([{ ...empty(), secrets: ['private value'] }])).toThrow('secret names');
  });
  it('never advertises outbound operations without their implementation', () => {
    for (const capability of ['availability', 'rates', 'restrictions', 'sync.status'] as const) {
      expect(() => createConnectorRegistry([{ ...empty(), capabilities: [capability] }])).toThrow('no implementation');
    }
    const registry = createConnectorRegistry([{ ...empty(), capabilities: ['availability', 'rates'], pushAvailability: async () => {}, pushRates: async () => {} }]);
    expect(registry.get('booking')?.capabilities).toEqual(['availability', 'rates']);
    expect(channelState()).toBe('not_connected');
  });
  it('requires verified parsing and canonical conversion for reservation ingestion', () => {
    expect(() => createConnectorRegistry([{ ...empty(), parseWebhook: () => [] }])).toThrow('verification');
    expect(() => createConnectorRegistry([{ ...empty(), capabilities: ['reservations.new'], verifyWebhook: async () => true, parseWebhook: () => [] }])).toThrow('no implementation');
    expect(createConnectorRegistry([{ ...empty(), capabilities: ['reservations.new'], verifyWebhook: async () => true, parseWebhook: () => [], toRevision: () => ({}) }]).size).toBe(1);
  });
  it('copies declarations so later edits cannot change registered capabilities', () => {
    const capabilities: ChannelConnector['capabilities'][number][] = [];
    const registry = createConnectorRegistry([{ ...empty(), capabilities }]);
    capabilities.push('rates');
    expect(registry.get('booking')?.capabilities).toEqual([]);
    expect(() => createConnectorRegistry([{ ...empty(), capabilities: ['rates', 'rates'], pushRates: async () => {} }])).toThrow('Invalid connector capabilities');
  });
});