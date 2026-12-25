import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Notice } from '../ui';

/**
 * Draft privacy notice and terms. They describe what this codebase actually collects and does.
 * They are NOT reviewed by a lawyer and NOT in force; the banner says so. Before launch they need
 * review against the Data Privacy Act of 2012 (RA 10173) and NPC issuances, consumer, e-commerce
 * and tax rules (see docs/legal/PH_COMPLIANCE_CHECKLIST.md). Do not remove the banner until then.
 */
function LegalShell({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <main id="main" className="mx-auto max-w-2xl px-5 py-8 text-[15px] leading-relaxed text-ax-navy">
      <Link to="/" className="text-[13px] text-ax-muted underline">← AChargeX</Link>
      <h1 className="mt-4 text-[26px] font-bold">{title}</h1>
      <p className="text-[13px] text-ax-muted">Draft dated {updated}</p>
      <Notice tone="warn" className="mt-4" title="Draft — pending legal review">
        This document has not been reviewed by a lawyer and is not yet in force. It describes how the AChargeX software currently handles data so it can be reviewed.
      </Notice>
      <div className="legal mt-6 flex flex-col gap-4 [&_h2]:mt-4 [&_h2]:text-[18px] [&_h2]:font-semibold [&_ul]:list-disc [&_ul]:pl-5">{children}</div>
    </main>
  );
}

export function PrivacyPage() {
  return (
    <LegalShell title="Privacy notice" updated="19 December 2026">
      <p>AChargeX runs an electric-vehicle charging network in the Philippines through three apps: AChargeX Go (drivers), AChargeX Network (station owners) and AChargeX Control (AChargeX staff).</p>
      <h2>What we collect</h2>
      <ul>
        <li><b>Account:</b> your name, email address, password (stored only as a hash by our authentication provider) and your role.</li>
        <li><b>Vehicles you add:</b> make, model, connector types, battery size and, if you enter it, the plate number.</li>
        <li><b>Charging sessions:</b> station, charger, start and stop times, energy delivered, cost, spending limit and the reason a session stopped.</li>
        <li><b>Payments:</b> amounts, status and the payment provider's reference. Card numbers and e-wallet credentials are entered with the payment provider, not with AChargeX, and we do not store them.</li>
        <li><b>Charging cards:</b> the card number you link, shown back to you only as its last four characters.</li>
        <li><b>Station owners:</b> business details, station addresses and coordinates, and the documents you submit for verification.</li>
        <li><b>Location:</b> only when you allow it in your browser, to sort nearby stations. It is used on your device and not stored with your account. The trip planner sends your start, stops and destination, without your name or account, to the route service named on that page. While you drive with it, your position stays on your device, except when it needs a new route.</li>
        <li><b>On your device only:</b> your charging cost log, saved stations, trip settings and choice of map app. We do not receive them, and clearing your browser data deletes them.</li>
        <li><b>Notifications:</b> a record of the emails we send you and whether they were delivered.</li>
        <li><b>Security logs:</b> actions by staff and owners are recorded in an audit log.</li>
      </ul>
      <h2>Why we use it</h2>
      <ul>
        <li>To start, bill, receipt and support your charging sessions.</li>
        <li>To let station owners run their stations and see their revenue (owners see sessions at their stations, but not who the driver was).</li>
        <li>To prevent fraud and misuse, and to meet accounting and legal obligations.</li>
        <li>To send you service emails about your sessions and account. You can turn these off in Account.</li>
      </ul>
      <h2>Who we share it with</h2>
      <p>Service providers that run parts of AChargeX for us: our database and authentication host, our hosting and network provider, the payment provider you choose, and our email provider. We do not sell personal data.</p>
      <h2>How long we keep it</h2>
      <p>Retention periods are being set and will be stated here after review. Financial records may need to be kept for the periods tax law requires.</p>
      <h2>Your rights</h2>
      <p>You can ask to access, correct or delete your personal data, or object to its use, and you may complain to the National Privacy Commission. Contact <a className="underline" href="mailto:support@achargex.ph">support@achargex.ph</a>.</p>
      <p className="text-[13px] text-ax-muted">See also the <Link className="underline" to="/terms">terms of use</Link>.</p>
    </LegalShell>
  );
}

export function TermsPage() {
  return (
    <LegalShell title="Terms of use" updated="19 December 2026">
      <h2>Prepaid charging</h2>
      <p>You choose a spending limit and pay it before charging starts. Charging stops at that limit. You are charged for the energy the charger reports at the station's posted price per kWh, up to your limit; any unused amount is released or refunded to your payment method.</p>
      <h2>Prices</h2>
      <p>Each station shows its price per kWh in pesos before you start. Prices are set by the station owner.</p>
      <h2>Sessions that fail</h2>
      <p>If a charger does not start, stops early or goes offline, you pay only for energy the charger reported. Contact support if a receipt looks wrong.</p>
      <h2>Demo and test sessions</h2>
      <p>Sessions labelled DEMO move no real money.</p>
      <h2>Safety</h2>
      <p>Follow the station's instructions. In an emergency, use the charger's emergency stop and call the number on the station signage.</p>
      <h2>Station owners</h2>
      <p>Owners must provide accurate business and station information, keep chargers safe and maintained, and are responsible for their posted prices. AChargeX may suspend a station or account that puts users at risk or breaks these terms.</p>
      <h2>Your account</h2>
      <p>Keep your password private. You can ask us to close your account at <a className="underline" href="mailto:support@achargex.ph">support@achargex.ph</a>.</p>
      <p className="text-[13px] text-ax-muted">See also the <Link className="underline" to="/privacy">privacy notice</Link>.</p>
    </LegalShell>
  );
}
