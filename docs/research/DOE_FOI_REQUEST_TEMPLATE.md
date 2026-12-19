# DOE EVCS registry data request template

Use the Philippine FOI portal to request the official registry export. This is a draft only; AChargeX must submit it under its own legal entity/contact details. Do not include private account information in the public FOI thread.

**Agency:** Department of Energy — Energy Utilization Management Bureau (EUMB)  
**Subject:** Request for structured DOE-registered EVCS data and permission for commercial app display

## Request text

Good day.

AChargeX is developing an electric-vehicle charging discovery and management platform for the Philippines. We would like to request the latest machine-readable export of the DOE-registered Electric Vehicle Charging Stations (EVCS) registry currently presented through the EV Industry PH portal at https://evindustry.ph/evcs-locations.

If available, please provide CSV, XLSX, GeoJSON, or another structured format containing:

1. EVCS registered name and DOE registration/reference identifier;
2. Complete address, barangay, city/municipality, province and region;
3. Latitude and longitude;
4. EVCS provider/operator name and provider classification;
5. EVCS utilization/classification (e.g. CUCS/OUCS) and charging mode;
6. Connector type(s), rated power (kW), and number of charge points;
7. Registration/operational status and the date that status was last verified;
8. Charging fees and availability fields, if these are part of the registry;
9. Dataset publication date, update cadence, and a data dictionary.

We also request clarification on the terms governing reuse of this information by a third-party commercial EV charging application:

- May AChargeX reproduce the station names, locations, connector specifications and provider names in its public station-discovery map?
- What attribution wording and source link are required?
- Are there restrictions on commercial display, caching, redistribution, derivative geocoding, or periodic refresh?
- May AChargeX store a dated copy for map performance and historical change detection?
- Is there an official API or data-sharing arrangement for updated records? If so, please provide its documentation, access procedure and applicable terms.
- May AChargeX label these records as "DOE-registered" and link each entry to the official registry, while clearly stating that live availability and charger operation are not verified by AChargeX?

We will display imported records as external reference information only. They will be visually distinct from AChargeX-connected stations, will not be startable through AChargeX, and will not be presented as real-time availability unless an authorized live data feed is provided.

If the requested information is maintained by another DOE office or data custodian, kindly refer this request to the appropriate office.

Thank you.

## Before submitting

- Replace the platform description with the correct AChargeX legal entity/operator details.
- Submit through https://www.foi.gov.ph/agencies/doe/.
- Ask explicitly for commercial republication permission; a successful FOI disclosure alone is not treated by this project as permission to republish a bulk dataset.
- Save the original DOE response, source file, and terms together. Record the response date, version/date of data, checksum, attribution and permitted use in DOE_EVCS_DATASET.md.
- Do not put personal contact details in the repository or a public issue.

## Why this request is grounded

- DOE's official portal exposes EVCS Locations: https://evindustry.ph/evcs-locations.
- DOE FOI request #DOE-650395840633 was marked successful on 22 July 2026; DOE said it had emailed a structured response/data to that requester. The public FOI page does not publish the underlying file or establish AChargeX's reuse rights: https://www.foi.gov.ph/agencies/doe/evcs-registry-and-doe-accredited-evcs-providers-list-structured-data-export/.
- DOE Department Circular DC2023-05-0011 Section 18 describes the public EVCS information and central registry data fields: https://doe.gov.ph/sites/default/files/pdf/issuances/dc2023-05-0011.pdf.
