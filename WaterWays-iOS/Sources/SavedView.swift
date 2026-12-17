import ClerkKit
import ClerkKitUI
import SwiftUI

enum SavedSegment: String {
    case rivers, stations
}

struct FavoritesView: View {
    @Environment(Clerk.self) private var clerk
    @EnvironmentObject private var appState: AppState
    @State private var isAuthPresented = false
    @State private var requestError: String?
    @State private var readings = LatestReadings(readings: [:], lastReported: [:])
    @State private var readingsFailed = false
    @State private var loaded = false
    @State private var openedRiver: SavedRiver?
    @State private var stationWeather: [String: SavedStationWeather] = [:]
    @State private var isEditing = false
    @AppStorage("nativeSavedSegment") private var selectedSegment: SavedSegment = .rivers

    private var savedStationIDs: Set<String> {
        Set((appState.favorites + appState.favoriteRivers.flatMap(\.stations)).map(\.stationID))
    }

    private var showsSegmentPicker: Bool {
        !appState.favoriteRivers.isEmpty && !appState.favorites.isEmpty
    }

    /// Falls back to whichever list has content when only one kind is saved.
    private var visibleSegment: SavedSegment {
        if showsSegmentPicker { return selectedSegment }
        return appState.favoriteRivers.isEmpty ? .stations : .rivers
    }

    private var hasSaved: Bool {
        clerk.user != nil && appState.isPremiumSubscriber && !(appState.favorites.isEmpty && appState.favoriteRivers.isEmpty)
    }

    var body: some View {
        Group {
            if clerk.user == nil {
                savedGuide(
                    title: "Follow your rivers",
                    detail: "Sign in to see your saved rivers and stations. With Premium, you can track daily changes and local weather here."
                ) {
                    Button("Sign in") { isAuthPresented = true }
                }
            } else if appState.isLoadingFavorites {
                ProgressView("Loading saved rivers and stations")
            } else if appState.accountSyncError != nil && appState.favorites.isEmpty && appState.favoriteRivers.isEmpty {
                ErrorState(message: "Couldn’t load your saved rivers and stations.") {
                    try? await appState.syncAccountData(clerk: clerk)
                }
            } else if !appState.hasCheckedSubscription {
                // The account sync started at launch hasn't reached the membership check yet.
                ProgressView("Loading saved rivers and stations")
            } else if !appState.isPremiumSubscriber {
                savedGuide(
                    title: "Save rivers with Premium",
                    detail: "Keep your stations together and check how water levels have changed in the past 24 hours."
                ) {
                    NavigationLink("View membership") { MembershipView() }
                }
            } else if appState.favorites.isEmpty && appState.favoriteRivers.isEmpty {
                savedGuide(
                    title: "Save your first river",
                    detail: "Open a river or station and tap the heart to see its latest readings here."
                ) {
                    Button("Explore rivers") { appState.selectedTab = .explore }
                }
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        if showsSegmentPicker {
                            SegmentedPills(
                                options: [(SavedSegment.rivers, "Rivers (\(appState.favoriteRivers.count))"), (SavedSegment.stations, "Stations (\(appState.favorites.count))")],
                                selection: $selectedSegment,
                                fill: true
                            )
                        }
                        if visibleSegment == .rivers {
                            ForEach(appState.favoriteRivers) { river in riverCard(river) }
                        } else {
                            ForEach(appState.favorites) { station in stationCard(station) }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 4)
                    .padding(.bottom, 24)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg)
        .navigationTitle("Saved")
        .toolbar {
            if hasSaved {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(isEditing ? "Done" : "Edit") {
                        withAnimation(.snappy) { isEditing.toggle() }
                    }
                    .fontWeight(isEditing ? .semibold : .regular)
                }
            }
        }
        .onChange(of: hasSaved) { if !hasSaved { isEditing = false } }
        .navigationDestination(item: $openedRiver) { river in
            RiverDetailView(name: river.name, province: river.province, stations: river.stations)
        }
        .task(id: savedStationIDs) { await loadLatestReadings() }
        .task(id: Set(appState.favorites.map(\.stationID))) { await loadStationWeather() }
        .refreshable {
            guard clerk.user != nil else { return }
            do {
                try await appState.syncAccountData(clerk: clerk)
                await loadLatestReadings()
                await loadStationWeather()
            } catch where !error.isCancellation {
                requestError = error.localizedDescription
            } catch {}
        }
        .sheet(isPresented: $isAuthPresented) { AuthView() }
        .alert("Saved", isPresented: Binding(
            get: { requestError != nil },
            set: { if !$0 { requestError = nil } }
        )) {
            Button("OK", role: .cancel) { requestError = nil }
        } message: {
            Text(requestError ?? "Please try again.")
        }
    }

    private func savedGuide<Action: View>(title: String, detail: String, @ViewBuilder action: () -> Action) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                RiverBend()
                    .aspectRatio(1.85, contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: 22))
                Text(title)
                    .font(.display(26, relativeTo: .title1))
                    .foregroundStyle(Theme.ink)
                    .padding(.top, 24)
                    .accessibilityAddTraits(.isHeader)
                Text(detail)
                    .foregroundStyle(Theme.ink2)
                    .lineSpacing(3)
                    .padding(.top, 8)
                action()
                    .buttonStyle(RiverActionStyle())
                    .padding(.top, 24)
                if !appState.isPremiumSubscriber {
                    Button("Explore rivers") { appState.selectedTab = .explore }
                        .font(.headline)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .padding(.top, 6)
                }
            }
            .frame(maxWidth: 540)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
    }

    private func stationCard(_ station: RiverStation) -> some View {
        HStack(spacing: 12) {
            if isEditing {
                removeButton(label: "Remove \(station.displayName)") { await remove(station) }
            }
            NavigationLink {
                StationDetailView(station: station)
            } label: {
                SavedStationCard(
                    station: station,
                    readings: readings,
                    loaded: loaded,
                    failed: readingsFailed,
                    weather: stationWeather[station.stationID]
                )
            }
            .buttonStyle(.plain)
            .contextMenu {
                Button(role: .destructive) {
                    Task { await remove(station) }
                } label: {
                    Label("Remove", systemImage: "heart.slash")
                }
            }
        }
    }

    private func riverCard(_ river: SavedRiver) -> some View {
        HStack(alignment: .top, spacing: 12) {
            if isEditing {
                removeButton(label: "Remove \(river.name.displayTitle)") { await remove(river) }
                    .padding(.top, 18)
            }
            VStack(spacing: 0) {
                Button {
                    openedRiver = river
                } label: {
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(river.name.displayTitle)
                                .font(.display(18))
                                .foregroundStyle(Theme.ink)
                                .multilineTextAlignment(.leading)
                            Text("\(Province.name(for: river.province)) · \(stationCount(river.stations.count))")
                                .font(.subheadline)
                                .foregroundStyle(Theme.ink2)
                        }
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Theme.ink3)
                    }
                    .padding(16)
                    .background(Theme.accentSoft.opacity(0.55))
                }
                .buttonStyle(CardRowButtonStyle())
                .disabled(appState.isUpdatingFavoriteRiver(name: river.name, province: river.province))
                .contextMenu {
                    Button(role: .destructive) {
                        Task { await remove(river) }
                    } label: {
                        Label("Remove river", systemImage: "heart.slash")
                    }
                }
                ForEach(river.stations) { station in
                    Rectangle().fill(Theme.line).frame(height: 1)
                    NavigationLink {
                        StationDetailView(station: station)
                    } label: {
                        StationRow(station: station, readings: readings, loaded: loaded, failed: readingsFailed)
                    }
                    .buttonStyle(CardRowButtonStyle())
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 18))
            .cardBackground()
        }
    }

    private func removeButton(label: String, action: @escaping () async -> Void) -> some View {
        Button {
            Task { await action() }
        } label: {
            Image(systemName: "minus.circle.fill")
                .font(.system(size: 22))
                .symbolRenderingMode(.palette)
                .foregroundStyle(.white, Theme.alertRed)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .transition(.move(edge: .leading).combined(with: .opacity))
    }

    @MainActor
    private func remove(_ station: RiverStation) async {
        do {
            _ = try await appState.toggleFavorite(station, clerk: clerk)
        } catch {
            requestError = error.localizedDescription
        }
    }

    @MainActor
    private func remove(_ river: SavedRiver) async {
        do {
            _ = try await appState.toggleFavoriteRiver(name: river.name, province: river.province, stations: river.stations, clerk: clerk)
        } catch {
            requestError = error.localizedDescription
        }
    }

    /// Weather for each saved station (not each station of a saved river), loaded in parallel; each card fills in
    /// as its station's weather arrives.
    @MainActor
    private func loadStationWeather() async {
        let stationIDs = appState.favorites.map(\.stationID)
        stationWeather = stationWeather.filter { stationIDs.contains($0.key) }
        await withTaskGroup(of: (String, SavedStationWeather).self) { group in
            for stationID in stationIDs {
                group.addTask {
                    async let weather = try? APIClient.currentWeather(stationID: stationID)
                    async let alerts = try? APIClient.weatherAlerts(stationID: stationID)
                    return (stationID, SavedStationWeather(weather: await weather, alerts: await alerts ?? []))
                }
            }
            for await (stationID, details) in group where !Task.isCancelled {
                stationWeather[stationID] = details
            }
        }
    }

    @MainActor
    private func loadLatestReadings() async {
        let stationIDs = savedStationIDs.sorted()
        guard !stationIDs.isEmpty else { return }
        let result: LatestReadings
        do {
            result = try await APIClient.latestWaterData(stationIDs: stationIDs)
            readingsFailed = false
        } catch {
            if error.isCancellation || Task.isCancelled { return }
            // Shown as a failure, not as "no recent readings", so it isn't mistaken for missing data.
            result = LatestReadings(readings: [:], lastReported: [:])
            readingsFailed = true
        }
        // The saved list changed while this was loading; the newer load fills the rows.
        guard !Task.isCancelled else { return }
        readings = result
        loaded = true
    }
}

struct SavedStationWeather {
    let weather: CurrentWeather?
    let alerts: [WeatherAlert]
}

/// A saved station: its name and how old the reading is, the reading and its change, the last day as a line,
/// the weather there now, and any alert.
struct SavedStationCard: View {
    let station: RiverStation
    let readings: LatestReadings
    let loaded: Bool
    let failed: Bool
    let weather: SavedStationWeather?
    @AppStorage("nativeTemperatureUnit") private var temperatureUnit = "celsius"

    private var lead: LeadReading? {
        readings.readings[station.stationID].flatMap { LeadReading(reading: $0, trend: readings.trends[station.stationID]) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text(station.displayName)
                    .font(.display(17, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.footnote.bold())
                    .foregroundStyle(Theme.ink2)
                    .accessibilityHidden(true)
            }
            if let lead {
                let points = TrendPoint.points(from: readings.trends[station.stationID], level: !lead.isFlow)
                HStack(spacing: 16) {
                    VStack(alignment: .leading, spacing: 4) {
                        ReadingNumber(value: lead.formatted, unit: lead.unit, size: 28)
                        if lead.change != nil {
                            HStack(spacing: 6) {
                                ChangeLabel(lead: lead)
                                Text("24 h").font(.caption).foregroundStyle(Theme.ink2).accessibilityHidden(true)
                            }
                        }
                    }
                    .layoutPriority(1)
                    if points.count > 1 {
                        TrendSparkline(
                            points: points,
                            minSpan: lead.isFlow ? max(abs(lead.value) * 0.04, 0.05) : 0.05,
                            label: "The past 24 hours",
                            height: 48
                        )
                    }
                }
            }
            HStack(spacing: 8) {
                if !loaded { ProgressView().controlSize(.small) }
                Text(readings.status(for: station, loaded: loaded, failed: failed))
                    .font(.footnote)
                    .foregroundStyle(Theme.ink2)
                Spacer(minLength: 0)
                if let current = weather?.weather {
                    Label(degrees(current.temperature, unit: temperatureUnit),
                          systemImage: WeatherCondition.symbol(forDescription: current.weather, isDay: current.isDay != 0))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                        .accessibilityLabel("\(current.weather), \(degrees(current.temperature, unit: temperatureUnit))")
                }
            }
            if let alerts = weather?.alerts, let alert = alerts.first {
                let palette = AlertPalette(alert)
                Label(alerts.count > 1 ? "\(alert.title) and \(alerts.count - 1) more" : alert.title,
                      systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(palette.ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(palette.background, in: RoundedRectangle(cornerRadius: 10))
            }
        }
        .multilineTextAlignment(.leading)
        .padding(16)
        .cardBackground()
    }
}

struct RiverActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(Theme.accentInk)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(Theme.accent, in: RoundedRectangle(cornerRadius: 14))
            .opacity(configuration.isPressed ? 0.78 : 1)
    }
}

/// A river bend and its contour lines, drawn in a fixed map coordinate system.
private struct RiverBend: View {
    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 360, y: size.height / 195)
            var river = Path()
            river.move(to: CGPoint(x: -40, y: 180))
            river.addCurve(to: CGPoint(x: 106, y: 57), control1: CGPoint(x: 102, y: 190), control2: CGPoint(x: 20, y: 39))
            river.addCurve(to: CGPoint(x: 180, y: 116), control1: CGPoint(x: 139, y: 64), control2: CGPoint(x: 132, y: 107))
            river.addCurve(to: CGPoint(x: 290, y: 39), control1: CGPoint(x: 267, y: 132), control2: CGPoint(x: 223, y: 47))
            river.addCurve(to: CGPoint(x: 404, y: -28), control1: CGPoint(x: 337, y: 34), control2: CGPoint(x: 389, y: 45))
            for width in stride(from: 330, through: 60, by: -18) {
                let bank = river.strokedPath(StrokeStyle(lineWidth: CGFloat(width), lineJoin: .round))
                context.stroke(bank, with: .color(.white.opacity(0.16)), lineWidth: 0.8)
            }
            context.stroke(river, with: .color(Color(red: 0.09, green: 0.42, blue: 0.45)), lineWidth: 49)
            context.stroke(river, with: .color(Color(red: 0.38, green: 0.78, blue: 0.76)), lineWidth: 36)
            context.stroke(river, with: .color(Color(red: 0.74, green: 0.93, blue: 0.9)), lineWidth: 24)
            context.stroke(river, with: .color(.white.opacity(0.8)), style: StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [4, 6]))
            let dot = Path(ellipseIn: CGRect(x: 175, y: 111, width: 10, height: 10))
            context.fill(dot, with: .color(Theme.petrol))
            context.stroke(dot, with: .color(.white), lineWidth: 2)
            context.fill(Path(ellipseIn: CGRect(x: 156, y: 51, width: 48, height: 48)), with: .color(.white))
            var pin = Path()
            pin.move(to: CGPoint(x: 166, y: 92))
            pin.addLine(to: CGPoint(x: 180, y: 107))
            pin.addLine(to: CGPoint(x: 194, y: 92))
            pin.closeSubpath()
            context.fill(pin, with: .color(.white))
            context.draw(Image(systemName: "heart.fill"), in: CGRect(x: 168, y: 65, width: 24, height: 21))
        }
        .foregroundStyle(Color(red: 0.89, green: 0.42, blue: 0.13))
        .background(Theme.petrol)
        .accessibilityHidden(true)
    }
}
