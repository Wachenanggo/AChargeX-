/** Which connection detail goes in which field, by charger brand. Source: docs/deployment/GOLD_CABLE_CHARGER.md. */
export function ChargerFieldGuide() {
  return (
    <details className="rounded-[14px] border border-ax-border bg-white px-4 text-[13px]">
      <summary className="min-h-[44px] cursor-pointer py-3 font-semibold">Gold Cable charger: what goes where</summary>
      <p className="pb-3 text-ax-muted">
        Connect the charger by Ethernet. In a browser on the same network, open the IP address on its display followed by :8080, then log in with the SN from the display.
      </p>
      <dl className="grid gap-x-4 gap-y-2 pb-3 sm:grid-cols-[150px_1fr]">
        <dt className="font-semibold">Charge ID</dt>
        <dd className="text-ax-muted">The identity, exactly as shown.</dd>
        <dt className="font-semibold">Server URL</dt>
        <dd className="text-ax-muted">The whole Central System URL. It must start with wss://.</dd>
        <dt className="font-semibold">Authentication Key</dt>
        <dd className="text-ax-muted">The password. AChargeX always needs it. Lost it? Reset the password.</dd>
        <dt className="font-semibold">System Time</dt>
        <dd className="text-ax-muted">The current Philippine time.</dd>
      </dl>
      <p className="border-t border-ax-border py-3 text-ax-muted">
        Leave the prices and temperature as they are, change the login password, then choose Set and Reboot. The charger is connected when this app says so, not when the Ethernet icon appears. Not yet tested with a real Gold Cable charger.
      </p>
    </details>
  );
}
