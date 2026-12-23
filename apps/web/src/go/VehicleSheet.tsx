import { useState } from 'react';
import { CONNECTOR_LABEL, VEHICLE_CATALOG, type ConnectorType, type Vehicle } from '@achargex/shared';
import { Button, Input, Notice, Select, Sheet } from '../ui';
import { ConnectorIcon, VehicleArt } from '../assets/illustrations';
import { api } from '../lib/api';
import { cx } from '../lib/format';

export const CONNECTOR_TYPES: ConnectorType[] = ['CCS2', 'Type2', 'CHAdeMO', 'GBT', 'CCS1', 'Type1'];
const MAKES = [...new Set(VEHICLE_CATALOG.map((v) => v.make))];
const OTHER = 'Other car';
const BODY: Record<Vehicle['bodyType'], string> = { sedan: 'Sedan', suv: 'SUV', hatch: 'Hatchback', van: 'Van', trike: 'E-trike' };
const inCatalog = (make: string, model?: string) => VEHICLE_CATALOG.find((v) => v.make === make && (!model || v.model === model));

/** Add a car, or change a saved one: what car it is, its plate number, battery and connectors. */
export function VehicleSheet({ open, vehicle, onClose, onSaved }: { open: boolean; vehicle?: Vehicle; onClose: () => void; onSaved: () => void }) {
  const first = VEHICLE_CATALOG[0];
  const [other, setOther] = useState(!!vehicle && !inCatalog(vehicle.make, vehicle.model));
  const [make, setMake] = useState(vehicle?.make ?? first.make);
  const [model, setModel] = useState(vehicle?.model ?? first.model);
  const [bodyType, setBodyType] = useState<Vehicle['bodyType']>(vehicle?.bodyType ?? first.bodyType);
  const [connectors, setConnectors] = useState<ConnectorType[]>(vehicle?.connectors ?? first.connectors);
  const [plate, setPlate] = useState(vehicle?.plate ?? '');
  const [battery, setBattery] = useState(vehicle ? String(vehicle.batteryKwh ?? '') : String(first.batteryKwh));
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);

  const pick = (mk: string, md?: string) => {
    if (mk === OTHER) {
      setOther(true);
      setMake('');
      setModel('');
      setBattery('');
      return;
    }
    const m = inCatalog(mk, md);
    if (!m) return;
    setOther(false);
    setMake(m.make);
    setModel(m.model);
    setBodyType(m.bodyType);
    setConnectors(m.connectors);
    setBattery(String(m.batteryKwh));
  };

  const save = async () => {
    setErr(undefined);
    if (!make.trim() || !model.trim()) return setErr('Enter the make and model of your car.');
    if (!connectors.length) return setErr('Select at least one connector type.');
    setBusy(true);
    const car = { make: make.trim(), model: model.trim(), bodyType, plate: plate.trim(), connectors, batteryKwh: battery ? Number(battery) : null };
    try {
      if (vehicle) await api(`/api/vehicles/${vehicle.id}`, { method: 'PATCH', body: car });
      else await api('/api/vehicles', { method: 'POST', body: car });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={vehicle ? `Edit ${vehicle.make} ${vehicle.model}` : 'Add vehicle'}
      footer={
        <Button block size="lg" onClick={save} loading={busy}>
          {vehicle ? 'Save changes' : 'Add vehicle'}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex justify-center rounded-[18px] bg-ax-surface py-3">
          <VehicleArt body={bodyType} width={180} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Select label="Make" value={other ? OTHER : make} onChange={(e) => pick(e.target.value)}>
            {MAKES.map((m) => (
              <option key={m}>{m}</option>
            ))}
            <option>{OTHER}</option>
          </Select>
          {other ? (
            <Select label="Body type" value={bodyType} onChange={(e) => setBodyType(e.target.value as Vehicle['bodyType'])}>
              {Object.entries(BODY).map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </Select>
          ) : (
            <Select label="Model" value={model} onChange={(e) => pick(make, e.target.value)}>
              {VEHICLE_CATALOG.filter((v) => v.make === make).map((m) => (
                <option key={m.model}>{m.model}</option>
              ))}
            </Select>
          )}
        </div>
        {other && (
          <div className="grid grid-cols-2 gap-3">
            <Input label="Car make" value={make} onChange={(e) => setMake(e.target.value)} maxLength={40} required />
            <Input label="Car model" value={model} onChange={(e) => setModel(e.target.value)} maxLength={60} required />
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Input label="Plate number" value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} maxLength={12} autoCapitalize="characters" autoComplete="off" hint="Optional, e.g. NAB 1234" />
          <Input label="Battery (kWh)" inputMode="decimal" value={battery} onChange={(e) => setBattery(e.target.value.replace(/[^0-9.]/g, ''))} hint="Optional" />
        </div>
        <fieldset>
          <legend className="text-[13px] font-semibold">Supported connectors</legend>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {CONNECTOR_TYPES.map((t) => {
              const on = connectors.includes(t);
              return (
                <button
                  key={t}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setConnectors(on ? connectors.filter((x) => x !== t) : [...connectors, t])}
                  className={cx('flex flex-col items-center gap-1 rounded-[14px] border p-2.5 text-[12px] font-semibold', on ? 'border-ax-green bg-ax-mint' : 'border-ax-border')}
                >
                  <ConnectorIcon type={t} size={24} />
                  {CONNECTOR_LABEL[t]}
                </button>
              );
            })}
          </div>
        </fieldset>
        {err && <Notice tone="error">{err}</Notice>}
      </div>
    </Sheet>
  );
}
