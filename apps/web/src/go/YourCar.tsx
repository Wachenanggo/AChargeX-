import { useState } from 'react';
import { Button, ButtonLink, Card, SectionTitle } from '../ui';
import { VehicleArt } from '../assets/illustrations';
import { useGo } from './data';
import { VehicleSheet } from './VehicleSheet';

/** The selected car and its plate number in Account. All cars are in Garage. */
export function YourCar() {
  const { selectedVehicle: car, reloadVehicles } = useGo();
  const [open, setOpen] = useState(false);
  return (
    <>
      <SectionTitle className="mt-7">Your car</SectionTitle>
      <Card className="mt-3 p-4 text-[14px]">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-[76px] shrink-0 items-center justify-center rounded-[12px] bg-ax-surface">
            <VehicleArt body={car?.bodyType ?? 'hatch'} width={68} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{car ? `${car.make} ${car.model}` : 'No car saved'}</p>
            <p className="text-[13px] text-ax-muted">{car ? <span className="num">{car.plate ?? 'No plate number'}</span> : 'Add your car and plate number.'}</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{car ? 'Change car or plate' : 'Add your car'}</Button>
          {car && <ButtonLink size="sm" variant="secondary" to="/garage">All cars</ButtonLink>}
        </div>
      </Card>
      {open && <VehicleSheet open vehicle={car} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); reloadVehicles(); }} />}
    </>
  );
}
