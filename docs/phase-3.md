# Phase 3 · Water temperature and fish migration

**Feasibility review, December 17, 2026 · WaterWays web/server 164f658 and iOS 8eeab7e**

Start with measured water temperature on the Water tab. Give anglers a way to open the existing counters’ migration charts. Pilot historical Atlantic salmon runs with a separately licensed dataset. Hold salmon and steelhead alerts until a source can identify species in time to act.

## 1. Phase 3A · Measured water temperature

All six clarity monitors also report water temperature. Whitemans Creek adds a seventh gauge with temperature alone. Five had current measurements when checked at 7:51 p.m. EST on December 17. Each reading describes conditions at the named monitor.

| WaterWays gauge | GRCA monitor | Distance | Hourly water temperature series | Fresh at check |
|---|---|---:|---:|---|
| 02GA015 · Speed below Guelph | Hanlon | <0.1 km | 16437042 | Yes |
| 02GA048 · Grand near Doon | Blair | 4.2 km | 16159042 | Yes |
| 02GB001 · Grand at Brantford | Brant | 4.6 km | 16393042 | Yes |
| 02GA034 · Grand at West Montrose | Bridgeport | 11.3 km | 16155042 | Yes |
| 02GB008 · Whitemans Creek near Mount Vernon | Mount Vernon | <0.1 km | 24412042 | Yes |
| 02GA016 · Grand below Shand Dam | Below Shand | <0.1 km | 16162042 | No |
| 02GA003 · Grand at Galt | Glen Morris | 8.8 km | 16415042 | No |

The mapping combines [WaterWays’ Ontario catalogue](https://backend.water-ways.ca/details/rivers/on), [GRCA coordinates](https://waterdata.grandriver.ca/KiWIS/KiWIS?service=kisters&type=queryServices&datasource=0&format=json&request=getStationList&returnfields=station_name,station_no,station_latitude,station_longitude), the [GRCA series catalogue](https://waterdata.grandriver.ca/KiWIS/KiWIS?service=kisters&type=queryServices&datasource=0&format=json&request=getTimeseriesList&parametertype_name=TW&returnfields=station_name,station_no,ts_name,ts_id,ts_unitname,parametertype_name,ts_path) and a [two-day query of the seven series](https://waterdata.grandriver.ca/KiWIS/KiWIS?service=kisters&type=queryServices&datasource=0&format=json&request=getTimeseriesValues&ts_id=16162042,16155042,16159042,16415042,16393042,16437042,24412042&period=P2D&returnfields=Timestamp,Value,Quality+Code&timezone=UTC). Relative queries change over time. GRCA [publishes hourly](https://www.grandriver.ca/our-watershed/water/water-quality-data/) and marks its [temperature readings provisional](https://www.grandriver.ca/our-watershed/river-data/water-quality-data/water-temperature/).

### Implementation on `feature/fish-cams`

- The [monitor registry](../Server/utilities/grcaMonitors.js) separates water temperature (`TW`) from turbidity (`WT`). Bridgeport reports them at different intervals. [Station and river responses](../Server/controllers/detailsController.js) advertise each sensor independently. The [two endpoints](../Server/README.md#water-temperature-and-clarity) share request logic but cache by series. Temperature adds no MongoDB writes.
- The six existing monitors use telemetry code 106. At Mount Vernon, [a week of hourly and five-minute readings](https://waterdata.grandriver.ca/KiWIS/KiWIS?service=kisters&type=queryServices&datasource=0&format=json&request=getTimeseriesValues&ts_id=24412042,29863042&from=2026-12-11&to=2026-12-18&returnfields=Timestamp,Value,Quality+Code,Quality+Code+Description&timezone=UTC) confirmed both WSC SODA (90) and WSC GOES (95) in the water temperature series. Only Mount Vernon accepts those codes. [Freezing and slightly negative temperatures](https://waterdata.grandriver.ca/KiWIS/KiWIS?service=kisters&type=queryServices&datasource=0&format=json&request=getTimeseriesValues&ts_id=16393042&from=2026-03-08&to=2026-03-09&returnfields=Timestamp,Value,Quality+Code&timezone=UTC) are valid.
- The [web](../WaterWays/src/components/station/WaterMonitors.jsx) and native Water tabs use the app’s temperature preference. A change in °F scales by 1.8. The daily comparison requires measurements at both endpoints and the trend line requires all 25 samples. The cards show the observation time and monitor distance and suppress readings older than three hours.
- [GRCA monitoring service](https://data.grandriver.ca/webservices-monitoring.html) data is provisional. Contains Information made available under [Grand River Conservation Authority’s Open Data Licence v2.0](https://data.grandriver.ca/docs/GRCA%20Open%20Data%20Licence%20v2.pdf).

**Next candidate.** [Credit Valley Conservation](https://cvc.ca/water-quality-table/) could expand coverage once a timestamped feed and its reuse terms are confirmed.

## 2. Distinguish movement, species counts and estimates

### Ontario and the existing camera network

Four sites in the [camera catalogue](../Server/utilities/fishCameras.js) already open RiverWatcher migration charts. Surface **View migration chart** on those same links at [Corbett’s Dam](https://www.riverwatcherdaily.is/?I=133), [Streetsville](https://www.riverwatcherdaily.is/?I=143), [Okanagan Lake Dam](https://www.riverwatcherdaily.is/?I=197) and [Big Falls](https://www.riverwatcherdaily.is/?I=198). The daily charts show upstream and downstream detections. Expose one action per site so an angler sees that the link includes counts as well as clips. The [directory](https://www.riverwatcherdaily.is/Rivers) also shows net movement. Repeated passes and groups can affect the totals. The last fish detected does not establish when the monitor was last online.

Ontario’s [Ganaraska assessment](https://www.glfc.org/loc_mgmt_unit/LOA%2024.01.pdf#page=43) describes species review after seasonal equipment removal. Its [Credit River assessment](https://www.glfc.org/loc_mgmt_unit/LOA%2024.01.pdf#page=50) reports 11,468 upstream detections at Streetsville in 2023 and 8,781 mature salmon and trout moving upstream after review. These measure different things. [Thornbury](https://www.biotactic.com/bravo-node-10/) publishes a provisional salmonid table with corrections pending. [Biotactic describes CSV delivery for clients](https://www.biotactic.com/BRAIN-Spec-Sheet-2023_v2.pdf).

The review found no documented public feed with explicit reuse terms for timely, reviewed species counts at these counters. Keep directing visitors to the providers. Before importing, confirm the operator’s export format, allowed reuse, species and direction definitions, counter uptime, time zone, review lag and correction schedule.

### A reproducible pilot for Atlantic salmon run history

[Fisheries and Oceans Canada (DFO)](https://open.canada.ca/data/en/dataset/90bf9b99-1ae8-413f-acbe-8254c5e9b77b) lists an [annual release under the Open Government Licence – Canada](https://open.canada.ca/data/api/3/action/package_show?id=90bf9b99-1ae8-413f-acbe-8254c5e9b77b). The [adult archive](https://api-proxy.edh-cde.dfo-mpo.gc.ca/catalogue/records/90bf9b99-1ae8-413f-acbe-8254c5e9b77b/attachments/AdultCounts.7z) contained 2000–2025 files. The 2025 file contained 1,306 distinct site-days across 16 facilities. DFO groups one species into size classes. The [2026 seasonal bulletin](https://www.nfl.dfo-mpo.gc.ca/index.php/en/atlantic-salmon-fishway-counts) reports totals through stated dates. It cannot fill in individual days.

Join [DFO river codes](https://api-proxy.edh-cde.dfo-mpo.gc.ca/catalogue/records/90bf9b99-1ae8-413f-acbe-8254c5e9b77b/attachments/RiverCodes.csv) to the [Newfoundland and Labrador gauge catalogue](https://backend.water-ways.ca/details/rivers/nl) by reviewed river and facility identity. Distances below are great-circle estimates. Use the first site to test the import and the second to test that the app distinguishes a counter from a camera.

| Counter | DFO code | Gauge | Distance | Daily rows in 2025 |
|---|---|---|---:|---:|
| Torrent River fishway | 4704800 | 02YC001 · Bristol’s Pool | 0.13 km | 79 |
| Terra Nova lower fishway | 1110221 | 02YS005 · Glovertown | 8.35 km | 126 |

The Terra Nova lower fishway is about 9.7 km from the [Big Falls camera](https://www.asf.ca/wild-salmon-watersheds-june-17-2026/) at the [mapped RiverWatcher site](../Server/utilities/fishCameras.js). Never put the lower fishway’s total on that camera. The closest gauge to the lower fishway by distance alone is on a different watercourse.

- Show **Atlantic salmon · 2025 run history**, the facility, date range and monitoring gaps. Keep large, grilse and unsized counts separate. Preserve reported zeroes with an operations caveat because DFO says closures can also produce zeroes. Never treat absent rows as zeroes. Quarantine negative counts, including the −1 grilse entry for 707791 on October 31, 2025.
- For an annual release, generate a small versioned file offline with source, retrieval date and licence attribution. Keep a single record per facility and observation date, with separate size fields. Replace revised records. There is no need to retain videos, individual detections or a second set of hydrometric records. [Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada/).
- Elsewhere, [DFO’s Maritime reports](https://inter-j02.dfo-mpo.gc.ca/asir/report/count) are cumulative and include partial trapnet counts. The [Pacific Salmon Commission’s Mission series](https://www.psc.org/publications/fraser-panel-in-season-information/fish-passage-past-the-psc-hydroacoustic-counting-station-near-mission-bc/) has daily in-season passage estimates. The 2026 workbook distinguishes hydroacoustic, catch-derived, modelled and interpolated figures. Label these as estimates and confirm redistribution under the [PSC terms](https://www.psc.org/terms-conditions/) before importing.

## 3. Gate alerts on data quality

Start with an in-app **New count published** notice once a source provides reliably dated updates. Store the observation window, publication time, review status and last successful fetch separately. Suppress notifications on initial import, stale data, outages, partial days, annual backfills and revisions to previously seen periods.

A notice such as “Torrent River fishway published a new count through August 12” describes an update without implying that the fish are moving now. Do not generate it by subtracting two cumulative bulletins.

For an opt-in **Migration increasing** alert, require a feed with timely reviewed upstream counts for a named species. Replay a completed season and run silently during a live season before enabling delivery. Compare complete local days against a recent baseline at the same counter, with a minimum count to avoid a one-to-two-fish spike. Tune thresholds per site and species. Skip decisions after missing days or unknown operating status. No verified feed in this review supports a live steelhead alert.

Use a separate job in the existing [scheduler](../Server/utilities/scheduler.js) at the source’s publication cadence. Fetch once per source, then evaluate subscribers. Persist only preferences, delivery endpoints, a short run of daily summaries for the baseline and a deduplication key per subscription, counter, species, rule and local day. Test duplicate jobs, late corrections, DST changes, unsubscribe and account deletion.

Native push requires [APNs registration](https://developer.apple.com/documentation/usernotifications/registering-your-app-with-apns) and [notification permission](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications). Web delivery uses [Web Push subscriptions](https://developer.mozilla.org/en-US/docs/Web/API/Push_API). On iPhone and iPad the [Home Screen web app](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) can request permission after a user action. WaterWays already handles station links in iOS. Reuse that destination when someone opens a notification. Ask for permission only when the user selects an alert.
