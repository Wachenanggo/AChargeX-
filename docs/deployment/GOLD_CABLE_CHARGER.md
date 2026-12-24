# Gold Cable charger: connection settings

**Purpose:** how the fields in the "EV Charger Connectivity & OCPP Commissioning Guide" (Gold Cable Viet Nam) match AChargeX (AX-OCPP-005).
**State:** prepared from the full guide (version 1.0, November 2026, 11 pages) and tested with a simulated connection only. No Gold Cable charger has connected yet.

| Field on the charger | Enter | Charger limit | AChargeX value |
|---|---|---|---|
| Charge ID | Identity, such as `AX-0A1B2C3D` | 18 on the hotspot page, 25 on the Ethernet page | 11 characters |
| Server URL | Central System URL from the connection card | 100 | 57 characters on the test Worker |
| Authentication Key | Charger password, shown once | 20 | 20 characters |
| System Time | Philippine time | | |

Leave rates, temperature and network fields unchanged. AChargeX prices come from the station tariff, not from the charger's rates.

## Open the charger's page

- **Ethernet (recommended by the maker):** connect the cable, read the IP address on the display, open `http://<IP>:8080` and log in with the SN from the display, not the one on the carton.
- **Hotspot:** join the charger's Wi-Fi (default password `12345678`) and open `http://192.168.43.1`.
- **4G:** cannot be used for setup. Set the charger up first, then fit the data card; set the 4G APN if the operator needs one. Address, ID and key stay the same.

A phone hotspot is only for setup. The charger goes offline when the phone leaves.

## Secure the charger's page

The page shows the Authentication Key as readable text and has a firmware upload. The guide shows no login step on the hotspot.

- Change the login password from the SN. Anyone can read the SN on the display.
- Keep the charger on its own network, and never forward port 8080 to the internet.
- Ask the maker how to change the hotspot password or switch the hotspot off (question 4).

## What AChargeX does for this charger

Some chargers add the Charge ID to the Server URL by themselves. Both `/ocpp/<ID>` and `/ocpp/<ID>/<ID>` are accepted, with the same password check.
Two different IDs in the address are refused.

## What the guide shows and does not show

- Its example uses a `wss://` address and a filled-in Authentication Key, so the page accepts both. It does not show how the charger checks the certificate or sends the key.
- It does not name an OCPP version.
- The page is marked "Shenzhen GDON", probably the maker of the control board. No public OCPP document of theirs was found on 2026-12-24.

## Ask the manufacturer

1. Is it OCPP 1.6J over `wss://` (TLS), and from which firmware version?
2. Is the Authentication Key sent as HTTP Basic Auth, with the Charge ID as the username?
3. Does the charger add the Charge ID to the Server URL?
4. How is the hotspot password changed, or the hotspot switched off, after setup?

If the answer to 1 or 2 is no, the charger cannot connect. AChargeX does not accept unencrypted or password-free chargers.

## Test

Follow [pilot acceptance](PILOT_ACCEPTANCE.md). It needs the maintainer's approval (AX-OCPP-002).
