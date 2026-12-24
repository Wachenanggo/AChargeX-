# Gold Cable charger: connection settings

**Purpose:** how the fields in the "EV Charger Connectivity & OCPP Commissioning Guide" (Gold Cable Viet Nam) match AChargeX (AX-OCPP-005).
**State:** prepared from two pages of that guide and tested with a simulated connection only. No Gold Cable charger has connected yet.

| Field on the charger | Enter | Charger limit | AChargeX value |
|---|---|---|---|
| Charge ID | Identity, such as `AX-0A1B2C3D` | 18 (the page in the guide shows 25) | 11 characters |
| Server URL | Central System URL from the connection card | 100 | 57 characters on the test Worker |
| Authentication Key | Charger password, shown once | 20 | 20 characters |
| System Time | Philippine time | | |

Leave rates, temperature and network fields unchanged. AChargeX prices come from the station tariff, not from the charger's rates.
Change the page's login password: the default is the serial number, which the display shows.

## What AChargeX does for this charger

Some chargers add the Charge ID to the Server URL by themselves. Both `/ocpp/<ID>` and `/ocpp/<ID>/<ID>` are accepted, with the same password check.
Two different IDs in the address are refused.

## Ask the manufacturer

1. Is it OCPP 1.6J over `wss://` (TLS), and from which firmware version?
2. Is the Authentication Key sent as HTTP Basic Auth, with the Charge ID as the username?
3. Does the charger add the Charge ID to the Server URL?

If the answer to 1 or 2 is no, the charger cannot connect. AChargeX does not accept unencrypted or password-free chargers.

## Test

Follow [pilot acceptance](PILOT_ACCEPTANCE.md). It needs the maintainer's approval (AX-OCPP-002).
