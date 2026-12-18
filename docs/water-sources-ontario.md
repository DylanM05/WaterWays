# Ontario river temperature and turbidity

**Start with the Collaborative Water Data Viewer (CWDV) and Quinte’s shared KiWIS service.** Across [533 WaterWays Ontario stations](https://backend.water-ways.ca/details/rivers/on), 27 exact station IDs had a plausible water temperature within three hours and 32 within 24 hours. Only **one** exact ID had recent turbidity, with a measurement caveat. These are gross matches before deduplication against GRCA, CVC or other feeds. Neither shared service showed a blanket commercial redistribution grant for every contributing authority.

## Measured coverage

Snapshot ending **2026-12-18 05:28 UTC**. Joined literal `station_no` to `station_id`, counted each gauge once and checked timestamped observations. Temperature screen of −2 to 40 °C excludes nulls, sentinels, future readings and gross errors. It does not establish sensor accuracy. July uses a separate UTC day, 2026-07-15. “Any history” means nonempty series coverage dates.

| Public temperature inventory | Any history | July day | Dec ≤24 h | Dec ≤3 h |
|---|---:|---:|---:|---:|
| [CWDV](https://www.data-cwdv.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesList&datasource=0&format=json&stationparameter_name=TW&returnfields=station_name,station_no,station_id,station_latitude,station_longitude,stationparameter_name,ts_name,ts_id,ts_unitname,coverage) | 25 | 17 | 17 | 17 |
| Quinte [TW](https://waterdata.quinteconservation.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesList&datasource=0&format=json&stationparameter_name=TW*&returnfields=station_name,station_no,station_id,station_latitude,station_longitude,stationparameter_name,ts_name,ts_id,ts_unitname,coverage) and [Temperature, Water](https://waterdata.quinteconservation.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesList&datasource=0&format=json&stationparameter_name=Temperature*Water&returnfields=station_name,station_no,station_id,station_latitude,station_longitude,stationparameter_name,ts_name,ts_id,ts_unitname,coverage) | 33 | 16 | 15 | 10 |
| [Lake Simcoe](https://data.lsrca.on.ca/wiski/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesList&datasource=0&format=json&stationparameter_name=TW&returnfields=station_name,station_no,station_id,station_latitude,station_longitude,stationparameter_name,ts_name,ts_id,ts_unitname,coverage) | 5 | 2 | 0 | 0 |
| **Distinct WaterWays IDs** | **63** | **35** | **32** | **27** |

The [Wateroffice parameter 5 CSV](https://wateroffice.ec.gc.ca/services/real_time_data/csv/inline?stations%5B%5D=02GD021&stations%5B%5D=02HL001&stations%5B%5D=01BQ001&parameters%5B%5D=5&start_date=2026-12-17+05%3A28%3A00&end_date=2026-12-18+05%3A28%3A00) returned no temperature rows for these 32 IDs in the same window. The linked comparison includes two Ontario examples and positive control `01BQ001`. Several CWDV series carry `EC` labels, so check other federal sources for overlap. Four more exact IDs reported unusable temperatures throughout the window — `02FC021` returned 99999 and `02GA047`, `02GE008`, `02HK016` were below −30 °C.

### Tested station and series IDs

Each pair is `WaterWays ID = ts_id` on the named host. [CWDV readings](https://www.data-cwdv.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesValues&datasource=0&format=json&ts_id=370616042,293131042&from=2026-12-17T05:28:00Z&to=2026-12-18T05:28:00Z) include Thames at Innerkip, 4.02 °C at 05:00 UTC. [Quinte readings](https://waterdata.quinteconservation.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesValues&datasource=0&format=json&ts_id=301042,36837042&from=2026-12-17T05:28:00Z&to=2026-12-18T05:28:00Z) include Moira near Foxboro, 3.64 °C at 04:00 UTC. Times below use the same snapshot.

```text
CWDV within 3 h
02AB023=370570042  02AB024=370460042  02AC001=257327042  02AD012=370472042
02FC016=370544042  02FE017=370398042  02GA034=370320042  02GB008=370694042
02GC014=370704042  02GC021=370654042  02GD004=370446042  02GD005=370496042
02GD019=370636042  02GD021=370616042  02GD026=370184042  02GD027=370532042
02GE005=370282042

Quinte within 3 h
02HE002=322042    02HE004=345042    02HK017=2896042   02HL001=301042
02HM010=330042    02LA006=18856042  02LA007=18857042  02LB006=52098042
02LB013=53676042  02LB020=35325042

Quinte 12–14 h old
02HD003=82553042  02HD012=82557042  02HD019=83154042  02HD021=83140042
02HD022=83145042
```

**Additional candidates outside the counts.** Quinte’s `FLOW_WSC_02HM006` (51494042) and `FLOW_WSC_02HM009` (51403042) embed matching IDs within 20 m. CWDV’s `NP-TW007` (293131042) at Twelve Mile Creek, Power Glen is 56 m from `02HA031` and read 3.10 °C. `UT-0015-01` (370713042) at Byron is 15 m from `02GE002`. Check reach and sensor placement before accepting aliases. Fanshawe Reservoir is only 119 m from a below-dam gauge.

## Live turbidity and regional checks

- **Wasi River near Astorville, `02DD024`.** [North Bay–Mattawa confirms the instrument](https://nbmca.ca/media/04opmx3r/nbmca-watershed-strategy_2024-12-16_final.pdf#page=81). Quinte [series 36837042](https://waterdata.quinteconservation.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesValues&datasource=0&format=json&ts_id=301042,36837042&from=2026-12-17T05:28:00Z&to=2026-12-18T05:28:00Z) reported 3 NTU at 05:00 UTC. Its [parameter directory](https://waterdata.quinteconservation.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getParameterList&datasource=0&format=json) flags `Turbidity-Nonstd`. The [90-day series](https://waterdata.quinteconservation.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesValues&datasource=0&format=json&ts_id=36837042&from=2026-09-19T05:00:00Z&to=2026-12-18T05:00:00Z) contained 2,161 hourly readings, all integers from 0 to 4. Keep the source qualifier and verify the scale before comparisons.
- **Niagara and Ausable Bayfield.** [CWDV turbidity](https://www.data-cwdv.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesList&datasource=0&format=json&stationparameter_name=Turbidity*&returnfields=station_name,station_no,station_id,station_latitude,station_longitude,stationparameter_name,ts_name,ts_id,ts_unitname,coverage) had two recent sites, neither an exact match. [Thirty days of readings](https://www.data-cwdv.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesValues&datasource=0&format=json&ts_id=290303042,330554042,293145042,293143042&from=2026-11-18T05:28:00Z&to=2026-12-18T05:28:00Z) showed only 99999 at Gully Creek (290303042). Welland River at E.C. Brown (330554042) fell from 88.96 FNU on Dec 3 to sustained zero alongside both temperature probes. Suppress this flatline. Four other Niagara temperature sites varied during the day, including Power Glen. The [NPCA map](https://www.arcgis.com/sharing/rest/content/items/418674ce2a77425c8f9ec603e933f356/data?f=json) describes equipment, not freshness.
- **Lake Simcoe.** Six [near-real-time series](https://data.lsrca.on.ca/wiski/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesValues&datasource=0&format=json&ts_id=7664042&from=2026-12-17T05:28:00Z&to=2026-12-18T05:28:00Z) returned temperatures, all at least 7.7 km from the nearest WaterWays gauge. Exact IDs `02EC008/009/010/018/020` were stale. Holland Landing and Hawkestone had July data. No turbidity in the [public parameter list](https://data.lsrca.on.ca/wiski/KiWIS/KiWIS?service=kisters&type=queryServices&request=getParameterList&datasource=0&format=json). [LSRCA’s open licence](https://lsrca.on.ca/index.php/home/open-data/) permits commercial use of covered data with attribution and a licence link where possible.
- **TRCA and Long Point.** [TRCA’s flood API](https://api.trcagauging.ca/api/web/gauges) returned 51 sensors, all level, precipitation or discharge. [Long Point’s Big Otter Creek graph](https://www.lprca.on.ca/flood-forecasting-warning/flood-forecasting-data-resources/) says near real time, but [series 266308042](https://www.data-cwdv.ca/KiWIS/KiWIS?service=kisters&type=queryServices&request=getTimeseriesList&datasource=0&format=json&ts_id=266308042&returnfields=station_name,station_no,station_latitude,station_longitude,stationparameter_name,ts_name,ts_id,ts_unitname,coverage) at `02GC017` ended June 25, 2025.

## Historical data

**[Ontario PWQMN](https://data.ontario.ca/dataset/provincial-stream-water-quality-monitoring-network)** offers the broadest measured overlap. The [2025 file](https://files.ontario.ca/moe_mapping/downloads/2Water/PWQMN/PWQMN_2025.csv) had 3,666 field temperatures from 444 sites and 3,565 field turbidity readings from 442 sites, with a median eight readings per site for each. Join `Collection Site` after stripping the apostrophe to [STATION](https://files.ontario.ca/moe_mapping/downloads/2Water/PWQMN/PWQMN-Stations.csv) as text, preserving leading zeros. Assigning each geocoded sampling site to its nearest WaterWays gauge yielded **102 distinct gauges within 250 m for each variable**, 90 within 100 m. For field turbidity, 86 of the 102 also matched the watercourse name ignoring case. Review the rest individually — Silver Creek lies 9 m from a Credit River West Branch gauge.

Big Otter Creek site `16010900702`, 10 m from `02GC017`, reported 4.4 °C and 1.8 FNU on Nov 12, 2025. Keep the 114 separate laboratory `Sample Turbidity` results in NTU distinct from field FNU. Screen negative turbidity and retain method and qualifier fields. [March 2021–2024](https://files.ontario.ca/moe_mapping/downloads/2Water/PWQMN/PWQMN_March22_2021-2024.csv) adds 13,955 numeric temperatures and 13,321 field turbidity results. [Ontario’s licence](https://www.ontario.ca/page/open-government-licence-ontario) allows commercial reuse with attribution.

**[TRCA monthly samples](https://trca.ca/conservation/aquatic-ecosystems/surface-water-quality/)** cover 2015–2023 in the [ArcGIS service](https://services1.arcgis.com/d0ZCwU7eGKVeNiEE/arcgis/rest/services/TRCA_WaterQuality_Monitoring/FeatureServer). Join layer 0 to table 1 on `StationID`. The table had 58 station IDs, 4,828 temperature results and 7,797 results across three turbidity labels. The layer mapped 43 IDs, four within 250 m of `02HC031`, `02HC023`, `02HC025` and `02HC027`. [Example](https://services1.arcgis.com/d0ZCwU7eGKVeNiEE/arcgis/rest/services/TRCA_WaterQuality_Monitoring/FeatureServer/1/query?where=StationID%3D%276008310302%27%20AND%20ParameterDefinitionName%3D%27Temperature%2C%20Water%27&outFields=Year,Month,Day,FinalValue,FinalUnits&orderByFields=Year%20DESC,Month%20DESC,Day%20DESC&resultRecordCount=1&f=json) — station 6008310302 had 1.123 °C on Dec 13, 2023. Check for PWQMN duplicates. [TRCA’s licence](https://trca.ca/about/open-data-licence/) permits commercial use with its required credit.

## Integration and reuse

The inventory links use anonymous KiWIS `getTimeseriesList`. Query `getTimeseriesValues` on the same host with comma-separated `ts_id` values and `period=P2D` or explicit `from` and `to`. Read each JSON object’s `data` pairs, normalize offsets to UTC and key by host plus series ID. Exclude groundwater, daily aggregates and duplicates. Check observation age and flag flatlines even when timestamps advance.

[Saugeen describes hourly open access](https://www.saugeenconservation.ca/data). [Quinte warns that raw data are unchecked](https://www.quinteconservation.ca/watershed-management/flooding-and-low-water-information/). Verify rights by contributing authority before republishing either shared feed. Preserve attribution, provisional status, observation time and original units.
