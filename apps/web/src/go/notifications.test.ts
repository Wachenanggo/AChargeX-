import { describe, expect, it } from 'vitest';
import { deliveryLabel, inboxTitle } from './NotificationsPanel';

describe('notification inbox labels', () => {
  it('titles each event from server data', () => {
    expect(inboxTitle({ event: 'charging_completed', data: { station: 'SM Davao', costPhp: 50 } })).toBe('Charging complete at SM Davao · ₱50.00');
    expect(inboxTitle({ event: 'station_rejected', data: {} })).toBe('your station needs changes');
    expect(inboxTitle({ event: 'unknown', data: {} })).toBe('Notification');
  });
  it('says "Emailed" only for provider-accepted messages', () => {
    expect(deliveryLabel('sent')).toBe('Emailed');
    expect(deliveryLabel('queued')).toBe('Email pending');
    expect(deliveryLabel('sending')).toBe('Email pending');
    expect(deliveryLabel('failed')).toBe('Email not delivered');
    expect(deliveryLabel('skipped')).toBe('Email off');
  });
});
