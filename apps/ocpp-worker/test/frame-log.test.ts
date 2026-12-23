import { describe, expect, it } from 'vitest';
import { maskFrame } from '../src/frame-log';

describe('operator message log: what is stored', () => {
  it('masks card numbers wherever they appear', () => {
    const start = maskFrame('[2,"1","StartTransaction",{"connectorId":1,"idTag":"04A2B3C4D5E6","meterStart":0}]');
    expect(start).toContain('"idTag":"…D5E6"');
    expect(start).toContain('"meterStart":0');
    expect(maskFrame('[2,"1","Authorize",{"idTag":"12345678"}]')).toBe('[2,"1","Authorize",{"idTag":"…"}]');
    const nested = maskFrame('[3,"1",{"idTagInfo":{"status":"Accepted","parentIdTag":"PARENT-CARD-1"}}]');
    expect(nested).toContain('Accepted');
    expect(nested).not.toContain('PARENT');
    expect(maskFrame('[2,"1","SendLocalList",{"localAuthorizationList":[{"idTag":"04A2B3C4D5E6"}]}]')).not.toContain('04A2');
  });

  it('masks passwords and keys in configuration, file addresses and vendor data', () => {
    expect(maskFrame('[2,"1","ChangeConfiguration",{"key":"AuthorizationKey","value":"s3cret"}]')).not.toContain('s3cret');
    expect(maskFrame('[3,"1",{"configurationKey":[{"key":"WifiPassword","readonly":false,"value":"s3cret"},{"key":"HeartbeatInterval","readonly":false,"value":"60"}]}]'))
      .toBe('[3,"1",{"configurationKey":[{"key":"WifiPassword","readonly":false,"value":"…"},{"key":"HeartbeatInterval","readonly":false,"value":"60"}]}]');
    expect(maskFrame('[2,"1","GetDiagnostics",{"location":"ftp://user:s3cret@files.test/logs"}]')).toContain('ftp://…@files.test/logs');
    expect(maskFrame('[2,"1","DataTransfer",{"vendorId":"V","data":"s3cret"}]')).toBe('[2,"1","DataTransfer",{"vendorId":"V","data":"(6 characters)"}]');
  });

  it('never stores text it cannot read, and shortens long messages', () => {
    expect(maskFrame('[2,"1","Authorize",{"idTag":"04A2B3C4D5E6"')).toBe('(unreadable message, 42 characters)');
    expect(maskFrame('{"idTag":"04A2B3C4D5E6"}')).not.toContain('04A2');
    expect(maskFrame(JSON.stringify([2, '1', 'MeterValues', { x: 'y'.repeat(5000) }])).length).toBeLessThan(640);
  });
});
