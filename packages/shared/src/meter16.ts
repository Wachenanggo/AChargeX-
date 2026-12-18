/** OCPP 1.6 meter value parsing, shared by the Node service and the Cloudflare Worker. */

/** Extract energy (Wh) and power (W) from 1.6 meterValue arrays, honouring units. */
export function parseMeterValues16(meterValue: unknown): { energyWh?: number; powerW?: number; socPercent?: number; timestamp?: string } {
  const out: { energyWh?: number; powerW?: number; socPercent?: number; timestamp?: string } = {};
  if (!Array.isArray(meterValue)) return out;
  for (const mv of meterValue) {
    if (!mv || typeof mv !== 'object') continue;
    out.timestamp = (mv as { timestamp?: string }).timestamp ?? out.timestamp;
    const sampled = (mv as { sampledValue?: unknown[] }).sampledValue;
    if (!Array.isArray(sampled)) continue;
    for (const s of sampled as Record<string, unknown>[]) {
      const measurand = (s.measurand as string) ?? 'Energy.Active.Import.Register';
      const unit = (s.unit as string) ?? (measurand.startsWith('Energy') ? 'Wh' : measurand.startsWith('Power') ? 'W' : '');
      const value = Number(s.value);
      if (!Number.isFinite(value)) continue;
      if (s.phase) continue; // only totals
      if (measurand === 'Energy.Active.Import.Register') out.energyWh = unit === 'kWh' ? value * 1000 : value;
      else if (measurand === 'Power.Active.Import') out.powerW = unit === 'kW' ? value * 1000 : value;
      else if (measurand === 'SoC') out.socPercent = value;
    }
  }
  return out;
}
