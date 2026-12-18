# Quebec and Atlantic sources for water temperature and turbidity

**Source inventory, 18 December 2026.** These notes document the initial discovery pass. The [nationwide comparison](water-coverage.md) applies the app’s stricter three-hour cutoff and removes duplicates. For Newfoundland and Labrador that leaves 65 recent temperatures and six turbidity readings. The 48-hour and unfiltered July figures below are for source discovery only.

The WaterWays (WW) lists for [Quebec](https://backend.water-ways.ca/details/rivers/qc), [New Brunswick](https://backend.water-ways.ca/details/rivers/nb), [Newfoundland and Labrador](https://backend.water-ways.ca/details/rivers/nl), [Nova Scotia](https://backend.water-ways.ca/details/rivers/ns) and [Prince Edward Island](https://backend.water-ways.ca/details/rivers/pe) contain 219 gauges in all.

## Summary

| Source | Province | Temp | Turbidity | Fresh? | WW stations matched | Reuse |
|---|---|---|---|---|---|---|
| NL provincial ADRS near-real-time pages | NL | 71 surface stations live | 10 live (39 have the column) | 5 min readings, published about every 2 h | 66 live temp, 6 live turbidity, 89 had July 2026 temp | NL site copyright notice grants public use, with indemnity (see below) |
| ECCC Wateroffice parameter 5 | NB, NS, QC | 5 WW stations (same five in July and December) | no | live | 01BE001, 01BQ001, 01FB001, 02OA033, 02OJ007 (02OA003 is all 99999) | see national review |
| USGS NWIS (border rivers) | ME/VT/NY near NB and QC | yes | Penobscot only (FNU, empty now) | live | proxies only, by distance | US public domain |
| CHS IWLS tide gauges (`wt1`/`wt2`/`wt3`) | QC | 15 gauges (11 St. Lawrence, 2 Saguenay, 2 marine) | no | 1 min, live | proxies only, 11 to 15 km from 02OA016 and 02OB011 | **Non-commercial licence. Do not use** |
| NS Environment continuous network (Socrata `bkfi-mjgw`) | NS | yes, to 2026-04 | yes, but last non-null 2020 to 2022 | historical | 5 likely matches by river name (01FB001, 01EF001, 01ED013, 01DL001, 01EO001), not by ID | NS Open Government Licence |
| NS Fisheries inland dataset (`qaf8-y5x2`) | NS | yes, with dissolved oxygen | no | seasonal deployments, newest 2024-10 | river names overlap (LaHave, Mersey, Roseway, Tusket, Middle River), distances unchecked | NS OGL |
| RivTemp (INRS) via DataStream | QC, NB, NS, NL | daily means | no | three real-time sites per the operator, 18 of 19 DOIs last updated 2024-11-20 | not matched (site blocked) | ODC-By on the one RivTemp DOI I checked. The DataStream API needs a key, so I didn't test it |
| Parks Canada PEI NP freshwater temp | PE | hourly | no | historical, 2007 to Oct 2025 | none (all are park creeks) | OGL-Canada |
| MELCCFP IQBP / BQMA (Données Québec) | QC | no | no | annual summaries | none | CC-BY 4.0, but no temp or turbidity columns |

## Near-real-time ADRS observations in Newfoundland and Labrador

This is the provincial Water Resources Management Division's "Near-Real Time Data" system. Each station has a page, and each page links CSV and XML files.

- Station page: `https://www.mae.gov.nl.ca/wrmd/ADRS/v6/Template_Station.asp?station=02YQ001`
- Data files: `https://www.mae.gov.nl.ca/wrmd/ADRS/v6/Data/{STAT_NUM}_Line.csv` (last 7 days), `{STAT_NUM}_Daily.csv` (35 days) and `{STAT_NUM}_Monthly.csv` (12 months of avg/min/max). XML versions sit at the same paths.
- Station list with the WSC join key: ArcGIS layer `https://maps.gov.nl.ca/gsdw/rest/services/water/WRPortalMapService/FeatureServer/25/query?where=1=1&outFields=*&f=json` ("ADRS Stations", 158 features). Fields are `STAT_NUM`, `STAT_NAME`, `LAT_DEC`, `LONG_DEC` and `WSC_NUM`. The map behind it is the NL Water Resources Portal, `https://maps.gov.nl.ca/water/`.
- **Join on `WSC_NUM`, not `STAT_NUM`.** Many provincial IDs differ from the WSC number. For example, `NF02YL0012` has `WSC_NUM` 02YL003 (Humber River at Humber Village Bridge). Layer 26 ("Hydrometric Stations") links 125 WSC stations to these pages.

**File format.** Line 1 is a "PROVISIONAL, not QC'd" notice. Line 2 is the header, line 3 holds the units, and data starts on line 4. The following extract shows the [Humber station format](https://www.mae.gov.nl.ca/wrmd/ADRS/v6/Data/NF02YL0012_Line.csv).

```
STAT_NUM,WSC_NUM,NST_DATI,WATER_TEMP,PH,SPEC_CONDUCT,DO,PER_SATUR,TURBIDITY,TDS,STAGE,FLOW,BATT_VOLTAGE
,,,(C),(pH Units),(µS/cm),(mg/L ),(%),(NTU ),(g/L),(m),(m3/s),(V)
NF02YL0012,02YL003,12/18/2026 12:30:21 AM,5.1600,6.8400,43.0800,12.2700,96.5000,0.5100,0.0300,2.4460,296.0980,12.5700
```

- Columns vary by station, so parse by header name. Across the 157 files the counts were: `WATER_TEMP` 133, `TURBIDITY` 39, `PH`/`SPEC_CONDUCT`/`TDS` 59, `DO` 39 and `WATER_TEMP_SCND` 3.
- Units are °C and NTU (stated in row 3). The file is latin-1 encoded, because of the `µ`.
- **Time zone.** The timestamps are `M/D/YYYY h:mm:ss AM/PM` local time with no offset. At 05:13 UTC (01:43 NST) the newest row was 00:35 to 00:45, and the file's `Last-Modified` was 04:26 UTC. The column is named `NST_DATI`, and a 00:45 row in a file written at 04:26 UTC rules out Atlantic time, so this is Newfoundland Standard Time (UTC−3:30) with roughly a 1 hour lag. Labrador stations (e.g. Wabush, 03OA014) show the same clock. I couldn't check daylight-time behaviour in December.
- Stage and flow rows come every 5 minutes. Water-quality columns are often hourly, with blanks in between. The page says "Line Data is updated every 2 hours. The Daily and Monthly Summaries are updated only at 8am."

**Counts (surface stations only, excluding about 20 groundwater and mine monitoring wells, prefix `NLGW` or "Well" in the name).** "Fresh" means the last non-empty value is under 48 h old and in range (−1 to 35 °C, 0 to 4000 NTU).

- Water temperature: 79 surface stations had any value in the last 7 days, and 71 were fresh and plausible. **66 of those match WW NL station IDs.** Examples include 02YQ001 Gander River 4.2 °C, 02ZE004 Conne River 1.7 °C, 03OE001 Churchill River 0.1 °C.
- Eight were stale or failed the range check, including 02ZA002 at 130.0, 03QC001 at −73.68 and 02ZL005 at 60.4. Greavett Brook (02YE001) shows a July 2026 mean of 38.1 °C and a max of 100. **Range-filter everything.** This feed is raw.
- Summer coverage: 126 stations have a July 2026 `WATER_TEMP_AVG`, and **89 of them match WW**. That count is before range filtering (02YE001 is one of the 89).
- Turbidity: 10 stations are live and in range today. Six match WW: 02ZM020 Leary's Brook, 02YL003 Humber at Humber Village Bridge, 02ZK006/02ZK007/02ZK008 Rattling Brook, and 02ZM008 Waterford River at Kilbride.
- 21 WW stations have turbidity in the monthly file. Most are Labrador mine-area sites whose sondes run June to October only. For example, NF03OA0019 (Wabush Lake at Dolomite Road, 03OA014) reports June to October 2026 and nothing else.
- The wider NL network also measures pH, conductivity, DO and TDS. Its stated purpose is real-time water quality monitoring (RTWQM), running since 2001.

**Reuse.** The current [provincial copyright notice](https://www.gov.nl.ca/disclaimer/) was unavailable during the check. The [2024 archived notice](http://web.archive.org/web/2024/https://www.gov.nl.ca/disclaimer/) grants public use with an indemnity condition. Commercial reuse of this feed remains unconfirmed. Obtain current terms from the Water Resources Management Division before publishing. Credit the province and label data provisional.

**Dead end.** The NL water network’s ECCC SWOB partner feed (`dd.weather.gc.ca/today/observations/swob-ml/partners/nl-water/`, listed on open.canada.ca as OGL) has 13 `nlencl*` climate stations and no water temperature.

## ECCC Wateroffice parameter 5 (water temperature)

`https://wateroffice.ec.gc.ca/services/real_time_data/csv/inline?stations[]=01BQ001&parameters[]=5&start_date=...&end_date=...` returns a CSV with UTC timestamps, for example `01BQ001,2026-12-18T05:00:00Z,5,0.22,,,Provisional/Provisoire,,`. History goes back at least to June 2025 (01BQ001 returned rows for 2025-06-01).

Queries for all 219 eastern station IDs from Nov 18 through Dec 18 and separately for July 15, 2026 returned the same five stations. Parentheses show July 15 values.

- NB: 01BE001 Upsalquitch River at Upsalquitch (20.8 °C), 01BQ001 Northwest Miramichi at Trout Brook (26.7 °C)
- NS: 01FB001 Northeast Margaree at Margaree Valley (18.3 °C)
- QC: 02OA033 Ottawa River at Sainte-Anne-de-Bellevue marina (24.9 °C), 02OJ007 Richelieu at Fryers Rapids (25.1 °C)
- 02OA003 (Mille Îles at Bois-des-Filion) returns parameter 5 but every value is 99999, a missing-value sentinel.

None of the NL stations publish temperature to Wateroffice, so the NL provincial feed adds 65 fresh stations in the three-hour comparison.

The Miramichi Salmon Association says ECCC temperature is public for the Northwest and Main Southwest Miramichi stations ([MSA river data](https://miramichisalmon.ca/river-data/)). 01BO001 (Southwest Miramichi at Blackville) returned nothing in either window, so that claim doesn't hold for Wateroffice today.

## Quebec

- **MELCCFP water quality (BQMA / IQBP).** Données Québec dataset `suivi-physicochimique-des-rivieres-et-du-fleuve`, CC-BY 4.0, CSV at `https://stqc380donopppdtce01.blob.core.windows.net/donnees-ouvertes/IQBP/DQ/IQBP_csv.zip`. It holds 12,979 station-period summary rows for 1,877 stations, ending 2025-10-20. Its 87 columns cover IQBP sub-indices (NH3, chl-a, coliforms, suspended solids, NOx, P). **There is no temperature or turbidity column.** Raw BQMA data appears to be available on request only.
- **CEHQ provincial hydrometry.** Search results suggest its charts show level and flow. Temperature availability remains unconfirmed. RivTemp lists CEHQ as a data provider, but a public feed for those records remains unverified.
- **Montreal RSMA/COURDO** (Données Québec, CC-BY 4.0) is periodic sampling around the island, published as annual CSVs. It isn't a feed.
- **CHS IWLS tide gauges** (`https://api-iwls.dfo-mpo.gc.ca/api/v1/stations/{id}/data?time-series-code=wt1`) have 1-minute water temperature at 15 QC gauges (11 on the St. Lawrence, Port-Alfred and Chicoutimi on the Saguenay, Cap-aux-Meules and Rivière-au-Renard on the coast), all UTC. Montréal Jetée #1 read 5.33 °C at 05:16 UTC. The nearest WW stations are 11 to 15 km away (Jetée #1 to 02OA016 LaSalle is 11.3 km; Sorel to 02OB011 Lanoraie is 12.4 km). **The [CHS licence](https://www.tides.gc.ca/en/licence-agreement) forbids "derivative products for commercial purposes", forbids redistribution and requires a navigation disclaimer.** Don't use it in a paid app.
- **USGS 04295000**, Richelieu River (Lake Champlain) at Rouses Point, reported 3.9 °C live. It is 22.7 km from 02OH001 Philipsburg, which is a weak proxy at best.
- [RivTemp](https://rivtemp.ca/en/stations/) lists 1,036 stations with temperature records, but only three with real-time monitoring. Two are in the Restigouche watershed and one in the Sainte-Marguerite watershed. Treat the much larger archive as a source of historical context.

## New Brunswick

- There's no provincial real-time river temperature or turbidity feed that I could find.
- The NB DELG Surface Water Monitoring Network has 55 river stations sampled several times a year, published on DataStream (DOI `10.25976/h483-jc56`, ODC-By, updated 2026-12-07). It's grab sampling, and the DataStream API needs a key.
- The temperature datasets on Open Data NB (`gnb.socrata.com`, e.g. `crzz-wbds`, `uyc5-8w94`) are coastal aquaculture monitoring, not rivers.
- Live options are ECCC parameter 5 (01BE001, 01BQ001) and USGS border gauges:
  - USGS 01018035, Meduxnekeag River near Houlton, read 1.4 °C. It is 7.0 km upstream of WW 01AJ003 Meduxnekeag near Belleville, on the same river and a good proxy.
  - USGS 01021050, St. Croix at Milltown, read 3.4 °C. The nearest WW station is 01AR006 Dennis Stream (5.1 km), which is a different stream, so it's a regional proxy only.
- USGS query used: `https://waterservices.usgs.gov/nwis/iv/?format=json&bBox=-74.5,44.5,-66.8,47.6&parameterCd=00010,63680&siteStatus=active&period=P2D`. Timestamps carry an offset, for example `-05:00`.
- The MREAC Miramichi real-time stations have been unfunded since 2022 ([MREAC](https://mreac.org/projects-2/real-time-monitoring/)).

## Nova Scotia

- **`bkfi-mjgw`** is the "Surface Water Quality Monitoring Network Continuous Water Quality Data" on data.novascotia.ca, under the NS Open Government Licence. It has 887,650 hourly rows with `date`, `time`, `temperature_c`, `ph`, `specific_conductance_s_cm`, `turbidity_ntus`, `dissolved_oxygen_mg_l` and `station_number`. The API is `https://data.novascotia.ca/resource/bkfi-mjgw.json`. Its six stations:
  - NS01FB0001: 2002 to 2026-04-29. Likely WW 01FB001 NE Margaree, matched by name on the [NSE page](https://novascotia.ca/nse/surface.water/automatedqualitymonitoringdata.asp) only.
  - NS01EF0002: 2008 to 2026-04-22. Likely 01EF001 LaHave.
  - NS01ED9111: to 2025-12-11. Likely Shelburne River, near WW 01ED013.
  - NS01DL0009: to 2024-10-03. Likely Kelley River, WW 01DL001.
  - NS01EH0050: to 2024-11-21. Probably Pockwock Lake.
  - NS01EO0001: 2007 to 2008 only. St. Marys.
- Turbidity stops well before temperature. Last non-null turbidity by station: NS01DL0009 2020-12-27, NS01EH0050 2021-10-28, NS01FB0001 2021-12-02, NS01ED9111 2021-12-07, NS01EF0002 2022-05-02.
- The data mixes verified and raw values. The latest non-null turbidity at NS01FB0001 is 2021-12-02, and that row reads 19.79 °C and 445 NTU in December. **Filter by parameter and sanity-check every value.**
- The time zone is not stated. The NSE page's own provisional files stop in June 2018.
- **`qaf8-y5x2`** is the NS Inland Water Quality Dataset (Fisheries and Aquaculture, NS OGL). It has temperature and DO from seasonal logger deployments on 16 water bodies: Mersey, LaHave, Musquodoboit, Margaree-adjacent Middle and North rivers, Tusket, Roseway and others. Timestamps are UTC (`timestamp_utc`), with QC flags. The newest data is 2024-10. It's useful history, not live.
- CMAR coastal county datasets are marine, so I left them out of scope.

## Prince Edward Island

- The only river temperature found is Parks Canada, "Water Temperature - Prince Edward Island" (open.canada.ca `5905a98f-…`, OGL-Canada). It has eight per-site CSVs (BHB, GRC, MKB, SCC, DAL, LP, LSW, RP) with hourly `Temp.C` from 2007 or 2011 to October 2025.
- Header: `Ecosystem,Watershed,Location,Year,Month,Day,Time,Temp.C`. The time zone is not stated.
- The sites are PEI National Park creeks and ponds, not the 9 WW (WSC) stations.
- None of the 9 WW PEI stations publish temperature to Wateroffice. The PEI groundwater network has temperature sensors in wells, not streams, so it's off-topic.

## Suggested use

1. Start a Newfoundland and Labrador pilot by validating reporting times and source permissions. Query each eligible file at most once per two-hour update and suppress stale or suspect values.
2. Check Wateroffice first at the five eastern gauges that report temperature. Treat sentinel values as missing.
3. Keep nearby USGS observations separate from measurements at the selected gauge. Exclude expired records and seasonal station counts from live totals.

## Not verified

- NL daylight-time handling.
- CEHQ water temperature holdings.
- PEI provincial catalogue (my Socrata catalogue query returned nothing usable).
- The GNB water quality data portal (its 2003 to 2016 report mentions automated monitoring).
- Parks Canada's Kouchibouguac and Terra Nova water quality datasets (seen in open.canada.ca search results, not opened).
- RivTemp terms for redistribution.
- Whether NL's permission covers commercial use explicitly.
- NS station-ID to WW mapping beyond names.
- NS and PEI time zones.
