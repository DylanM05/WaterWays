import MapKit
import SwiftUI

/// MapKit clusters dense groups of gauges. No location permission is needed to browse.
struct StationBrowserMap: View {
    let stations: [RiverStation]
    @State private var selection: [RiverStation] = []
    @State private var fitRequest = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let pins = stations.compactMap(StationPin.init)
        if pins.isEmpty {
            ContentUnavailableView(
                stations.isEmpty ? "No matching stations" : "Locations unavailable",
                systemImage: "map",
                description: Text(stations.isEmpty ? "Try a different search." : "Switch to the list to browse these stations.")
            )
        } else {
            ClusteredStationMap(pins: pins, fitRequest: fitRequest, animated: !reduceMotion, selection: $selection)
                .overlay(alignment: .topLeading) {
                    Button {
                        selection = []
                        fitRequest += 1
                    } label: {
                        Image(systemName: "scope")
                            .font(.title3.bold())
                            .foregroundStyle(Theme.accent)
                            .frame(width: 46, height: 46)
                            .background(.regularMaterial, in: Circle())
                    }
                    .accessibilityLabel("Show all stations on the map")
                    .padding(16)
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if selection.isEmpty {
                        let count = pins.count == stations.count ? stationCount(pins.count) : "\(pins.count) of \(stationCount(stations.count))"
                        Label("\(count) mapped", systemImage: "mappin.and.ellipse")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Theme.ink)
                            .frame(maxWidth: .infinity)
                            .padding(12)
                            .background(.regularMaterial)
                    } else {
                        selectedStations
                    }
                }
                .onChange(of: stations) { selection = [] }
        }
    }

    private var selectedStations: some View {
        HStack(alignment: .top, spacing: 4) {
            if selection.count == 1, let station = selection.first {
                link(to: station)
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(selection) { station in
                            link(to: station)
                            Divider()
                        }
                    }
                }
                .frame(height: 172)
            }
            Button { selection = [] } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.title2)
                    .foregroundStyle(Theme.ink2)
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Clear selection")
        }
        .padding(.leading, 16)
        .padding(.trailing, 6)
        .padding(.vertical, 8)
        .background(Theme.surface)
    }

    private func link(to station: RiverStation) -> some View {
        NavigationLink {
            StationDetailView(station: station)
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(station.displayName).font(.headline).foregroundStyle(Theme.ink)
                    Text(station.stationID).font(.subheadline).foregroundStyle(Theme.ink2)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(.subheadline.bold()).foregroundStyle(Theme.accent)
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private final class StationPin: NSObject, MKAnnotation {
    let station: RiverStation
    let coordinate: CLLocationCoordinate2D
    var title: String? { station.displayName }

    init?(_ station: RiverStation) {
        guard let latitude = station.latitude.flatMap(Double.init),
              let longitude = station.longitude.flatMap(Double.init) else { return nil }
        let point = CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
        guard CLLocationCoordinate2DIsValid(point), latitude != 0 || longitude != 0 else { return nil }
        coordinate = point
        self.station = station
    }
}

private struct ClusteredStationMap: UIViewRepresentable {
    let pins: [StationPin]
    let fitRequest: Int
    let animated: Bool
    @Binding var selection: [RiverStation]

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> MKMapView {
        let map = MKMapView(frame: CGRect(x: 0, y: 0, width: 360, height: 480))
        map.delegate = context.coordinator
        map.isPitchEnabled = false
        map.pointOfInterestFilter = .excludingAll
        map.register(MKMarkerAnnotationView.self, forAnnotationViewWithReuseIdentifier: "gauge")
        map.register(MKMarkerAnnotationView.self, forAnnotationViewWithReuseIdentifier: "cluster")
        return map
    }

    func updateUIView(_ map: MKMapView, context: Context) {
        let coordinator = context.coordinator
        let reset = fitRequest != coordinator.parent.fitRequest
        coordinator.parent = self
        let stations = pins.map(\.station)
        if coordinator.shown != stations {
            coordinator.shown = stations
            map.removeAnnotations(map.annotations)
            map.addAnnotations(pins)
            coordinator.fit(pins, on: map, animated: false)
        } else if reset {
            coordinator.fit(pins, on: map, animated: animated)
        }
        if selection.isEmpty {
            for item in map.selectedAnnotations { map.deselectAnnotation(item, animated: false) }
        }
    }

    final class Coordinator: NSObject, MKMapViewDelegate {
        var parent: ClusteredStationMap
        var shown: [RiverStation] = []

        init(_ parent: ClusteredStationMap) { self.parent = parent }

        func mapView(_ mapView: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
            let cluster = annotation as? MKClusterAnnotation
            guard cluster != nil || annotation is StationPin else { return nil }
            let key = cluster == nil ? "gauge" : "cluster"
            let marker = mapView.dequeueReusableAnnotationView(withIdentifier: key, for: annotation) as! MKMarkerAnnotationView
            marker.clusteringIdentifier = cluster == nil ? "waterStations" : nil
            marker.markerTintColor = cluster == nil ? UIColor(red: 0, green: 0.43, blue: 0.46, alpha: 1) : UIColor(Theme.petrol)
            marker.glyphTintColor = .white
            marker.titleVisibility = .hidden
            marker.subtitleVisibility = .hidden
            if let cluster {
                marker.glyphText = String(cluster.memberAnnotations.count)
                marker.accessibilityLabel = stationCount(cluster.memberAnnotations.count)
            } else if let pin = annotation as? StationPin {
                marker.glyphImage = UIImage(systemName: "water.waves")
                marker.accessibilityLabel = pin.station.displayName
            }
            return marker
        }

        func mapView(_ mapView: MKMapView, didSelect view: MKAnnotationView) {
            if let pin = view.annotation as? StationPin {
                parent.selection = [pin.station]
            } else if let cluster = view.annotation as? MKClusterAnnotation {
                let members = cluster.memberAnnotations.compactMap { $0 as? StationPin }
                let bounds = bounds(of: members)
                // Gauges can share coordinates. A list keeps each one reachable at maximum zoom.
                if max(bounds.width, bounds.height) < 2_000 {
                    parent.selection = members.map(\.station).sorted { $0.stationName < $1.stationName }
                } else {
                    parent.selection = []
                    mapView.deselectAnnotation(cluster, animated: false)
                    fit(members, on: mapView, animated: parent.animated)
                }
            }
        }

        private func bounds(of pins: [StationPin]) -> MKMapRect {
            pins.reduce(MKMapRect.null) { rect, pin in
                rect.union(MKMapRect(origin: MKMapPoint(pin.coordinate), size: MKMapSize(width: 1, height: 1)))
            }
        }

        func fit(_ pins: [StationPin], on map: MKMapView, animated: Bool) {
            guard !pins.isEmpty else { return }
            let rect = bounds(of: pins)
            let padded = rect.insetBy(dx: -max(0, (2_000 - rect.width) / 2), dy: -max(0, (2_000 - rect.height) / 2))
            map.setVisibleMapRect(padded, edgePadding: UIEdgeInsets(top: 72, left: 32, bottom: 44, right: 32), animated: animated)
        }
    }
}
